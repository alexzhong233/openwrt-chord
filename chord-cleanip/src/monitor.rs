use crate::config::MonitorConfig;
use crate::http::{encode_component, http_get_json, join_api, stream_http_lines};
use crate::parse::{
    classify_log_payload, dns_key_from_item, extract_log_payload, item_id, sanitize_tsv_key,
    truncate_chars, LogEvent,
};
use crate::store::{atomic_write_json, load_tsv, write_tsv};
use serde_json::{json, Value as JsonValue};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
mod signals {
    use std::sync::atomic::{AtomicBool, Ordering};

    static STOP: AtomicBool = AtomicBool::new(false);
    static FLUSH: AtomicBool = AtomicBool::new(false);
    static CLEAR: AtomicBool = AtomicBool::new(false);

    extern "C" {
        fn signal(sig: i32, handler: extern "C" fn(i32)) -> usize;
    }

    extern "C" fn on_stop(_sig: i32) {
        STOP.store(true, Ordering::SeqCst);
    }

    extern "C" fn on_flush(_sig: i32) {
        FLUSH.store(true, Ordering::SeqCst);
    }

    extern "C" fn on_clear(_sig: i32) {
        CLEAR.store(true, Ordering::SeqCst);
    }

    pub fn install() {
        unsafe {
            signal(2, on_stop);
            signal(15, on_stop);
            signal(10, on_flush);
            signal(12, on_clear);
        }
    }

    pub fn stop_requested() -> bool {
        STOP.load(Ordering::SeqCst)
    }

    pub fn take_flush() -> bool {
        FLUSH.swap(false, Ordering::SeqCst)
    }

    pub fn take_clear() -> bool {
        CLEAR.swap(false, Ordering::SeqCst)
    }
}

#[cfg(not(unix))]
mod signals {
    pub fn install() {}
    pub fn stop_requested() -> bool {
        false
    }
    pub fn take_flush() -> bool {
        false
    }
    pub fn take_clear() -> bool {
        false
    }
}

#[derive(Debug, Default)]
struct AggState {
    hits: BTreeMap<String, u64>,
    dns: BTreeMap<String, u64>,
    errs: BTreeMap<String, u64>,
    cursor: u64,
    updated: u64,
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn log_msg(message: impl AsRef<str>) {
    eprintln!(
        "[{}] {}",
        crate::audit::format_unix_utc(unix_now()),
        message.as_ref()
    );
}

fn increment(map: &mut BTreeMap<String, u64>, key: &str) {
    let key = sanitize_tsv_key(key);
    if key.is_empty() {
        return;
    }
    *map.entry(key).or_insert(0) += 1;
}

fn sleep_interruptible(duration: Duration) {
    let end = Instant::now() + duration;
    while Instant::now() < end {
        if signals::stop_requested() {
            return;
        }
        std::thread::sleep(Duration::from_millis(120));
    }
}

fn persist_enabled(cfg: &MonitorConfig) -> bool {
    cfg.persist && !cfg.persist_dir.trim().is_empty()
}

fn summary_json(state: &AggState, cfg: &MonitorConfig, pid: u32) -> JsonValue {
    let hits_total: u64 = state.hits.values().sum();
    let dns_total: u64 = state.dns.values().sum();
    let errs_total: u64 = state.errs.values().sum();
    json!({
        "running": true,
        "timestamp": unix_now(),
        "last_event": state.updated,
        "pid": pid,
        "hits_unique": state.hits.len(),
        "hits_total": hits_total,
        "dns_unique": state.dns.len(),
        "dns_total": dns_total,
        "errs_unique": state.errs.len(),
        "errs_total": errs_total,
        "cursor": state.cursor,
        "persist": cfg.persist,
        "persist_dir": cfg.persist_dir,
        "agg_dir": cfg.agg_dir,
        "log_level": cfg.log_level,
        "poll_interval_sec": 5
    })
}

fn write_agg_dir(dir: &Path, state: &AggState, cfg: &MonitorConfig, pid: u32) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("unable to create {}: {e}", dir.display()))?;
    write_tsv(&dir.join("hits.tsv"), &state.hits)?;
    write_tsv(&dir.join("dns.tsv"), &state.dns)?;
    write_tsv(&dir.join("errs.tsv"), &state.errs)?;
    atomic_write_json(&dir.join("summary.json"), &summary_json(state, cfg, pid))?;
    Ok(())
}

fn restore_state(cfg: &MonitorConfig) -> AggState {
    let mut state = AggState::default();
    if !persist_enabled(cfg) {
        return state;
    }
    let dir = Path::new(&cfg.persist_dir);
    state.hits = load_tsv(&dir.join("hits.tsv"));
    state.dns = load_tsv(&dir.join("dns.tsv"));
    state.errs = load_tsv(&dir.join("errs.tsv"));
    if let Ok(text) = fs::read_to_string(dir.join("summary.json")) {
        if let Ok(value) = serde_json::from_str::<JsonValue>(text.trim()) {
            state.cursor = value
                .get("cursor")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            state.updated = value
                .get("last_event")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
        }
    }
    state
}

fn logs_thread(cfg: MonitorConfig, state: Arc<Mutex<AggState>>) {
    let bearer = if cfg.api_secret.is_empty() {
        None
    } else {
        Some(cfg.api_secret.as_str())
    };
    let url = format!(
        "{}?level={}",
        join_api(&cfg.api_url, "/logs"),
        encode_component(&cfg.log_level)
    );
    let mut last_error = String::new();
    while !signals::stop_requested() {
        let st = state.clone();
        let result = stream_http_lines(
            &url,
            Duration::from_secs(5),
            bearer.as_deref(),
            |line| {
                let payload = match extract_log_payload(line) {
                    Some(p) => p,
                    None => return,
                };
                let event = match classify_log_payload(&payload) {
                    Some(e) => e,
                    None => return,
                };
                if let Ok(mut guard) = st.lock() {
                    match event {
                        LogEvent::Hit(key) => increment(&mut guard.hits, &key),
                        LogEvent::DialError(key) => increment(&mut guard.errs, &key),
                    }
                    guard.updated = unix_now();
                }
            },
            signals::stop_requested,
        );
        if signals::stop_requested() {
            break;
        }
        match result {
            Ok(()) => {
                sleep_interruptible(Duration::from_millis(400));
            }
            Err(e) => {
                let short = truncate_chars(&e, 180);
                if short != last_error {
                    log_msg(format!("logs stream: {short}"));
                    last_error = short;
                }
                sleep_interruptible(Duration::from_secs(2));
            }
        }
    }
}

fn dns_poll_once(
    cfg: &MonitorConfig,
    state: &Arc<Mutex<AggState>>,
) -> Result<bool, String> {
    dns_poll_with_fetcher(cfg, state, |url| http_get_json(url, 2, None))
}

fn dns_poll_with_fetcher<F>(
    cfg: &MonitorConfig,
    state: &Arc<Mutex<AggState>>,
    mut fetch: F,
) -> Result<bool, String>
where
    F: FnMut(&str) -> Result<JsonValue, String>,
{
    let helper = cfg.helper_url.trim().trim_end_matches('/');
    let mut reset_retry_used = false;
    loop {
        if signals::stop_requested() {
            return Ok(false);
        }
        let cursor = match state.lock() {
            Ok(guard) => guard.cursor,
            Err(_) => return Err("aggregation state lock poisoned".into()),
        };
        let url = format!("{helper}/api/logs?since_id={cursor}&limit=500");
        let value = fetch(&url)?;
        let items = value
            .get("items")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let fetched = items.len();
        let latest_id = value.get("latest_id").and_then(|v| v.as_u64()).unwrap_or(0);
        let stale_cursor = cursor > 0 && latest_id < cursor;
        if stale_cursor {
            log_msg(format!(
                "helper log ring reset detected (latest_id={latest_id} < cursor={cursor}); resetting cursor to 0"
            ));
        }
        let mut rows: Vec<(u64, Option<String>)> = items
            .iter()
            .filter_map(|item| {
                item_id(item).map(|id| (id, dns_key_from_item(item)))
            })
            .collect();
        rows.sort_by_key(|(id, _)| *id);

        let mut new_events = 0usize;
        let mut advanced = false;
        {
            let mut guard = state
                .lock()
                .map_err(|_| "aggregation state lock poisoned".to_string())?;
            if stale_cursor {
                guard.cursor = 0;
            }
            for (id, key) in rows {
                if id > guard.cursor {
                    if let Some(key) = key {
                        increment(&mut guard.dns, &key);
                        new_events += 1;
                    }
                    guard.cursor = id;
                    advanced = true;
                }
            }
            if new_events > 0 {
                guard.updated = unix_now();
            }
        }
        if stale_cursor && latest_id > 0 && fetched == 0 && !reset_retry_used {
            reset_retry_used = true;
            continue;
        }
        if fetched < 500 || !advanced {
            return Ok(true);
        }
        // If the helper supports incremental cursors and returned a full
        // batch, drain the next batch immediately.
    }
}

fn dns_thread(cfg: MonitorConfig, state: Arc<Mutex<AggState>>) {
    let mut last_error = String::new();
    while !signals::stop_requested() {
        match dns_poll_once(&cfg, &state) {
            Ok(_) => {
                last_error.clear();
            }
            Err(e) => {
                let short = truncate_chars(&e, 180);
                if short != last_error {
                    log_msg(format!("dns poll: {short}"));
                    last_error = short;
                }
            }
        }
        sleep_interruptible(Duration::from_secs(5));
    }
}

pub fn run_monitor(config_path: &str) -> Result<(), String> {
    let root = crate::config::load_json(config_path)?;
    let cfg = MonitorConfig::from_root(&root)?;
    signals::install();

    let agg_dir = Path::new(&cfg.agg_dir);
    if !agg_dir.as_os_str().is_empty() {
        fs::create_dir_all(agg_dir)
            .map_err(|e| format!("unable to create {}: {e}", agg_dir.display()))?;
    }
    let pid = std::process::id();
    let pid_path = Path::new(&cfg.pid_file);
    if let Some(parent) = pid_path.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = fs::create_dir_all(parent);
        }
    }
    let _ = fs::write(pid_path, format!("{pid}\n"));

    let state = Arc::new(Mutex::new(restore_state(&cfg)));
    {
        let guard = state.lock().map_err(|_| "state lock poisoned".to_string())?;
        if let Err(e) = write_agg_dir(agg_dir, &guard, &cfg, pid) {
            log_msg(format!("initial agg write failed: {e}"));
        }
    }
    log_msg(format!(
        "monitor started pid={} api={} helper={} agg_dir={} persist={}",
        pid,
        cfg.api_url,
        cfg.helper_url,
        cfg.agg_dir,
        if persist_enabled(&cfg) {
            cfg.persist_dir.as_str()
        } else {
            "off"
        }
    ));

    let logs_handle = {
        let cfg_clone = cfg.clone();
        let state_clone = state.clone();
        std::thread::Builder::new()
            .name("cleanip-logs".into())
            .spawn(move || logs_thread(cfg_clone, state_clone))
            .map_err(|e| format!("unable to spawn logs thread: {e}"))?
    };
    let dns_handle = {
        let cfg_clone = cfg.clone();
        let state_clone = state.clone();
        std::thread::Builder::new()
            .name("cleanip-dns".into())
            .spawn(move || dns_thread(cfg_clone, state_clone))
            .map_err(|e| format!("unable to spawn dns thread: {e}"))?
    };

    let mut last_live = Instant::now();
    let mut last_persist = Instant::now();
    let flush_interval = Duration::from_secs(cfg.flush_interval.max(5));
    let persist_dir = Path::new(&cfg.persist_dir);

    loop {
        if signals::stop_requested() {
            break;
        }
        if signals::take_clear() {
            if let Ok(mut guard) = state.lock() {
                guard.hits.clear();
                guard.dns.clear();
                guard.errs.clear();
                guard.updated = unix_now();
                let _ = write_agg_dir(agg_dir, &guard, &cfg, pid);
                if persist_enabled(&cfg) {
                    let _ = write_agg_dir(persist_dir, &guard, &cfg, pid);
                }
            }
            log_msg("aggregation data cleared");
        }
        if signals::take_flush() {
            if let Ok(guard) = state.lock() {
                let _ = write_agg_dir(agg_dir, &guard, &cfg, pid);
                if persist_enabled(&cfg) {
                    match write_agg_dir(persist_dir, &guard, &cfg, pid) {
                        Ok(()) => log_msg("manual flush completed"),
                        Err(e) => log_msg(format!("manual flush failed: {e}")),
                    }
                } else {
                    log_msg("live tmpfs aggregation files flushed (persistence disabled)");
                }
            }
            last_persist = Instant::now();
            last_live = Instant::now();
        }
        if last_live.elapsed() >= Duration::from_secs(5) {
            if let Ok(guard) = state.lock() {
                if let Err(e) = write_agg_dir(agg_dir, &guard, &cfg, pid) {
                    log_msg(format!("live agg write failed: {e}"));
                }
            }
            last_live = Instant::now();
        }
        if persist_enabled(&cfg) && last_persist.elapsed() >= flush_interval {
            if let Ok(guard) = state.lock() {
                if let Err(e) = write_agg_dir(persist_dir, &guard, &cfg, pid) {
                    log_msg(format!("persist flush failed: {e}"));
                }
            }
            last_persist = Instant::now();
        }
        std::thread::sleep(Duration::from_millis(200));
    }

    if let Ok(guard) = state.lock() {
        let _ = write_agg_dir(agg_dir, &guard, &cfg, pid);
        if persist_enabled(&cfg) {
            let _ = write_agg_dir(persist_dir, &guard, &cfg, pid);
        }
    }
    let _ = logs_handle.join();
    let _ = dns_handle.join();
    if let Ok(guard) = state.lock() {
        let _ = write_agg_dir(agg_dir, &guard, &cfg, pid);
        if persist_enabled(&cfg) {
            let _ = write_agg_dir(persist_dir, &guard, &cfg, pid);
        }
    }
    if let Ok(contents) = fs::read_to_string(pid_path) {
        if contents.trim() == pid.to_string() {
            let _ = fs::remove_file(pid_path);
        }
    }
    log_msg("monitor stopped");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::VecDeque;

    fn test_cfg() -> MonitorConfig {
        MonitorConfig {
            agg_dir: String::new(),
            api_url: "http://127.0.0.1:9090".into(),
            api_secret: String::new(),
            helper_url: "http://127.0.0.1:1058".into(),
            log_level: "info".into(),
            persist: false,
            flush_interval: 60,
            persist_dir: String::new(),
            pid_file: String::new(),
        }
    }

    fn dns_item(id: u64, domain: &str, status: &str) -> JsonValue {
        json!({"id": id, "domain": domain, "status": status})
    }

    #[test]
    fn dns_poll_advances_monotonically_and_ingests() {
        let cfg = test_cfg();
        let state = Arc::new(Mutex::new(AggState {
            cursor: 10,
            ..Default::default()
        }));
        let urls = Arc::new(Mutex::new(Vec::new()));
        let urls_ref = urls.clone();
        let mut responses = VecDeque::from([json!({
            "latest_id": 12,
            "items": [
                dns_item(11, "a.example", "noerror"),
                dns_item(12, "b.example", "nxdomain"),
                dns_item(10, "old.example", "noerror")
            ]
        })]);
        let ok = dns_poll_with_fetcher(&cfg, &state, |url| {
            urls_ref.lock().unwrap().push(url.to_string());
            responses
                .pop_front()
                .ok_or_else(|| "unexpected extra fetch".to_string())
        })
        .unwrap();
        assert!(ok);
        let guard = state.lock().unwrap();
        assert_eq!(guard.cursor, 12);
        assert_eq!(guard.dns.get("noerror | a.example"), Some(&1));
        assert_eq!(guard.dns.get("nxdomain | b.example"), Some(&1));
        assert_eq!(guard.dns.get("noerror | old.example"), None);
        drop(guard);
        let urls = urls.lock().unwrap();
        assert_eq!(urls.len(), 1);
        assert!(urls[0].contains("since_id=10&limit=500"));
    }

    #[test]
    fn dns_poll_resets_cursor_on_helper_restart() {
        let cfg = test_cfg();
        let state = Arc::new(Mutex::new(AggState {
            cursor: 50,
            ..Default::default()
        }));
        // Helper restarted with a fresh in-memory ring: latest_id is 0 here.
        let mut responses = VecDeque::from([json!({"latest_id": 0, "items": []})]);
        dns_poll_with_fetcher(&cfg, &state, |_url| {
            responses
                .pop_front()
                .ok_or_else(|| "unexpected extra fetch".to_string())
        })
        .unwrap();
        let guard = state.lock().unwrap();
        assert_eq!(guard.cursor, 0);
    }

    #[test]
    fn dns_poll_recovers_after_helper_restart_with_empty_stale_batch() {
        let cfg = test_cfg();
        let state = Arc::new(Mutex::new(AggState {
            cursor: 50,
            ..Default::default()
        }));
        let urls = Arc::new(Mutex::new(Vec::new()));
        let urls_ref = urls.clone();
        let mut responses = VecDeque::from([
            // Stale since_id=50 returns no entries, but helper reports latest_id=1.
            json!({"latest_id": 1, "items": []}),
            // Immediate retry with since_id=0 must ingest the new batch.
            json!({
                "latest_id": 1,
                "items": [dns_item(1, "new.example", "noerror")]
            }),
        ]);
        dns_poll_with_fetcher(&cfg, &state, |url| {
            urls_ref.lock().unwrap().push(url.to_string());
            responses
                .pop_front()
                .ok_or_else(|| "unexpected extra fetch".to_string())
        })
        .unwrap();
        let guard = state.lock().unwrap();
        assert_eq!(guard.cursor, 1);
        assert_eq!(guard.dns.get("noerror | new.example"), Some(&1));
        drop(guard);
        let urls = urls.lock().unwrap();
        assert_eq!(urls.len(), 2);
        assert!(urls[0].contains("since_id=50"));
        assert!(urls[1].contains("since_id=0"));
    }

    #[test]
    fn dns_poll_reingests_when_stale_response_contains_new_ring_entries() {
        let cfg = test_cfg();
        let state = Arc::new(Mutex::new(AggState {
            cursor: 50,
            ..Default::default()
        }));
        let mut responses = VecDeque::from([json!({
            "latest_id": 2,
            "items": [dns_item(1, "x.example", "noerror"), dns_item(2, "y.example", "noerror")]
        })]);
        dns_poll_with_fetcher(&cfg, &state, |_url| {
            responses
                .pop_front()
                .ok_or_else(|| "unexpected extra fetch".to_string())
        })
        .unwrap();
        let guard = state.lock().unwrap();
        assert_eq!(guard.cursor, 2);
        assert_eq!(guard.dns.get("noerror | x.example"), Some(&1));
        assert_eq!(guard.dns.get("noerror | y.example"), Some(&1));
    }
}
