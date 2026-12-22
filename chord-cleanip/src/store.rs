use serde::Serialize;
use serde_json::Value as JsonValue;
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct QueryItem {
    pub key: String,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct QueryResult {
    pub total: usize,
    pub page: usize,
    pub page_size: usize,
    pub items: Vec<QueryItem>,
}

pub fn valid_kind(kind: &str) -> bool {
    matches!(kind, "hits" | "dns" | "errs")
}

pub fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("unable to create directory {}: {e}", parent.display()))?;
        }
    }
    let file_name = path
        .file_name()
        .ok_or_else(|| format!("invalid destination path {}", path.display()))?;
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut tmp_name = OsString::from(".");
    tmp_name.push(file_name);
    tmp_name.push(format!(".{}.{}.tmp", std::process::id(), seq));
    let tmp_path = path.with_file_name(tmp_name);
    let write_result = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(data)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("unable to write {}: {e}", tmp_path.display()));
    }
    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("unable to replace {}: {e}", path.display()));
    }
    Ok(())
}

pub fn atomic_write_json(path: &Path, value: &JsonValue) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|e| format!("unable to serialize {}: {e}", path.display()))?;
    let mut with_newline = bytes;
    with_newline.push(b'\n');
    atomic_write(path, &with_newline)
}

pub fn load_tsv(path: &Path) -> BTreeMap<String, u64> {
    let mut out = BTreeMap::new();
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(_) => return out,
    };
    for raw in text.lines() {
        let line = raw.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        let (key, count) = match line.rsplit_once('\t') {
            Some(parts) => parts,
            None => continue,
        };
        let key = key.trim();
        if key.is_empty() {
            continue;
        }
        if let Ok(n) = count.trim().parse::<u64>() {
            if n > 0 {
                *out.entry(key.to_string()).or_insert(0) += n;
            }
        }
    }
    out
}

pub fn write_tsv(path: &Path, map: &BTreeMap<String, u64>) -> Result<(), String> {
    let mut body = String::new();
    for (key, count) in map {
        if *count == 0 || key.is_empty() {
            continue;
        }
        body.push_str(key);
        body.push('\t');
        body.push_str(&count.to_string());
        body.push('\n');
    }
    atomic_write(path, body.as_bytes())
}

pub fn query_agg(
    dir: &Path,
    kind: &str,
    filter: &str,
    page: usize,
    page_size: usize,
) -> Result<QueryResult, String> {
    if !valid_kind(kind) {
        return Err(format!(
            "invalid kind '{kind}'; expected hits, dns or errs"
        ));
    }
    let page = page.max(1);
    let page_size = page_size.clamp(1, 1000);
    let map = load_tsv(&dir.join(format!("{kind}.tsv")));
    let needle = filter.trim().to_ascii_lowercase();
    let mut items: Vec<QueryItem> = map
        .into_iter()
        .filter(|(key, count)| {
            *count > 0 && (needle.is_empty() || key.to_ascii_lowercase().contains(&needle))
        })
        .map(|(key, count)| QueryItem { key, count })
        .collect();
    items.sort_by(|a, b| {
        b.count
            .cmp(&a.count)
            .then_with(|| a.key.cmp(&b.key))
    });
    let total = items.len();
    let offset = (page - 1).saturating_mul(page_size);
    let sliced = if offset >= total {
        Vec::new()
    } else {
        let end = (offset + page_size).min(total);
        items[offset..end].to_vec()
    };
    Ok(QueryResult {
        total,
        page,
        page_size,
        items: sliced,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!("{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn tsv_flush_load_and_paginated_query() {
        let dir = temp_dir("store");
        let mut hits = BTreeMap::new();
        hits.insert("a.test:443 | Match => Proxy".to_string(), 7);
        hits.insert("b.test:443 | Rule => Direct".to_string(), 3);
        hits.insert("c.test:443 | Rule => Reject".to_string(), 7);
        hits.insert("big.test:443 | Rule => Proxy".to_string(), 12);

        let path = dir.join("hits.tsv");
        write_tsv(&path, &hits).unwrap();
        let loaded = load_tsv(&path);
        assert_eq!(loaded, hits);

        let page1 = query_agg(&dir, "hits", "", 1, 2).unwrap();
        assert_eq!(page1.total, 4);
        assert_eq!(page1.page, 1);
        assert_eq!(page1.page_size, 2);
        assert_eq!(page1.items.len(), 2);
        // Sorted by count descending, then key ascending.
        assert_eq!(page1.items[0].key, "big.test:443 | Rule => Proxy");
        assert_eq!(page1.items[0].count, 12);
        assert_eq!(page1.items[1].key, "a.test:443 | Match => Proxy");

        let filtered = query_agg(&dir, "hits", "RULE", 1, 25).unwrap();
        assert_eq!(filtered.total, 3);
        assert!(filtered.items.iter().all(|i| i.key.contains("Rule")));

        let page2 = query_agg(&dir, "hits", "", 2, 2).unwrap();
        assert_eq!(page2.items.len(), 2);
        let empty = query_agg(&dir, "hits", "", 9, 2).unwrap();
        assert_eq!(empty.total, 4);
        assert!(empty.items.is_empty());
        assert!(query_agg(&dir, "bogus", "", 1, 25).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_atomic_writes_to_same_path_succeed() {
        use std::sync::Arc;
        use std::thread;

        let dir = temp_dir("store-concurrent");
        let target = Arc::new(dir.join("hits.tsv"));
        let threads = 8usize;
        let iterations = 40usize;
        let mut handles = Vec::new();
        for t in 0..threads {
            let target = target.clone();
            handles.push(thread::spawn(move || {
                for i in 0..iterations {
                    let payload = format!("thread-{t}.test:443\t{}\n", i + 1);
                    atomic_write(&target, payload.as_bytes()).unwrap();
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }

        let content = fs::read_to_string(target.as_ref()).unwrap();
        let mut valid = false;
        for t in 0..threads {
            for i in 0..iterations {
                if content == format!("thread-{t}.test:443\t{}\n", i + 1) {
                    valid = true;
                }
            }
        }
        assert!(valid, "unexpected final content: {content:?}");

        let leftovers: Vec<_> = fs::read_dir(dir.as_path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "leftover temp files: {leftovers:?}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_tsv_is_empty_and_atomic_write_works() {
        let dir = temp_dir("store-missing");
        let res = query_agg(&dir, "dns", "", 1, 25).unwrap();
        assert_eq!(res.total, 0);
        assert!(res.items.is_empty());

        let target = dir.join("nested").join("summary.json");
        atomic_write_json(&target, &serde_json::json!({"ok": true})).unwrap();
        let text = fs::read_to_string(&target).unwrap();
        assert!(text.contains("\"ok\""));
        let _ = fs::remove_dir_all(&dir);
    }
}
