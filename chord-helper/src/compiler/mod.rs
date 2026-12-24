pub mod dns_auto;
pub mod graph;
pub mod isp_dns;

use crate::config::{AddonHost, ChordConfig, RuleSource};
use dns_auto::{
    compile_dns, preview_from_dns_section, resolve_default_proxy_group, DnsPreview,
    RoutingRulePreviewEntry, RoutingRulesSummary,
};
use graph::GraphInfo;
use serde_json::{json, Map as JsonMap, Value as JsonValue};
use serde_yaml::{Mapping, Value};
use std::fmt;
use std::path::Path;

#[derive(Debug, Clone)]
pub enum CompileError {
    Yaml(String),
    RootNotMapping,
    ProxyGroupCycle(Vec<Vec<String>>),
}

impl fmt::Display for CompileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CompileError::Yaml(e) => write!(f, "invalid profile YAML: {e}"),
            CompileError::RootNotMapping => {
                write!(f, "profile YAML root must be a mapping")
            }
            CompileError::ProxyGroupCycle(cycles) => {
                let rendered: Vec<String> = cycles
                    .iter()
                    .map(|c| c.join(" -> "))
                    .collect();
                write!(
                    f,
                    "proxy-groups cycle detected: {}",
                    rendered.join("; ")
                )
            }
        }
    }
}

impl std::error::Error for CompileError {}

#[derive(Debug, Clone)]
pub struct CompileOutcome {
    pub mode: String,
    #[allow(dead_code)]
    pub compiled: Value,
    pub yaml: String,
    pub graph: GraphInfo,
    pub preview: DnsPreview,
    pub rules_prepended: Vec<String>,
    pub override_counts: OverrideCounts,
}

#[derive(Debug, Clone, Default)]
pub struct OverrideCounts {
    pub direct: usize,
    pub proxy: usize,
    pub block: usize,
    pub allow: usize,
}

impl CompileOutcome {
    pub fn summary_json(&self) -> JsonValue {
        let mut policy_keys: Vec<String> = self
            .preview
            .nameserver_policy
            .keys()
            .cloned()
            .collect();
        policy_keys.sort();
        json!({
            "ok": true,
            "mode": self.mode,
            "groups": self.graph.groups,
            "match_target": self.graph.match_target.clone().unwrap_or_default(),
            "rule_providers": self.graph.rule_providers,
            "default_proxy_group": self.preview.default_proxy_group,
            "overrides": {
                "direct": self.override_counts.direct,
                "proxy": self.override_counts.proxy,
                "block": self.override_counts.block,
                "allow": self.override_counts.allow,
            },
            "rules_prepended": self.rules_prepended,
            "fake_ip_filter_count": self.preview.fake_ip_filter.len(),
            "nameserver_policy_keys": policy_keys,
            "isp_dns": self.preview.isp_dns,
            "warnings": self.preview.warnings,
        })
    }
}

pub fn yaml_map_get<'a>(map: &'a Mapping, key: &str) -> Option<&'a Value> {
    graph::map_get(map, key)
}

pub fn yaml_map_set(map: &mut Mapping, key: &str, value: Value) {
    if let Some((_, v)) = map
        .iter_mut()
        .find(|(k, _)| k.as_str() == Some(key))
    {
        *v = value;
    } else {
        map.insert(Value::String(key.to_string()), value);
    }
}

fn dedup_warnings(warnings: &mut Vec<String>) {
    let mut seen = std::collections::HashSet::new();
    warnings.retain(|w| seen.insert(w.clone()));
}

fn host_targets_from_value(value: Option<&Value>) -> Vec<String> {
    let mut out = Vec::new();
    match value {
        Some(Value::String(s)) => {
            let t = s.trim();
            if !t.is_empty() {
                out.push(t.to_string());
            }
        }
        Some(Value::Sequence(seq)) => {
            for item in seq {
                if let Some(s) = item.as_str() {
                    let t = s.trim();
                    if !t.is_empty() && !out.iter().any(|x| x == t) {
                        out.push(t.to_string());
                    }
                }
            }
        }
        _ => {}
    }
    out
}

fn merge_addon_hosts(root: &mut Mapping, hosts: &[AddonHost]) {
    if hosts.is_empty() {
        return;
    }
    let mut merged = yaml_map_get(root, "hosts")
        .and_then(Value::as_mapping)
        .cloned()
        .unwrap_or_default();
    for host in hosts {
        let key = Value::String(host.domain.clone());
        let mut targets = host_targets_from_value(merged.get(&key));
        for target in &host.targets {
            if !targets.iter().any(|t| t == target) {
                targets.push(target.clone());
            }
        }
        let value = if targets.len() == 1 {
            Value::String(targets[0].clone())
        } else {
            Value::Sequence(targets.into_iter().map(Value::String).collect())
        };
        yaml_map_set(&mut merged, &host.domain, value);
    }
    yaml_map_set(root, "hosts", Value::Mapping(merged));
}

fn apply_addon_hosts_to_passthrough_dns(
    root: &mut Mapping,
    preview: &mut DnsPreview,
    hosts: &[AddonHost],
) {
    if hosts.is_empty() {
        return;
    }
    let addon_rules: Vec<String> = hosts
        .iter()
        .map(|h| format!("DOMAIN,{},real-ip", h.domain))
        .collect();
    let mut filter = preview.fake_ip_filter.clone();
    let mut additions: Vec<String> = Vec::new();
    for rule in &addon_rules {
        if !filter.iter().any(|r| r == rule) && !additions.iter().any(|r| r == rule) {
            additions.push(rule.clone());
        }
    }
    if !additions.is_empty() {
        let pos = filter
            .iter()
            .rposition(|r| r == "MATCH,fake-ip")
            .unwrap_or(filter.len());
        filter.splice(pos..pos, additions);
    }
    let mut dns_map = yaml_map_get(root, "dns")
        .and_then(Value::as_mapping)
        .cloned()
        .unwrap_or_default();
    yaml_map_set(&mut dns_map, "use-hosts", Value::Bool(true));
    yaml_map_set(
        &mut dns_map,
        "fake-ip-filter",
        Value::Sequence(filter.iter().map(|s| Value::String(s.clone())).collect()),
    );
    preview.fake_ip_filter = filter;
    preview.dns_yaml =
        serde_yaml::to_string(&Value::Mapping(dns_map.clone())).unwrap_or_default();
    yaml_map_set(root, "dns", Value::Mapping(dns_map));

    let addon_set: std::collections::HashSet<&str> =
        addon_rules.iter().map(String::as_str).collect();
    let mut entries = Vec::new();
    for rule in &preview.fake_ip_filter {
        let source = if addon_set.contains(rule.as_str()) {
            RuleSource::Addon
        } else {
            RuleSource::ProfileBuiltin
        };
        entries.push(dns_auto::fake_filter_preview_entry(rule, source));
    }
    for (key, value) in &preview.nameserver_policy {
        entries.push(dns_auto::policy_json_preview_entry(
            key,
            value,
            RuleSource::ProfileBuiltin,
        ));
    }
    preview.rule_preview = entries;
}

fn append_hosts_rule_preview(
    root: &Mapping,
    hosts: &[AddonHost],
    preview: &mut DnsPreview,
) {
    let addon_domains: std::collections::HashSet<&str> =
        hosts.iter().map(|h| h.domain.as_str()).collect();
    let Some(Value::Mapping(hosts_map)) = yaml_map_get(root, "hosts") else {
        return;
    };
    for (key, value) in hosts_map {
        let Some(domain) = key.as_str() else {
            continue;
        };
        let source = if addon_domains.contains(domain) {
            RuleSource::Addon
        } else {
            RuleSource::ProfileBuiltin
        };
        preview
            .rule_preview
            .push(dns_auto::host_preview_entry(domain, value, source));
    }
}

fn json_to_yaml(v: &JsonValue) -> Value {
    match v {
        JsonValue::Null => Value::Null,
        JsonValue::Bool(b) => Value::Bool(*b),
        JsonValue::Number(n) => {
            if let Some(i) = n.as_i64() {
                Value::Number(i.into())
            } else if let Some(u) = n.as_u64() {
                Value::Number(u.into())
            } else if let Some(f) = n.as_f64() {
                Value::Number(serde_yaml::Number::from(f))
            } else {
                Value::Null
            }
        }
        JsonValue::String(s) => Value::String(s.clone()),
        JsonValue::Array(arr) => {
            Value::Sequence(arr.iter().map(json_to_yaml).collect())
        }
        JsonValue::Object(obj) => {
            let mut map = Mapping::new();
            for (k, val) in obj {
                map.insert(Value::String(k.clone()), json_to_yaml(val));
            }
            Value::Mapping(map)
        }
    }
}

/// Merge addon `proxy_providers` and `proxy_groups_append` into the compiled
/// root. The original profile is never touched; `proxy-groups` entries with a
/// matching `name` are replaced in place, others are appended.
fn merge_addon_proxy_objects(root: &mut Mapping, cfg: &ChordConfig) {
    if !cfg.addons.proxy_providers.is_empty() {
        let mut providers = yaml_map_get(root, "proxy-providers")
            .and_then(Value::as_mapping)
            .cloned()
            .unwrap_or_default();
        for (name, provider) in &cfg.addons.proxy_providers {
            yaml_map_set(&mut providers, name, json_to_yaml(provider));
        }
        yaml_map_set(root, "proxy-providers", Value::Mapping(providers));
    }

    if !cfg.addons.proxy_groups_append.is_empty() {
        let mut groups = yaml_map_get(root, "proxy-groups")
            .and_then(Value::as_sequence)
            .cloned()
            .unwrap_or_default();
        for item in &cfg.addons.proxy_groups_append {
            let value = json_to_yaml(item);
            let Some(name) = value
                .as_mapping()
                .and_then(|m| yaml_map_get(m, "name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
            else {
                continue;
            };
            let mut replaced = false;
            for existing in groups.iter_mut() {
                let matches = existing
                    .as_mapping()
                    .and_then(|m| yaml_map_get(m, "name"))
                    .and_then(Value::as_str)
                    .map(|s| s.trim() == name)
                    .unwrap_or(false);
                if matches {
                    *existing = value.clone();
                    replaced = true;
                    break;
                }
            }
            if !replaced {
                groups.push(value);
            }
        }
        yaml_map_set(root, "proxy-groups", Value::Sequence(groups));
    }
}

fn parse_inbound_port(raw: &str) -> Option<u16> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    trimmed.parse::<u16>().ok().filter(|p| *p > 0)
}

fn parse_listen_port(spec: &str) -> Option<u16> {
    let spec = spec.trim();
    if spec.is_empty() {
        return None;
    }
    let candidate = spec
        .rsplit_once(':')
        .map(|(_, port)| port)
        .unwrap_or(spec);
    parse_inbound_port(candidate)
}

fn active_tailscale_conflicts(cfg: &ChordConfig) -> Vec<(u16, &'static str)> {
    let mut out = Vec::new();
    let tcp_mode = cfg.proxy.tcp_mode.trim().to_ascii_lowercase();
    let udp_mode = cfg.proxy.udp_mode.trim().to_ascii_lowercase();
    if tcp_mode == "redirect" {
        let port = cfg.proxy.redir_port.trim().parse::<u64>().unwrap_or(7891);
        if (1..=65535).contains(&port) {
            out.push((port as u16, "redir-port"));
        }
    }
    if tcp_mode == "tproxy" || udp_mode == "tproxy" {
        let port = cfg.proxy.tproxy_port.trim().parse::<u64>().unwrap_or(7892);
        if (1..=65535).contains(&port) {
            out.push((port as u16, "tproxy-port"));
        }
    }
    if let Ok(port) = cfg.proxy.mixed_port.trim().parse::<u64>() {
        if (1..=65535).contains(&port) {
            out.push((port as u16, "mixed-port"));
        }
    }
    if cfg.dns.mode.trim().to_ascii_lowercase() != "passthrough" {
        let raw = cfg.dns.core_dns_port.trim();
        let port = if raw.is_empty() {
            Some(1054u16)
        } else {
            raw.parse::<u16>().ok().filter(|p| *p > 0)
        };
        if let Some(port) = port {
            out.push((port, "core-dns-port"));
        }
    }
    if let Some(port) = parse_listen_port(&cfg.global.api_listen) {
        out.push((port, "api-listen"));
    }
    out
}

fn is_valid_tailscale_control_url(s: &str) -> bool {
    if s.is_empty() || s.len() > 1024 || s.chars().any(char::is_whitespace) {
        return false;
    }
    let lower = s.to_ascii_lowercase();
    let rest = if let Some(r) = lower.strip_prefix("https://") {
        r
    } else if let Some(r) = lower.strip_prefix("http://") {
        r
    } else {
        return false;
    };
    !rest.is_empty() && !rest.starts_with('/')
}

fn sanitize_tailscale_state_dir(raw: &str) -> String {
    let s = raw.trim();
    let valid = !s.is_empty()
        && s.len() <= 64
        && s != "."
        && s != ".."
        && !s.contains('/')
        && !s.contains('\\')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if valid {
        s.to_string()
    } else {
        "tsnet".to_string()
    }
}

fn parse_tailscale_inbound_ports(
    proto: &str,
    raw: &[String],
    conflicts: &[(u16, &'static str)],
    reject_peerapi: bool,
    warnings: &mut Vec<String>,
) -> Vec<u16> {
    let mut ports = std::collections::BTreeSet::new();
    for entry in raw {
        let Some(port) = parse_inbound_port(entry) else {
            continue;
        };
        if reject_peerapi && port == 1 {
            warnings.push(format!(
                "tailscale: inbound {proto} port 1 rejected (reserved for Concord PeerAPI)"
            ));
            continue;
        }
        if let Some((_, name)) = conflicts.iter().find(|(p, _)| *p == port) {
            warnings.push(format!(
                "tailscale: inbound {proto} port {port} skipped: conflicts with active {name}"
            ));
            continue;
        }
        ports.insert(port);
    }
    ports.into_iter().collect()
}

fn merge_tailscale_mesh(root: &mut Mapping, cfg: &ChordConfig, warnings: &mut Vec<String>) {
    let ts = &cfg.tailscale;
    if !ts.enabled {
        return;
    }
    if cfg.global.is_mihomo() {
        warnings.push(
            "tailscale: mesh.tailscale is Concord-exclusive and unsupported on mihomo core; skipping".to_string(),
        );
        return;
    }
    let mut mesh = yaml_map_get(root, "mesh")
        .and_then(Value::as_mapping)
        .cloned()
        .unwrap_or_default();
    let mut tailscale = yaml_map_get(&mesh, "tailscale")
        .and_then(Value::as_mapping)
        .cloned()
        .unwrap_or_default();

    yaml_map_set(&mut tailscale, "enable", Value::Bool(true));

    let hostname = ts.hostname.trim();
    if !hostname.is_empty() {
        yaml_map_set(
            &mut tailscale,
            "hostname",
            Value::String(hostname.to_string()),
        );
    }
    let auth_key = ts.auth_key.trim();
    if !auth_key.is_empty() {
        yaml_map_set(
            &mut tailscale,
            "auth-key",
            Value::String(auth_key.to_string()),
        );
    }
    let control_url = ts.control_url.trim();
    if !control_url.is_empty() {
        if is_valid_tailscale_control_url(control_url) {
            yaml_map_set(
                &mut tailscale,
                "control-url",
                Value::String(control_url.to_string()),
            );
        } else {
            warnings.push(format!(
                "tailscale: invalid control-url '{control_url}' skipped"
            ));
        }
    }
    yaml_map_set(
        &mut tailscale,
        "state-dir",
        Value::String(sanitize_tailscale_state_dir(&ts.state_dir)),
    );
    if ts.ephemeral {
        yaml_map_set(&mut tailscale, "ephemeral", Value::Bool(true));
    }
    if ts.accept_routes {
        yaml_map_set(&mut tailscale, "accept-routes", Value::Bool(true));
    }
    let exit_node = ts.exit_node.trim();
    if !exit_node.is_empty() {
        yaml_map_set(
            &mut tailscale,
            "exit-node",
            Value::String(exit_node.to_string()),
        );
    }
    if ts.exit_node_allow_lan_access {
        yaml_map_set(
            &mut tailscale,
            "exit-node-allow-lan-access",
            Value::Bool(true),
        );
    }
    let dialer_proxy = ts.dialer_proxy.trim();
    if !dialer_proxy.is_empty() {
        if dialer_proxy.eq_ignore_ascii_case("TAILSCALE") {
            warnings.push(
                "tailscale: dialer-proxy 'TAILSCALE' rejected to avoid recursive dialer".to_string(),
            );
        } else {
            yaml_map_set(
                &mut tailscale,
                "dialer-proxy",
                Value::String(dialer_proxy.to_string()),
            );
        }
    }
    let interface_name = ts.interface_name.trim();
    if !interface_name.is_empty() {
        yaml_map_set(
            &mut tailscale,
            "interface-name",
            Value::String(interface_name.to_string()),
        );
    }
    if let Ok(mark) = ts.routing_mark.trim().parse::<u64>() {
        if mark > 0 {
            yaml_map_set(&mut tailscale, "routing-mark", Value::Number(mark.into()));
        }
    }

    let conflicts = active_tailscale_conflicts(cfg);
    let tcp = parse_tailscale_inbound_ports("tcp", &ts.inbound_tcp, &conflicts, true, warnings);
    let udp = parse_tailscale_inbound_ports("udp", &ts.inbound_udp, &conflicts, false, warnings);
    if !tcp.is_empty() || !udp.is_empty() {
        let mut inbound = Mapping::new();
        if !tcp.is_empty() {
            yaml_map_set(
                &mut inbound,
                "tcp",
                Value::Sequence(
                    tcp.into_iter()
                        .map(|p| Value::Number((p as u64).into()))
                        .collect(),
                ),
            );
        }
        if !udp.is_empty() {
            yaml_map_set(
                &mut inbound,
                "udp",
                Value::Sequence(
                    udp.into_iter()
                        .map(|p| Value::Number((p as u64).into()))
                        .collect(),
                ),
            );
        }
        yaml_map_set(&mut tailscale, "inbound", Value::Mapping(inbound));
    }

    yaml_map_set(&mut mesh, "tailscale", Value::Mapping(tailscale));
    yaml_map_set(root, "mesh", Value::Mapping(mesh));
}

/// Inject enabled adblock preset & custom `.mrs` rule-providers into `rule-providers:`.
fn merge_adblock_providers(root: &mut Mapping, cfg: &ChordConfig) {
    let preset_entries = cfg.adblock_preset_entries();
    let custom_entries = cfg.custom_mrs_entries();
    if preset_entries.is_empty() && custom_entries.is_empty() {
        return;
    }
    let mut providers = yaml_map_get(root, "rule-providers")
        .and_then(Value::as_mapping)
        .cloned()
        .unwrap_or_default();
    let interval_secs = (cfg.adblock.update_interval_hours.max(1) as u64) * 3600;
    for entry in preset_entries {
        let mut provider = Mapping::new();
        yaml_map_set(&mut provider, "type", Value::String("http".into()));
        yaml_map_set(&mut provider, "behavior", Value::String("domain".into()));
        yaml_map_set(&mut provider, "format", Value::String("mrs".into()));
        yaml_map_set(&mut provider, "path", Value::String(entry.path));
        yaml_map_set(&mut provider, "url", Value::String(entry.url));
        yaml_map_set(&mut provider, "interval", Value::Number(interval_secs.into()));
        yaml_map_set(
            &mut providers,
            &entry.provider_name,
            Value::Mapping(provider),
        );
    }
    for entry in custom_entries {
        let mut provider = Mapping::new();
        yaml_map_set(&mut provider, "type", Value::String("file".into()));
        yaml_map_set(&mut provider, "behavior", Value::String("domain".into()));
        yaml_map_set(&mut provider, "format", Value::String("mrs".into()));
        yaml_map_set(&mut provider, "path", Value::String(entry.path));
        yaml_map_set(
            &mut providers,
            &entry.provider_name,
            Value::Mapping(provider),
        );
    }
    yaml_map_set(root, "rule-providers", Value::Mapping(providers));
}

fn parse_rule_preview_parts(raw: &str) -> (String, String, String) {
    let parts: Vec<&str> = raw.split(',').map(str::trim).collect();
    if parts.is_empty() {
        return (String::new(), String::new(), String::new());
    }
    let rule_type = parts[0].to_string();
    if parts.len() == 1 {
        return (rule_type, String::new(), String::new());
    }
    if rule_type.eq_ignore_ascii_case("MATCH") {
        return (rule_type, String::new(), parts[1].to_string());
    }
    let last_idx = parts.len() - 1;
    let target_idx = if parts.len() >= 4
        && (parts[last_idx].eq_ignore_ascii_case("no-resolve")
            || parts[last_idx].eq_ignore_ascii_case("src"))
    {
        last_idx - 1
    } else {
        last_idx
    };
    let pattern = if target_idx > 1 {
        parts[1..target_idx].join(",")
    } else {
        String::new()
    };
    (rule_type, pattern, parts[target_idx].to_string())
}

fn build_routing_rules_preview(
    root: &Mapping,
    added: &[(String, RuleSource)],
) -> (Vec<RoutingRulePreviewEntry>, RoutingRulesSummary) {
    let mut entries = Vec::new();
    let mut summary = RoutingRulesSummary::default();
    let Some(Value::Sequence(rules)) = yaml_map_get(root, "rules") else {
        return (entries, summary);
    };
    for (i, value) in rules.iter().enumerate() {
        let Some(raw) = value.as_str() else {
            continue;
        };
        let source = if let Some((added_rule, added_source)) = added.get(i) {
            if added_rule == raw {
                *added_source
            } else {
                RuleSource::ProfileBuiltin
            }
        } else {
            RuleSource::ProfileBuiltin
        };
        let (rule_type, pattern, target) = parse_rule_preview_parts(raw);
        let source_str = source.as_str().to_string();
        match source {
            RuleSource::Addon => summary.addon += 1,
            RuleSource::UserOverride => summary.user_override += 1,
            _ => summary.profile_builtin += 1,
        }
        summary.total += 1;
        entries.push(RoutingRulePreviewEntry {
            order: entries.len() + 1,
            source: source_str,
            rule_type,
            pattern,
            target,
            raw: raw.to_string(),
        });
    }
    (entries, summary)
}

pub fn compile_yaml(
    profile_yaml: &str,
    cfg: &ChordConfig,
    resolv_path: Option<&Path>,
) -> Result<CompileOutcome, CompileError> {
    let profile: Value =
        serde_yaml::from_str(profile_yaml).map_err(|e| CompileError::Yaml(e.to_string()))?;
    if !profile.is_mapping() {
        return Err(CompileError::RootNotMapping);
    }

    // Clone the parsed AST; the original profile Value is never mutated.
    let mut compiled = profile.clone();
    {
        let root = compiled
            .as_mapping_mut()
            .ok_or(CompileError::RootNotMapping)?;
        merge_addon_proxy_objects(root, cfg);
        merge_adblock_providers(root, cfg);
    }
    let graph = graph::analyze(&compiled);
    if graph.has_cycles() {
        return Err(CompileError::ProxyGroupCycle(graph.cycles.clone()));
    }

    let mut warnings: Vec<String> = cfg.addons.warnings.clone();
    let default_group = resolve_default_proxy_group(cfg, &graph, &mut warnings);

    let root = compiled
        .as_mapping_mut()
        .ok_or(CompileError::RootNotMapping)?;

    // Always emit allow-lan: true for dual-stack transparent proxy binds and apply OpenWrt runtime overlay.
    yaml_map_set(root, "allow-lan", Value::Bool(true));
    // Persist Fake-IP cache and selected proxy state in tmpfs home without eMMC wear.
    let mut profile_map = yaml_map_get(root, "profile")
        .and_then(Value::as_mapping)
        .cloned()
        .unwrap_or_default();
    if yaml_map_get(&profile_map, "store-selected").is_none() {
        yaml_map_set(&mut profile_map, "store-selected", Value::Bool(true));
    }
    if yaml_map_get(&profile_map, "store-fake-ip").is_none() {
        yaml_map_set(&mut profile_map, "store-fake-ip", Value::Bool(true));
    }
    yaml_map_set(root, "profile", Value::Mapping(profile_map));
    if !cfg.global.log_level.trim().is_empty() {
        yaml_map_set(root, "log-level", Value::String(cfg.global.log_level.trim().to_string()));
    }
    yaml_map_set(root, "ipv6", Value::Bool(cfg.proxy.ipv6_proxy));
    if let Ok(mark) = cfg.global.routing_mark.trim().parse::<u64>() {
        if mark > 0 {
            yaml_map_set(root, "routing-mark", Value::Number(mark.into()));
        }
    }
    if !cfg.global.api_listen.trim().is_empty() {
        yaml_map_set(
            root,
            "external-controller",
            Value::String(cfg.global.api_listen.trim().to_string()),
        );
    }
    if !cfg.global.api_secret.trim().is_empty() {
        yaml_map_set(
            root,
            "secret",
            Value::String(cfg.global.api_secret.trim().to_string()),
        );
    }
    if cfg.global.external_ui_enabled {
        yaml_map_set(root, "external-ui", Value::String("ui".into()));
    }
    if let Ok(mp) = cfg.proxy.mixed_port.trim().parse::<u64>() {
        yaml_map_set(root, "mixed-port", Value::Number(mp.into()));
    }
    let tcp_mode = cfg.proxy.tcp_mode.trim().to_ascii_lowercase();
    let udp_mode = cfg.proxy.udp_mode.trim().to_ascii_lowercase();
    if tcp_mode == "redirect" {
        let rp = cfg.proxy.redir_port.trim().parse::<u64>().unwrap_or(7891);
        yaml_map_set(root, "redir-port", Value::Number(rp.into()));
    } else {
        yaml_map_set(root, "redir-port", Value::Number(0u64.into()));
    }
    if tcp_mode == "tproxy" || udp_mode == "tproxy" {
        let tp = cfg.proxy.tproxy_port.trim().parse::<u64>().unwrap_or(7892);
        yaml_map_set(root, "tproxy-port", Value::Number(tp.into()));
    } else {
        yaml_map_set(root, "tproxy-port", Value::Number(0u64.into()));
    }
    if cfg.proxy.sniffer {
        if yaml_map_get(root, "sniffer").is_none() {
            let mut http_cfg = Mapping::new();
            http_cfg.insert(Value::String("ports".into()), Value::Sequence(vec![Value::Number(80u64.into()), Value::String("8080-8880".into())]));
            http_cfg.insert(Value::String("override-destination".into()), Value::Bool(true));
            let mut tls_cfg = Mapping::new();
            tls_cfg.insert(Value::String("ports".into()), Value::Sequence(vec![Value::Number(443u64.into()), Value::Number(8443u64.into())]));
            let mut sniff = Mapping::new();
            sniff.insert(Value::String("HTTP".into()), Value::Mapping(http_cfg));
            sniff.insert(Value::String("TLS".into()), Value::Mapping(tls_cfg));
            let mut sniffer = Mapping::new();
            sniffer.insert(Value::String("enable".into()), Value::Bool(true));
            sniffer.insert(Value::String("force-dns-mapping".into()), Value::Bool(true));
            sniffer.insert(Value::String("parse-pure-ip".into()), Value::Bool(true));
            sniffer.insert(Value::String("sniff".into()), Value::Mapping(sniff));
            yaml_map_set(root, "sniffer", Value::Mapping(sniffer));
        }
    } else if let Some(Value::Mapping(mut s)) = yaml_map_get(root, "sniffer").cloned() {
        yaml_map_set(&mut s, "enable", Value::Bool(false));
        yaml_map_set(root, "sniffer", Value::Mapping(s));
    }

    // --- PassWall-style top overrides ---
    let sourced_overrides = cfg.merged_overrides(&cfg.overrides);
    let grouped = dns_auto::group_sourced_overrides(&sourced_overrides);
    let mut counts = OverrideCounts::default();
    let mut added: Vec<(String, RuleSource)> = Vec::new();
    let mut seen_rules = std::collections::HashSet::new();

    let mut push_rule = |rule: String, source: RuleSource| {
        if seen_rules.insert(rule.clone()) {
            added.push((rule, source));
        }
    };

    // Addon hosts bypass the proxy so static CDN IPs resolve and route directly.
    for host in &cfg.addons.hosts {
        push_rule(format!("DOMAIN,{},DIRECT", host.domain), RuleSource::Addon);
    }

    for o in &grouped.direct {
        counts.direct += 1;
        if let Some(m) = dns_auto::parse_domain_spec(&o.rule.domain) {
            push_rule(
                dns_auto::rule_for_matcher(&m, "DIRECT"),
                o.source,
            );
        }
    }
    for o in &grouped.proxy {
        counts.proxy += 1;
        if cfg.global.is_mihomo()
            && o.rule
                .target_group
                .as_deref()
                .is_some_and(|t| t.trim().eq_ignore_ascii_case("TAILSCALE"))
        {
            warnings.push(
                "tailscale: built-in TAILSCALE outbound is Concord-exclusive and unsupported on mihomo core".to_string(),
            );
        }
        if let Some(m) = dns_auto::parse_domain_spec(&o.rule.domain) {
            let target = dns_auto::resolve_override_group(
                &o.rule,
                &graph,
                default_group.as_deref(),
                &mut warnings,
            );
            push_rule(dns_auto::rule_for_matcher(&m, &target), o.source);
        }
    }
    for o in &grouped.block {
        counts.block += 1;
        if let Some(m) = dns_auto::parse_domain_spec(&o.rule.domain) {
            push_rule(dns_auto::rule_for_matcher(&m, "REJECT"), o.source);
        }
    }
    for o in &grouped.allow {
        counts.allow += 1;
        // Allow means "follow normal routing" (exempt from adblock at DNS layer);
        // no routing rule is prepended. Validate/domain parse only.
        let _ = dns_auto::parse_domain_spec(&o.rule.domain);
    }

    let added_rules: Vec<String> = added.iter().map(|(r, _)| r.clone()).collect();
    if !added_rules.is_empty() {
        let mut rules: Vec<Value> = added_rules
            .iter()
            .map(|r| Value::String(r.clone()))
            .collect();
        if let Some(Value::Sequence(existing)) = root.get(Value::String("rules".into())) {
            rules.extend(existing.iter().cloned());
        }
        yaml_map_set(root, "rules", Value::Sequence(rules));
    }

    // Merge addon hosts into the top-level `hosts:` mapping, preserving profile hosts.
    merge_addon_hosts(root, &cfg.addons.hosts);
    merge_tailscale_mesh(root, cfg, &mut warnings);

    // --- DNS ---
    let mode = cfg.dns.mode.trim().to_ascii_lowercase();
    let existing_dns = yaml_map_get(root, "dns").and_then(Value::as_mapping).cloned();

    let mut preview = if mode == "passthrough" {
        // Keep the profile's DNS section untouched.
        let direct_decision =
            isp_dns::resolve_direct_dns(cfg, resolv_path, &mut warnings);
        let mut pwarnings = warnings.clone();
        dedup_warnings(&mut pwarnings);
        preview_from_dns_section(
            yaml_map_get(root, "dns"),
            default_group.as_deref(),
            direct_decision.isp_dns,
            pwarnings,
        )
    } else {
        let outcome = compile_dns(
            &profile,
            existing_dns.as_ref(),
            cfg,
            &graph,
            &cfg.overrides,
            resolv_path,
        );
        warnings.extend(outcome.preview.warnings.clone());
        dedup_warnings(&mut warnings);
        yaml_map_set(root, "dns", outcome.dns.clone());
        let mut preview = outcome.preview;
        preview.warnings = warnings.clone();
        preview
    };

    if mode == "passthrough" {
        apply_addon_hosts_to_passthrough_dns(root, &mut preview, &cfg.addons.hosts);
    }
    append_hosts_rule_preview(root, &cfg.addons.hosts, &mut preview);
    let (routing_preview, routing_summary) =
        build_routing_rules_preview(root, &added);
    preview.routing_rules_preview = routing_preview;
    preview.routing_rules_summary = routing_summary;

    let mut warnings_final = warnings;
    for w in &preview.warnings {
        if !warnings_final.iter().any(|x| x == w) {
            warnings_final.push(w.clone());
        }
    }
    dedup_warnings(&mut warnings_final);

    let yaml = serde_yaml::to_string(&compiled)
        .map_err(|e| CompileError::Yaml(format!("serialize failed: {e}")))?;

    preview.warnings = warnings_final;

    Ok(CompileOutcome {
        mode: if mode == "passthrough" {
            "passthrough".into()
        } else {
            "managed".into()
        },
        compiled,
        yaml,
        graph,
        preview,
        rules_prepended: added_rules,
        override_counts: counts,
    })
}

pub fn preview_dns_yaml(
    profile_yaml: &str,
    cfg: &ChordConfig,
    resolv_path: Option<&Path>,
) -> Result<DnsPreview, CompileError> {
    let outcome = compile_yaml(profile_yaml, cfg, resolv_path)?;
    Ok(outcome.preview)
}

pub fn list_groups_yaml(profile_yaml: &str) -> Result<JsonValue, CompileError> {
    let profile: Value =
        serde_yaml::from_str(profile_yaml).map_err(|e| CompileError::Yaml(e.to_string()))?;
    if !profile.is_mapping() {
        return Err(CompileError::RootNotMapping);
    }
    let info = graph::analyze(&profile);
    let mut obj = JsonMap::new();
    obj.insert(
        "groups".into(),
        JsonValue::Array(info.groups.into_iter().map(JsonValue::String).collect()),
    );
    obj.insert(
        "match_target".into(),
        JsonValue::String(info.match_target.unwrap_or_default()),
    );
    obj.insert(
        "rule_providers".into(),
        JsonValue::Array(
            info.rule_providers
                .into_iter()
                .map(JsonValue::String)
                .collect(),
        ),
    );
    Ok(JsonValue::Object(obj))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{ChordConfig, OverrideAction, OverrideRule};

    const SAMPLE_PROFILE: &str = r#"
proxies:
  - name: hk
    type: ss
    server: 192.0.2.1
    port: 443
    cipher: aes-128-gcm
    password: test
proxy-groups:
  - name: Auto
    type: url-test
    proxies: [hk]
  - name: Proxy
    type: select
    proxies: [Auto, DIRECT]
rules:
  - DOMAIN-SUFFIX,keep.example,DIRECT
  - MATCH,Proxy
dns:
  enable: false
  listen: 127.0.0.1:1054
  custom-key: keep-me
"#;

    fn cfg() -> ChordConfig {
        let mut c = ChordConfig::default();
        c.dns.auto_isp_dns = false;
        c.dns.direct_dns = vec!["https://223.5.5.5/dns-query".into()];
        c.dns.proxy_dns = vec!["https://1.1.1.1/dns-query".into()];
        c.adblock.presets = vec!["anti_ad".into()];
        c
    }

    #[test]
    fn compile_does_not_mutate_original_profile_and_sets_allow_lan() {
        let original = serde_yaml::from_str::<Value>(SAMPLE_PROFILE).unwrap();
        let original_dns = yaml_map_get(original.as_mapping().unwrap(), "dns")
            .cloned()
            .unwrap();
        let mut c = cfg();
        c.overrides.push(OverrideRule {
            action: OverrideAction::Direct,
            domain: "top.example".into(),
            target_group: None,
        });
        let outcome = compile_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        // original unturned
        assert_eq!(
            yaml_map_get(original.as_mapping().unwrap(), "dns"),
            Some(&original_dns)
        );
        let root = outcome.compiled.as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(root, "allow-lan").and_then(Value::as_bool),
            Some(true)
        );
        // override rule is at top
        let rules = match yaml_map_get(root, "rules") {
            Some(Value::Sequence(s)) => s
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>(),
            _ => panic!("rules missing"),
        };
        assert_eq!(rules[0], "DOMAIN-SUFFIX,top.example,DIRECT");
        assert_eq!(rules[1], "DOMAIN-SUFFIX,keep.example,DIRECT");
        assert_eq!(rules.last().map(String::as_str), Some("MATCH,Proxy"));

        // Existing DNS keys merged, managed keys set
        let dns = yaml_map_get(root, "dns").unwrap().as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(dns, "custom-key").and_then(Value::as_str),
            Some("keep-me")
        );
        assert_eq!(
            yaml_map_get(dns, "listen").and_then(Value::as_str),
            Some("127.0.0.1:1054")
        );
        assert_eq!(
            yaml_map_get(dns, "enhanced-mode").and_then(Value::as_str),
            Some("fake-ip")
        );
        assert_eq!(
            yaml_map_get(dns, "fake-ip-filter-mode").and_then(Value::as_str),
            Some("rule")
        );
        assert!(outcome.yaml.contains("allow-lan: true"));
    }

    #[test]
    fn proxy_override_with_missing_group_falls_back_to_match_target() {
        let mut c = cfg();
        c.overrides.push(OverrideRule {
            action: OverrideAction::Proxy,
            domain: "toproxy.example".into(),
            target_group: Some("MissingGroup".into()),
        });
        let outcome = compile_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        assert_eq!(
            outcome.rules_prepended,
            vec!["DOMAIN-SUFFIX,toproxy.example,Proxy"]
        );
        assert!(outcome
            .preview
            .warnings
            .iter()
            .any(|w| w.contains("MissingGroup")));
        assert_eq!(outcome.preview.default_proxy_group, "Proxy");
    }

    #[test]
    fn allow_override_prepends_no_rule() {
        let mut c = cfg();
        c.overrides.push(OverrideRule {
            action: OverrideAction::Allow,
            domain: "allow.example".into(),
            target_group: None,
        });
        let outcome = compile_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        assert!(outcome.rules_prepended.is_empty());
        assert_eq!(outcome.override_counts.allow, 1);
    }

    #[test]
    fn rejects_proxy_group_cycles() {
        let cyclic = r#"
proxy-groups:
  - name: A
    type: select
    proxies: [B]
  - name: B
    type: select
    proxies: [A]
rules:
  - MATCH,A
"#;
        let err = compile_yaml(cyclic, &cfg(), None).unwrap_err();
        match err {
            CompileError::ProxyGroupCycle(cycles) => {
                assert!(!cycles.is_empty())
            }
            other => panic!("unexpected error {other:?}"),
        }
    }

    #[test]
    fn passthrough_mode_preserves_profile_dns() {
        let mut c = cfg();
        c.dns.mode = "passthrough".into();
        c.overrides.push(OverrideRule {
            action: OverrideAction::Block,
            domain: "blocked.example".into(),
            target_group: None,
        });
        let outcome = compile_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        assert_eq!(outcome.mode, "passthrough");
        let root = outcome.compiled.as_mapping().unwrap();
        let dns = yaml_map_get(root, "dns").unwrap().as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(dns, "enable").and_then(Value::as_bool),
            Some(false)
        );
        assert!(yaml_map_get(dns, "fake-ip-filter").is_none());
        assert_eq!(
            yaml_map_get(root, "allow-lan").and_then(Value::as_bool),
            Some(true)
        );
    }

    #[test]
    fn list_groups_reports_contract_shape() {
        let v = list_groups_yaml(SAMPLE_PROFILE).unwrap();
        assert_eq!(
            v["groups"],
            serde_json::json!(["Auto", "Proxy"])
        );
        assert_eq!(v["match_target"], "Proxy");
        assert_eq!(v["rule_providers"], serde_json::json!([]));
    }

    #[test]
    fn preview_reports_all_contract_fields() {
        let c = cfg();
        let p = preview_dns_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        let j = p.to_json();
        for key in [
            "dns_yaml",
            "fake_ip_filter",
            "nameserver_policy",
            "default_proxy_group",
            "isp_dns",
            "warnings",
        ] {
            assert!(j.get(key).is_some(), "missing key {key}");
        }
        assert_eq!(j["default_proxy_group"], "Proxy");
        assert!(j["fake_ip_filter"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "MATCH,fake-ip"));
    }

    #[test]
    fn addon_overrides_and_hosts_are_compiled_with_sources() {
        let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!("addons-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("10-addon.json"),
            r#"{
              "overrides": [
                {"action": "proxy", "domain": "addon-proxy.test", "target_group": "Auto"},
                {"action": "block", "domain": "addon-block.test"}
              ],
              "hosts": {
                "cdn-addon.test": "192.0.2.10",
                "cdn-multi.test": ["192.0.2.11", "192.0.2.12"]
              }
            }"#,
        )
        .unwrap();
        std::fs::write(dir.join("05-broken.json"), "{ not valid json").unwrap();
        std::fs::write(dir.join("ignored.txt"), r#"{"overrides": []}"#).unwrap();

        let profile = r#"
proxies:
  - name: hk
    type: ss
    server: 192.0.2.1
    port: 443
    cipher: aes-128-gcm
    password: test
proxy-groups:
  - name: Auto
    type: url-test
    proxies: [hk]
  - name: Proxy
    type: select
    proxies: [Auto, DIRECT]
hosts:
  keep-host.test: 192.0.2.20
rules:
  - DOMAIN-SUFFIX,profile-direct.test,DIRECT
  - MATCH,Proxy
dns:
  enable: false
"#;
        let mut c = cfg();
        c.overrides.push(OverrideRule {
            action: OverrideAction::Direct,
            domain: "user-direct.test".into(),
            target_group: None,
        });
        c.load_addons(&dir);

        assert_eq!(c.addons.warnings.len(), 1);
        assert!(c.addons.warnings[0].contains("05-broken.json"));
        assert_eq!(c.addons.overrides.len(), 2);
        assert_eq!(c.addons.hosts.len(), 2);

        let outcome = compile_yaml(profile, &c, None).unwrap();
        assert!(outcome
            .preview
            .warnings
            .iter()
            .any(|w| w.contains("05-broken.json")));

        let root = outcome.compiled.as_mapping().unwrap();
        let hosts = yaml_map_get(root, "hosts")
            .and_then(Value::as_mapping)
            .unwrap();
        assert_eq!(
            yaml_map_get(hosts, "keep-host.test").and_then(Value::as_str),
            Some("192.0.2.20")
        );
        assert_eq!(
            yaml_map_get(hosts, "cdn-addon.test").and_then(Value::as_str),
            Some("192.0.2.10")
        );
        let multi = match yaml_map_get(hosts, "cdn-multi.test") {
            Some(Value::Sequence(seq)) => seq
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>(),
            other => panic!("unexpected multi host value: {other:?}"),
        };
        assert_eq!(multi, vec!["192.0.2.11", "192.0.2.12"]);

        let dns = yaml_map_get(root, "dns").unwrap().as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(dns, "use-hosts").and_then(Value::as_bool),
            Some(true)
        );

        let filter = &outcome.preview.fake_ip_filter;
        let pos = |needle: &str| {
            filter
                .iter()
                .position(|r| r == needle)
                .unwrap_or_else(|| panic!("missing filter rule {needle}"))
        };
        let host_rule = pos("DOMAIN,cdn-addon.test,real-ip");
        let multi_rule = pos("DOMAIN,cdn-multi.test,real-ip");
        let fallback = pos("MATCH,fake-ip");
        assert!(host_rule < fallback);
        assert!(multi_rule < fallback);

        let rules = match yaml_map_get(root, "rules") {
            Some(Value::Sequence(seq)) => seq
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>(),
            _ => panic!("rules missing"),
        };
        assert!(rules.contains(&"DOMAIN,cdn-addon.test,DIRECT".to_string()));
        assert!(rules.contains(&"DOMAIN,cdn-multi.test,DIRECT".to_string()));
        assert!(rules.contains(&"DOMAIN-SUFFIX,addon-proxy.test,Auto".to_string()));
        assert!(rules.contains(&"DOMAIN-SUFFIX,addon-block.test,REJECT".to_string()));
        assert!(rules.contains(&"DOMAIN-SUFFIX,user-direct.test,DIRECT".to_string()));
        let fallback_rule = rules.iter().position(|r| r == "MATCH,Proxy").unwrap();
        assert!(rules
            .iter()
            .position(|r| r == "DOMAIN,cdn-addon.test,DIRECT")
            .unwrap()
            < fallback_rule);

        assert_eq!(outcome.override_counts.direct, 1);
        assert_eq!(outcome.override_counts.proxy, 1);
        assert_eq!(outcome.override_counts.block, 1);

        let json = outcome.preview.to_json();
        let rp = json["rule_preview"].as_array().unwrap();
        assert!(!rp.is_empty());
        for (i, entry) in rp.iter().enumerate() {
            assert_eq!(entry["order"], (i + 1) as u64);
            for key in ["stage", "source", "action", "pattern", "target"] {
                assert!(entry.get(key).is_some(), "missing {key}");
            }
        }
        let has = |stage: &str, source: &str, pattern: &str| {
            rp.iter().any(|e| {
                e["stage"] == stage && e["source"] == source && e["pattern"] == pattern
            })
        };
        assert!(has(
            "fake_ip_filter",
            "addon",
            "DOMAIN-SUFFIX,addon-block.test"
        ));
        assert!(has(
            "fake_ip_filter",
            "user_override",
            "DOMAIN-SUFFIX,user-direct.test"
        ));
        assert!(has("nameserver_policy", "addon", "+.addon-proxy.test"));
        assert!(has("nameserver_policy", "user_override", "+.user-direct.test"));
        assert!(has(
            "fake_ip_filter",
            "adblock",
            "RULE-SET,chord_adblock_anti_ad"
        ));
        assert!(has(
            "fake_ip_filter",
            "profile_builtin",
            "DOMAIN-SUFFIX,profile-direct.test"
        ));
        assert!(has("fake_ip_filter", "system_default", "MATCH"));
        assert!(has("hosts", "addon", "cdn-addon.test"));
        assert!(has("hosts", "profile_builtin", "keep-host.test"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tcp_udp_modes_control_redir_and_tproxy_ports() {
        let mut c = cfg();
        c.proxy.tcp_mode = "redirect".into();
        c.proxy.udp_mode = "disabled".into();
        let out = compile_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        let root = out.compiled.as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(root, "redir-port").and_then(Value::as_u64),
            Some(7891)
        );
        assert_eq!(
            yaml_map_get(root, "tproxy-port").and_then(Value::as_u64),
            Some(0)
        );

        c.proxy.tcp_mode = "disabled".into();
        c.proxy.udp_mode = "tproxy".into();
        let out = compile_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        let root = out.compiled.as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(root, "redir-port").and_then(Value::as_u64),
            Some(0)
        );
        assert_eq!(
            yaml_map_get(root, "tproxy-port").and_then(Value::as_u64),
            Some(7892)
        );

        c.proxy.tcp_mode = "redirect".into();
        c.proxy.udp_mode = "tproxy".into();
        let out = compile_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        let root = out.compiled.as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(root, "redir-port").and_then(Value::as_u64),
            Some(7891)
        );
        assert_eq!(
            yaml_map_get(root, "tproxy-port").and_then(Value::as_u64),
            Some(7892)
        );

        c.proxy.tcp_mode = "tproxy".into();
        c.proxy.udp_mode = "disabled".into();
        let out = compile_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        let root = out.compiled.as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(root, "redir-port").and_then(Value::as_u64),
            Some(0)
        );
        assert_eq!(
            yaml_map_get(root, "tproxy-port").and_then(Value::as_u64),
            Some(7892)
        );
    }

    #[test]
    fn custom_mrs_injects_provider_fake_ip_filter_and_policy() {
        let mut c = cfg();
        c.adblock.custom_mrs = vec![
            "My Rules|https://github.com/example/rules.mrs".into(),
            "/etc/chord/geodata/local.mrs".into(),
        ];
        let outcome = compile_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        let root = outcome.compiled.as_mapping().unwrap();
        let providers = yaml_map_get(root, "rule-providers")
            .and_then(Value::as_mapping)
            .unwrap();
        let preset = yaml_map_get(providers, "chord_adblock_anti_ad")
            .and_then(Value::as_mapping)
            .unwrap();
        assert_eq!(
            yaml_map_get(preset, "type").and_then(Value::as_str),
            Some("http")
        );
        assert_eq!(
            yaml_map_get(preset, "path").and_then(Value::as_str),
            Some("./geodata/anti_ad.mrs")
        );
        let custom = yaml_map_get(providers, "custom_my_rules")
            .and_then(Value::as_mapping)
            .unwrap();
        assert_eq!(
            yaml_map_get(custom, "type").and_then(Value::as_str),
            Some("file")
        );
        assert_eq!(
            yaml_map_get(custom, "behavior").and_then(Value::as_str),
            Some("domain")
        );
        assert_eq!(
            yaml_map_get(custom, "format").and_then(Value::as_str),
            Some("mrs")
        );
        assert_eq!(
            yaml_map_get(custom, "path").and_then(Value::as_str),
            Some("./geodata/custom_my_rules.mrs")
        );
        let local = yaml_map_get(providers, "custom_local")
            .and_then(Value::as_mapping)
            .unwrap();
        assert_eq!(
            yaml_map_get(local, "path").and_then(Value::as_str),
            Some("./geodata/local.mrs")
        );

        assert!(outcome
            .preview
            .fake_ip_filter
            .contains(&"RULE-SET,custom_my_rules,real-ip".to_string()));
        assert!(outcome
            .preview
            .fake_ip_filter
            .contains(&"RULE-SET,custom_local,real-ip".to_string()));
        assert_eq!(
            outcome
                .preview
                .nameserver_policy
                .get("rule-set:custom_my_rules")
                .and_then(|v| v.as_str()),
            Some("rcode://name_error")
        );
        assert_eq!(
            outcome
                .preview
                .nameserver_policy
                .get("rule-set:custom_local")
                .and_then(|v| v.as_str()),
            Some("rcode://name_error")
        );

        let json = outcome.preview.to_json();
        assert!(json["routing_rules_preview"].is_array());
        assert!(json["routing_rules_summary"].is_object());
    }

    #[test]
    fn routing_rules_preview_reports_final_order_and_sources() {
        let mut c = cfg();
        c.overrides.push(OverrideRule {
            action: OverrideAction::Direct,
            domain: "top.example".into(),
            target_group: None,
        });
        c.addons.overrides.push(OverrideRule {
            action: OverrideAction::Proxy,
            domain: "addon.example".into(),
            target_group: Some("Auto".into()),
        });
        let outcome = compile_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        let json = outcome.preview.to_json();
        let preview = json["routing_rules_preview"].as_array().unwrap();
        assert_eq!(preview.len(), 4);

        assert_eq!(preview[0]["order"], 1);
        assert_eq!(preview[0]["source"], "user_override");
        assert_eq!(preview[0]["rule_type"], "DOMAIN-SUFFIX");
        assert_eq!(preview[0]["pattern"], "top.example");
        assert_eq!(preview[0]["target"], "DIRECT");
        assert_eq!(preview[0]["raw"], "DOMAIN-SUFFIX,top.example,DIRECT");

        assert_eq!(preview[1]["order"], 2);
        assert_eq!(preview[1]["source"], "addon");
        assert_eq!(preview[1]["rule_type"], "DOMAIN-SUFFIX");
        assert_eq!(preview[1]["pattern"], "addon.example");
        assert_eq!(preview[1]["target"], "Auto");
        assert_eq!(preview[1]["raw"], "DOMAIN-SUFFIX,addon.example,Auto");

        assert_eq!(preview[2]["order"], 3);
        assert_eq!(preview[2]["source"], "profile_builtin");
        assert_eq!(preview[2]["pattern"], "keep.example");
        assert_eq!(preview[2]["target"], "DIRECT");

        assert_eq!(preview[3]["order"], 4);
        assert_eq!(preview[3]["source"], "profile_builtin");
        assert_eq!(preview[3]["rule_type"], "MATCH");
        assert_eq!(preview[3]["pattern"], "");
        assert_eq!(preview[3]["target"], "Proxy");
        assert_eq!(preview[3]["raw"], "MATCH,Proxy");

        let summary = &json["routing_rules_summary"];
        assert_eq!(summary["total"], 4);
        assert_eq!(summary["addon"], 1);
        assert_eq!(summary["user_override"], 1);
        assert_eq!(summary["profile_builtin"], 2);

        // preview-dns entry point preserves the same fields.
        let p = preview_dns_yaml(SAMPLE_PROFILE, &c, None).unwrap();
        let pj = p.to_json();
        assert_eq!(pj["routing_rules_preview"], json["routing_rules_preview"]);
        assert_eq!(pj["routing_rules_summary"], json["routing_rules_summary"]);
    }

    #[test]
    fn addon_proxy_providers_and_group_appends_merge_without_touching_profile() {
        let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!("proxy-addons-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let profile_path = dir.join("profile.yaml");
        std::fs::write(&profile_path, SAMPLE_PROFILE).unwrap();
        std::fs::write(
            dir.join("20-provider.json"),
            r#"{
              "proxy_providers": {
                "addon-sub": {
                  "type": "http",
                  "url": "https://example.test/sub.yaml",
                  "path": "./proxy_provider/addon-sub.yaml",
                  "interval": 300
                }
              },
              "proxy_groups_append": [
                {"name": "Auto", "type": "select", "proxies": ["hk", "addon-sub"]},
                {"name": "AddonGroup", "type": "select", "proxies": ["Auto", "DIRECT"]}
              ]
            }"#,
        )
        .unwrap();

        let mut c = cfg();
        c.load_addons(&dir);
        assert!(c.addons.warnings.is_empty(), "{:?}", c.addons.warnings);
        assert_eq!(c.addons.proxy_providers.len(), 1);
        assert_eq!(c.addons.proxy_groups_append.len(), 2);

        let profile_text = std::fs::read_to_string(&profile_path).unwrap();
        let outcome = compile_yaml(&profile_text, &c, None).unwrap();
        assert_eq!(std::fs::read_to_string(&profile_path).unwrap(), SAMPLE_PROFILE);

        let root = outcome.compiled.as_mapping().unwrap();
        let providers = yaml_map_get(root, "proxy-providers")
            .and_then(Value::as_mapping)
            .unwrap();
        let addon_sub = yaml_map_get(providers, "addon-sub")
            .and_then(Value::as_mapping)
            .unwrap();
        assert_eq!(
            yaml_map_get(addon_sub, "type").and_then(Value::as_str),
            Some("http")
        );
        assert_eq!(
            yaml_map_get(addon_sub, "path").and_then(Value::as_str),
            Some("./proxy_provider/addon-sub.yaml")
        );

        let groups = yaml_map_get(root, "proxy-groups")
            .and_then(Value::as_sequence)
            .unwrap();
        assert_eq!(groups.len(), 3);
        let auto = groups[0].as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(auto, "type").and_then(Value::as_str),
            Some("select")
        );
        let auto_proxies: Vec<&str> = yaml_map_get(auto, "proxies")
            .and_then(Value::as_sequence)
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert_eq!(auto_proxies, vec!["hk", "addon-sub"]);
        let added = groups[2].as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(added, "name").and_then(Value::as_str),
            Some("AddonGroup")
        );
        assert!(outcome.graph.groups.contains(&"AddonGroup".to_string()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn injects_profile_store_defaults_and_preserves_existing_values() {
        let outcome = compile_yaml(SAMPLE_PROFILE, &cfg(), None).unwrap();
        let root = outcome.compiled.as_mapping().unwrap();
        let profile = yaml_map_get(root, "profile")
            .and_then(Value::as_mapping)
            .unwrap();
        assert_eq!(
            yaml_map_get(profile, "store-selected").and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(
            yaml_map_get(profile, "store-fake-ip").and_then(Value::as_bool),
            Some(true)
        );

        let custom = r#"
proxies:
  - name: hk
    type: ss
    server: 192.0.2.1
    port: 443
    cipher: aes-128-gcm
    password: test
proxy-groups:
  - name: Proxy
    type: select
    proxies: [hk, DIRECT]
rules:
  - MATCH,Proxy
profile:
  store-selected: false
  store-fake-ip: false
  custom-key: keep-me
"#;
        let outcome = compile_yaml(custom, &cfg(), None).unwrap();
        let root = outcome.compiled.as_mapping().unwrap();
        let profile = yaml_map_get(root, "profile")
            .and_then(Value::as_mapping)
            .unwrap();
        assert_eq!(
            yaml_map_get(profile, "store-selected").and_then(Value::as_bool),
            Some(false)
        );
        assert_eq!(
            yaml_map_get(profile, "store-fake-ip").and_then(Value::as_bool),
            Some(false)
        );
        assert_eq!(
            yaml_map_get(profile, "custom-key").and_then(Value::as_str),
            Some("keep-me")
        );
    }

    #[test]
    fn invalid_yaml_returns_structured_error() {
        let e = compile_yaml("foo: [unclosed", &cfg(), None).unwrap_err();
        assert!(matches!(e, CompileError::Yaml(_)));
    }

    const MESH_PROFILE: &str = r#"
proxies:
  - name: hk
    type: ss
    server: 192.0.2.1
    port: 443
    cipher: aes-128-gcm
    password: test
proxy-groups:
  - name: Proxy
    type: select
    proxies: [hk, DIRECT]
rules:
  - MATCH,Proxy
mesh:
  keep: original
  other:
    nested: true
  tailscale:
    enable: false
    hostname: old-host
"#;

    fn mesh_tailscale(outcome: &CompileOutcome) -> Mapping {
        let root = outcome.compiled.as_mapping().unwrap();
        let mesh = yaml_map_get(root, "mesh")
            .and_then(Value::as_mapping)
            .unwrap();
        yaml_map_get(mesh, "tailscale")
            .and_then(Value::as_mapping)
            .unwrap()
            .clone()
    }

    #[test]
    fn tailscale_disabled_leaves_profile_mesh_untouched() {
        let mut c = cfg();
        c.tailscale.enabled = false;
        c.tailscale.hostname = "ignored".into();
        c.tailscale.auth_key = "ignored".into();
        c.tailscale.inbound_tcp = vec!["443".into()];
        let outcome = compile_yaml(MESH_PROFILE, &c, None).unwrap();
        let root = outcome.compiled.as_mapping().unwrap();
        let mesh = yaml_map_get(root, "mesh").unwrap().as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(mesh, "keep").and_then(Value::as_str),
            Some("original")
        );
        let other = yaml_map_get(mesh, "other")
            .and_then(Value::as_mapping)
            .unwrap();
        assert_eq!(
            yaml_map_get(other, "nested").and_then(Value::as_bool),
            Some(true)
        );
        let ts = mesh_tailscale(&outcome);
        assert_eq!(
            yaml_map_get(&ts, "enable").and_then(Value::as_bool),
            Some(false)
        );
        assert_eq!(
            yaml_map_get(&ts, "hostname").and_then(Value::as_str),
            Some("old-host")
        );
        assert!(yaml_map_get(&ts, "auth-key").is_none());
        assert!(yaml_map_get(&ts, "state-dir").is_none());
        assert!(yaml_map_get(&ts, "inbound").is_none());
    }

    #[test]
    fn tailscale_enabled_emits_all_supported_fields_and_preserves_mesh() {
        let mut c = cfg();
        c.proxy.tcp_mode = "redirect".into();
        c.proxy.udp_mode = "disabled".into();
        c.tailscale.enabled = true;
        c.tailscale.hostname = " router-1 ".into();
        c.tailscale.auth_key = "tskey-test".into();
        c.tailscale.control_url = "https://control.example:443".into();
        c.tailscale.state_dir = "tsnet-custom".into();
        c.tailscale.ephemeral = true;
        c.tailscale.accept_routes = true;
        c.tailscale.exit_node = "100.64.0.10".into();
        c.tailscale.exit_node_allow_lan_access = true;
        c.tailscale.dialer_proxy = "Proxy".into();
        c.tailscale.interface_name = "tailscale0".into();
        c.tailscale.routing_mark = "256".into();
        c.tailscale.inbound_tcp = vec!["443".into(), "8443".into()];
        c.tailscale.inbound_udp = vec!["53".into(), "5353".into()];
        let outcome = compile_yaml(MESH_PROFILE, &c, None).unwrap();
        let root = outcome.compiled.as_mapping().unwrap();
        let mesh = yaml_map_get(root, "mesh").unwrap().as_mapping().unwrap();
        assert_eq!(
            yaml_map_get(mesh, "keep").and_then(Value::as_str),
            Some("original")
        );
        let ts = mesh_tailscale(&outcome);
        assert_eq!(
            yaml_map_get(&ts, "enable").and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(
            yaml_map_get(&ts, "hostname").and_then(Value::as_str),
            Some("router-1")
        );
        assert_eq!(
            yaml_map_get(&ts, "auth-key").and_then(Value::as_str),
            Some("tskey-test")
        );
        assert_eq!(
            yaml_map_get(&ts, "control-url").and_then(Value::as_str),
            Some("https://control.example:443")
        );
        assert_eq!(
            yaml_map_get(&ts, "state-dir").and_then(Value::as_str),
            Some("tsnet-custom")
        );
        assert_eq!(
            yaml_map_get(&ts, "ephemeral").and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(
            yaml_map_get(&ts, "accept-routes").and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(
            yaml_map_get(&ts, "exit-node").and_then(Value::as_str),
            Some("100.64.0.10")
        );
        assert_eq!(
            yaml_map_get(&ts, "exit-node-allow-lan-access").and_then(Value::as_bool),
            Some(true)
        );
        assert_eq!(
            yaml_map_get(&ts, "dialer-proxy").and_then(Value::as_str),
            Some("Proxy")
        );
        assert_eq!(
            yaml_map_get(&ts, "interface-name").and_then(Value::as_str),
            Some("tailscale0")
        );
        assert_eq!(
            yaml_map_get(&ts, "routing-mark").and_then(Value::as_u64),
            Some(256)
        );
        let inbound = yaml_map_get(&ts, "inbound")
            .and_then(Value::as_mapping)
            .unwrap();
        let ports = |key: &str| -> Vec<u64> {
            yaml_map_get(inbound, key)
                .and_then(Value::as_sequence)
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap())
                .collect()
        };
        assert_eq!(ports("tcp"), vec![443, 8443]);
        assert_eq!(ports("udp"), vec![53, 5353]);
    }

    #[test]
    fn tailscale_rejects_tailscale_dialer_proxy_case_insensitively() {
        for value in ["TAILSCALE", "tailscale", "TailScale"] {
            let mut c = cfg();
            c.tailscale.enabled = true;
            c.tailscale.dialer_proxy = value.into();
            let outcome = compile_yaml(MESH_PROFILE, &c, None).unwrap();
            let ts = mesh_tailscale(&outcome);
            assert!(yaml_map_get(&ts, "dialer-proxy").is_none());
            assert!(
                outcome
                    .preview
                    .warnings
                    .iter()
                    .any(|w| w.contains("dialer-proxy") && w.contains("TAILSCALE")),
                "{:?}",
                outcome.preview.warnings
            );
        }
    }

    #[test]
    fn tailscale_warns_and_skips_mesh_on_mihomo_core() {
        let mut c = cfg();
        c.global.core = "mihomo".into();
        c.tailscale.enabled = true;
        c.tailscale.hostname = "should-not-apply".into();
        c.tailscale.auth_key = "tskey-ignored".into();
        c.overrides.push(OverrideRule {
            action: OverrideAction::Proxy,
            domain: "ts.example".into(),
            target_group: Some("TAILSCALE".into()),
        });
        let outcome = compile_yaml(MESH_PROFILE, &c, None).unwrap();
        let ts = mesh_tailscale(&outcome);
        assert_eq!(yaml_map_get(&ts, "enable").and_then(Value::as_bool), Some(false));
        assert_eq!(yaml_map_get(&ts, "hostname").and_then(Value::as_str), Some("old-host"));
        assert!(yaml_map_get(&ts, "auth-key").is_none());
        assert!(outcome.preview.warnings.iter().any(|w| w.contains("mesh.tailscale") && w.contains("mihomo")));
        assert!(outcome.preview.warnings.iter().any(|w| w.contains("TAILSCALE outbound") && w.contains("mihomo")));
    }

    #[test]
    fn tailscale_validates_control_url() {
        for (value, valid) in [
            ("https://control.example", true),
            ("http://control.example:8080/path", true),
            ("ftp://control.example", false),
            ("control.example", false),
            ("https://", false),
            ("https://bad host", false),
        ] {
            let mut c = cfg();
            c.tailscale.enabled = true;
            c.tailscale.control_url = value.into();
            let outcome = compile_yaml(MESH_PROFILE, &c, None).unwrap();
            let ts = mesh_tailscale(&outcome);
            if valid {
                assert_eq!(
                    yaml_map_get(&ts, "control-url").and_then(Value::as_str),
                    Some(value)
                );
                assert!(!outcome
                    .preview
                    .warnings
                    .iter()
                    .any(|w| w.contains("control-url")));
            } else {
                assert!(yaml_map_get(&ts, "control-url").is_none());
                assert!(
                    outcome
                        .preview
                        .warnings
                        .iter()
                        .any(|w| w.contains("control-url")),
                    "{:?}",
                    outcome.preview.warnings
                );
            }
        }
    }

    #[test]
    fn tailscale_sanitizes_state_dir() {
        for (input, expected) in [
            ("tsnet", "tsnet"),
            ("tsnet-custom_1", "tsnet-custom_1"),
            ("var/lib/tsnet", "tsnet"),
            ("/etc/tsnet", "tsnet"),
            ("../escape", "tsnet"),
            ("foo/../bar", "tsnet"),
            (".", "tsnet"),
            ("..", "tsnet"),
            ("", "tsnet"),
            ("C:/tsnet", "tsnet"),
        ] {
            let mut c = cfg();
            c.tailscale.enabled = true;
            c.tailscale.state_dir = input.into();
            let outcome = compile_yaml(MESH_PROFILE, &c, None).unwrap();
            let ts = mesh_tailscale(&outcome);
            assert_eq!(
                yaml_map_get(&ts, "state-dir").and_then(Value::as_str),
                Some(expected),
                "input {input:?}"
            );
        }
    }

    #[test]
    fn tailscale_filters_and_normalizes_inbound_ports() {
        let mut c = cfg();
        c.tailscale.enabled = true;
        c.tailscale.inbound_tcp = vec![
            "8443".into(),
            "443".into(),
            "443".into(),
            "1".into(),
            "7891".into(),
            "7890".into(),
            "1054".into(),
            "9090".into(),
            "7892".into(),
            "65536".into(),
            "0".into(),
            "bad".into(),
            "53".into(),
        ];
        c.tailscale.inbound_udp = vec![
            "5353".into(),
            "53".into(),
            "53".into(),
            "1".into(),
            "7891".into(),
            "1054".into(),
            "9090".into(),
            "65535".into(),
        ];
        let outcome = compile_yaml(MESH_PROFILE, &c, None).unwrap();
        let ts = mesh_tailscale(&outcome);
        let inbound = yaml_map_get(&ts, "inbound")
            .and_then(Value::as_mapping)
            .unwrap();
        let nums = |key: &str| -> Vec<u64> {
            yaml_map_get(inbound, key)
                .and_then(Value::as_sequence)
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap())
                .collect()
        };
        assert_eq!(nums("tcp"), vec![53, 443, 7892, 8443]);
        assert_eq!(nums("udp"), vec![1, 53, 5353, 65535]);
        let warnings = &outcome.preview.warnings;
        assert!(warnings
            .iter()
            .any(|w| w.contains("port 1") && w.contains("PeerAPI")));
        assert!(warnings
            .iter()
            .any(|w| w.contains("tcp") && w.contains("7891") && w.contains("redir-port")));
        assert!(warnings
            .iter()
            .any(|w| w.contains("tcp") && w.contains("7890") && w.contains("mixed-port")));
        assert!(warnings
            .iter()
            .any(|w| w.contains("tcp") && w.contains("1054") && w.contains("core-dns-port")));
        assert!(warnings
            .iter()
            .any(|w| w.contains("tcp") && w.contains("9090") && w.contains("api-listen")));
        assert!(!warnings.iter().any(|w| w.contains("7892")));

        // Activating tproxy makes 7892 conflict and frees redir port 7891.
        c.proxy.tcp_mode = "tproxy".into();
        c.tailscale.inbound_tcp = vec!["7891".into(), "7892".into()];
        c.tailscale.inbound_udp = Vec::new();
        let outcome = compile_yaml(MESH_PROFILE, &c, None).unwrap();
        let ts = mesh_tailscale(&outcome);
        let inbound = yaml_map_get(&ts, "inbound")
            .and_then(Value::as_mapping)
            .unwrap();
        let tcp: Vec<u64> = yaml_map_get(inbound, "tcp")
            .and_then(Value::as_sequence)
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap())
            .collect();
        assert_eq!(tcp, vec![7891]);
        assert!(yaml_map_get(inbound, "udp").is_none());
        assert!(outcome
            .preview
            .warnings
            .iter()
            .any(|w| w.contains("tcp") && w.contains("7892") && w.contains("tproxy-port")));
        assert!(!outcome
            .preview
            .warnings
            .iter()
            .any(|w| w.contains("tcp") && w.contains("7891")));
    }
}
