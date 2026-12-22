use serde::Serialize;
use serde_json::{json, Value as JsonValue};
use std::collections::{HashMap, VecDeque};

#[derive(Debug, Clone, Serialize)]
pub struct DnsLogEntry {
    pub id: u64,
    pub ts: u64,
    pub client_ip: String,
    pub client_name: String,
    pub domain: String,
    pub qtype: String,
    pub rcode: String,
    pub status: String,
    pub answers: Vec<String>,
    pub latency_us: u64,
}

impl DnsLogEntry {
    pub fn to_json(&self) -> JsonValue {
        json!({
            "id": self.id,
            "ts": self.ts,
            "client_ip": self.client_ip,
            "client_name": self.client_name,
            "domain": self.domain,
            "qtype": self.qtype,
            "rcode": self.rcode,
            "status": self.status,
            "answers": self.answers,
            "latency_us": self.latency_us,
        })
    }
}

#[derive(Debug)]
pub struct RingBuffer {
    capacity: usize,
    entries: VecDeque<DnsLogEntry>,
}

impl RingBuffer {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            entries: VecDeque::new(),
        }
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[allow(dead_code)]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn push(&mut self, entry: DnsLogEntry) {
        while self.entries.len() >= self.capacity {
            self.entries.pop_front();
        }
        self.entries.push_back(entry);
    }

    /// Entries from oldest to newest.
    #[allow(dead_code)]
    pub fn entries(&self) -> impl Iterator<Item = &DnsLogEntry> {
        self.entries.iter()
    }

    /// Entries from newest to oldest.
    #[allow(dead_code)]
    pub fn entries_rev(&self) -> impl Iterator<Item = &DnsLogEntry> {
        self.entries.iter().rev()
    }

    pub fn snapshot(&self) -> Vec<DnsLogEntry> {
        self.entries.iter().cloned().collect()
    }
}

pub fn format_hour_utc(ts: u64) -> String {
    let days = (ts / 86_400) as i64;
    let hour = ((ts % 86_400) / 3_600) as u32;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:00Z")
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097; // [0, 146096]
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = if m <= 2 { y + 1 } else { y };
    (year, m as u32, d as u32)
}

fn is_blocked(entry: &DnsLogEntry) -> bool {
    entry.status == "blocked"
}

pub fn compute_stats(
    entries: &[DnsLogEntry],
    total: u64,
    blocked: u64,
) -> JsonValue {
    let block_rate = if total == 0 {
        0.0
    } else {
        blocked as f64 / total as f64
    };

    let mut hourly: HashMap<String, (u64, u64)> = HashMap::new();
    let mut domains: HashMap<String, u64> = HashMap::new();
    let mut blocked_domains: HashMap<String, u64> = HashMap::new();
    let mut clients: HashMap<String, (u64, u64, String)> = HashMap::new();

    for e in entries {
        let hour = format_hour_utc(e.ts);
        let he = hourly.entry(hour).or_insert((0, 0));
        he.0 += 1;
        if is_blocked(e) {
            he.1 += 1;
        }
        if !e.domain.is_empty() {
            *domains.entry(e.domain.clone()).or_insert(0) += 1;
            if is_blocked(e) {
                *blocked_domains.entry(e.domain.clone()).or_insert(0) += 1;
            }
        }
        if !e.client_ip.is_empty() {
            let ce = clients
                .entry(e.client_ip.clone())
                .or_insert((0, 0, String::new()));
            ce.0 += 1;
            if is_blocked(e) {
                ce.1 += 1;
            }
            if ce.2.is_empty() && !e.client_name.is_empty() {
                ce.2 = e.client_name.clone();
            }
        }
    }

    let mut hourly_vec: Vec<(String, u64, u64)> = hourly
        .into_iter()
        .map(|(h, (t, b))| (h, t, b))
        .collect();
    hourly_vec.sort_by(|a, b| a.0.cmp(&b.0));
    let hourly_json: Vec<JsonValue> = hourly_vec
        .into_iter()
        .map(|(hour, t, b)| json!({"hour": hour, "total": t, "blocked": b}))
        .collect();

    let top_domains = top_map(domains, 10);
    let top_blocked = top_map(blocked_domains, 10);

    let mut client_vec: Vec<(String, u64, u64, String)> = clients
        .into_iter()
        .map(|(ip, (q, b, name))| (ip, q, b, name))
        .collect();
    client_vec.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let top_clients: Vec<JsonValue> = client_vec
        .into_iter()
        .take(10)
        .map(|(ip, q, b, name)| {
            json!({
                "ip": ip,
                "name": name,
                "count": q,
                "blocked": b,
            })
        })
        .collect();

    json!({
        "total": total,
        "blocked": blocked,
        "block_rate": block_rate,
        "hourly": hourly_json,
        "top_domains": top_domains,
        "top_blocked": top_blocked,
        "top_clients": top_clients,
    })
}

fn top_map(map: HashMap<String, u64>, limit: usize) -> Vec<JsonValue> {
    let mut v: Vec<(String, u64)> = map.into_iter().collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    v.into_iter()
        .take(limit)
        .map(|(domain, count)| json!({"domain": domain, "count": count}))
        .collect()
}

pub fn compute_devices<F>(entries: &[DnsLogEntry], lookup: F) -> JsonValue
where
    F: Fn(&str) -> (String, String),
{
    let mut agg: HashMap<String, (u64, u64, String)> = HashMap::new();
    for e in entries {
        if e.client_ip.is_empty() {
            continue;
        }
        let ent = agg
            .entry(e.client_ip.clone())
            .or_insert((0, 0, String::new()));
        ent.0 += 1;
        if is_blocked(e) {
            ent.1 += 1;
        }
        if ent.2.is_empty() && !e.client_name.is_empty() {
            ent.2 = e.client_name.clone();
        }
    }
    let mut rows: Vec<(String, u64, u64, String)> = agg
        .into_iter()
        .map(|(ip, (q, b, n))| (ip, q, b, n))
        .collect();
    rows.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let devices: Vec<JsonValue> = rows
        .into_iter()
        .map(|(ip, queries, blocked, stored_name)| {
            let (lookup_name, mac) = lookup(&ip);
            let name = if !lookup_name.is_empty() {
                lookup_name
            } else {
                stored_name
            };
            json!({
                "ip": ip,
                "name": name,
                "mac": mac,
                "queries": queries,
                "blocked": blocked,
            })
        })
        .collect();
    json!({ "devices": devices })
}

/// Filter entries (newest first) and limit the response.
pub fn filter_logs(
    entries_rev: impl Iterator<Item = DnsLogEntry>,
    limit: usize,
    q: Option<&str>,
    client: Option<&str>,
    status: Option<&str>,
) -> Vec<JsonValue> {
    filter_logs_since(entries_rev, limit, q, client, status, None)
}

/// Filter entries (newest first), optionally only entries with `id > since_id`.
pub fn filter_logs_since(
    entries_rev: impl Iterator<Item = DnsLogEntry>,
    limit: usize,
    q: Option<&str>,
    client: Option<&str>,
    status: Option<&str>,
    since_id: Option<u64>,
) -> Vec<JsonValue> {
    let q_lower = q.map(|s| s.to_ascii_lowercase());
    let client_lower = client.map(|s| s.to_ascii_lowercase());
    let mut out = Vec::new();
    for e in entries_rev {
        if let Some(sid) = since_id {
            if e.id <= sid {
                continue;
            }
        }
        if let Some(q) = &q_lower {
            if !e.domain.to_ascii_lowercase().contains(q) {
                continue;
            }
        }
        if let Some(c) = &client_lower {
            let ip_match = e.client_ip.to_ascii_lowercase() == *c;
            let name_match = e.client_name.to_ascii_lowercase().contains(c);
            if !ip_match && !name_match {
                continue;
            }
        }
        if let Some(st) = status {
            if !e.status.eq_ignore_ascii_case(st) {
                continue;
            }
        }
        out.push(e.to_json());
        if out.len() >= limit {
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: u64, ts: u64, ip: &str, domain: &str, status: &str) -> DnsLogEntry {
        DnsLogEntry {
            id,
            ts,
            client_ip: ip.into(),
            client_name: String::new(),
            domain: domain.into(),
            qtype: "A".into(),
            rcode: if status == "blocked" {
                "NXDOMAIN".into()
            } else {
                "NOERROR".into()
            },
            status: status.into(),
            answers: vec![],
            latency_us: 123,
        }
    }

    #[test]
    fn ring_evicts_oldest() {
        let mut ring = RingBuffer::new(2);
        ring.push(entry(1, 100, "10.0.0.2", "a.test", "ok"));
        ring.push(entry(2, 200, "10.0.0.2", "b.test", "blocked"));
        ring.push(entry(3, 300, "10.0.0.3", "c.test", "ok"));
        assert_eq!(ring.len(), 2);
        assert_eq!(ring.capacity(), 2);
        let snap = ring.snapshot();
        assert_eq!(snap.iter().map(|e| e.id).collect::<Vec<_>>(), vec![2, 3]);
        assert_eq!(
            ring.entries_rev().map(|e| e.id).collect::<Vec<_>>(),
            vec![3, 2]
        );
    }

    #[test]
    fn hourly_and_top_aggregation() {
        let entries = vec![
            entry(1, 1_700_000_000, "192.168.1.10", "ads.test", "blocked"),
            entry(2, 1_700_000_100, "192.168.1.10", "ads.test", "blocked"),
            entry(3, 1_700_000_200, "192.168.1.11", "www.example", "ok"),
            entry(4, 1_700_003_700, "192.168.1.11", "www.example", "ok"),
        ];
        let stats = compute_stats(&entries, 10, 3);
        assert_eq!(stats["total"], 10);
        assert_eq!(stats["blocked"], 3);
        assert!((stats["block_rate"].as_f64().unwrap() - 0.3).abs() < 1e-9);
        let hourly = stats["hourly"].as_array().unwrap();
        assert_eq!(hourly.len(), 2);
        assert_eq!(hourly[0]["total"], 3);
        assert_eq!(hourly[0]["blocked"], 2);
        assert_eq!(hourly[1]["total"], 1);
        assert_eq!(stats["top_domains"][0]["domain"], "ads.test");
        assert_eq!(stats["top_domains"][0]["count"], 2);
        assert_eq!(stats["top_blocked"][0]["domain"], "ads.test");
        assert_eq!(stats["top_clients"][0]["ip"], "192.168.1.10");
        assert_eq!(stats["top_clients"][0]["count"], 2);
        assert_eq!(stats["top_clients"][0]["blocked"], 2);
    }

    #[test]
    fn formats_utc_hour() {
        assert_eq!(format_hour_utc(0), "1970-01-01T00:00Z");
        assert_eq!(format_hour_utc(1_700_000_000), "2023-11-14T22:00Z");
    }

    #[test]
    fn devices_are_resolved_and_sorted() {
        let entries = vec![
            entry(1, 10, "192.168.1.10", "a.test", "ok"),
            entry(2, 11, "192.168.1.10", "b.test", "blocked"),
            entry(3, 12, "192.168.1.11", "c.test", "ok"),
        ];
        let out = compute_devices(&entries, |ip| {
            if ip == "192.168.1.10" {
                ("phone".into(), "aa:bb:cc:dd:ee:ff".into())
            } else {
                (String::new(), String::new())
            }
        });
        let devs = out["devices"].as_array().unwrap();
        assert_eq!(devs[0]["ip"], "192.168.1.10");
        assert_eq!(devs[0]["name"], "phone");
        assert_eq!(devs[0]["mac"], "aa:bb:cc:dd:ee:ff");
        assert_eq!(devs[0]["queries"], 2);
        assert_eq!(devs[0]["blocked"], 1);
        assert_eq!(devs[1]["ip"], "192.168.1.11");
    }

    #[test]
    fn log_filtering_newest_first() {
        let entries = vec![
            entry(1, 10, "10.0.0.2", "alpha.test", "ok"),
            entry(2, 20, "10.0.0.3", "beta.ads", "blocked"),
            entry(3, 30, "10.0.0.2", "alpha2.test", "ok"),
        ];
        let all = filter_logs(entries.iter().rev().cloned(), 10, Some("alpha"), None, None);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0]["id"], 3);
        assert_eq!(all[1]["id"], 1);
        let blocked = filter_logs(entries.iter().rev().cloned(), 10, None, None, Some("blocked"));
        assert_eq!(blocked.len(), 1);
        assert_eq!(blocked[0]["id"], 2);
        let client = filter_logs(entries.iter().rev().cloned(), 10, None, Some("10.0.0.3"), None);
        assert_eq!(client.len(), 1);
        let limited = filter_logs(entries.iter().rev().cloned(), 1, None, None, None);
        assert_eq!(limited.len(), 1);
        assert_eq!(limited[0]["id"], 3);
    }
}
