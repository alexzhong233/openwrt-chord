use crate::config::{AuditConfig, DingTalkConfig, ProbeEndpoint};
use crate::http::{
    curl_available, encode_component, http_get_json, join_api, probe_via_proxy,
};
use crate::parse::truncate_chars;
use crate::store::atomic_write;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use serde_yaml::{Mapping as YamlMapping, Value as YamlValue};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::{IpAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const GROUP_TYPES: &[&str] = &[
    "selector",
    "urltest",
    "fallback",
    "loadbalance",
    "relay",
    "smart",
];

const RESERVED_NAMES: &[&str] = &[
    "DIRECT",
    "REJECT",
    "REJECT-DROP",
    "PASS",
    "PASS-RULE",
    "COMPATIBLE",
    "GLOBAL",
];

const HOSTING_KEYWORDS: &[&str] = &[
    "hosting",
    "datacenter",
    "data center",
    "server",
    "cloud",
    "vps",
    "dedicated",
    "colocation",
    "amazon",
    "aws",
    "google cloud",
    "microsoft",
    "azure",
    "digitalocean",
    "ovh",
    "hetzner",
    "linode",
    "akamai",
    "vultr",
    "oracle",
    "alibaba",
    "tencent",
    "cloudflare",
    "leaseweb",
    "contabo",
    "scaleway",
];

const MOBILE_KEYWORDS: &[&str] = &[
    "mobile",
    "cellular",
    "wireless",
    "lte",
    "5g",
    "4g",
];

#[derive(Debug, Clone, Default, Serialize)]
pub struct IpFlags {
    pub mobile: bool,
    pub proxy: bool,
    pub vpn: bool,
    pub hosting: bool,
    pub tor: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct GeoInfo {
    pub country: String,
    pub country_code: String,
    pub city: String,
    pub isp: String,
    pub org: String,
    pub asn: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Purity {
    pub grade: String,
    pub score: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct NodeResult {
    pub name: String,
    pub provider: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub online: bool,
    pub latency_ms: Option<u64>,
    pub exit_ipv4: Option<String>,
    pub exit_ipv6: Option<String>,
    pub previous_ip: Option<String>,
    pub ip_changed: bool,
    pub ip_stable: bool,
    pub ip_changes: u64,
    pub geo: Option<GeoInfo>,
    pub ip_type: String,
    pub flags: IpFlags,
    pub purity: Purity,
    pub ai: Option<BTreeMap<String, bool>>,
    pub streaming: Option<BTreeMap<String, bool>>,
    pub ai_ok: usize,
    pub ai_total: usize,
    pub streaming_ok: usize,
    pub streaming_total: usize,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
struct NodeDef {
    name: String,
    kind: String,
    provider: String,
}

#[derive(Default)]
struct Discovery {
    nodes: Vec<NodeDef>,
    definitions: HashMap<String, YamlValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct HistoryEntry {
    #[serde(skip_serializing_if = "Option::is_none")]
    last_ip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    previous_ip: Option<String>,
    #[serde(default)]
    changes: u64,
    #[serde(default)]
    last_seen: u64,
}

type History = BTreeMap<String, HistoryEntry>;

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year, m as u32, d as u32)
}

pub fn format_unix_utc(ts: u64) -> String {
    let days = (ts / 86_400) as i64;
    let secs = ts % 86_400;
    let (year, month, day) = civil_from_days(days);
    let hour = secs / 3_600;
    let minute = (secs % 3_600) / 60;
    let second = secs % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

fn log_line(message: impl AsRef<str>) {
    println!(
        "[{}] {}",
        format_unix_utc(unix_now()),
        message.as_ref()
    );
    let _ = std::io::stdout().flush();
}

pub fn grade_rank(grade: &str) -> i8 {
    match grade.trim().to_ascii_uppercase().as_str() {
        "S" => 4,
        "A" => 3,
        "B" => 2,
        "C" => 1,
        "D" => 0,
        _ => -1,
    }
}

pub fn grade_meets(grade: &str, min_grade: &str) -> bool {
    let g = grade_rank(grade);
    let m = grade_rank(min_grade);
    g >= 0 && m >= 0 && g >= m
}

pub fn calculate_purity(ip_type: &str, flags: &IpFlags, reachable: bool) -> (String, i32) {
    if !reachable {
        return ("D".to_string(), 0);
    }
    let base = match ip_type {
        "residential" => 92,
        "mobile" => 80,
        "datacenter" => 25,
        _ => 15,
    };
    let mut score = base;
    if flags.hosting {
        score = score.min(30);
    }
    if flags.proxy || flags.vpn {
        score -= 25;
    }
    if flags.tor {
        score -= 40;
    }
    let score = score.clamp(0, 100);
    let grade = if score >= 90 {
        "S"
    } else if score >= 75 {
        "A"
    } else if score >= 60 {
        "B"
    } else if score >= 40 {
        "C"
    } else {
        "D"
    };
    (grade.to_string(), score)
}

fn contains_keyword(text: &str, keywords: &[&str]) -> bool {
    let normalized: String = text
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect();
    let padded = format!(" {} ", normalized.split_whitespace().collect::<Vec<_>>().join(" "));
    keywords
        .iter()
        .any(|kw| padded.contains(&format!(" {} ", kw.trim())))
}

pub fn classify_ip_type(flags: &IpFlags, isp: &str, org: &str, asn: &str) -> String {
    let combined = format!("{isp} {org} {asn}");
    if flags.hosting || contains_keyword(&combined, HOSTING_KEYWORDS) {
        return "datacenter".to_string();
    }
    if flags.mobile || contains_keyword(&combined, MOBILE_KEYWORDS) {
        return "mobile".to_string();
    }
    if !isp.trim().is_empty() || !org.trim().is_empty() || !asn.trim().is_empty() {
        return "residential".to_string();
    }
    "unknown".to_string()
}

struct ParsedGeo {
    info: GeoInfo,
    flags: IpFlags,
}

fn json_bool(value: &JsonValue, key: &str) -> bool {
    match value.get(key) {
        Some(JsonValue::Bool(b)) => *b,
        Some(JsonValue::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        Some(JsonValue::String(s)) => matches!(
            s.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes"
        ),
        _ => false,
    }
}

fn json_text(value: &JsonValue, keys: &[&str]) -> String {
    for key in keys {
        match value.get(*key) {
            Some(JsonValue::String(s)) => {
                let t = s.trim();
                if !t.is_empty() {
                    return t.to_string();
                }
            }
            Some(JsonValue::Number(n)) => return n.to_string(),
            _ => {}
        }
    }
    String::new()
}

fn parse_as_number(raw: &str) -> String {
    for token in raw.split_whitespace() {
        let upper = token.to_ascii_uppercase();
        if let Some(rest) = upper.strip_prefix("AS") {
            if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
                return format!("AS{rest}");
            }
        }
    }
    String::new()
}

fn parse_geo(value: &JsonValue) -> Option<ParsedGeo> {
    if let Some(status) = value.get("status").and_then(|v| v.as_str()) {
        if status.eq_ignore_ascii_case("fail") {
            return None;
        }
    }
    if let Some(JsonValue::Bool(false)) = value.get("success") {
        return None;
    }
    let connection = value.get("connection").unwrap_or(&JsonValue::Null);
    let security = value.get("security").unwrap_or(&JsonValue::Null);

    let country = json_text(value, &["country"]);
    let country_code = json_text(value, &["countryCode", "country_code"]);
    let city = json_text(value, &["city"]);
    let as_raw = json_text(value, &["as"]);
    let isp = {
        let direct = json_text(value, &["isp"]);
        if direct.is_empty() {
            json_text(connection, &["isp"])
        } else {
            direct
        }
    };
    let mut org = {
        let direct = json_text(value, &["org", "asname", "as_name"]);
        if direct.is_empty() {
            json_text(connection, &["org"])
        } else {
            direct
        }
    };
    if org.is_empty() && !as_raw.is_empty() {
        org = as_raw
            .split_once(' ')
            .map(|(_, rest)| rest.trim().to_string())
            .unwrap_or_default();
    }
    let mut asn = json_text(value, &["asn"]);
    if asn.is_empty() {
        asn = parse_as_number(&as_raw);
    }
    if asn.is_empty() {
        asn = json_text(connection, &["asn"]);
    }
    if asn.is_empty() && !as_raw.is_empty() {
        asn = as_raw.clone();
    }

    let flags = IpFlags {
        mobile: json_bool(value, "mobile") || json_bool(connection, "mobile"),
        proxy: json_bool(value, "proxy") || json_bool(security, "proxy"),
        vpn: json_bool(value, "vpn") || json_bool(security, "vpn"),
        hosting: json_bool(value, "hosting") || json_bool(security, "hosting"),
        tor: json_bool(value, "tor") || json_bool(security, "tor"),
    };

    if country.is_empty() && isp.is_empty() && org.is_empty() && asn.is_empty() {
        return None;
    }
    Some(ParsedGeo {
        info: GeoInfo {
            country,
            country_code,
            city,
            isp,
            org,
            asn,
        },
        flags,
    })
}

fn parse_echo_ips(body: &str) -> (Option<String>, Option<String>) {
    let mut v4 = None;
    let mut v6 = None;
    for raw in body.split_whitespace() {
        let token = raw.trim_matches(|c| {
            c == '"' || c == '\'' || c == '{' || c == '}' || c == ',' || c == ';'
        });
        if let Ok(ip) = token.parse::<IpAddr>() {
            match ip {
                IpAddr::V4(addr) if v4.is_none() => v4 = Some(addr.to_string()),
                IpAddr::V6(addr) if v6.is_none() => v6 = Some(addr.to_string()),
                _ => {}
            }
        }
    }
    (v4, v6)
}

fn format_geo_url(template: &str, ip: &str) -> String {
    if template.contains("{ip}") {
        template.replace("{ip}", ip)
    } else if template.ends_with('/') {
        format!("{template}{ip}")
    } else {
        format!("{template}/{ip}")
    }
}

fn read_runtime_yaml(path: &str) -> Option<YamlValue> {
    let text = fs::read_to_string(path).ok()?;
    serde_yaml::from_str(&text).ok()
}

fn is_group_type(kind: &str) -> bool {
    GROUP_TYPES
        .iter()
        .any(|t| t.eq_ignore_ascii_case(kind.trim()))
}

fn is_reserved_name(name: &str) -> bool {
    RESERVED_NAMES
        .iter()
        .any(|n| n.eq_ignore_ascii_case(name.trim()))
}

fn resolve_existing_path(raw: &str, runtime_config: &str) -> Option<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let p = PathBuf::from(raw);
    if p.is_absolute() && p.exists() {
        return Some(p);
    }
    let cfg_path = Path::new(runtime_config);
    let cfg_dir = cfg_path.parent().unwrap_or_else(|| Path::new("/"));
    let cfg_parent = cfg_dir.parent().unwrap_or_else(|| Path::new("/"));
    let home_from_cfg = if cfg_dir.file_name().and_then(|s| s.to_str()) == Some("run") {
        cfg_parent.join("home")
    } else {
        PathBuf::from("/tmp/chord/home")
    };
    let candidates = [
        home_from_cfg.join(raw),
        PathBuf::from("/tmp/chord/home").join(raw),
        PathBuf::from("/etc/chord").join(raw),
        cfg_dir.join(raw),
        cfg_parent.join(raw),
        PathBuf::from(raw),
    ];
    for cand in candidates {
        if cand.exists() {
            return Some(cand);
        }
    }
    None
}

fn yaml_proxies_from_text(text: &str) -> Option<Vec<YamlValue>> {
    match serde_yaml::from_str::<YamlValue>(text).ok()? {
        YamlValue::Mapping(m) => m
            .get(YamlValue::String("proxies".into()))
            .or_else(|| m.get(YamlValue::String("payload".into())))
            .and_then(|v| v.as_sequence())
            .cloned(),
        YamlValue::Sequence(seq) => Some(seq),
        _ => None,
    }
}

fn collect_proxy_items(
    items: &[YamlValue],
    default_provider: &str,
    override_cfg: Option<&YamlMapping>,
    definitions: &mut HashMap<String, YamlValue>,
    nodes: &mut Vec<NodeDef>,
) {
    let prefix = override_cfg
        .and_then(|o| o.get(YamlValue::String("additional-prefix".into())))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let suffix = override_cfg
        .and_then(|o| o.get(YamlValue::String("additional-suffix".into())))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let ov_udp = override_cfg
        .and_then(|o| o.get(YamlValue::String("udp".into())))
        .and_then(|v| v.as_bool());
    let ov_skip_cert = override_cfg
        .and_then(|o| o.get(YamlValue::String("skip-cert-verify".into())))
        .and_then(|v| v.as_bool());

    for item in items {
        if let YamlValue::Mapping(m) = item {
            let raw_name = m
                .get(YamlValue::String("name".into()))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if raw_name.is_empty() {
                continue;
            }
            let name = if prefix.is_empty() && suffix.is_empty() {
                raw_name.to_string()
            } else {
                format!("{prefix}{raw_name}{suffix}")
            };
            let kind = m
                .get(YamlValue::String("type".into()))
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .trim()
                .to_string();
            let mut normalized = m.clone();
            normalized.insert(
                YamlValue::String("name".into()),
                YamlValue::String(name.clone()),
            );
            if let Some(udp) = ov_udp {
                normalized.insert(YamlValue::String("udp".into()), YamlValue::Bool(udp));
            }
            if let Some(scv) = ov_skip_cert {
                normalized.insert(
                    YamlValue::String("skip-cert-verify".into()),
                    YamlValue::Bool(scv),
                );
            }
            definitions
                .entry(name.clone())
                .or_insert_with(|| YamlValue::Mapping(normalized));
            nodes.push(NodeDef {
                name,
                kind,
                provider: default_provider.to_string(),
            });
        }
    }
}

fn collect_yaml_proxies(
    root: &YamlMapping,
    _runtime_config: &str,
    default_provider: &str,
    definitions: &mut HashMap<String, YamlValue>,
    nodes: &mut Vec<NodeDef>,
) {
    if let Some(YamlValue::Sequence(items)) = root.get(YamlValue::String("proxies".into())) {
        collect_proxy_items(items, default_provider, None, definitions, nodes);
    }
}

fn collect_from_yaml(
    runtime: Option<&YamlValue>,
    runtime_config: &str,
) -> (HashMap<String, YamlValue>, Vec<NodeDef>) {
    let mut definitions = HashMap::new();
    let mut nodes = Vec::new();
    let root = match runtime {
        Some(YamlValue::Mapping(m)) => m,
        _ => return (definitions, nodes),
    };
    collect_yaml_proxies(root, runtime_config, "default", &mut definitions, &mut nodes);

    if let Some(YamlValue::Mapping(providers)) =
        root.get(YamlValue::String("proxy-providers".into()))
    {
        for (provider_key, provider_val) in providers {
            let provider = provider_key.as_str().unwrap_or("").trim().to_string();
            if provider.is_empty() {
                continue;
            }
            let before = nodes.len();
            if let YamlValue::Mapping(pm) = provider_val {
                let override_cfg = pm
                    .get(YamlValue::String("override".into()))
                    .and_then(|v| v.as_mapping());
                if let Some(YamlValue::Sequence(items)) = pm
                    .get(YamlValue::String("proxies".into()))
                    .or_else(|| pm.get(YamlValue::String("payload".into())))
                {
                    collect_proxy_items(items, &provider, override_cfg, &mut definitions, &mut nodes);
                }
                if nodes.len() == before {
                    let raw_path = pm
                        .get(YamlValue::String("path".into()))
                        .and_then(|v| v.as_str())
                        .or_else(|| {
                            pm.get(YamlValue::String("file".into()))
                                .and_then(|v| v.as_str())
                        })
                        .unwrap_or("");
                    let resolved = resolve_existing_path(raw_path, runtime_config).or_else(|| {
                        resolve_existing_path(
                            &format!("./proxy_provider/{provider}.yaml"),
                            runtime_config,
                        )
                    });
                    if let Some(path) = resolved {
                        if let Ok(text) = fs::read_to_string(&path) {
                            if let Some(items) = yaml_proxies_from_text(&text) {
                                collect_proxy_items(
                                    &items,
                                    &provider,
                                    override_cfg,
                                    &mut definitions,
                                    &mut nodes,
                                );
                            }
                        }
                    }
                }
            }
        }
    }
    (definitions, nodes)
}

fn discover_from_controller(cfg: &AuditConfig) -> Result<Vec<NodeDef>, String> {
    let bearer = if cfg.api_secret.is_empty() {
        None
    } else {
        Some(cfg.api_secret.as_str())
    };
    let proxies_url = join_api(&cfg.controller_api, "/proxies");
    let proxies_val = http_get_json(&proxies_url, 3, bearer)?;
    let providers_val = http_get_json(
        &join_api(&cfg.controller_api, "/providers/proxies"),
        3,
        bearer,
    )
    .ok();

    let mut nodes: Vec<NodeDef> = Vec::new();
    let mut provider_of: HashMap<String, String> = HashMap::new();

    if let Some(providers) = providers_val
        .as_ref()
        .and_then(|v| v.get("providers"))
        .and_then(|v| v.as_object())
    {
        for (key, provider) in providers {
            let provider_name = provider
                .get("name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(key)
                .trim()
                .to_string();
            if let Some(list) = provider.get("proxies").and_then(|v| v.as_array()) {
                for item in list {
                    let name = item
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if name.is_empty() || is_reserved_name(&name) {
                        continue;
                    }
                    let kind = item
                        .get("type")
                        .and_then(|v| v.as_str())
                        .unwrap_or("unknown")
                        .trim()
                        .to_string();
                    if is_group_type(&kind) || item.get("all").is_some() {
                        continue;
                    }
                    provider_of
                        .entry(name.clone())
                        .or_insert_with(|| provider_name.clone());
                    nodes.push(NodeDef {
                        name,
                        kind,
                        provider: provider_name.clone(),
                    });
                }
            }
        }
    }

    if let Some(proxies) = proxies_val.get("proxies").and_then(|v| v.as_object()) {
        for (key, item) in proxies {
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(key)
                .trim()
                .to_string();
            if name.is_empty() || is_reserved_name(&name) {
                continue;
            }
            let kind = item
                .get("type")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .trim()
                .to_string();
            if is_group_type(&kind) || item.get("all").is_some() {
                continue;
            }
            if nodes.iter().any(|n| n.name == name) {
                continue;
            }
            let provider = provider_of
                .get(&name)
                .cloned()
                .unwrap_or_else(|| "default".to_string());
            nodes.push(NodeDef {
                name,
                kind,
                provider,
            });
        }
    }
    Ok(nodes)
}

fn discover_nodes(cfg: &AuditConfig, runtime: Option<&YamlValue>) -> Discovery {
    let (definitions, yaml_nodes) = collect_from_yaml(runtime, &cfg.runtime_config);
    let controller_nodes = match discover_from_controller(cfg) {
        Ok(nodes) => nodes,
        Err(e) => {
            log_line(format!(
                "controller discovery unavailable ({}), falling back to profile YAML",
                truncate_chars(&e, 120)
            ));
            Vec::new()
        }
    };
    let mut merged: Vec<NodeDef> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for node in controller_nodes.into_iter().chain(yaml_nodes.into_iter()) {
        if is_reserved_name(&node.name) || is_group_type(&node.kind) {
            continue;
        }
        if let Some(idx) = seen.get(&node.name) {
            let existing = &mut merged[*idx];
            if existing.provider == "default" && node.provider != "default" {
                existing.provider = node.provider.clone();
            }
            if existing.kind == "unknown" && node.kind != "unknown" {
                existing.kind = node.kind.clone();
            }
            continue;
        }
        seen.insert(node.name.clone(), merged.len());
        merged.push(node);
    }
    merged.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Discovery {
        nodes: merged,
        definitions,
    }
}

fn runtime_home_dir(runtime_config: &str) -> PathBuf {
    let cfg_path = Path::new(runtime_config);
    if let Some(run_dir) = cfg_path.parent() {
        if run_dir.file_name().and_then(|s| s.to_str()) == Some("run") {
            if let Some(base) = run_dir.parent() {
                return base.join("home");
            }
        }
    }
    PathBuf::from("/tmp/chord/home")
}

fn build_isolated_yaml(
    runtime: &YamlValue,
    nodes: &[NodeDef],
    definitions: &HashMap<String, YamlValue>,
    base_port: u16,
    ctrl_port: u16,
    runtime_config: &str,
) -> Result<(String, HashMap<String, u16>), String> {
    let mut root = match runtime {
        YamlValue::Mapping(m) => m.clone(),
        _ => return Err("runtime config is not a YAML mapping".into()),
    };
    for key in [
        "port",
        "socks-port",
        "mixed-port",
        "redir-port",
        "tproxy-port",
        "external-controller-tls",
        "external-controller-unix",
        "external-controller-pipe",
        "external-ui",
        "external-ui-url",
        "external-ui-name",
        "tun",
        "dns",
        "sniffer",
        "ebpf",
        "iptables",
        "interface-name",
        "authentication",
        "skip-auth-prefixes",
        "tunnels",
        "listeners",
        "proxy-providers",
        "proxy-groups",
        "rule-providers",
        "rules",
        "hosts",
    ] {
        root.remove(YamlValue::String(key.into()));
    }
    let _ = runtime_config;

    // Flatten all resolved proxy definitions (including inline payload & prefixed
    // proxy-provider nodes) into top-level `proxies:` so concord validates every
    // listener target directly without loading remote providers or rule-sets.
    let mut flattened_proxies: Vec<YamlValue> = Vec::new();
    let mut seen_proxies: HashSet<String> = HashSet::new();
    let mut push_proxy = |name: &str, def: &YamlValue| {
        if seen_proxies.insert(name.to_string()) {
            flattened_proxies.push(def.clone());
        }
    };
    if let Some(YamlValue::Sequence(existing)) = root.get(YamlValue::String("proxies".into())) {
        for item in existing {
            if let Some(name) = item
                .as_mapping()
                .and_then(|m| m.get(YamlValue::String("name".into())))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                push_proxy(name, item);
            }
        }
    }
    let mut def_keys: Vec<&String> = definitions.keys().collect();
    def_keys.sort();
    for key in def_keys {
        if let Some(def) = definitions.get(key) {
            push_proxy(key, def);
        }
    }

    // Only create listeners for nodes that actually exist in flattened `proxies:`.
    let eligible_nodes: Vec<&NodeDef> = nodes
        .iter()
        .filter(|n| seen_proxies.contains(&n.name))
        .collect();
    if eligible_nodes.is_empty() {
        return Err("no proxy definitions available for isolated listeners".into());
    }
    let end_port = (base_port as u32) + (eligible_nodes.len() as u32);
    if end_port > 65535 {
        return Err("insufficient ephemeral ports for isolated listeners".into());
    }
    root.insert(
        YamlValue::String("proxies".into()),
        YamlValue::Sequence(flattened_proxies),
    );
    root.insert(
        YamlValue::String("rules".into()),
        YamlValue::Sequence(vec![YamlValue::String("MATCH,DIRECT".into())]),
    );

    let insert_str = |map: &mut YamlMapping, key: &str, value: &str| {
        map.insert(
            YamlValue::String(key.into()),
            YamlValue::String(value.into()),
        );
    };
    insert_str(
        &mut root,
        "external-controller",
        &format!("127.0.0.1:{ctrl_port}"),
    );
    insert_str(&mut root, "secret", "");
    insert_str(&mut root, "bind-address", "127.0.0.1");
    insert_str(&mut root, "mode", "rule");
    insert_str(&mut root, "log-level", "warning");
    root.insert(
        YamlValue::String("allow-lan".into()),
        YamlValue::Bool(false),
    );
    root.insert(
        YamlValue::String("ipv6".into()),
        YamlValue::Bool(true),
    );
    root.insert(
        YamlValue::String("geo-auto-update".into()),
        YamlValue::Bool(false),
    );
    let mut profile = YamlMapping::new();
    profile.insert(
        YamlValue::String("store-selected".into()),
        YamlValue::Bool(false),
    );
    profile.insert(
        YamlValue::String("store-fake-ip".into()),
        YamlValue::Bool(false),
    );
    root.insert(
        YamlValue::String("profile".into()),
        YamlValue::Mapping(profile),
    );

    let mut listeners = Vec::with_capacity(eligible_nodes.len());
    let mut ports = HashMap::with_capacity(eligible_nodes.len());
    for (idx, node) in eligible_nodes.iter().enumerate() {
        let port = base_port + idx as u16;
        let mut listener = YamlMapping::new();
        insert_str(&mut listener, "name", &format!("cleanip-{idx}"));
        insert_str(&mut listener, "type", "mixed");
        listener.insert(
            YamlValue::String("port".into()),
            YamlValue::Number(serde_yaml::Number::from(port as u64)),
        );
        insert_str(&mut listener, "listen", "127.0.0.1");
        insert_str(&mut listener, "proxy", &node.name);
        listeners.push(YamlValue::Mapping(listener));
        ports.insert(node.name.clone(), port);
    }
    root.insert(
        YamlValue::String("listeners".into()),
        YamlValue::Sequence(listeners),
    );
    let yaml = serde_yaml::to_string(&YamlValue::Mapping(root)).map_err(|e| e.to_string())?;
    Ok((yaml, ports))
}

struct IsolatedGuard {
    child: Option<Child>,
    home: PathBuf,
    config_path: PathBuf,
    log_path: PathBuf,
}

impl IsolatedGuard {
    fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = fs::remove_dir_all(&self.home);
        let _ = fs::remove_file(&self.config_path);
    }

    fn log_tail(&self) -> String {
        fs::read_to_string(&self.log_path)
            .map(|s| {
                let tail: Vec<&str> = s.lines().rev().take(6).collect();
                tail.into_iter().rev().collect::<Vec<_>>().join(" | ")
            })
            .unwrap_or_default()
    }
}

impl Drop for IsolatedGuard {
    fn drop(&mut self) {
        self.stop();
    }
}

fn prepare_isolated_home(home: &Path, source_home: &Path) -> Result<(), String> {
    fs::create_dir_all(home)
        .map_err(|e| format!("unable to create isolated home {}: {e}", home.display()))?;
    #[cfg(unix)]
    {
        for name in [
            "geodata",
            "ruleset",
            "proxy_provider",
            "providers",
            "Country.mmdb",
            "GeoIP.dat",
            "GeoSite.dat",
        ] {
            let src = source_home.join(name);
            let dst = home.join(name);
            if src.exists() && !dst.exists() {
                let _ = std::os::unix::fs::symlink(&src, &dst);
            }
        }
    }
    #[cfg(not(unix))]
    let _ = source_home;
    Ok(())
}

fn is_mihomo_bin(bin_path: &str) -> bool {
    Path::new(bin_path)
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case("mihomo"))
}

fn start_isolated(
    cfg: &AuditConfig,
    nodes: &[NodeDef],
    definitions: &HashMap<String, YamlValue>,
    runtime: &YamlValue,
) -> Result<(IsolatedGuard, HashMap<String, u16>), String> {
    let bin = Path::new(&cfg.concord_bin);
    let mihomo = is_mihomo_bin(&cfg.concord_bin);
    let core_label = if mihomo { "mihomo" } else { "concord" };
    if !bin.is_file() {
        return Err(format!("{core_label} binary not found at {}", cfg.concord_bin));
    }
    let (yaml, ports) = build_isolated_yaml(
        runtime,
        nodes,
        definitions,
        cfg.base_port,
        cfg.isolated_ctrl_port,
        &cfg.runtime_config,
    )?;
    let tmp_root = Path::new("/tmp/chord-cleanip");
    fs::create_dir_all(tmp_root).map_err(|e| format!("unable to create /tmp/chord-cleanip: {e}"))?;
    let config_path = tmp_root.join("isolated.yaml");
    atomic_write(&config_path, yaml.as_bytes())?;
    let home = tmp_root.join("concord-home");
    let _ = fs::remove_dir_all(&home);
    prepare_isolated_home(&home, &runtime_home_dir(&cfg.runtime_config))?;

    let log_path = tmp_root.join("isolated.log");
    let log_file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&log_path)
        .map_err(|e| format!("unable to open isolated log: {e}"))?;
    let log_err = log_file
        .try_clone()
        .map_err(|e| format!("unable to clone isolated log handle: {e}"))?;
    let mut cmd = Command::new(&cfg.concord_bin);
    if mihomo {
        cmd.arg("-d").arg(&home).arg("-f").arg(&config_path);
    } else {
        cmd.arg("run")
            .arg("-d")
            .arg(&home)
            .arg("-c")
            .arg(&config_path);
    }
    let child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err))
        .spawn()
        .map_err(|e| format!("unable to spawn isolated {core_label}: {e}"))?;
    let mut guard = IsolatedGuard {
        child: Some(child),
        home,
        config_path,
        log_path,
    };

    let ctrl_url = format!(
        "http://127.0.0.1:{}/proxies",
        cfg.isolated_ctrl_port
    );
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut api_ready = false;
    while Instant::now() < deadline {
        if let Some(child) = guard.child.as_mut() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    let tail = guard.log_tail();
                    return Err(format!(
                        "isolated {core_label} exited early ({status}): {}",
                        truncate_chars(&tail, 240)
                    ));
                }
                Ok(None) => {}
                Err(e) => return Err(format!("unable to poll isolated {core_label}: {e}")),
            }
        }
        if http_get_json(&ctrl_url, 1, None).is_ok() {
            api_ready = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    if !api_ready {
        let tail = guard.log_tail();
        return Err(format!(
            "isolated {core_label} controller did not become ready: {}",
            truncate_chars(&tail, 200)
        ));
    }
    let port_deadline = Instant::now() + Duration::from_secs(3);
    let mut listener_ready = false;
    while Instant::now() < port_deadline {
        if TcpStream::connect_timeout(
            &format!("127.0.0.1:{}", cfg.base_port)
                .parse()
                .map_err(|e| format!("invalid local listener address: {e}"))?,
            Duration::from_millis(300),
        )
        .is_ok()
        {
            listener_ready = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if !listener_ready {
        let tail = guard.log_tail();
        return Err(format!(
            "isolated listener ports did not open: {}",
            truncate_chars(&tail, 200)
        ));
    }
    Ok((guard, ports))
}

fn empty_result(node: &NodeDef, error: Option<String>) -> NodeResult {
    let (grade, score) = calculate_purity("unknown", &IpFlags::default(), false);
    NodeResult {
        name: node.name.clone(),
        provider: node.provider.clone(),
        kind: node.kind.clone(),
        online: false,
        latency_ms: None,
        exit_ipv4: None,
        exit_ipv6: None,
        previous_ip: None,
        ip_changed: false,
        ip_stable: false,
        ip_changes: 0,
        geo: None,
        ip_type: "unknown".to_string(),
        flags: IpFlags::default(),
        purity: Purity { grade, score },
        ai: None,
        streaming: None,
        ai_ok: 0,
        ai_total: 0,
        streaming_ok: 0,
        streaming_total: 0,
        error,
    }
}

fn probe_endpoints(
    cfg: &AuditConfig,
    port: u16,
    endpoints: &[ProbeEndpoint],
) -> (BTreeMap<String, bool>, usize, usize) {
    let mut map = BTreeMap::new();
    let mut ok = 0usize;
    for endpoint in endpoints {
        let reachable = match probe_via_proxy(port, &endpoint.url, cfg.timeout_sec, true) {
            Ok(res) => res.status.map(|code| code > 0 && code < 600).unwrap_or(false),
            Err(_) => false,
        };
        if reachable {
            ok += 1;
        }
        map.insert(endpoint.key.clone(), reachable);
    }
    (map, ok, endpoints.len())
}

fn lookup_geo(cfg: &AuditConfig, port: u16, ip: &str) -> Option<ParsedGeo> {
    for template in &cfg.geo_api {
        let url = format_geo_url(template, ip);
        let fetched = match probe_via_proxy(port, &url, cfg.timeout_sec, false) {
            Ok(res) => res,
            Err(_) => continue,
        };
        let value: JsonValue = match serde_json::from_str(fetched.body.trim()) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if let Some(geo) = parse_geo(&value) {
            return Some(geo);
        }
    }
    None
}

fn probe_isolated_node(cfg: &AuditConfig, node: &NodeDef, port: u16) -> NodeResult {
    let mut exit_v4: Option<String> = None;
    let mut exit_v6: Option<String> = None;
    let mut latency: Option<u64> = None;
    let mut last_error: Option<String> = None;

    for url in &cfg.echo_v4 {
        let start = Instant::now();
        match probe_via_proxy(port, url, cfg.timeout_sec, false) {
            Ok(res) => {
                let (v4, v6) = parse_echo_ips(&res.body);
                if v4.is_some() || v6.is_some() {
                    latch(&mut latency, start.elapsed().as_millis() as u64);
                    if exit_v4.is_none() {
                        exit_v4 = v4;
                    }
                    if exit_v6.is_none() {
                        exit_v6 = v6;
                    }
                    if exit_v4.is_some() {
                        break;
                    }
                } else {
                    last_error = Some("unexpected echo response".into());
                }
            }
            Err(e) => last_error = Some(e),
        }
    }
    for url in &cfg.echo_v6 {
        let start = Instant::now();
        match probe_via_proxy(port, url, cfg.timeout_sec, false) {
            Ok(res) => {
                let (v4, v6) = parse_echo_ips(&res.body);
                if v4.is_some() || v6.is_some() {
                    if latency.is_none() {
                        latency = Some(start.elapsed().as_millis() as u64);
                    }
                    if exit_v4.is_none() {
                        exit_v4 = v4;
                    }
                    if exit_v6.is_none() {
                        exit_v6 = v6;
                    }
                    break;
                } else if last_error.is_none() {
                    last_error = Some("unexpected echo response".into());
                }
            }
            Err(e) => {
                if last_error.is_none() {
                    last_error = Some(e);
                }
            }
        }
    }

    let online = exit_v4.is_some() || exit_v6.is_some();
    if !online {
        let mut res = empty_result(node, last_error.or_else(|| Some("probe failed".into())));
        res.latency_ms = latency;
        return res;
    }

    let target_ip = exit_v4
        .clone()
        .or_else(|| exit_v6.clone())
        .unwrap_or_default();
    let parsed_geo = lookup_geo(cfg, port, &target_ip);
    let (geo, flags) = match parsed_geo {
        Some(pg) => (Some(pg.info), pg.flags),
        None => (None, IpFlags::default()),
    };
    let ip_type = classify_ip_type(
        &flags,
        geo.as_ref().map(|g| g.isp.as_str()).unwrap_or(""),
        geo.as_ref().map(|g| g.org.as_str()).unwrap_or(""),
        geo.as_ref().map(|g| g.asn.as_str()).unwrap_or(""),
    );
    let (grade, score) = calculate_purity(&ip_type, &flags, true);

    let (ai, ai_ok, ai_total) = if cfg.probe_streaming {
        let (m, ok, total) = probe_endpoints(cfg, port, &cfg.ai_endpoints);
        (Some(m), ok, total)
    } else {
        (None, 0, 0)
    };
    let (streaming, streaming_ok, streaming_total) = if cfg.probe_streaming {
        let (m, ok, total) = probe_endpoints(cfg, port, &cfg.stream_endpoints);
        (Some(m), ok, total)
    } else {
        (None, 0, 0)
    };

    NodeResult {
        name: node.name.clone(),
        provider: node.provider.clone(),
        kind: node.kind.clone(),
        online: true,
        latency_ms: latency,
        exit_ipv4: exit_v4,
        exit_ipv6: exit_v6,
        previous_ip: None,
        ip_changed: false,
        ip_stable: true,
        ip_changes: 0,
        geo,
        ip_type,
        flags,
        purity: Purity { grade, score },
        ai,
        streaming,
        ai_ok,
        ai_total,
        streaming_ok,
        streaming_total,
        error: None,
    }
}

fn latch(slot: &mut Option<u64>, value: u64) -> bool {
    if slot.is_none() {
        *slot = Some(value);
        true
    } else {
        false
    }
}

fn probe_controller_node(cfg: &AuditConfig, node: &NodeDef) -> NodeResult {
    let bearer = if cfg.api_secret.is_empty() {
        None
    } else {
        Some(cfg.api_secret.as_str())
    };
    let test_url = cfg
        .echo_v4
        .first()
        .map(String::as_str)
        .unwrap_or("https://api.ipify.org");
    let path = format!(
        "/proxies/{}/delay?timeout={}&url={}",
        encode_component(&node.name),
        cfg.timeout_sec.saturating_mul(1000),
        encode_component(test_url)
    );
    let url = join_api(&cfg.controller_api, &path);
    match http_get_json(&url, cfg.timeout_sec.saturating_add(2), bearer) {
        Ok(value) => {
            if let Some(delay) = value.get("delay").and_then(|v| v.as_u64()) {
                let (grade, score) =
                    calculate_purity("unknown", &IpFlags::default(), true);
                NodeResult {
                    name: node.name.clone(),
                    provider: node.provider.clone(),
                    kind: node.kind.clone(),
                    online: true,
                    latency_ms: Some(delay),
                    exit_ipv4: None,
                    exit_ipv6: None,
                    previous_ip: None,
                    ip_changed: false,
                    ip_stable: true,
                    ip_changes: 0,
                    geo: None,
                    ip_type: "unknown".to_string(),
                    flags: IpFlags::default(),
                    purity: Purity { grade, score },
                    ai: None,
                    streaming: None,
                    ai_ok: 0,
                    ai_total: 0,
                    streaming_ok: 0,
                    streaming_total: 0,
                    error: None,
                }
            } else {
                let msg = value
                    .get("message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("controller delay probe failed")
                    .to_string();
                empty_result(node, Some(msg))
            }
        }
        Err(e) => empty_result(node, Some(truncate_chars(&e, 240))),
    }
}

fn probe_workers(
    cfg: &AuditConfig,
    nodes: &[NodeDef],
    ports: Option<&HashMap<String, u16>>,
) -> Vec<NodeResult> {
    if nodes.is_empty() {
        return Vec::new();
    }
    let worker_count = cfg.workers.min(nodes.len()).max(1);
    let next = AtomicUsize::new(0);
    let results: Mutex<Vec<Option<NodeResult>>> =
        Mutex::new((0..nodes.len()).map(|_| None).collect());
    std::thread::scope(|scope| {
        for _ in 0..worker_count {
            scope.spawn(|| loop {
                let idx = next.fetch_add(1, Ordering::SeqCst);
                if idx >= nodes.len() {
                    break;
                }
                let node = &nodes[idx];
                let result = match ports.and_then(|map| map.get(&node.name).copied()) {
                    Some(port) => probe_isolated_node(cfg, node, port),
                    None => probe_controller_node(cfg, node),
                };
                if let Ok(mut guard) = results.lock() {
                    guard[idx] = Some(result);
                }
            });
        }
    });
    let mut collected = results.into_inner().unwrap_or_default();
    collected
        .drain(..)
        .enumerate()
        .map(|(idx, res)| {
            res.unwrap_or_else(|| empty_result(&nodes[idx], Some("probe worker aborted".into())))
        })
        .collect()
}

fn load_history(path: &str) -> History {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(_) => return History::new(),
    };
    serde_json::from_str::<History>(text.trim_start_matches('\u{FEFF}')).unwrap_or_default()
}

fn save_history(path: &str, history: &History) -> Result<(), String> {
    let value = serde_json::to_value(history).map_err(|e| e.to_string())?;
    crate::store::atomic_write_json(Path::new(path), &value)
}

fn apply_history(
    history: &mut History,
    name: &str,
    current_ip: Option<&str>,
    online: bool,
    now: u64,
) -> (Option<String>, bool, bool, u64) {
    let entry = history.entry(name.to_string()).or_default();
    let previous = entry.last_ip.clone();
    let mut changed = false;
    if let Some(ip) = current_ip.map(str::trim).filter(|s| !s.is_empty()) {
        match entry.last_ip.as_deref() {
            Some(old) if old != ip => {
                entry.previous_ip = Some(old.to_string());
                entry.last_ip = Some(ip.to_string());
                entry.changes = entry.changes.saturating_add(1);
                changed = true;
            }
            None => {
                entry.last_ip = Some(ip.to_string());
            }
            _ => {}
        }
    }
    entry.last_seen = now;
    let stable = online && current_ip.is_some() && !changed;
    (previous, changed, stable, entry.changes)
}

fn pure_overlay_value(cfg: &AuditConfig) -> JsonValue {
    json!({
        "proxy_providers": {
            "chord_pure": {
                "type": "file",
                "path": cfg.pure_provider_file,
                "health-check": {
                    "enable": true,
                    "url": "https://www.gstatic.com/generate_204",
                    "interval": 300
                }
            }
        },
        "proxy_groups_append": [
            {
                "name": "Chord-Pure",
                "type": "select",
                "use": ["chord_pure"]
            }
        ]
    })
}

fn write_pure_overlay(cfg: &AuditConfig) -> Result<bool, String> {
    let path = Path::new(&cfg.pure_overlay_file);
    let value = pure_overlay_value(cfg);
    let mut bytes = serde_json::to_vec_pretty(&value)
        .map_err(|e| format!("unable to serialize pure overlay: {e}"))?;
    bytes.push(b'\n');
    if let Ok(existing) = fs::read(path) {
        if existing == bytes {
            return Ok(false);
        }
    }
    crate::store::atomic_write(path, &bytes)?;
    log_line(format!(
        "wrote pure overlay {} for provider {}",
        cfg.pure_overlay_file, cfg.pure_provider_file
    ));
    Ok(true)
}

fn remove_pure_overlay(cfg: &AuditConfig) -> bool {
    let path = Path::new(&cfg.pure_overlay_file);
    if !path.exists() {
        return false;
    }
    match fs::remove_file(path) {
        Ok(()) => {
            log_line(format!("removed pure overlay {}", cfg.pure_overlay_file));
            true
        }
        Err(e) => {
            log_line(format!(
                "unable to remove pure overlay {}: {e}",
                cfg.pure_overlay_file
            ));
            false
        }
    }
}

fn reload_chord_after_pure() {
    if !Path::new("/etc/init.d/chord").exists() {
        return;
    }
    match Command::new("/etc/init.d/chord").arg("reload").output() {
        Ok(out) if out.status.success() => log_line("triggered chord reload"),
        Ok(_) => log_line("chord reload returned non-zero (ignored)"),
        Err(e) => log_line(format!("unable to trigger chord reload: {e}")),
    }
}

fn write_pure_provider(
    cfg: &AuditConfig,
    results: &[NodeResult],
    discovery: &Discovery,
) -> (bool, String) {
    let min_nodes = cfg.pure_min_nodes.max(1);
    let qualifying: Vec<&NodeResult> = results
        .iter()
        .filter(|n| n.online && grade_meets(&n.purity.grade, &cfg.min_grade))
        .collect();
    if qualifying.len() < min_nodes {
        let msg = format!(
            "skipped pure group update: {} qualifying nodes, minimum is {}",
            qualifying.len(),
            min_nodes
        );
        log_line(&msg);
        return (false, msg);
    }
    let mut defs: Vec<YamlValue> = Vec::new();
    let mut names: Vec<String> = Vec::new();
    for node in &qualifying {
        if let Some(def) = discovery.definitions.get(&node.name) {
            defs.push(def.clone());
            names.push(node.name.clone());
        }
    }
    if defs.len() < min_nodes {
        let msg = format!(
            "skipped pure group update: only {} node definitions resolved, minimum is {}",
            defs.len(),
            min_nodes
        );
        log_line(&msg);
        return (false, msg);
    }
    let mut root = YamlMapping::new();
    root.insert(
        YamlValue::String("proxies".into()),
        YamlValue::Sequence(defs),
    );
    let body = match serde_yaml::to_string(&YamlValue::Mapping(root)) {
        Ok(s) => s,
        Err(e) => return (false, format!("failed to serialize pure provider: {e}")),
    };
    let mut output = format!(
        "# Generated by chord-cleanip audit at {}\n# Qualifying nodes (grade >= {}, minimum {}): {}\n",
        format_unix_utc(unix_now()),
        cfg.min_grade,
        min_nodes,
        names.join(", ")
    );
    output.push_str(&body);
    let path = Path::new(&cfg.pure_provider_file);
    if let Ok(existing) = fs::read_to_string(path) {
        if existing == output {
            let msg = format!(
                "pure provider unchanged ({} qualifying nodes)",
                names.len()
            );
            log_line(&msg);
            return (false, msg);
        }
    }
    if let Err(e) = atomic_write(path, output.as_bytes()) {
        let msg = format!("failed to write pure provider: {e}");
        log_line(&msg);
        return (false, msg);
    }
    log_line(format!(
        "updated pure provider {} with {} nodes",
        cfg.pure_provider_file,
        names.len()
    ));
    (
        true,
        format!("wrote {} pure nodes", names.len()),
    )
}

fn sync_pure_provider_and_overlay(
    cfg: &AuditConfig,
    results: &[NodeResult],
    discovery: &Discovery,
) -> (bool, String, bool) {
    if !cfg.update_pure_group {
        let removed = remove_pure_overlay(cfg);
        return (false, "disabled".to_string(), removed);
    }
    let (updated, message) = write_pure_provider(cfg, results, discovery);
    let provider_exists = Path::new(&cfg.pure_provider_file).is_file();
    let overlay_changed = if updated || provider_exists {
        match write_pure_overlay(cfg) {
            Ok(changed) => changed,
            Err(e) => {
                log_line(format!("failed to write pure overlay: {e}"));
                false
            }
        }
    } else {
        log_line(format!(
            "skipped pure overlay {}: provider file {} does not exist",
            cfg.pure_overlay_file, cfg.pure_provider_file
        ));
        remove_pure_overlay(cfg)
    };
    (updated, message, overlay_changed)
}

fn markdown_escape(value: &str) -> String {
    value
        .replace('|', "\\|")
        .replace(['\r', '\n'], " ")
}

fn build_report(
    cfg: &AuditConfig,
    timestamp: u64,
    mode: &str,
    summary: &JsonValue,
    nodes: &[NodeResult],
) -> String {
    let mut out = String::new();
    out.push_str("# Chord Clean IP Audit\n\n");
    out.push_str(&format!("- Generated: {}\n", format_unix_utc(timestamp)));
    out.push_str(&format!("- Mode: {mode}\n"));
    out.push_str(&format!(
        "- Nodes: {} total, {} online, {} pure (grade >= {})\n",
        summary["total"],
        summary["online"],
        summary["pure"],
        cfg.min_grade
    ));
    if let Some(grades) = summary.get("grade_counts") {
        out.push_str(&format!(
            "- Grades: S:{} A:{} B:{} C:{} D:{}\n",
            grades["S"], grades["A"], grades["B"], grades["C"], grades["D"]
        ));
    }
    if let Some(providers) = summary.get("provider_counts").and_then(|v| v.as_object()) {
        let parts: Vec<String> = providers
            .iter()
            .map(|(k, v)| format!("{k}: {v}"))
            .collect();
        if !parts.is_empty() {
            out.push_str(&format!("- Providers: {}\n", parts.join(", ")));
        }
    }
    if let Some(msg) = summary.get("pure_group_message").and_then(|v| v.as_str()) {
        out.push_str(&format!("- Pure group: {msg}\n"));
    }
    out.push_str("\n| Node | Provider | Grade | Score | Type | Latency | IPv4 | IPv6 | Country | ISP | AI | Streaming | IP |\n");
    out.push_str("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n");
    for node in nodes {
        let status = if node.online {
            node.purity.grade.as_str()
        } else {
            "offline"
        };
        let latency = node
            .latency_ms
            .map(|ms| format!("{ms} ms"))
            .unwrap_or_else(|| "-".into());
        let country = node
            .geo
            .as_ref()
            .map(|g| {
                if g.country_code.is_empty() {
                    g.country.clone()
                } else {
                    format!("{} {}", g.country_code, g.country)
                }
            })
            .unwrap_or_default();
        let isp = node
            .geo
            .as_ref()
            .map(|g| g.isp.clone())
            .unwrap_or_default();
        let ai = if node.ai_total > 0 {
            format!("{}/{}", node.ai_ok, node.ai_total)
        } else {
            "-".into()
        };
        let streaming = if node.streaming_total > 0 {
            format!("{}/{}", node.streaming_ok, node.streaming_total)
        } else {
            "-".into()
        };
        let ip_state = if node.ip_changed {
            "changed"
        } else if node.online {
            "stable"
        } else {
            "unknown"
        };
        out.push_str(&format!(
            "| {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} |\n",
            markdown_escape(&node.name),
            markdown_escape(&node.provider),
            status,
            node.purity.score,
            markdown_escape(&node.ip_type),
            latency,
            node.exit_ipv4.as_deref().unwrap_or("-"),
            node.exit_ipv6.as_deref().unwrap_or("-"),
            markdown_escape(&country),
            markdown_escape(&isp),
            ai,
            streaming,
            ip_state
        ));
    }
    out.push('\n');
    out
}

fn try_send_telegram(cfg: &AuditConfig, text: &str) -> Result<(), String> {
    let tg = &cfg.telegram;
    let token = tg.bot_token.trim();
    let chat_id = tg.chat_id.trim();
    if token.is_empty() {
        return Err("telegram bot_token is not configured".into());
    }
    if chat_id.is_empty() {
        return Err("telegram chat_id is not configured".into());
    }
    if token.chars().any(|c| c.is_control()) {
        return Err("telegram bot_token contains control characters".into());
    }
    if chat_id.chars().any(|c| c.is_control()) {
        return Err("telegram chat_id contains control characters".into());
    }
    let proxy = tg.proxy.trim();
    if !proxy.is_empty() && proxy.chars().any(|c| c.is_control()) {
        return Err("telegram proxy contains control characters".into());
    }
    if !curl_available() {
        return Err("curl not available".into());
    }
    let url = format!("https://api.telegram.org/bot{token}/sendMessage");
    let mut cmd = Command::new("curl");
    cmd.arg("-sS")
        .arg("--max-time")
        .arg("15")
        .arg("-X")
        .arg("POST")
        .arg("--data-urlencode")
        .arg(format!("chat_id={chat_id}"))
        .arg("--data-urlencode")
        .arg(format!("text={text}"));
    if !proxy.is_empty() {
        cmd.arg("-x").arg(proxy);
    }
    cmd.arg("--").arg(&url);
    match cmd.output() {
        Ok(out) if out.status.success() => {
            match serde_json::from_slice::<JsonValue>(&out.stdout) {
                Ok(resp) => match resp.get("ok").and_then(|v| v.as_bool()) {
                    Some(true) => Ok(()),
                    Some(false) => {
                        if let Some(code) = resp.get("error_code").and_then(|v| v.as_i64()) {
                            Err(format!("telegram notification rejected (error_code {code})"))
                        } else {
                            Err("telegram notification rejected".into())
                        }
                    }
                    None => Err("telegram notification failed: missing ok field".into()),
                },
                Err(_) => Err("telegram notification failed: invalid JSON response".into()),
            }
        }
        Ok(out) => Err(format!(
            "telegram notification failed (curl exit {:?})",
            out.status.code()
        )),
        Err(_) => Err("telegram notification failed: curl execution error".into()),
    }
}

fn send_telegram(cfg: &AuditConfig, text: &str) {
    let tg = &cfg.telegram;
    if !tg.enabled || tg.bot_token.trim().is_empty() || tg.chat_id.trim().is_empty() {
        return;
    }
    match try_send_telegram(cfg, text) {
        Ok(()) => log_line("telegram summary sent"),
        Err(reason) => log_line(reason),
    }
}

fn sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0x00);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut block = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha256(key);
        block[..32].copy_from_slice(&hashed);
    } else {
        block[..key.len()].copy_from_slice(key);
    }

    let mut inner = Vec::with_capacity(64 + data.len());
    for b in &block {
        inner.push(b ^ 0x36);
    }
    inner.extend_from_slice(data);
    let inner_hash = sha256(&inner);

    let mut outer = [0u8; 96];
    for (i, b) in block.iter().enumerate() {
        outer[i] = b ^ 0x5c;
    }
    outer[64..].copy_from_slice(&inner_hash);
    sha256(&outer)
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn dingtalk_sign(timestamp_ms: u128, secret: &str) -> String {
    let string_to_sign = format!("{timestamp_ms}\n{secret}");
    let mac = hmac_sha256(secret.as_bytes(), string_to_sign.as_bytes());
    crate::http::encode_component(&base64_encode(&mac))
}

fn validate_dingtalk_webhook_url(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty webhook URL");
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("webhook URL contains control characters");
    }
    let parsed = crate::http::parse_url(trimmed).map_err(|_| "invalid webhook URL")?;
    if parsed.scheme != "https" {
        return Err("webhook URL must use https");
    }
    Ok(trimmed.split('#').next().unwrap_or(trimmed).to_string())
}

fn build_dingtalk_url(webhook_url: &str, secret: &str, timestamp_ms: u128) -> Result<String, &'static str> {
    let base = validate_dingtalk_webhook_url(webhook_url)?;
    let secret = secret.trim();
    if secret.is_empty() {
        return Ok(base);
    }
    if secret.chars().any(|c| c.is_control()) {
        return Err("signing secret contains control characters");
    }
    let sign = dingtalk_sign(timestamp_ms, secret);
    let sep = if base.contains('?') { '&' } else { '?' };
    Ok(format!("{base}{sep}timestamp={timestamp_ms}&sign={sign}"))
}

fn build_dingtalk_payload(
    title: &str,
    markdown_text: &str,
    dashboard_url: &str,
) -> Result<JsonValue, &'static str> {
    let url = crate::config::validate_dashboard_url(dashboard_url)?;
    if !url.is_empty() {
        Ok(json!({
            "msgtype": "actionCard",
            "actionCard": {
                "title": title,
                "text": markdown_text,
                "singleTitle": "查看完整节点体检网页",
                "singleURL": url
            }
        }))
    } else {
        Ok(json!({
            "msgtype": "markdown",
            "markdown": {
                "title": title,
                "text": markdown_text
            }
        }))
    }
}

fn build_dingtalk_audit_card(
    cfg: &AuditConfig,
    timestamp: u64,
    mode: &str,
    duration_ms: u64,
    online_count: usize,
    total_count: usize,
    pure_count: usize,
    grade_counts: &BTreeMap<String, usize>,
    pure_message: &str,
    results: &[NodeResult],
) -> (String, String) {
    let title = format!("Chord 纯净 IP 体检 ({online_count}/{total_count})");
    let mut md = String::new();
    md.push_str("### Chord 纯净 IP 节点体检报告\n\n");
    md.push_str(&format!(
        "- **时间 (UTC)**: {}\n- **节点概览**: 在线 **{} / {}**，纯净 **{}**（等级 ≥ {}）\n- **评分分布**: S:{} / A:{} / B:{} / C:{} / D:{}\n- **耗时 / 模式**: {:.1}s / `{}`\n- **纯净组**: {}\n",
        format_unix_utc(timestamp),
        online_count,
        total_count,
        pure_count,
        cfg.min_grade,
        grade_counts.get("S").copied().unwrap_or(0),
        grade_counts.get("A").copied().unwrap_or(0),
        grade_counts.get("B").copied().unwrap_or(0),
        grade_counts.get("C").copied().unwrap_or(0),
        grade_counts.get("D").copied().unwrap_or(0),
        duration_ms as f64 / 1000.0,
        mode,
        markdown_escape(pure_message),
    ));

    let mut top: Vec<&NodeResult> = results
        .iter()
        .filter(|n| n.online && grade_meets(&n.purity.grade, &cfg.min_grade))
        .collect();
    if top.is_empty() {
        top = results.iter().filter(|n| n.online).collect();
    }
    top.sort_by(|a, b| {
        b.purity
            .score
            .cmp(&a.purity.score)
            .then_with(|| {
                a.latency_ms
                    .unwrap_or(u64::MAX)
                    .cmp(&b.latency_ms.unwrap_or(u64::MAX))
            })
            .then_with(|| a.name.cmp(&b.name))
    });
    top.truncate(5);

    if !top.is_empty() {
        md.push_str("\n#### Top 5 高分节点\n");
        for (idx, n) in top.iter().enumerate() {
            let region = n
                .geo
                .as_ref()
                .map(|g| {
                    if !g.country_code.is_empty() {
                        g.country_code.as_str()
                    } else if !g.country.is_empty() {
                        g.country.as_str()
                    } else {
                        "?"
                    }
                })
                .unwrap_or("?");
            let lat = n
                .latency_ms
                .map(|ms| format!("{ms}ms"))
                .unwrap_or_else(|| "N/A".into());
            md.push_str(&format!(
                "{}. **{}** (`{}` / {} 分, {}, {})\n",
                idx + 1,
                markdown_escape(&n.name),
                n.purity.grade,
                n.purity.score,
                markdown_escape(region),
                lat
            ));
        }
    }
    (title, md)
}

fn build_dingtalk_test_card(
    cfg: &AuditConfig,
    timestamp: u64,
    detail: &str,
) -> (String, String) {
    let title = "Chord 纯净 IP 测试通知".to_string();
    let mode_label = if cfg.dingtalk.dashboard_url.trim().is_empty() {
        "markdown"
    } else {
        "actionCard"
    };
    let md = format!(
        "### Chord 纯净 IP 测试通知\n\n- **状态**: 连接与签名验证正常\n- **卡片模式**: `{mode_label}`\n- **时间 (UTC)**: {}\n- **详情**: {}\n",
        format_unix_utc(timestamp),
        markdown_escape(detail),
    );
    (title, md)
}

fn try_send_dingtalk_card(
    cfg: &AuditConfig,
    title: &str,
    markdown_text: &str,
) -> Result<(), String> {
    let dt = &cfg.dingtalk;
    if dt.webhook_url.trim().is_empty() {
        return Err("dingtalk webhook_url is not configured".into());
    }
    if !curl_available() {
        return Err("curl not available".into());
    }
    let timestamp_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let url = build_dingtalk_url(&dt.webhook_url, &dt.secret, timestamp_ms)
        .map_err(|reason| format!("dingtalk notification skipped: {reason}"))?;
    let proxy = dt.proxy.trim();
    if !proxy.is_empty() && proxy.chars().any(|c| c.is_control()) {
        return Err(
            "dingtalk notification skipped: proxy contains control characters".into(),
        );
    }
    let payload = build_dingtalk_payload(title, markdown_text, &dt.dashboard_url)
        .map_err(|reason| format!("dingtalk notification skipped: {reason}"))?
        .to_string();
    let mut cmd = Command::new("curl");
    cmd.arg("-sS")
        .arg("--max-time")
        .arg("15")
        .arg("-X")
        .arg("POST")
        .arg("-H")
        .arg("Content-Type: application/json")
        .arg("--data-binary")
        .arg(payload);
    if !proxy.is_empty() {
        cmd.arg("-x").arg(proxy);
    }
    cmd.arg("--").arg(&url);
    match cmd.output() {
        Ok(out) if out.status.success() => {
            match serde_json::from_slice::<JsonValue>(&out.stdout) {
                Ok(resp) => match resp.get("errcode").and_then(|v| v.as_i64()) {
                    Some(0) => Ok(()),
                    Some(code) => Err(format!(
                        "dingtalk notification rejected (errcode {code})"
                    )),
                    None => Err("dingtalk notification failed: missing errcode".into()),
                },
                Err(_) => Err("dingtalk notification failed: invalid JSON response".into()),
            }
        }
        Ok(out) => Err(format!(
            "dingtalk notification failed (curl exit {:?})",
            out.status.code()
        )),
        Err(_) => Err("dingtalk notification failed: curl execution error".into()),
    }
}

fn try_send_dingtalk_test(cfg: &AuditConfig, text: &str) -> Result<(), String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (title, md) = build_dingtalk_test_card(cfg, now, text);
    try_send_dingtalk_card(cfg, &title, &md)
}

fn should_send_dingtalk(
    cfg: &AuditConfig,
    mode: &str,
    online_count: usize,
    total_count: usize,
    grade_counts: &BTreeMap<String, usize>,
) -> bool {
    match DingTalkConfig::normalize_trigger_mode(&cfg.dingtalk.trigger_mode) {
        "scheduled_only" => !mode.trim().eq_ignore_ascii_case("manual"),
        "on_warning" => {
            let has_failed = online_count < total_count;
            let has_high_risk = grade_counts.get("C").copied().unwrap_or(0) > 0
                || grade_counts.get("D").copied().unwrap_or(0) > 0;
            has_failed || has_high_risk
        }
        _ => true,
    }
}

fn send_dingtalk_card(cfg: &AuditConfig, title: &str, markdown_text: &str) {
    let dt = &cfg.dingtalk;
    if !dt.enabled || dt.webhook_url.trim().is_empty() {
        return;
    }
    match try_send_dingtalk_card(cfg, title, markdown_text) {
        Ok(()) => log_line("dingtalk summary sent"),
        Err(reason) => log_line(reason),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotifyChannel {
    All,
    DingTalk,
    Telegram,
}

impl NotifyChannel {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "all" => Ok(Self::All),
            "dingtalk" | "dt" => Ok(Self::DingTalk),
            "telegram" | "tg" => Ok(Self::Telegram),
            other => Err(format!(
                "invalid --channel '{other}' (expected all, dingtalk, or telegram)"
            )),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::DingTalk => "dingtalk",
            Self::Telegram => "telegram",
        }
    }
}

fn build_test_notify_text(channel: NotifyChannel) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!(
        "[Chord Clean IP] 测试通知 ({}) — {}",
        channel.as_str(),
        format_unix_utc(now)
    )
}

pub fn test_notify_with_senders<FD, FT>(
    cfg: &AuditConfig,
    channel: NotifyChannel,
    send_dt: FD,
    send_tg: FT,
) -> (bool, JsonValue)
where
    FD: FnOnce(&AuditConfig, &str) -> Result<(), String>,
    FT: FnOnce(&AuditConfig, &str) -> Result<(), String>,
{
    let text = build_test_notify_text(channel);
    let mut results = serde_json::Map::new();
    let mut errors = Vec::new();
    let mut attempted = 0usize;

    let run_dt = match channel {
        NotifyChannel::DingTalk => true,
        NotifyChannel::Telegram => false,
        NotifyChannel::All => cfg.dingtalk.enabled,
    };
    let run_tg = match channel {
        NotifyChannel::Telegram => true,
        NotifyChannel::DingTalk => false,
        NotifyChannel::All => cfg.telegram.enabled,
    };

    if run_dt {
        attempted += 1;
        match send_dt(cfg, &text) {
            Ok(()) => {
                results.insert("dingtalk".into(), json!({ "ok": true, "message": "sent" }));
            }
            Err(err) => {
                errors.push(format!("dingtalk: {err}"));
                results.insert("dingtalk".into(), json!({ "ok": false, "error": err }));
            }
        }
    }

    if run_tg {
        attempted += 1;
        match send_tg(cfg, &text) {
            Ok(()) => {
                results.insert("telegram".into(), json!({ "ok": true, "message": "sent" }));
            }
            Err(err) => {
                errors.push(format!("telegram: {err}"));
                results.insert("telegram".into(), json!({ "ok": false, "error": err }));
            }
        }
    }

    if attempted == 0 {
        let msg = "no notification channel is enabled".to_string();
        return (
            false,
            json!({
                "ok": false,
                "channel": channel.as_str(),
                "results": results,
                "error": msg
            }),
        );
    }

    let ok = errors.is_empty();
    let mut out = json!({
        "ok": ok,
        "channel": channel.as_str(),
        "results": results
    });
    if !ok {
        if let Some(obj) = out.as_object_mut() {
            obj.insert("error".into(), json!(errors.join("; ")));
        }
    }
    (ok, out)
}

pub fn run_test_notify(config_path: &str, channel: NotifyChannel) -> Result<(bool, JsonValue), String> {
    let root = crate::config::load_json(config_path)?;
    let cfg = AuditConfig::from_root(&root)?;
    Ok(test_notify_with_senders(
        &cfg,
        channel,
        try_send_dingtalk_test,
        try_send_telegram,
    ))
}

pub fn run_audit(config_path: &str) -> Result<(), String> {
    let root = crate::config::load_json(config_path)?;
    let cfg = AuditConfig::from_root(&root)?;
    let results_path = Path::new(&cfg.results_file);
    if let Some(parent) = results_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("unable to create {}: {e}", parent.display()))?;
        }
    }
    let started = Instant::now();
    log_line("chord-cleanip audit started");

    let runtime = read_runtime_yaml(&cfg.runtime_config);
    let discovery = discover_nodes(&cfg, runtime.as_ref());
    let mut nodes: Vec<NodeDef> = discovery
        .nodes
        .iter()
        .filter(|node| {
            !cfg.skip_providers
                .iter()
                .any(|skip| skip.eq_ignore_ascii_case(node.provider.trim()))
        })
        .cloned()
        .collect();
    nodes.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    log_line(format!(
        "discovered {} proxy nodes ({} unique definitions)",
        nodes.len(),
        discovery.definitions.len()
    ));

    if nodes.is_empty() {
        let timestamp = unix_now();
        let summary = json!({
            "total": 0,
            "online": 0,
            "offline": 0,
            "pure": 0,
            "grade_counts": {"S": 0, "A": 0, "B": 0, "C": 0, "D": 0},
            "provider_counts": {},
            "min_grade": cfg.min_grade,
            "pure_group_updated": false,
            "pure_group_message": "no proxy nodes discovered",
            "duration_ms": started.elapsed().as_millis() as u64
        });
        let results = json!({
            "ok": true,
            "timestamp": timestamp,
            "timestamp_utc": format_unix_utc(timestamp),
            "mode": "none",
            "summary": summary,
            "provider_counts": {},
            "nodes": []
        });
        crate::store::atomic_write_json(results_path, &results)?;
        let report = build_report(&cfg, timestamp, "none", &summary, &[]);
        atomic_write(Path::new(&cfg.report_file), report.as_bytes())?;
        if !cfg.update_pure_group {
            remove_pure_overlay(&cfg);
        }
        log_line("no proxy nodes discovered; wrote empty results");
        return Ok(());
    }

    let (mode, mut results) = if let Some(runtime_val) = runtime.as_ref() {
        match start_isolated(&cfg, &nodes, &discovery.definitions, runtime_val) {
            Ok((mut guard, ports)) => {
                log_line(format!(
                    "isolated concord ready on 127.0.0.1:{} with {} worker ports",
                    cfg.isolated_ctrl_port,
                    ports.len()
                ));
                let results = probe_workers(&cfg, &nodes, Some(&ports));
                guard.stop();
                ("isolated", results)
            }
            Err(e) => {
                log_line(format!(
                    "isolated probe unavailable ({}); falling back to controller delay probes",
                    truncate_chars(&e, 200)
                ));
                ("controller", probe_workers(&cfg, &nodes, None))
            }
        }
    } else {
        log_line(format!(
            "runtime config {} not readable; using controller delay probes",
            cfg.runtime_config
        ));
        ("controller", probe_workers(&cfg, &nodes, None))
    };

    let timestamp = unix_now();
    let mut history = load_history(&cfg.history_file);
    for node in &mut results {
        let ip = node.exit_ipv4.as_deref().or(node.exit_ipv6.as_deref());
        let (previous_ip, changed, stable, changes) =
            apply_history(&mut history, &node.name, ip, node.online, timestamp);
        node.previous_ip = previous_ip;
        node.ip_changed = changed;
        node.ip_stable = stable;
        node.ip_changes = changes;
    }
    if let Err(e) = save_history(&cfg.history_file, &history) {
        log_line(format!("unable to save IP history: {e}"));
    }

    let mut grade_counts: BTreeMap<String, usize> = BTreeMap::new();
    for g in ["S", "A", "B", "C", "D"] {
        grade_counts.insert(g.to_string(), 0);
    }
    let mut provider_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut online_count = 0usize;
    let mut pure_count = 0usize;
    for node in &results {
        *provider_counts.entry(node.provider.clone()).or_insert(0) += 1;
        if node.online {
            online_count += 1;
            *grade_counts
                .entry(node.purity.grade.clone())
                .or_insert(0) += 1;
            if grade_meets(&node.purity.grade, &cfg.min_grade) {
                pure_count += 1;
            }
        }
    }

    let (pure_updated, pure_message, pure_overlay_changed) =
        sync_pure_provider_and_overlay(&cfg, &results, &discovery);
    if (pure_updated || pure_overlay_changed) && cfg.reload_after_pure {
        reload_chord_after_pure();
    }

    let duration_ms = started.elapsed().as_millis() as u64;
    let grade_json = json!({
        "S": grade_counts.get("S").copied().unwrap_or(0),
        "A": grade_counts.get("A").copied().unwrap_or(0),
        "B": grade_counts.get("B").copied().unwrap_or(0),
        "C": grade_counts.get("C").copied().unwrap_or(0),
        "D": grade_counts.get("D").copied().unwrap_or(0)
    });
    let provider_json = serde_json::to_value(&provider_counts).unwrap_or_else(|_| json!({}));
    let summary = json!({
        "total": results.len(),
        "online": online_count,
        "offline": results.len().saturating_sub(online_count),
        "pure": pure_count,
        "grade_counts": grade_json,
        "provider_counts": provider_json,
        "min_grade": cfg.min_grade,
        "mode": mode,
        "streaming_enabled": cfg.probe_streaming,
        "pure_group_updated": pure_updated,
        "pure_group_file": cfg.pure_provider_file,
        "pure_group_message": pure_message,
        "history_file": cfg.history_file,
        "duration_ms": duration_ms
    });
    let nodes_json = serde_json::to_value(&results).unwrap_or_else(|_| json!([]));
    let results_json = json!({
        "ok": true,
        "timestamp": timestamp,
        "timestamp_utc": format_unix_utc(timestamp),
        "mode": mode,
        "summary": summary,
        "provider_counts": provider_json,
        "nodes": nodes_json
    });
    crate::store::atomic_write_json(results_path, &results_json)?;
    let report = build_report(&cfg, timestamp, mode, &summary, &results);
    atomic_write(Path::new(&cfg.report_file), report.as_bytes())?;
    log_line(format!(
        "audit complete: {}/{} online, {} pure, mode={}, {} ms",
        online_count,
        results.len(),
        pure_count,
        mode,
        duration_ms
    ));

    let mut tg_text = String::new();
    tg_text.push_str("Chord Clean IP Audit\n");
    tg_text.push_str(&format!(
        "Nodes: {}/{} online, {} pure (grade >= {})\n",
        online_count,
        results.len(),
        pure_count,
        cfg.min_grade
    ));
    tg_text.push_str(&format!(
        "Grades: S:{} A:{} B:{} C:{} D:{}\n",
        grade_counts.get("S").copied().unwrap_or(0),
        grade_counts.get("A").copied().unwrap_or(0),
        grade_counts.get("B").copied().unwrap_or(0),
        grade_counts.get("C").copied().unwrap_or(0),
        grade_counts.get("D").copied().unwrap_or(0)
    ));
    tg_text.push_str(&format!("Mode: {mode}\nPure group: {pure_message}\n"));
    send_telegram(&cfg, &tg_text);
    let (dt_title, dt_md) = build_dingtalk_audit_card(
        &cfg,
        timestamp,
        mode,
        duration_ms,
        online_count,
        results.len(),
        pure_count,
        &grade_counts,
        &pure_message,
        &results,
    );
    if should_send_dingtalk(&cfg, mode, online_count, results.len(), &grade_counts) {
        send_dingtalk_card(&cfg, &dt_title, &dt_md);
    } else {
        log_line(format!(
            "dingtalk notification skipped by trigger_mode={} (mode={})",
            cfg.dingtalk.trigger_mode, mode
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn purity_grades_cover_all_classes() {
        let clean = IpFlags::default();
        assert_eq!(
            calculate_purity("residential", &clean, true),
            ("S".to_string(), 92)
        );
        assert_eq!(
            calculate_purity("mobile", &clean, true),
            ("A".to_string(), 80)
        );
        let flagged = IpFlags {
            proxy: true,
            ..IpFlags::default()
        };
        assert_eq!(
            calculate_purity("residential", &flagged, true),
            ("B".to_string(), 67)
        );
        assert_eq!(
            calculate_purity("datacenter", &clean, true),
            ("D".to_string(), 25)
        );
        let hosting = IpFlags {
            hosting: true,
            ..IpFlags::default()
        };
        assert_eq!(
            calculate_purity("residential", &hosting, true).0,
            "D"
        );
        assert_eq!(
            calculate_purity("residential", &clean, false),
            ("D".to_string(), 0)
        );
        assert!(grade_meets("A", "B"));
        assert!(!grade_meets("C", "B"));
        assert!(grade_meets("S", "S"));
        assert!(!grade_meets("A", "S"));
    }

    #[test]
    fn classifies_ip_types_and_parses_geo() {
        let clean = IpFlags::default();
        assert_eq!(
            classify_ip_type(&clean, "Comcast Cable", "Comcast", "AS7922"),
            "residential"
        );
        let mobile = IpFlags {
            mobile: true,
            ..IpFlags::default()
        };
        assert_eq!(classify_ip_type(&mobile, "", "", ""), "mobile");
        assert_eq!(
            classify_ip_type(&clean, "DigitalOcean, LLC", "DigitalOcean", "AS14061"),
            "datacenter"
        );

        let ipapi = json!({
            "status": "success",
            "country": "United States",
            "countryCode": "US",
            "city": "Los Angeles",
            "isp": "Comcast Cable",
            "org": "Comcast",
            "as": "AS7922 Comcast Cable Communications, LLC",
            "mobile": false,
            "proxy": false,
            "hosting": false,
            "query": "1.2.3.4"
        });
        let parsed = parse_geo(&ipapi).unwrap();
        assert_eq!(parsed.info.country_code, "US");
        assert_eq!(parsed.info.asn, "AS7922");
        assert!(!parsed.flags.hosting);
        assert_eq!(
            classify_ip_type(&parsed.flags, &parsed.info.isp, &parsed.info.org, &parsed.info.asn),
            "residential"
        );

        let ipwho = json!({
            "success": true,
            "country": "Japan",
            "country_code": "JP",
            "city": "Tokyo",
            "connection": {"asn": 2516, "org": "KDDI", "isp": "KDDI"},
            "security": {"hosting": true, "proxy": false}
        });
        let parsed2 = parse_geo(&ipwho).unwrap();
        assert!(parsed2.flags.hosting);
        assert_eq!(parsed2.info.country_code, "JP");
        let failed = json!({"status": "fail", "message": "reserved range"});
        assert!(parse_geo(&failed).is_none());
    }

    #[test]
    fn builds_isolated_config_without_touching_live_ports() {
        let runtime: YamlValue = serde_yaml::from_str(
            r#"
mixed-port: 7890
redir-port: 7891
allow-lan: true
dns:
  enable: true
  listen: 0.0.0.0:1054
proxies:
  - name: Node A
    type: ss
    server: 198.51.100.10
    port: 443
  - name: Node B
    type: vmess
    server: 198.51.100.11
    port: 443
"#,
        )
        .unwrap();
        let nodes = vec![
            NodeDef {
                name: "Node A".into(),
                kind: "ss".into(),
                provider: "default".into(),
            },
            NodeDef {
                name: "Node B".into(),
                kind: "vmess".into(),
                provider: "default".into(),
            },
        ];
        let (defs, _) = collect_from_yaml(Some(&runtime), "/tmp/chord/run/config.yaml");
        let (out, ports) = build_isolated_yaml(
            &runtime,
            &nodes,
            &defs,
            18100,
            19091,
            "/tmp/chord/run/config.yaml",
        )
        .unwrap();
        assert_eq!(ports.get("Node A"), Some(&18100));
        assert_eq!(ports.get("Node B"), Some(&18101));
        let parsed: YamlValue = serde_yaml::from_str(&out).unwrap();
        let map = parsed.as_mapping().unwrap();
        assert_eq!(
            map.get(YamlValue::String("mixed-port".into())),
            None
        );
        assert_eq!(map.get(YamlValue::String("dns".into())), None);
        assert_eq!(
            map.get(YamlValue::String("authentication".into())),
            None
        );
        assert_eq!(
            map.get(YamlValue::String("proxy-providers".into())),
            None
        );
        assert_eq!(
            map.get(YamlValue::String("external-controller".into()))
                .and_then(|v| v.as_str()),
            Some("127.0.0.1:19091")
        );
        let listeners = map
            .get(YamlValue::String("listeners".into()))
            .and_then(|v| v.as_sequence())
            .unwrap();
        assert_eq!(listeners.len(), 2);
        assert_eq!(
            listeners[0]
                .get("port")
                .and_then(|v| v.as_u64()),
            Some(18100)
        );
        assert_eq!(
            listeners[1]
                .get("proxy")
                .and_then(|v| v.as_str()),
            Some("Node B")
        );
    }

    #[test]
    fn collects_inline_payload_and_prefixed_providers_and_skips_missing_defs() {
        let runtime: YamlValue = serde_yaml::from_str(
            r#"
proxy-providers:
  inline_demo:
    type: inline
    payload:
      - name: JP-1
        type: socks5
        server: 198.51.100.1
        port: 1080
    override:
      additional-prefix: "[z] "
      udp: true
"#,
        )
        .unwrap();
        let (defs, collected) = collect_from_yaml(Some(&runtime), "/tmp/chord/run/config.yaml");
        assert_eq!(collected.len(), 1);
        assert_eq!(collected[0].name, "[z] JP-1");
        assert!(defs.contains_key("[z] JP-1"));
        assert_eq!(
            defs["[z] JP-1"]
                .as_mapping()
                .and_then(|m| m.get(YamlValue::String("udp".into())))
                .and_then(|v| v.as_bool()),
            Some(true)
        );

        let nodes = vec![
            NodeDef {
                name: "[z] JP-1".into(),
                kind: "socks5".into(),
                provider: "inline_demo".into(),
            },
            NodeDef {
                name: "Missing Node".into(),
                kind: "ss".into(),
                provider: "unknown".into(),
            },
        ];
        let (yaml, ports) =
            build_isolated_yaml(&runtime, &nodes, &defs, 18100, 19091, "/tmp/chord/run/config.yaml")
                .unwrap();
        assert_eq!(ports.len(), 1);
        assert_eq!(ports.get("[z] JP-1"), Some(&18100));
        assert!(!ports.contains_key("Missing Node"));
        let parsed: YamlValue = serde_yaml::from_str(&yaml).unwrap();
        let listeners = parsed
            .as_mapping()
            .and_then(|m| m.get(YamlValue::String("listeners".into())))
            .and_then(|v| v.as_sequence())
            .unwrap();
        assert_eq!(listeners.len(), 1);
        assert_eq!(
            listeners[0].get("proxy").and_then(|v| v.as_str()),
            Some("[z] JP-1")
        );
    }

    #[test]
    fn history_tracks_changes() {
        let mut history = History::new();
        let (_, changed, stable, changes) =
            apply_history(&mut history, "n1", Some("203.0.113.1"), true, 100);
        assert!(!changed);
        assert!(stable);
        assert_eq!(changes, 0);

        let (prev, changed, stable, changes) =
            apply_history(&mut history, "n1", Some("203.0.113.1"), true, 200);
        assert_eq!(prev.as_deref(), Some("203.0.113.1"));
        assert!(!changed);
        assert!(stable);
        assert_eq!(changes, 0);

        let (prev, changed, stable, changes) =
            apply_history(&mut history, "n1", Some("203.0.113.9"), true, 300);
        assert_eq!(prev.as_deref(), Some("203.0.113.1"));
        assert!(changed);
        assert!(!stable);
        assert_eq!(changes, 1);
    }

    #[test]
    fn pure_group_defaults_off() {
        let cfg = AuditConfig::from_root(&json!({})).unwrap();
        assert!(!cfg.update_pure_group);
        assert_eq!(
            cfg.pure_overlay_file,
            "/etc/chord/overrides.d/30-cleanip-pure.json"
        );
    }

    #[test]
    fn writes_and_removes_pure_overlay_atomically() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!("overlay-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let provider = dir.join("cleanip-pure.yaml");
        let overlay = dir.join("overrides.d").join("30-cleanip-pure.json");
        let cfg = AuditConfig::from_root(&json!({
            "audit": {
                "update_pure_group": false,
                "pure_provider_file": provider.to_string_lossy(),
                "pure_overlay_file": overlay.to_string_lossy()
            }
        }))
        .unwrap();
        assert!(!cfg.update_pure_group);

        assert!(write_pure_overlay(&cfg).unwrap());
        assert!(!write_pure_overlay(&cfg).unwrap());
        let parsed: JsonValue =
            serde_json::from_str(&fs::read_to_string(&overlay).unwrap()).unwrap();
        assert_eq!(
            parsed["proxy_providers"]["chord_pure"]["type"],
            json!("file")
        );
        assert_eq!(
            parsed["proxy_providers"]["chord_pure"]["path"],
            json!(provider.to_string_lossy())
        );
        assert_eq!(
            parsed["proxy_providers"]["chord_pure"]["health-check"]["enable"],
            json!(true)
        );
        assert_eq!(
            parsed["proxy_providers"]["chord_pure"]["health-check"]["url"],
            json!("https://www.gstatic.com/generate_204")
        );
        assert_eq!(
            parsed["proxy_providers"]["chord_pure"]["health-check"]["interval"],
            json!(300)
        );
        assert_eq!(
            parsed["proxy_groups_append"][0]["name"],
            json!("Chord-Pure")
        );
        assert_eq!(parsed["proxy_groups_append"][0]["type"], json!("select"));
        assert_eq!(
            parsed["proxy_groups_append"][0]["use"],
            json!(["chord_pure"])
        );

        assert!(remove_pure_overlay(&cfg));
        assert!(!overlay.exists());
        assert!(!remove_pure_overlay(&cfg));

        // Guard: when update_pure_group is true but provider file was not written / does not exist,
        // sync_pure_provider_and_overlay must NOT create a dangling overlay (and removes any stale one).
        let cfg_on = AuditConfig::from_root(&json!({
            "audit": {
                "update_pure_group": true,
                "pure_provider_file": provider.to_string_lossy(),
                "pure_overlay_file": overlay.to_string_lossy()
            }
        }))
        .unwrap();
        assert!(!provider.exists());
        assert!(write_pure_overlay(&cfg_on).unwrap());
        assert!(overlay.exists());
        let (u, _, ov_changed) =
            sync_pure_provider_and_overlay(&cfg_on, &[], &Discovery::default());
        assert!(!u);
        assert!(ov_changed);
        assert!(!provider.exists());
        assert!(!overlay.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reserved_names_include_pass_rule() {
        assert!(is_reserved_name("PASS-RULE"));
    }

    #[test]
    fn formats_utc_and_echo_ips() {
        assert_eq!(format_unix_utc(0), "1970-01-01T00:00:00Z");
        let (v4, v6) = parse_echo_ips("203.0.113.5\n");
        assert_eq!(v4.as_deref(), Some("203.0.113.5"));
        assert!(v6.is_none());
        let (v4, v6) = parse_echo_ips("\"2001:db8::5\"");
        assert!(v4.is_none());
        assert_eq!(v6.as_deref(), Some("2001:db8::5"));
        assert_eq!(
            build_report(
                &AuditConfig::from_root(&json!({})).unwrap(),
                0,
                "isolated",
                &json!({"total": 1, "online": 1, "pure": 1, "grade_counts": {"S": 1, "A": 0, "B": 0, "C": 0, "D": 0}}),
                &[]
            )
            .contains("Chord Clean IP Audit"),
            true
        );
    }

    #[test]
    fn dingtalk_hmac_sha256_and_base64_match_rfc_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        let hex: String = mac.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            hex,
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        // RFC 4231 Test Case 6: 131-byte key (hits key.len() > 64 hashing branch)
        let long_key = [0xaau8; 131];
        let mac_long = hmac_sha256(
            &long_key,
            b"Test Using Larger Than Block-Size Key - Hash Key First",
        );
        let hex_long: String = mac_long.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            hex_long,
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );
    }

    #[test]
    fn dingtalk_url_validation_and_signing() {
        let test_url = |scheme: &str, suffix: &str| {
            format!("{scheme}:{}/{suffix}", "//example.test/robot/send")
        };
        assert!(validate_dingtalk_webhook_url("").is_err());
        assert!(validate_dingtalk_webhook_url(&test_url("http", "?access_token=t")).is_err());
        assert!(
            validate_dingtalk_webhook_url(&test_url("https", "?access_token=t\r\nX: 1")).is_err()
        );
        let err = validate_dingtalk_webhook_url(&test_url("http", "?access_token=SECRET_TOKEN"))
            .unwrap_err();
        assert!(!err.contains("SECRET_TOKEN"));

        let base_ok = test_url("https", "?access_token=abc");
        let unsigned = build_dingtalk_url(&base_ok, "", 1700000000000).unwrap();
        assert_eq!(unsigned, base_ok);

        let signed = build_dingtalk_url(
            &test_url("https", "?access_token=abc#frag"),
            "SECtest",
            1700000000000,
        )
        .unwrap();
        let expected_prefix = format!("{base_ok}&timestamp=1700000000000&sign=");
        assert!(signed.starts_with(&expected_prefix));
        assert!(!signed.contains('#'));
        assert!(!signed.contains("SECtest"));
        let sign_val = signed.split("&sign=").nth(1).unwrap();
        assert!(!sign_val.is_empty());
        assert!(!sign_val.contains('+'));
        assert!(!sign_val.contains('/'));
        assert!(!sign_val.contains('='));
        assert!(build_dingtalk_url(&base_ok, "SEC\nbad", 1700000000000).is_err());
    }

    #[test]
    fn notify_channel_parses_aliases_and_rejects_invalid() {
        assert_eq!(NotifyChannel::parse("").unwrap(), NotifyChannel::All);
        assert_eq!(NotifyChannel::parse("all").unwrap(), NotifyChannel::All);
        assert_eq!(
            NotifyChannel::parse("dingtalk").unwrap(),
            NotifyChannel::DingTalk
        );
        assert_eq!(NotifyChannel::parse("dt").unwrap(), NotifyChannel::DingTalk);
        assert_eq!(
            NotifyChannel::parse("Telegram").unwrap(),
            NotifyChannel::Telegram
        );
        assert_eq!(NotifyChannel::parse("tg").unwrap(), NotifyChannel::Telegram);
        assert!(NotifyChannel::parse("email").is_err());
    }

    #[test]
    fn test_notify_selects_channels_without_requiring_enabled_for_single_target() {
        let root = json!({
            "audit": {
                "dt_enabled": false,
                "tg_enabled": false
            }
        });
        let cfg = AuditConfig::from_root(&root).unwrap();

        let (ok_all, report_all) = test_notify_with_senders(
            &cfg,
            NotifyChannel::All,
            |_, _| Ok(()),
            |_, _| Ok(()),
        );
        assert!(!ok_all);
        assert_eq!(report_all["ok"], json!(false));
        assert_eq!(
            report_all["error"],
            json!("no notification channel is enabled")
        );

        let (ok_dt, report_dt) = test_notify_with_senders(
            &cfg,
            NotifyChannel::DingTalk,
            |_, _| Ok(()),
            |_, _| Err("should not run".into()),
        );
        assert!(ok_dt);
        assert_eq!(report_dt["results"]["dingtalk"]["ok"], json!(true));
        assert!(report_dt["results"].get("telegram").is_none());

        let (ok_tg, report_tg) = test_notify_with_senders(
            &cfg,
            NotifyChannel::Telegram,
            |_, _| Err("should not run".into()),
            |_, _| Err("telegram bot_token is not configured".into()),
        );
        assert!(!ok_tg);
        assert_eq!(report_tg["results"]["telegram"]["ok"], json!(false));
        assert!(report_tg["results"].get("dingtalk").is_none());
    }

    fn sample_node(name: &str, grade: &str, score: i32, latency: u64, cc: &str, online: bool) -> NodeResult {
        NodeResult {
            name: name.to_string(),
            provider: "p1".to_string(),
            kind: "ss".to_string(),
            online,
            latency_ms: if online { Some(latency) } else { None },
            exit_ipv4: None,
            exit_ipv6: None,
            previous_ip: None,
            ip_changed: false,
            ip_stable: true,
            ip_changes: 0,
            geo: Some(GeoInfo {
                country: cc.to_string(),
                country_code: cc.to_string(),
                city: String::new(),
                isp: String::new(),
                org: String::new(),
                asn: String::new(),
            }),
            ip_type: "residential".to_string(),
            flags: IpFlags::default(),
            purity: Purity {
                grade: grade.to_string(),
                score,
            },
            ai: None,
            streaming: None,
            ai_ok: 0,
            ai_total: 0,
            streaming_ok: 0,
            streaming_total: 0,
            error: None,
        }
    }

    #[test]
    fn dingtalk_payload_uses_action_card_or_markdown_fallback() {
        let dash = "http://192.168.88.1/cgi-bin/luci/admin/services/chord/cleanip";
        let action = build_dingtalk_payload("Title", "Body", dash).unwrap();
        assert_eq!(action["msgtype"], json!("actionCard"));
        assert_eq!(action["actionCard"]["title"], json!("Title"));
        assert_eq!(action["actionCard"]["text"], json!("Body"));
        assert_eq!(
            action["actionCard"]["singleTitle"],
            json!("查看完整节点体检网页")
        );
        assert_eq!(action["actionCard"]["singleURL"], json!(dash));

        let md = build_dingtalk_payload("Title", "Body", "").unwrap();
        assert_eq!(md["msgtype"], json!("markdown"));
        assert_eq!(md["markdown"]["title"], json!("Title"));
        assert_eq!(md["markdown"]["text"], json!("Body"));
        assert!(md.get("actionCard").is_none());

        assert!(build_dingtalk_payload("Title", "Body", "javascript:alert(1)").is_err());
    }

    #[test]
    fn dingtalk_audit_card_includes_stats_grades_duration_mode_and_top5() {
        let cfg = AuditConfig::from_root(&json!({ "audit": { "min_grade": "B" } })).unwrap();
        let mut grades = BTreeMap::new();
        grades.insert("S".into(), 2);
        grades.insert("A".into(), 2);
        grades.insert("B".into(), 2);
        grades.insert("C".into(), 0);
        grades.insert("D".into(), 0);
        let nodes = vec![
            sample_node("n-low", "B", 65, 120, "SG", true),
            sample_node("n-top1", "S", 95, 40, "US", true),
            sample_node("n-top2", "S", 92, 50, "JP", true),
            sample_node("n-top3", "A", 85, 30, "US", true),
            sample_node("n-top4", "A", 80, 60, "HK", true),
            sample_node("n-top5", "B", 70, 80, "TW", true),
            sample_node("n-off", "S", 99, 10, "US", false),
        ];
        let (title, md) = build_dingtalk_audit_card(
            &cfg,
            1700000000,
            "isolated",
            12500,
            6,
            7,
            6,
            &grades,
            "updated 6 nodes",
            &nodes,
        );
        assert!(title.contains("6/7"));
        assert!(md.contains("S:2 / A:2 / B:2 / C:0 / D:0"));
        assert!(md.contains("12.5s"));
        assert!(md.contains("isolated"));
        assert!(md.contains("n-top1"));
        assert!(md.contains("n-top5"));
        assert!(!md.contains("n-low"));
        assert!(!md.contains("n-off"));
    }

    #[test]
    fn dingtalk_test_card_reflects_dashboard_url_mode() {
        let cfg_md = AuditConfig::from_root(&json!({ "audit": {} })).unwrap();
        let (t1, m1) = build_dingtalk_test_card(&cfg_md, 1700000000, "detail");
        assert!(t1.contains("测试通知"));
        assert!(m1.contains("`markdown`"));
        let p1 = build_dingtalk_payload(&t1, &m1, &cfg_md.dingtalk.dashboard_url).unwrap();
        assert_eq!(p1["msgtype"], json!("markdown"));

        let cfg_card = AuditConfig::from_root(&json!({
            "audit": {
                "dt_dashboard_url": "https://router.local/cgi-bin/luci/admin/services/chord/cleanip"
            }
        }))
        .unwrap();
        let (t2, m2) = build_dingtalk_test_card(&cfg_card, 1700000000, "detail");
        assert!(m2.contains("`actionCard`"));
        let p2 = build_dingtalk_payload(&t2, &m2, &cfg_card.dingtalk.dashboard_url).unwrap();
        assert_eq!(p2["msgtype"], json!("actionCard"));
        assert_eq!(p2["actionCard"]["singleTitle"], json!("查看完整节点体检网页"));
    }

    #[test]
    fn dingtalk_trigger_mode_filters_notifications() {
        let mut c = AuditConfig::from_root(&json!({ "audit": { "dt_trigger_mode": "always" } })).unwrap();
        let mut clean = BTreeMap::new();
        clean.insert("A".to_string(), 3usize);
        assert!(should_send_dingtalk(&c, "manual", 3, 3, &clean));

        c.dingtalk.trigger_mode = "scheduled_only".into();
        assert!(!should_send_dingtalk(&c, "manual", 3, 3, &clean));
        assert!(should_send_dingtalk(&c, "weekly", 3, 3, &clean));

        c.dingtalk.trigger_mode = "on_warning".into();
        assert!(!should_send_dingtalk(&c, "manual", 3, 3, &clean));
        assert!(should_send_dingtalk(&c, "manual", 2, 3, &clean));
        clean.insert("D".to_string(), 1usize);
        assert!(should_send_dingtalk(&c, "manual", 3, 3, &clean));
    }
}
