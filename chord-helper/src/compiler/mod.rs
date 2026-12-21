pub mod dns_auto;
pub mod graph;
pub mod isp_dns;

use crate::config::ChordConfig;
use dns_auto::{compile_dns, preview_from_dns_section, resolve_default_proxy_group, DnsPreview};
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
    let graph = graph::analyze(&profile);
    if graph.has_cycles() {
        return Err(CompileError::ProxyGroupCycle(graph.cycles.clone()));
    }

    let mut warnings: Vec<String> = Vec::new();
    let default_group = resolve_default_proxy_group(cfg, &graph, &mut warnings);

    // Clone the parsed AST; the original profile Value is never mutated.
    let mut compiled = profile.clone();
    let root = compiled
        .as_mapping_mut()
        .ok_or(CompileError::RootNotMapping)?;

    // Always emit allow-lan: true for dual-stack transparent proxy binds and apply OpenWrt runtime overlay.
    yaml_map_set(root, "allow-lan", Value::Bool(true));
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
    let proxy_mode = cfg.proxy.mode.trim().to_ascii_lowercase();
    if proxy_mode == "tproxy" {
        yaml_map_set(root, "redir-port", Value::Number(0u64.into()));
        let tp = cfg.proxy.tproxy_port.trim().parse::<u64>().unwrap_or(7892);
        yaml_map_set(root, "tproxy-port", Value::Number(tp.into()));
    } else {
        let rp = cfg.proxy.redir_port.trim().parse::<u64>().unwrap_or(7891);
        yaml_map_set(root, "redir-port", Value::Number(rp.into()));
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
    let grouped = dns_auto::group_overrides(&cfg.overrides);
    let mut counts = OverrideCounts::default();
    let mut added_rules: Vec<String> = Vec::new();
    let mut seen_rules = std::collections::HashSet::new();

    let mut push_rule = |rule: String| {
        if seen_rules.insert(rule.clone()) {
            added_rules.push(rule);
        }
    };

    for o in &grouped.direct {
        counts.direct += 1;
        if let Some(m) = dns_auto::parse_domain_spec(&o.domain) {
            push_rule(dns_auto::rule_for_matcher(&m, "DIRECT"));
        }
    }
    for o in &grouped.proxy {
        counts.proxy += 1;
        if let Some(m) = dns_auto::parse_domain_spec(&o.domain) {
            let target = dns_auto::resolve_override_group(
                o,
                &graph,
                default_group.as_deref(),
                &mut warnings,
            );
            push_rule(dns_auto::rule_for_matcher(&m, &target));
        }
    }
    for o in &grouped.block {
        counts.block += 1;
        if let Some(m) = dns_auto::parse_domain_spec(&o.domain) {
            push_rule(dns_auto::rule_for_matcher(&m, "REJECT"));
        }
    }
    for o in &grouped.allow {
        counts.allow += 1;
        // Allow means "follow normal routing" (exempt from adblock at DNS layer);
        // no routing rule is prepended. Validate/domain parse only.
        let _ = dns_auto::parse_domain_spec(&o.domain);
    }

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

    // --- DNS ---
    let mode = cfg.dns.mode.trim().to_ascii_lowercase();
    let existing_dns = yaml_map_get(root, "dns").and_then(Value::as_mapping).cloned();

    let preview = if mode == "passthrough" {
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

    let mut warnings_final = warnings;
    for w in &preview.warnings {
        if !warnings_final.iter().any(|x| x == w) {
            warnings_final.push(w.clone());
        }
    }
    dedup_warnings(&mut warnings_final);

    let yaml = serde_yaml::to_string(&compiled)
        .map_err(|e| CompileError::Yaml(format!("serialize failed: {e}")))?;

    let mut preview = preview;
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
    fn invalid_yaml_returns_structured_error() {
        let e = compile_yaml("foo: [unclosed", &cfg(), None).unwrap_err();
        assert!(matches!(e, CompileError::Yaml(_)));
    }
}
