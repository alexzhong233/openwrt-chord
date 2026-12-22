pub mod api;
pub mod dns_tap;
pub mod leases;
pub mod ring;

use leases::DeviceTable;
use ring::{compute_devices, compute_stats, DnsLogEntry, RingBuffer};
use serde_json::Value as JsonValue;
use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::net::{TcpListener, UdpSocket};

#[derive(Debug, Clone, Default)]
pub struct HintSet {
    domains: HashSet<String>,
}

impl HintSet {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(&mut self, raw: &str) {
        let d = normalize_hint_domain(raw);
        if !d.is_empty() {
            self.domains.insert(d);
        }
    }

    pub fn from_text(text: &str) -> Self {
        let mut set = Self::new();
        for raw_line in text.lines() {
            let line = raw_line
                .split('#')
                .next()
                .unwrap_or("")
                .trim();
            if line.is_empty() {
                continue;
            }
            let upper = line.to_ascii_uppercase();
            if upper.starts_with("DOMAIN-SUFFIX,") || upper.starts_with("DOMAIN,") {
                let payload = line.split(',').nth(1).unwrap_or("").trim();
                set.insert(payload);
                continue;
            }
            if let Some(rest) = line.strip_prefix("||") {
                let d = rest
                    .split(['^', '/', '$'])
                    .next()
                    .unwrap_or(rest)
                    .trim();
                set.insert(d);
                continue;
            }
            if let Some(rest) = line.strip_prefix("0.0.0.0") {
                let d = rest.split_whitespace().next().unwrap_or("").trim();
                set.insert(d);
                continue;
            }
            if let Some(rest) = line.strip_prefix("127.0.0.1") {
                let d = rest.split_whitespace().next().unwrap_or("").trim();
                set.insert(d);
                continue;
            }
            for token in line.split([',', ' ', '\t']) {
                let token = token.trim();
                if !token.is_empty() {
                    set.insert(token);
                }
            }
        }
        set
    }

    /// Build from a CLI value that may be a file/dir path or an inline
    /// comma-separated domain list.
    pub fn from_cli_value(value: &str) -> Self {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return Self::new();
        }
        let path = Path::new(trimmed);
        if path.is_file() {
            let content = std::fs::read_to_string(path).unwrap_or_default();
            return Self::from_text(&content);
        }
        if path.is_dir() {
            let mut combined = String::new();
            if let Ok(entries) = std::fs::read_dir(path) {
                for entry in entries.flatten() {
                    if let Ok(meta) = entry.metadata() {
                        if meta.is_file() {
                            if let Ok(content) = std::fs::read_to_string(entry.path()) {
                                combined.push_str(&content);
                                combined.push('\n');
                            }
                        }
                    }
                }
            }
            return Self::from_text(&combined);
        }
        let inline = trimmed.replace(',', "\n");
        Self::from_text(&inline)
    }

    pub fn contains(&self, domain: &str) -> bool {
        let d = domain.trim().trim_end_matches('.').to_ascii_lowercase();
        if d.is_empty() || self.domains.is_empty() {
            return false;
        }
        if self.domains.contains(&d) {
            return true;
        }
        // Check parent suffixes against the hint set.
        let mut start = 0usize;
        while let Some(idx) = d[start..].find('.') {
            let next = start + idx + 1;
            if next < d.len() && self.domains.contains(&d[next..]) {
                return true;
            }
            start = next;
            if start >= d.len() {
                break;
            }
        }
        false
    }

    #[allow(dead_code)]
    pub fn len(&self) -> usize {
        self.domains.len()
    }

    #[allow(dead_code)]
    pub fn is_empty(&self) -> bool {
        self.domains.is_empty()
    }

    pub fn union(&mut self, other: &HintSet) {
        for d in &other.domains {
            self.domains.insert(d.clone());
        }
    }
}

fn normalize_hint_domain(raw: &str) -> String {
    let s = raw.trim();
    if s.is_empty() {
        return String::new();
    }
    let s = s
        .trim_start_matches("+.")
        .trim_start_matches("*.")
        .trim_start_matches('.')
        .trim_end_matches('.');
    let s = s
        .strip_prefix("full:")
        .or_else(|| s.strip_prefix("domain:"))
        .unwrap_or(s);
    s.trim().to_ascii_lowercase()
}

pub struct CollectorState {
    ring: Mutex<RingBuffer>,
    total_queries: AtomicU64,
    blocked_queries: AtomicU64,
    next_id: AtomicU64,
    start: Instant,
    pub upstream: String,
    pub tap_listen: String,
    device_table: RwLock<DeviceTable>,
    leases_path: PathBuf,
    hosts_path: PathBuf,
    adblock_hints: RwLock<HintSet>,
}

impl CollectorState {
    pub fn new(
        ring_capacity: usize,
        upstream: String,
        tap_listen: String,
        leases_path: PathBuf,
        hosts_path: PathBuf,
        adblock_hints: HintSet,
    ) -> Self {
        Self {
            ring: Mutex::new(RingBuffer::new(ring_capacity)),
            total_queries: AtomicU64::new(0),
            blocked_queries: AtomicU64::new(0),
            next_id: AtomicU64::new(1),
            start: Instant::now(),
            upstream,
            tap_listen,
            device_table: RwLock::new(DeviceTable::new()),
            leases_path,
            hosts_path,
            adblock_hints: RwLock::new(adblock_hints),
        }
    }

    #[allow(dead_code)]
    pub fn new_with_table(
        ring_capacity: usize,
        upstream: String,
        tap_listen: String,
        table: DeviceTable,
        adblock_hints: HintSet,
    ) -> Self {
        let state = Self::new(
            ring_capacity,
            upstream,
            tap_listen,
            PathBuf::new(),
            PathBuf::new(),
            adblock_hints,
        );
        *state.device_table.write().unwrap() = table;
        state
    }

    pub fn allocate_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed)
    }

    pub fn now_unix(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }

    pub fn record(&self, entry: DnsLogEntry) {
        self.total_queries.fetch_add(1, Ordering::Relaxed);
        if entry.status == "blocked" {
            self.blocked_queries.fetch_add(1, Ordering::Relaxed);
        }
        if let Ok(mut ring) = self.ring.lock() {
            ring.push(entry);
        }
    }

    pub fn refresh_devices(&self) {
        if self.leases_path.as_os_str().is_empty() && self.hosts_path.as_os_str().is_empty() {
            return;
        }
        let table = DeviceTable::load(&self.leases_path, &self.hosts_path);
        if let Ok(mut guard) = self.device_table.write() {
            *guard = table;
        }
    }

    #[allow(dead_code)]
    pub fn set_device_table(&self, table: DeviceTable) {
        if let Ok(mut guard) = self.device_table.write() {
            *guard = table;
        }
    }

    pub fn resolve_client_name(&self, ip: &str) -> String {
        self.device_table
            .read()
            .ok()
            .and_then(|t| t.lookup(ip).map(|d| d.name.clone()))
            .unwrap_or_default()
    }

    pub fn is_adblock_hint(&self, domain: &str) -> bool {
        self.adblock_hints
            .read()
            .map(|h| h.contains(domain))
            .unwrap_or(false)
    }

    #[allow(dead_code)]
    pub fn ring_capacity(&self) -> usize {
        self.ring.lock().map(|r| r.capacity()).unwrap_or(0)
    }

    #[allow(dead_code)]
    pub fn ring_len(&self) -> usize {
        self.ring.lock().map(|r| r.len()).unwrap_or(0)
    }

    fn ring_snapshot(&self) -> Vec<DnsLogEntry> {
        self.ring
            .lock()
            .map(|r| r.snapshot())
            .unwrap_or_default()
    }

    fn current_table(&self) -> DeviceTable {
        self.device_table
            .read()
            .map(|t| t.clone())
            .unwrap_or_default()
    }

    pub fn status_json(&self) -> JsonValue {
        let total = self.total_queries.load(Ordering::Relaxed);
        let blocked = self.blocked_queries.load(Ordering::Relaxed);
        let (ring_size, ring_capacity) = match self.ring.lock() {
            Ok(r) => (r.len(), r.capacity()),
            Err(_) => (0, 0),
        };
        serde_json::json!({
            "uptime_sec": self.start.elapsed().as_secs(),
            "total_queries": total,
            "blocked_queries": blocked,
            "ring_size": ring_size,
            "ring_capacity": ring_capacity,
            "upstream": self.upstream,
            "tap_listen": self.tap_listen,
        })
    }

    pub fn logs_json(
        &self,
        limit: usize,
        q: Option<&str>,
        client: Option<&str>,
        status: Option<&str>,
    ) -> Vec<JsonValue> {
        self.logs_json_since(limit, q, client, status, None)
    }

    pub fn logs_json_since(
        &self,
        limit: usize,
        q: Option<&str>,
        client: Option<&str>,
        status: Option<&str>,
        since_id: Option<u64>,
    ) -> Vec<JsonValue> {
        let table = self.current_table();
        let mut snapshot = self.ring_snapshot();
        for e in &mut snapshot {
            if let Some(info) = table.lookup(&e.client_ip) {
                if !info.name.is_empty() {
                    e.client_name = info.name.clone();
                }
            }
        }
        ring::filter_logs_since(
            snapshot.into_iter().rev(),
            limit,
            q,
            client,
            status,
            since_id,
        )
    }

    pub fn latest_id(&self) -> u64 {
        self.ring_snapshot()
            .iter()
            .map(|e| e.id)
            .max()
            .unwrap_or(0)
    }

    pub fn stats_json(&self) -> JsonValue {
        let entries = self.ring_snapshot();
        let total = self.total_queries.load(Ordering::Relaxed);
        let blocked = self.blocked_queries.load(Ordering::Relaxed);
        compute_stats(&entries, total, blocked)
    }

    pub fn devices_json(&self) -> JsonValue {
        let entries = self.ring_snapshot();
        let table = self.current_table();
        compute_devices(&entries, |ip| table.name_and_mac(ip))
    }
}

#[derive(Debug, Clone)]
pub struct DaemonOptions {
    pub tap_listen: String,
    pub upstream: String,
    pub api_listen: String,
    pub ring_capacity: usize,
    pub leases_path: PathBuf,
    pub hosts_path: PathBuf,
    pub adblock_hints: HintSet,
}

pub async fn run_daemon(opts: DaemonOptions) -> Result<(), String> {
    let tap_addr: SocketAddr = opts
        .tap_listen
        .parse()
        .map_err(|e| format!("invalid --tap-listen: {e}"))?;
    let upstream_addr: SocketAddr = opts
        .upstream
        .parse()
        .map_err(|e| format!("invalid --upstream: {e}"))?;
    let api_addr: SocketAddr = opts
        .api_listen
        .parse()
        .map_err(|e| format!("invalid --api-listen: {e}"))?;

    let udp = UdpSocket::bind(tap_addr)
        .await
        .map_err(|e| format!("bind udp {}: {e}", tap_addr))?;
    let tcp = TcpListener::bind(tap_addr)
        .await
        .map_err(|e| format!("bind tcp {}: {e}", tap_addr))?;
    let http = TcpListener::bind(api_addr)
        .await
        .map_err(|e| format!("bind api {}: {e}", api_addr))?;

    let state = Arc::new(CollectorState::new(
        opts.ring_capacity,
        opts.upstream.clone(),
        opts.tap_listen.clone(),
        opts.leases_path.clone(),
        opts.hosts_path.clone(),
        opts.adblock_hints.clone(),
    ));
    state.refresh_devices();

    // Periodic device-name refresh from /tmp/dhcp.leases and /etc/hosts.
    let refresh_state = state.clone();
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(5));
        loop {
            ticker.tick().await;
            refresh_state.refresh_devices();
        }
    });

    tokio::spawn(dns_tap::run_udp_tap(
        Arc::new(udp),
        upstream_addr,
        state.clone(),
    ));
    tokio::spawn(dns_tap::run_tcp_tap(tcp, upstream_addr, state.clone()));
    tokio::spawn(api::run_api(http, state.clone()));

    eprintln!(
        "chord-helper daemon listening: tap={} upstream={} api={} ring={}",
        opts.tap_listen, opts.upstream, opts.api_listen, opts.ring_capacity
    );

    let _ = tokio::signal::ctrl_c().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collector::leases::DeviceTable;

    fn sample_state() -> CollectorState {
        CollectorState::new(
            2000,
            "127.0.0.1:1054".into(),
            "0.0.0.0:1053".into(),
            PathBuf::new(),
            PathBuf::new(),
            HintSet::new(),
        )
    }

    fn entry(id: u64, domain: &str, status: &str) -> DnsLogEntry {
        DnsLogEntry {
            id,
            ts: 1_700_000_000,
            client_ip: "192.168.1.10".into(),
            client_name: String::new(),
            domain: domain.into(),
            qtype: "A".into(),
            rcode: if status == "blocked" {
                "NXDOMAIN".into()
            } else {
                "NOERROR".into()
            },
            status: status.into(),
            answers: vec!["1.2.3.4".into()],
            latency_us: 100,
        }
    }

    #[test]
    fn hint_set_matches_suffixes_and_rule_formats() {
        let hints = HintSet::from_text(
            "||ads.example.com^\nDOMAIN-SUFFIX,tracker.test\n# comment\nbadhost.test, other.test\n",
        );
        assert!(hints.contains("ads.example.com"));
        assert!(hints.contains("x.ads.example.com"));
        assert!(hints.contains("sub.tracker.test"));
        assert!(hints.contains("badhost.test"));
        assert!(!hints.contains("notbadhost.test"));
        assert!(!hints.contains("example.com"));
    }

    #[test]
    fn status_and_counters() {
        let state = sample_state();
        state.record(entry(1, "a.test", "ok"));
        state.record(entry(2, "b.test", "blocked"));
        let status = state.status_json();
        assert_eq!(status["total_queries"], 2);
        assert_eq!(status["blocked_queries"], 1);
        assert_eq!(status["ring_size"], 2);
        assert_eq!(status["ring_capacity"], 2000);
        assert_eq!(status["upstream"], "127.0.0.1:1054");
        assert_eq!(status["tap_listen"], "0.0.0.0:1053");
        assert!(status["uptime_sec"].is_u64());
    }

    #[test]
    fn logs_enriched_with_device_names() {
        let table = DeviceTable::from_contents(
            "1700000000 aa:bb:cc:dd:ee:ff 192.168.1.10 phone *\n",
            "",
        );
        let state = CollectorState::new_with_table(
            10,
            "127.0.0.1:1054".into(),
            "0.0.0.0:1053".into(),
            table,
            HintSet::from_text("blocked.test"),
        );
        assert!(state.is_adblock_hint("blocked.test"));
        state.record(entry(1, "ok.test", "ok"));
        let logs = state.logs_json(10, None, Some("phone"), None);
        assert_eq!(logs.len(), 1);
        assert_eq!(logs[0]["client_name"], "phone");
        let stats = state.stats_json();
        assert_eq!(stats["total"], 1);
        let devices = state.devices_json();
        assert_eq!(devices["devices"][0]["name"], "phone");
        assert_eq!(devices["devices"][0]["mac"], "aa:bb:cc:dd:ee:ff");
    }
}
