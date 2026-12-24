use super::graph::{map_get, GraphInfo};
use super::isp_dns::resolve_direct_dns;
use crate::config::{
    AddonHost, ChordConfig, OverrideAction, OverrideRule, RuleSource, SourcedOverride,
};
use serde_json::{json, Map as JsonMap, Value as JsonValue};
use serde_yaml::{Mapping, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;

pub const DEFAULT_PROXY_DOH: [&str; 2] = [
    "https://1.1.1.1/dns-query",
    "https://8.8.8.8/dns-query",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DomainMatcher {
    Suffix(String),
    Exact(String),
    Keyword(String),
}

#[derive(Debug, Clone)]
pub struct RulePreviewEntry {
    pub stage: String,
    pub source: RuleSource,
    pub action: String,
    pub pattern: String,
    pub target: String,
}

impl RulePreviewEntry {
    pub fn to_json(&self, order: usize) -> JsonValue {
        json!({
            "order": order,
            "stage": self.stage,
            "source": self.source.as_str(),
            "action": self.action,
            "pattern": self.pattern,
            "target": self.target,
        })
    }
}

pub fn fake_filter_preview_entry(rule: &str, source: RuleSource) -> RulePreviewEntry {
    let verdict = rule.rsplit(',').next().unwrap_or("").trim();
    let pattern = rule.rsplit_once(',').map(|(l, _)| l).unwrap_or(rule).trim();
    RulePreviewEntry {
        stage: "fake_ip_filter".into(),
        source,
        action: verdict.to_string(),
        pattern: pattern.to_string(),
        target: verdict.to_string(),
    }
}

pub fn policy_preview_entry(key: &str, value: &Value, source: RuleSource) -> RulePreviewEntry {
    let (action, target) = match value {
        Value::String(s) if s.starts_with("rcode://") => ("block", s.clone()),
        Value::String(s) => ("nameserver", s.clone()),
        Value::Sequence(seq) => (
            "nameserver",
            seq.iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", "),
        ),
        other => ("nameserver", yaml_value_preview_string(other)),
    };
    RulePreviewEntry {
        stage: "nameserver_policy".into(),
        source,
        action: action.to_string(),
        pattern: key.to_string(),
        target,
    }
}

pub fn policy_json_preview_entry(
    key: &str,
    value: &JsonValue,
    source: RuleSource,
) -> RulePreviewEntry {
    let (action, target) = match value {
        JsonValue::String(s) if s.starts_with("rcode://") => ("block", s.clone()),
        JsonValue::String(s) => ("nameserver", s.clone()),
        JsonValue::Array(arr) => (
            "nameserver",
            arr.iter()
                .filter_map(JsonValue::as_str)
                .collect::<Vec<_>>()
                .join(", "),
        ),
        other => ("nameserver", other.to_string()),
    };
    RulePreviewEntry {
        stage: "nameserver_policy".into(),
        source,
        action: action.to_string(),
        pattern: key.to_string(),
        target,
    }
}

pub fn host_preview_entry(domain: &str, value: &Value, source: RuleSource) -> RulePreviewEntry {
    let target = match value {
        Value::String(s) => s.clone(),
        Value::Sequence(seq) => seq
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join(", "),
        other => yaml_value_preview_string(other),
    };
    RulePreviewEntry {
        stage: "hosts".into(),
        source,
        action: "DIRECT".into(),
        pattern: domain.to_string(),
        target,
    }
}

fn yaml_value_preview_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Sequence(seq) => seq
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join(", "),
        other => yaml_value_to_json(other).to_string(),
    }
}

#[derive(Debug, Clone)]
pub struct RoutingRulePreviewEntry {
    pub order: usize,
    pub source: String,
    pub rule_type: String,
    pub pattern: String,
    pub target: String,
    pub raw: String,
}

impl RoutingRulePreviewEntry {
    pub fn to_json(&self) -> JsonValue {
        json!({
            "order": self.order,
            "source": self.source,
            "rule_type": self.rule_type,
            "pattern": self.pattern,
            "target": self.target,
            "raw": self.raw,
        })
    }
}

#[derive(Debug, Clone, Default)]
pub struct RoutingRulesSummary {
    pub total: usize,
    pub addon: usize,
    pub user_override: usize,
    pub profile_builtin: usize,
}

impl RoutingRulesSummary {
    pub fn to_json(&self) -> JsonValue {
        json!({
            "total": self.total,
            "addon": self.addon,
            "user_override": self.user_override,
            "profile_builtin": self.profile_builtin,
        })
    }
}

#[derive(Debug, Clone)]
pub struct DnsPreview {
    pub dns_yaml: String,
    pub fake_ip_filter: Vec<String>,
    pub nameserver_policy: JsonMap<String, JsonValue>,
    pub default_proxy_group: String,
    pub isp_dns: Vec<String>,
    pub warnings: Vec<String>,
    pub rule_preview: Vec<RulePreviewEntry>,
    pub routing_rules_preview: Vec<RoutingRulePreviewEntry>,
    pub routing_rules_summary: RoutingRulesSummary,
}

impl DnsPreview {
    pub fn to_json(&self) -> JsonValue {
        let mut obj = JsonMap::new();
        obj.insert(
            "dns_yaml".into(),
            JsonValue::String(self.dns_yaml.clone()),
        );
        obj.insert(
            "fake_ip_filter".into(),
            JsonValue::Array(
                self.fake_ip_filter
                    .iter()
                    .map(|s| JsonValue::String(s.clone()))
                    .collect(),
            ),
        );
        obj.insert(
            "nameserver_policy".into(),
            JsonValue::Object(self.nameserver_policy.clone()),
        );
        obj.insert(
            "default_proxy_group".into(),
            JsonValue::String(self.default_proxy_group.clone()),
        );
        obj.insert(
            "isp_dns".into(),
            JsonValue::Array(
                self.isp_dns
                    .iter()
                    .map(|s| JsonValue::String(s.clone()))
                    .collect(),
            ),
        );
        obj.insert(
            "warnings".into(),
            JsonValue::Array(
                self.warnings
                    .iter()
                    .map(|s| JsonValue::String(s.clone()))
                    .collect(),
            ),
        );
        obj.insert(
            "rule_preview".into(),
            JsonValue::Array(
                self.rule_preview
                    .iter()
                    .enumerate()
                    .map(|(i, entry)| entry.to_json(i + 1))
                    .collect(),
            ),
        );
        obj.insert(
            "routing_rules_preview".into(),
            JsonValue::Array(
                self.routing_rules_preview
                    .iter()
                    .map(RoutingRulePreviewEntry::to_json)
                    .collect(),
            ),
        );
        obj.insert(
            "routing_rules_summary".into(),
            self.routing_rules_summary.to_json(),
        );
        JsonValue::Object(obj)
    }
}

#[derive(Debug, Clone)]
pub struct DnsOutcome {
    pub dns: Value,
    pub preview: DnsPreview,
}

pub fn parse_domain_spec(spec: &str) -> Option<DomainMatcher> {
    let mut s = spec.trim();
    if s.is_empty() {
        return None;
    }
    let lower = s.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("full:") {
        let orig = &s[s.len() - rest.len()..];
        let orig = clean_domain(orig);
        return (!orig.is_empty()).then_some(DomainMatcher::Exact(orig));
    }
    if let Some(rest) = lower.strip_prefix("domain:full:") {
        let orig = &s[s.len() - rest.len()..];
        let orig = clean_domain(orig);
        return (!orig.is_empty()).then_some(DomainMatcher::Exact(orig));
    }
    if let Some(rest) = lower.strip_prefix("keyword:") {
        let orig = &s[s.len() - rest.len()..];
        let orig = orig.trim().to_string();
        return (!orig.is_empty()).then_some(DomainMatcher::Keyword(orig));
    }
    if let Some(rest) = lower.strip_prefix("domain:") {
        let orig = &s[s.len() - rest.len()..];
        let orig = clean_domain(orig);
        return (!orig.is_empty()).then_some(DomainMatcher::Suffix(orig));
    }
    if let Some(rest) = lower.strip_prefix("||") {
        let orig = &s[2..2 + rest.len()];
        let orig = orig.split(['^', '/']).next().unwrap_or(orig);
        let orig = clean_domain(orig);
        return (!orig.is_empty()).then_some(DomainMatcher::Suffix(orig));
    }
    s = s.trim_start_matches("+.").trim_start_matches("*.");
    let d = clean_domain(s);
    (!d.is_empty()).then_some(DomainMatcher::Suffix(d))
}

fn clean_domain(s: &str) -> String {
    s.trim()
        .trim_start_matches('.')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

pub fn rule_for_matcher(m: &DomainMatcher, target: &str) -> String {
    match m {
        DomainMatcher::Suffix(d) => format!("DOMAIN-SUFFIX,{d},{target}"),
        DomainMatcher::Exact(d) => format!("DOMAIN,{d},{target}"),
        DomainMatcher::Keyword(k) => format!("DOMAIN-KEYWORD,{k},{target}"),
    }
}

pub fn nameserver_key_for_matcher(m: &DomainMatcher) -> Option<String> {
    match m {
        DomainMatcher::Suffix(d) => Some(format!("+.{d}")),
        DomainMatcher::Exact(d) => Some(d.clone()),
        DomainMatcher::Keyword(_) => None,
    }
}

pub fn matcher_matches_name(m: &DomainMatcher, name: &str) -> bool {
    let d = clean_domain(name);
    match m {
        DomainMatcher::Suffix(s) => d == *s || d.ends_with(&format!(".{s}")),
        DomainMatcher::Exact(s) => d == *s,
        DomainMatcher::Keyword(k) => d.contains(&k.to_ascii_lowercase()),
    }
}

pub fn block_action_to_rcode_for_core(action: &str, core: &str) -> &'static str {
    let nxdomain = if core.trim().eq_ignore_ascii_case("mihomo") {
        "rcode://nxdomain"
    } else {
        "rcode://name_error"
    };
    match action.trim().to_ascii_lowercase().as_str() {
        "refused" => "rcode://refused",
        "nodata" | "success" | "null" | "zero" => "rcode://success",
        "nxdomain" | "name_error" | "name-error" => nxdomain,
        _ => nxdomain,
    }
}

pub fn block_action_to_rcode(action: &str) -> &'static str {
    block_action_to_rcode_for_core(action, "concord")
}

pub fn resolve_default_proxy_group(
    cfg: &ChordConfig,
    graph: &GraphInfo,
    warnings: &mut Vec<String>,
) -> Option<String> {
    let configured = cfg.dns.default_proxy_group.trim();
    if !configured.is_empty() {
        if graph.groups.iter().any(|g| g == configured) {
            return Some(configured.to_string());
        }
        warnings.push(format!(
            "default_proxy_group '{configured}' is not present in proxy-groups; falling back to MATCH target"
        ));
    }
    if let Some(mt) = graph.match_target.as_deref() {
        if graph.groups.iter().any(|g| g == mt) || graph.groups.is_empty() {
            return Some(mt.to_string());
        }
        warnings.push(format!(
            "MATCH target '{mt}' is not present in proxy-groups"
        ));
    }
    graph.groups.first().cloned()
}

pub fn resolve_override_group(
    over: &OverrideRule,
    graph: &GraphInfo,
    default_group: Option<&str>,
    warnings: &mut Vec<String>,
) -> String {
    if let Some(target) = over.target_group.as_deref().map(str::trim) {
        if !target.is_empty() {
            if graph.groups.iter().any(|g| g == target) {
                return target.to_string();
            }
            warnings.push(format!(
                "override proxy group '{target}' not found; falling back to MATCH target"
            ));
        }
    }
    if let Some(mt) = graph.match_target.as_deref() {
        if !mt.is_empty() {
            return mt.to_string();
        }
    }
    if let Some(dg) = default_group {
        if !dg.is_empty() {
            return dg.to_string();
        }
    }
    if let Some(first) = graph.groups.first() {
        return first.clone();
    }
    warnings.push("no proxy group available for proxy override; using DIRECT".to_string());
    "DIRECT".into()
}

#[derive(Debug, Default)]
pub struct SourcedOverrideRuleset {
    pub allow: Vec<SourcedOverride>,
    pub direct: Vec<SourcedOverride>,
    pub proxy: Vec<SourcedOverride>,
    pub block: Vec<SourcedOverride>,
}

pub fn group_sourced_overrides(overrides: &[SourcedOverride]) -> SourcedOverrideRuleset {
    let mut out = SourcedOverrideRuleset::default();
    for o in overrides {
        match o.rule.action {
            OverrideAction::Allow => out.allow.push(o.clone()),
            OverrideAction::Direct => out.direct.push(o.clone()),
            OverrideAction::Proxy => out.proxy.push(o.clone()),
            OverrideAction::Block => out.block.push(o.clone()),
        }
    }
    out
}

fn is_local_domain_name(name: &str, local_domain: &str) -> bool {
    let d = clean_domain(name);
    if d.is_empty() {
        return false;
    }
    let local = clean_domain(local_domain);
    if !local.is_empty() && (d == local || d.ends_with(&format!(".{local}"))) {
        return true;
    }
    const LOCAL_SUFFIXES: [&str; 7] = [
        "local",
        "localhost",
        "lan",
        "home.arpa",
        "arpa",
        "internal",
        "localhost.localdomain",
    ];
    LOCAL_SUFFIXES
        .iter()
        .any(|s| d == *s || d.ends_with(&format!(".{s}")))
}

fn is_local_or_direct_matcher(
    m: &DomainMatcher,
    local_domain: &str,
    direct_matchers: &[DomainMatcher],
) -> bool {
    match m {
        DomainMatcher::Keyword(k) => {
            let kl = k.to_ascii_lowercase();
            direct_matchers
                .iter()
                .any(|dm| matcher_matches_name(dm, &kl))
        }
        DomainMatcher::Suffix(d) | DomainMatcher::Exact(d) => {
            is_local_domain_name(d, local_domain)
                || direct_matchers
                    .iter()
                    .any(|dm| matcher_matches_name(dm, d))
        }
    }
}

fn is_ipcidr_rule_provider(profile_map: &Mapping, provider_name: &str) -> bool {
    if let Some(Value::Mapping(providers)) = map_get(profile_map, "rule-providers") {
        if let Some(Value::Mapping(p)) = map_get(providers, provider_name) {
            if let Some(behavior) = map_get(p, "behavior").and_then(Value::as_str) {
                return behavior.trim().eq_ignore_ascii_case("ipcidr");
            }
        }
    }
    false
}

fn is_direct_target(profile_map: &Mapping, target: &str) -> bool {
    if target.eq_ignore_ascii_case("DIRECT") {
        return true;
    }
    if let Some(Value::Sequence(groups)) = map_get(profile_map, "proxy-groups") {
        for g in groups {
            if let Some(gmap) = g.as_mapping() {
                if map_get(gmap, "name").and_then(Value::as_str) == Some(target) {
                    if let Some(Value::Sequence(proxies)) = map_get(gmap, "proxies") {
                        if let Some(first) = proxies.first().and_then(Value::as_str) {
                            return first.eq_ignore_ascii_case("DIRECT");
                        }
                    }
                }
            }
        }
    }
    false
}

fn extract_profile_direct_rules(
    profile: &Value,
) -> (Vec<String>, Vec<DomainMatcher>) {
    let mut entries = Vec::new();
    let mut matchers = Vec::new();
    let Some(map) = profile.as_mapping() else {
        return (entries, matchers);
    };
    let Some(Value::Sequence(rules)) = map_get(map, "rules") else {
        return (entries, matchers);
    };
    for rule in rules {
        let Some(s) = rule.as_str() else {
            continue;
        };
        let fields: Vec<&str> = s.split(',').map(str::trim).collect();
        if fields.len() < 3 {
            continue;
        }
        let rtype = fields[0];
        let upper = rtype.to_ascii_uppercase();
        // concord's dns.fake-ip-filter strictly accepts domain-based rule types only.
        if !matches!(
            upper.as_str(),
            "DOMAIN"
                | "DOMAIN-SUFFIX"
                | "DOMAIN-KEYWORD"
                | "DOMAIN-REGEX"
                | "DOMAIN-WILDCARD"
                | "GEOSITE"
                | "RULE-SET"
        ) {
            continue;
        }
        let last = *fields.last().unwrap();
        let target = if (last.eq_ignore_ascii_case("no-resolve") || last.eq_ignore_ascii_case("src"))
            && fields.len() >= 4
        {
            fields[fields.len() - 2]
        } else {
            last
        };
        if !is_direct_target(map, target) {
            continue;
        }
        let payload = fields[1];
        if payload.is_empty() {
            continue;
        }
        if upper == "RULE-SET" && is_ipcidr_rule_provider(map, payload) {
            continue;
        }
        entries.push(format!("{upper},{payload},real-ip"));
        match upper.as_str() {
            "DOMAIN-SUFFIX" => {
                matchers.push(DomainMatcher::Suffix(clean_domain(payload)))
            }
            "DOMAIN" => matchers.push(DomainMatcher::Exact(clean_domain(payload))),
            "DOMAIN-KEYWORD" => {
                matchers.push(DomainMatcher::Keyword(payload.to_ascii_lowercase()))
            }
            _ => {}
        }
    }
    (entries, matchers)
}

fn apply_proxy_mode(
    entries: &[String],
    mode: &str,
    group: Option<&str>,
) -> (Vec<String>, bool) {
    let mode = mode.trim().to_ascii_lowercase();
    let respect_rules = mode == "respect_rules" || mode == "respect-rules";
    let mut out = Vec::new();
    for raw in entries {
        let e = raw.trim();
        if e.is_empty() {
            continue;
        }
        let final_entry = if respect_rules {
            e.to_string()
        } else if let Some(g) = group.filter(|g| !g.trim().is_empty()) {
            if e.contains('#') {
                e.to_string()
            } else {
                format!("{e}#{}", g.trim())
            }
        } else {
            e.to_string()
        };
        if !out.iter().any(|x| x == &final_entry) {
            out.push(final_entry);
        }
    }
    (out, respect_rules)
}

fn server_list_value(entries: &[String]) -> Value {
    Value::Sequence(entries.iter().map(|s| Value::String(s.clone())).collect())
}

fn yaml_value_to_json(v: &Value) -> JsonValue {
    match v {
        Value::Null => JsonValue::Null,
        Value::Bool(b) => JsonValue::Bool(*b),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                JsonValue::Number(i.into())
            } else if let Some(u) = n.as_u64() {
                JsonValue::Number(u.into())
            } else if let Some(f) = n.as_f64() {
                serde_json::Number::from_f64(f)
                    .map(JsonValue::Number)
                    .unwrap_or(JsonValue::Null)
            } else {
                JsonValue::Null
            }
        }
        Value::String(s) => JsonValue::String(s.clone()),
        Value::Sequence(seq) => {
            JsonValue::Array(seq.iter().map(yaml_value_to_json).collect())
        }
        Value::Mapping(map) => {
            let mut obj = JsonMap::new();
            for (k, val) in map {
                let key = match k {
                    Value::String(s) => s.clone(),
                    Value::Number(n) => n.to_string(),
                    Value::Bool(b) => b.to_string(),
                    _ => continue,
                };
                obj.insert(key, yaml_value_to_json(val));
            }
            JsonValue::Object(obj)
        }
        Value::Tagged(t) => yaml_value_to_json(&t.value),
    }
}

fn json_value_to_yaml(v: &JsonValue) -> Value {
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
            Value::Sequence(arr.iter().map(json_value_to_yaml).collect())
        }
        JsonValue::Object(obj) => {
            let mut map = Mapping::new();
            for (k, val) in obj {
                map.insert(Value::String(k.clone()), json_value_to_yaml(val));
            }
            Value::Mapping(map)
        }
    }
}

fn mapping_set(map: &mut Mapping, key: &str, value: Value) {
    if let Some((_, v)) = map
        .iter_mut()
        .find(|(k, _)| k.as_str() == Some(key))
    {
        *v = value;
    } else {
        map.insert(Value::String(key.to_string()), value);
    }
}

fn mapping_remove(map: &mut Mapping, key: &str) {
    let key_val = Value::String(key.to_string());
    let mut found = None;
    for (i, (k, _)) in map.iter().enumerate() {
        if k.as_str() == Some(key) {
            found = Some(i);
            break;
        }
    }
    if let Some(idx) = found {
        let mut new_map = Mapping::new();
        for (i, (k, v)) in map.iter().enumerate() {
            if i != idx {
                new_map.insert(k.clone(), v.clone());
            }
        }
        *map = new_map;
    } else {
        let _ = key_val;
    }
}

fn policy_set(
    policy: &mut Mapping,
    sources: &mut HashMap<String, RuleSource>,
    key: &str,
    value: Value,
    source: RuleSource,
) {
    mapping_set(policy, key, value);
    sources.insert(key.to_string(), source);
}

fn build_rule_preview(
    fake_tagged: &[(String, RuleSource)],
    policy: &Mapping,
    policy_sources: &HashMap<String, RuleSource>,
) -> Vec<RulePreviewEntry> {
    let mut out = Vec::new();
    for (rule, source) in fake_tagged {
        out.push(fake_filter_preview_entry(rule, *source));
    }
    for (k, v) in policy {
        if let Some(key) = k.as_str() {
            let source = policy_sources
                .get(key)
                .copied()
                .unwrap_or(RuleSource::SystemDefault);
            out.push(policy_preview_entry(key, v, source));
        }
    }
    out
}

fn push_tagged(
    out: &mut Vec<(String, RuleSource)>,
    seen: &mut HashSet<String>,
    rule: String,
    source: RuleSource,
) {
    if seen.insert(rule.clone()) {
        out.push((rule, source));
    }
}

pub fn insert_addon_host_filter_rules(
    tagged: &mut Vec<(String, RuleSource)>,
    hosts: &[AddonHost],
) {
    if hosts.is_empty() {
        return;
    }
    let mut seen: HashSet<String> = tagged.iter().map(|(rule, _)| rule.clone()).collect();
    let mut additions: Vec<(String, RuleSource)> = Vec::new();
    for host in hosts {
        let rule = format!("DOMAIN,{},real-ip", host.domain);
        if seen.insert(rule.clone()) {
            additions.push((rule, RuleSource::Addon));
        }
    }
    if additions.is_empty() {
        return;
    }
    let pos = tagged
        .iter()
        .rposition(|(rule, _)| rule == "MATCH,fake-ip")
        .unwrap_or(tagged.len());
    tagged.splice(pos..pos, additions);
}

fn build_fake_ip_filter_tagged(
    profile: &Value,
    cfg: &ChordConfig,
    graph: &GraphInfo,
    overrides: &[SourcedOverride],
    direct_matchers: &[DomainMatcher],
) -> Vec<(String, RuleSource)> {
    let grouped = group_sourced_overrides(overrides);
    let mut out: Vec<(String, RuleSource)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    // 1. User Allow overrides (local/direct targets) -> real-ip
    for o in &grouped.allow {
        if let Some(m) = parse_domain_spec(&o.rule.domain) {
            if is_local_or_direct_matcher(&m, &cfg.dns.local_domain, direct_matchers) {
                push_tagged(
                    &mut out,
                    &mut seen,
                    rule_for_matcher(&m, "real-ip"),
                    o.source,
                );
            }
        }
    }

    // 2. User Direct overrides -> real-ip
    let mut direct_override_matchers: Vec<DomainMatcher> = Vec::new();
    for o in &grouped.direct {
        if let Some(m) = parse_domain_spec(&o.rule.domain) {
            push_tagged(
                &mut out,
                &mut seen,
                rule_for_matcher(&m, "real-ip"),
                o.source,
            );
            direct_override_matchers.push(m);
        }
    }

    // 3. User Proxy overrides -> fake-ip (placed before geosite_cn)
    for o in &grouped.proxy {
        if let Some(m) = parse_domain_spec(&o.rule.domain) {
            push_tagged(
                &mut out,
                &mut seen,
                rule_for_matcher(&m, "fake-ip"),
                o.source,
            );
        }
    }

    // 3.5 User Allow overrides (non-local/non-direct) -> fake-ip before Block/Adblock
    //     so allowed domains in adblock rule-sets do not get trapped as real-ip.
    for o in &grouped.allow {
        if let Some(m) = parse_domain_spec(&o.rule.domain) {
            if !is_local_or_direct_matcher(&m, &cfg.dns.local_domain, direct_matchers)
                && !direct_override_matchers.contains(&m)
            {
                push_tagged(
                    &mut out,
                    &mut seen,
                    rule_for_matcher(&m, "fake-ip"),
                    o.source,
                );
            }
        }
    }

    // 4. User Block overrides & enabled Adblock rule-sets -> real-ip
    for o in &grouped.block {
        if let Some(m) = parse_domain_spec(&o.rule.domain) {
            push_tagged(
                &mut out,
                &mut seen,
                rule_for_matcher(&m, "real-ip"),
                o.source,
            );
        }
    }
    for adblock in cfg.adblock_rule_sets() {
        push_tagged(
            &mut out,
            &mut seen,
            format!("RULE-SET,{},real-ip", adblock),
            RuleSource::Adblock,
        );
    }

    // 5. Private / local / NTP / STUN / Direct rules: & geosite_cn / Game_Download_CDN
    let local_domain = clean_domain(&cfg.dns.local_domain);
    push_tagged(
        &mut out,
        &mut seen,
        "DOMAIN-SUFFIX,local,real-ip".into(),
        RuleSource::SystemDefault,
    );
    push_tagged(
        &mut out,
        &mut seen,
        "DOMAIN-SUFFIX,localhost,real-ip".into(),
        RuleSource::SystemDefault,
    );
    push_tagged(
        &mut out,
        &mut seen,
        "DOMAIN-SUFFIX,lan,real-ip".into(),
        RuleSource::SystemDefault,
    );
    if !local_domain.is_empty() {
        push_tagged(
            &mut out,
            &mut seen,
            format!("DOMAIN-SUFFIX,{local_domain},real-ip"),
            RuleSource::SystemDefault,
        );
    }
    push_tagged(
        &mut out,
        &mut seen,
        "DOMAIN-SUFFIX,home.arpa,real-ip".into(),
        RuleSource::SystemDefault,
    );
    push_tagged(
        &mut out,
        &mut seen,
        "DOMAIN-SUFFIX,arpa,real-ip".into(),
        RuleSource::SystemDefault,
    );
    push_tagged(
        &mut out,
        &mut seen,
        "DOMAIN-SUFFIX,internal,real-ip".into(),
        RuleSource::SystemDefault,
    );

    // Note: concord's dns.fake-ip-filter only accepts domain-based rules (not IP-CIDR/IP-CIDR6).
    // Private IP literals do not go through DNS fake-ip allocation and are handled by firewall/rules.

    for ntp in [
        "pool.ntp.org",
        "ntp.org",
        "time.windows.com",
        "time.apple.com",
        "time.nist.gov",
        "time.cloudflare.com",
    ] {
        push_tagged(
            &mut out,
            &mut seen,
            format!("DOMAIN-SUFFIX,{ntp},real-ip"),
            RuleSource::SystemDefault,
        );
    }
    push_tagged(
        &mut out,
        &mut seen,
        "DOMAIN-KEYWORD,stun,real-ip".into(),
        RuleSource::SystemDefault,
    );

    push_tagged(
        &mut out,
        &mut seen,
        "GEOSITE,cn,real-ip".into(),
        RuleSource::SystemDefault,
    );
    for provider in &graph.rule_providers {
        if provider == "geosite_cn" || provider == "Game_Download_CDN" {
            push_tagged(
                &mut out,
                &mut seen,
                format!("RULE-SET,{provider},real-ip"),
                RuleSource::ProfileBuiltin,
            );
        }
    }

    let (direct_entries, _) = extract_profile_direct_rules(profile);
    for entry in direct_entries {
        push_tagged(&mut out, &mut seen, entry, RuleSource::ProfileBuiltin);
    }

    // 6. Fallback
    push_tagged(
        &mut out,
        &mut seen,
        "MATCH,fake-ip".into(),
        RuleSource::SystemDefault,
    );

    out
}

#[allow(dead_code)]
pub fn build_fake_ip_filter(
    profile: &Value,
    cfg: &ChordConfig,
    graph: &GraphInfo,
    overrides: &[OverrideRule],
    direct_matchers: &[DomainMatcher],
) -> Vec<String> {
    let sourced = cfg.merged_overrides(overrides);
    let mut tagged =
        build_fake_ip_filter_tagged(profile, cfg, graph, &sourced, direct_matchers);
    insert_addon_host_filter_rules(&mut tagged, &cfg.addons.hosts);
    tagged.into_iter().map(|(rule, _)| rule).collect()
}

#[allow(clippy::too_many_arguments)]
pub fn compile_dns(
    profile: &Value,
    existing_dns: Option<&Mapping>,
    cfg: &ChordConfig,
    graph: &GraphInfo,
    overrides: &[OverrideRule],
    resolv_path: Option<&Path>,
) -> DnsOutcome {
    let mut warnings: Vec<String> = Vec::new();
    let default_group = resolve_default_proxy_group(cfg, graph, &mut warnings);

    let direct_decision = resolve_direct_dns(cfg, resolv_path, &mut warnings);
    let direct_dns = direct_decision.direct_dns;
    let isp_dns = direct_decision.isp_dns;

    let proxy_raw: Vec<String> = {
        let v: Vec<String> = cfg
            .dns
            .proxy_dns
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if v.is_empty() {
            DEFAULT_PROXY_DOH.iter().map(|s| s.to_string()).collect()
        } else {
            v
        }
    };
    let (proxy_dns, respect_rules) = apply_proxy_mode(
        &proxy_raw,
        &cfg.dns.real_ip_proxy_mode,
        default_group.as_deref(),
    );

    let (direct_entries, direct_matchers) = extract_profile_direct_rules(profile);
    let sourced_overrides = cfg.merged_overrides(overrides);

    let manual_locked = cfg.manual_dns_locked();
    let mut fake_tagged: Vec<(String, RuleSource)> = if manual_locked {
        if let Some(manual) = &cfg.dns.fake_ip_filter {
            manual
                .iter()
                .cloned()
                .map(|rule| (rule, RuleSource::UserOverride))
                .collect()
        } else {
            build_fake_ip_filter_tagged(
                profile,
                cfg,
                graph,
                &sourced_overrides,
                &direct_matchers,
            )
        }
    } else {
        build_fake_ip_filter_tagged(
            profile,
            cfg,
            graph,
            &sourced_overrides,
            &direct_matchers,
        )
    };
    insert_addon_host_filter_rules(&mut fake_tagged, &cfg.addons.hosts);
    let fake_ip_filter: Vec<String> =
        fake_tagged.iter().map(|(rule, _)| rule.clone()).collect();

    // --- nameserver-policy ---
    let mut policy = Mapping::new();
    let mut policy_sources: HashMap<String, RuleSource> = HashMap::new();
    if manual_locked {
        if let Some(manual) = &cfg.dns.nameserver_policy {
            for (k, v) in manual {
                policy.insert(Value::String(k.clone()), json_value_to_yaml(v));
                policy_sources.insert(k.clone(), RuleSource::UserOverride);
            }
        }
    }
    if policy.is_empty() {
        let grouped = group_sourced_overrides(&sourced_overrides);
        let rcode = block_action_to_rcode_for_core(&cfg.adblock.block_action, &cfg.global.core);

        let insert_server_key =
            |policy: &mut Mapping,
             sources: &mut HashMap<String, RuleSource>,
             key: String,
             servers: &[String],
             source: RuleSource| {
                policy_set(policy, sources, &key, server_list_value(servers), source);
            };

        // Explicit domain keys (used for Adblock Allow overrides and to keep
        // overrides authoritative over generic rule-set policies).
        for o in &grouped.direct {
            if let Some(m) = parse_domain_spec(&o.rule.domain) {
                if let Some(k) = nameserver_key_for_matcher(&m) {
                    insert_server_key(&mut policy, &mut policy_sources, k, &direct_dns, o.source);
                }
            }
        }
        for o in &grouped.proxy {
            if let Some(m) = parse_domain_spec(&o.rule.domain) {
                if let Some(k) = nameserver_key_for_matcher(&m) {
                    insert_server_key(&mut policy, &mut policy_sources, k, &proxy_dns, o.source);
                }
            }
        }
        for o in &grouped.block {
            if let Some(m) = parse_domain_spec(&o.rule.domain) {
                if let Some(k) = nameserver_key_for_matcher(&m) {
                    policy_set(
                        &mut policy,
                        &mut policy_sources,
                        &k,
                        Value::String(rcode.to_string()),
                        o.source,
                    );
                }
            }
        }
        // Allow explicit keys are inserted last so they win over block/rule-set.
        for o in &grouped.allow {
            if let Some(m) = parse_domain_spec(&o.rule.domain) {
                if let Some(k) = nameserver_key_for_matcher(&m) {
                    let target = if is_local_or_direct_matcher(
                        &m,
                        &cfg.dns.local_domain,
                        &direct_matchers,
                    ) {
                        &direct_dns
                    } else {
                        &proxy_dns
                    };
                    insert_server_key(&mut policy, &mut policy_sources, k, target, o.source);
                }
            }
        }

        // Enabled adblock rule-sets return an RCODE at the DNS layer.
        for adblock in cfg.adblock_rule_sets() {
            let preset = adblock
                .strip_prefix("rule-set:")
                .unwrap_or(&adblock)
                .to_string();
            policy_set(
                &mut policy,
                &mut policy_sources,
                &format!("rule-set:{preset}"),
                Value::String(rcode.to_string()),
                RuleSource::Adblock,
            );
        }

        // Direct upstream policy for CN / direct rule-sets.
        policy_set(
            &mut policy,
            &mut policy_sources,
            "geosite:cn",
            server_list_value(&direct_dns),
            RuleSource::SystemDefault,
        );
        for provider in &graph.rule_providers {
            if provider == "geosite_cn" || provider == "Game_Download_CDN" {
                policy_set(
                    &mut policy,
                    &mut policy_sources,
                    &format!("rule-set:{provider}"),
                    server_list_value(&direct_dns),
                    RuleSource::ProfileBuiltin,
                );
            }
        }
        for entry in &direct_entries {
            // Add explicit policy for RULE-SET,<provider>,DIRECT entries where applicable.
            let fields: Vec<&str> = entry.split(',').map(str::trim).collect();
            if fields.len() >= 3 && fields[0].eq_ignore_ascii_case("RULE-SET") {
                let provider = fields[1];
                if !provider.is_empty()
                    && !policy.contains_key(Value::String(format!("rule-set:{provider}")))
                {
                    policy_set(
                        &mut policy,
                        &mut policy_sources,
                        &format!("rule-set:{provider}"),
                        server_list_value(&direct_dns),
                        RuleSource::ProfileBuiltin,
                    );
                }
            }
        }
        // Also map profile-level DIRECT domain/domain-suffix rules into nameserver-policy
        // so redir-host + group_suffix resolves them via the direct DNS axis instead of proxy DoH.
        for matcher in &direct_matchers {
            if let Some(k) = nameserver_key_for_matcher(matcher) {
                if !policy.contains_key(Value::String(k.clone())) {
                    insert_server_key(
                        &mut policy,
                        &mut policy_sources,
                        k,
                        &direct_dns,
                        RuleSource::ProfileBuiltin,
                    );
                }
            }
        }
    }

    let enhanced_mode = match cfg.dns.enhanced_mode.as_str() {
        "redir-host" | "real-ip" => "redir-host".to_string(),
        "fake-ip" | "" => "fake-ip".to_string(),
        other => other.to_string(),
    };

    // Route local LAN domain & reverse lookups to dnsmasq (port 53 in dnat mode, backup port in exclusive_53).
    let dnsmasq_port = if cfg.dns.access_mode.eq_ignore_ascii_case("exclusive_53") {
        let p = cfg.dns.dnsmasq_backup_port.trim();
        if p.is_empty() { "5354" } else { p }
    } else {
        "53"
    };
    let dnsmasq_addr = format!("127.0.0.1:{dnsmasq_port}");
    let local_dom = clean_domain(&cfg.dns.local_domain);
    if !local_dom.is_empty() {
        let key = format!("+.{local_dom}");
        if !policy.contains_key(Value::String(key.clone())) {
            policy_set(
                &mut policy,
                &mut policy_sources,
                &key,
                Value::Sequence(vec![Value::String(dnsmasq_addr.clone())]),
                RuleSource::SystemDefault,
            );
        }
    }
    if !policy.contains_key(Value::String("+.arpa".into())) {
        policy_set(
            &mut policy,
            &mut policy_sources,
            "+.arpa",
            Value::Sequence(vec![Value::String(dnsmasq_addr)]),
            RuleSource::SystemDefault,
        );
    }

    let core_port = cfg.dns.core_dns_port.trim();
    let listen_addr = format!("127.0.0.1:{}", if core_port.is_empty() { "1054" } else { core_port });

    let mut default_ns: Vec<String> = Vec::new();
    for ip in &isp_dns {
        if !default_ns.contains(ip) {
            default_ns.push(ip.clone());
        }
    }
    for pub_ip in ["223.5.5.5", "119.29.29.29"] {
        if !default_ns.iter().any(|x| x == pub_ip) {
            default_ns.push(pub_ip.to_string());
        }
    }

    let mut dns_map = existing_dns.cloned().unwrap_or_default();
    mapping_set(&mut dns_map, "enable", Value::Bool(true));
    mapping_set(&mut dns_map, "listen", Value::String(listen_addr));
    mapping_set(&mut dns_map, "use-hosts", Value::Bool(true));
    let is_redir_host = enhanced_mode == "redir-host";
    mapping_set(
        &mut dns_map,
        "enhanced-mode",
        Value::String(enhanced_mode),
    );
    mapping_set(&mut dns_map, "ipv6", Value::Bool(cfg.dns.ipv6_dns));
    mapping_set(
        &mut dns_map,
        "default-nameserver",
        server_list_value(&default_ns),
    );
    mapping_set(
        &mut dns_map,
        "proxy-server-nameserver",
        server_list_value(&direct_dns),
    );
    let (preview_fake_filter, preview_fake_tagged) = if is_redir_host {
        mapping_remove(&mut dns_map, "fake-ip-range");
        mapping_remove(&mut dns_map, "fake-ip-filter-mode");
        mapping_remove(&mut dns_map, "fake-ip-filter");
        (Vec::new(), Vec::new())
    } else {
        mapping_set(
            &mut dns_map,
            "fake-ip-range",
            Value::String(cfg.dns.fake_ip_range.clone()),
        );
        mapping_set(
            &mut dns_map,
            "fake-ip-filter-mode",
            Value::String("rule".into()),
        );
        mapping_set(
            &mut dns_map,
            "fake-ip-filter",
            Value::Sequence(
                fake_ip_filter
                    .iter()
                    .map(|s| Value::String(s.clone()))
                    .collect(),
            ),
        );
        (fake_ip_filter, fake_tagged)
    };
    mapping_set(
        &mut dns_map,
        "nameserver",
        server_list_value(&proxy_dns),
    );
    mapping_set(
        &mut dns_map,
        "nameserver-policy",
        Value::Mapping(policy.clone()),
    );
    mapping_set(
        &mut dns_map,
        "direct-nameserver",
        server_list_value(&direct_dns),
    );
    if respect_rules {
        mapping_set(&mut dns_map, "respect-rules", Value::Bool(true));
    } else {
        mapping_remove(&mut dns_map, "respect-rules");
    }

    let policy_json = match yaml_value_to_json(&Value::Mapping(policy.clone())) {
        JsonValue::Object(o) => o,
        _ => JsonMap::new(),
    };
    let dns_value = Value::Mapping(dns_map);
    let dns_yaml = serde_yaml::to_string(&dns_value).unwrap_or_default();
    let default_proxy_group = default_group.unwrap_or_default();

    let preview = DnsPreview {
        dns_yaml,
        fake_ip_filter: preview_fake_filter,
        nameserver_policy: policy_json,
        default_proxy_group,
        isp_dns,
        warnings,
        rule_preview: build_rule_preview(&preview_fake_tagged, &policy, &policy_sources),
        routing_rules_preview: Vec::new(),
        routing_rules_summary: RoutingRulesSummary::default(),
    };

    DnsOutcome {
        dns: dns_value,
        preview,
    }
}

pub fn preview_from_dns_section(
    dns: Option<&Value>,
    default_proxy_group: Option<&str>,
    isp_dns: Vec<String>,
    warnings: Vec<String>,
) -> DnsPreview {
    let mut fake_ip_filter = Vec::new();
    let mut policy_json = JsonMap::new();
    let mut rule_preview = Vec::new();
    if let Some(Value::Mapping(map)) = dns {
        if let Some(Value::Sequence(seq)) = map_get(map, "fake-ip-filter") {
            for item in seq {
                if let Some(s) = item.as_str() {
                    fake_ip_filter.push(s.to_string());
                    rule_preview.push(fake_filter_preview_entry(s, RuleSource::ProfileBuiltin));
                }
            }
        }
        if let Some(Value::Mapping(pmap)) = map_get(map, "nameserver-policy") {
            for (k, v) in pmap {
                if let Some(key) = k.as_str() {
                    rule_preview.push(policy_preview_entry(key, v, RuleSource::ProfileBuiltin));
                }
            }
            if let JsonValue::Object(obj) = yaml_value_to_json(&Value::Mapping(pmap.clone())) {
                policy_json = obj;
            }
        }
    }
    let dns_yaml = match dns {
        Some(v) => serde_yaml::to_string(v).unwrap_or_default(),
        None => String::new(),
    };
    DnsPreview {
        dns_yaml,
        fake_ip_filter,
        nameserver_policy: policy_json,
        default_proxy_group: default_proxy_group.unwrap_or("").to_string(),
        isp_dns,
        warnings,
        rule_preview,
        routing_rules_preview: Vec::new(),
        routing_rules_summary: RoutingRulesSummary::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compiler::graph;
    use crate::config::ChordConfig;

    fn profile() -> Value {
        serde_yaml::from_str(
            r#"
proxy-groups:
  - name: Auto
    type: url-test
    proxies: [HK]
  - name: Proxy
    type: select
    proxies: [Auto, DIRECT]
rules:
  - DOMAIN-SUFFIX,corp.example,DIRECT
  - DOMAIN-SUFFIX,direct-rule.example,DIRECT
  - MATCH,Proxy
rule-providers:
  geosite_cn:
    type: file
  Game_Download_CDN:
    type: file
dns:
  enable: true
  listen: 0.0.0.0:1054
"#,
        )
        .unwrap()
    }

    fn base_cfg() -> ChordConfig {
        let mut cfg = ChordConfig::default();
        cfg.dns.auto_isp_dns = false;
        cfg.dns.direct_dns = vec!["https://223.5.5.5/dns-query".into()];
        cfg.dns.proxy_dns = vec![
            "https://1.1.1.1/dns-query".into(),
            "https://8.8.8.8/dns-query".into(),
        ];
        cfg.adblock.enabled = true;
        cfg.adblock.presets = vec!["anti_ad".into()];
        cfg.adblock.block_action = "nxdomain".into();
        cfg
    }

    #[test]
    fn fake_ip_filter_strict_m0_ordering() {
        let profile = profile();
        let graph = graph::analyze(&profile);
        let cfg = base_cfg();
        let overrides = vec![
            OverrideRule {
                action: OverrideAction::Allow,
                domain: "allow-proxy.example".into(),
                target_group: None,
            },
            OverrideRule {
                action: OverrideAction::Allow,
                domain: "allow-local.lan".into(),
                target_group: None,
            },
            OverrideRule {
                action: OverrideAction::Direct,
                domain: "forced-direct.example".into(),
                target_group: None,
            },
            OverrideRule {
                action: OverrideAction::Proxy,
                domain: "forced-proxy.example".into(),
                target_group: None,
            },
            OverrideRule {
                action: OverrideAction::Block,
                domain: "blocked.example".into(),
                target_group: None,
            },
        ];
        let outcome = compile_dns(&profile, None, &cfg, &graph, &overrides, None);
        let filter = &outcome.preview.fake_ip_filter;

        let idx = |needle: &str| {
            filter
                .iter()
                .position(|r| r == needle)
                .unwrap_or_else(|| panic!("missing rule {needle} in {filter:#?}"))
        };

        // Allow direct/local -> real-ip; allow non-direct -> fake-ip ahead of Block/Adblock.
        let allow_local = idx("DOMAIN-SUFFIX,allow-local.lan,real-ip");
        let allow_proxy = idx("DOMAIN-SUFFIX,allow-proxy.example,fake-ip");

        let direct = idx("DOMAIN-SUFFIX,forced-direct.example,real-ip");
        let proxy = idx("DOMAIN-SUFFIX,forced-proxy.example,fake-ip");
        let block = idx("DOMAIN-SUFFIX,blocked.example,real-ip");
        let adblock = idx("RULE-SET,chord_adblock_anti_ad,real-ip");
        let geosite = idx("GEOSITE,cn,real-ip");
        let geosite_cn = idx("RULE-SET,geosite_cn,real-ip");
        let game_cdn = idx("RULE-SET,Game_Download_CDN,real-ip");
        let direct_rule = idx("DOMAIN-SUFFIX,direct-rule.example,real-ip");
        let fallback = idx("MATCH,fake-ip");

        assert!(allow_local < direct);
        assert!(direct < proxy);
        assert!(proxy < allow_proxy);
        assert!(allow_proxy < block);
        assert!(block < adblock);
        assert!(adblock < geosite);
        assert!(geosite < geosite_cn);
        assert!(geosite_cn < game_cdn);
        assert!(game_cdn < direct_rule);
        assert!(direct_rule < fallback);
        assert_eq!(filter.last().map(String::as_str), Some("MATCH,fake-ip"));
        assert_eq!(
            filter
                .iter()
                .filter(|r| r.as_str() == "MATCH,fake-ip")
                .count(),
            1
        );
    }

    #[test]
    fn real_ip_group_suffix_appends_group_to_proxy_dns_and_policy() {
        let profile = profile();
        let graph = graph::analyze(&profile);
        let mut cfg = base_cfg();
        cfg.dns.real_ip_proxy_mode = "group_suffix".into();
        let overrides = vec![OverrideRule {
            action: OverrideAction::Allow,
            domain: "allow.example".into(),
            target_group: None,
        }];
        let outcome = compile_dns(
            &profile,
            profile
                .as_mapping()
                .and_then(|m| map_get(m, "dns"))
                .and_then(Value::as_mapping),
            &cfg,
            &graph,
            &overrides,
            None,
        );
        let dns_map = outcome.dns.as_mapping().unwrap();
        let nameserver = match map_get(dns_map, "nameserver") {
            Some(Value::Sequence(s)) => s
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect::<Vec<_>>(),
            _ => panic!("nameserver missing"),
        };
        assert_eq!(
            nameserver,
            vec![
                "https://1.1.1.1/dns-query#Proxy",
                "https://8.8.8.8/dns-query#Proxy"
            ]
        );
        let policy = outcome.preview.nameserver_policy;
        assert_eq!(
            policy
                .get("rule-set:chord_adblock_anti_ad")
                .and_then(|v| v.as_str()),
            Some("rcode://name_error")
        );
        assert_eq!(
            policy.get("rule-set:geosite_cn"),
            Some(&JsonValue::Array(vec![JsonValue::String(
                "https://223.5.5.5/dns-query".into()
            )]))
        );
        assert_eq!(
            policy.get("+.allow.example"),
            Some(&JsonValue::Array(vec![
                JsonValue::String("https://1.1.1.1/dns-query#Proxy".into()),
                JsonValue::String("https://8.8.8.8/dns-query#Proxy".into()),
            ]))
        );
        assert_eq!(
            block_action_to_rcode_for_core("nxdomain", "concord"),
            "rcode://name_error"
        );
        assert_eq!(
            block_action_to_rcode_for_core("nxdomain", "mihomo"),
            "rcode://nxdomain"
        );
        assert!(!dns_map.contains_key(Value::String("respect-rules".into())));
        // Chord always pins concord DNS listener to loopback core_dns_port so LAN
        // queries always pass through the chord-helper tap on :1053.
        assert_eq!(
            map_get(dns_map, "listen").and_then(Value::as_str),
            Some("127.0.0.1:1054")
        );
    }

    #[test]
    fn respect_rules_mode_sets_flag_and_does_not_append_suffix() {
        let profile = profile();
        let graph = graph::analyze(&profile);
        let mut cfg = base_cfg();
        cfg.dns.real_ip_proxy_mode = "respect_rules".into();
        let outcome = compile_dns(&profile, None, &cfg, &graph, &[], None);
        let dns_map = outcome.dns.as_mapping().unwrap();
        assert_eq!(
            map_get(dns_map, "respect-rules").and_then(Value::as_bool),
            Some(true)
        );
        let nameserver = match map_get(dns_map, "nameserver") {
            Some(Value::Sequence(s)) => s
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect::<Vec<_>>(),
            _ => panic!("nameserver missing"),
        };
        assert_eq!(
            nameserver,
            vec![
                "https://1.1.1.1/dns-query",
                "https://8.8.8.8/dns-query"
            ]
        );
    }

    #[test]
    fn missing_override_group_falls_back_to_match_target() {
        let profile = profile();
        let graph = graph::analyze(&profile);
        let over = OverrideRule {
            action: OverrideAction::Proxy,
            domain: "x.example".into(),
            target_group: Some("DoesNotExist".into()),
        };
        let mut warnings = Vec::new();
        let target = resolve_override_group(&over, &graph, Some("Proxy"), &mut warnings);
        assert_eq!(target, "Proxy");
        assert!(warnings.iter().any(|w| w.contains("DoesNotExist")));
    }

    #[test]
    fn default_proxy_group_fallbacks() {
        let mut graph_info = GraphInfo {
            groups: vec!["G1".into(), "G2".into()],
            match_target: Some("G2".into()),
            ..Default::default()
        };
        let mut cfg = base_cfg();
        let mut warnings = Vec::new();
        assert_eq!(
            resolve_default_proxy_group(&cfg, &graph_info, &mut warnings).as_deref(),
            Some("G2")
        );
        cfg.dns.default_proxy_group = "G1".into();
        assert_eq!(
            resolve_default_proxy_group(&cfg, &graph_info, &mut warnings).as_deref(),
            Some("G1")
        );
        cfg.dns.default_proxy_group = "Missing".into();
        assert_eq!(
            resolve_default_proxy_group(&cfg, &graph_info, &mut warnings).as_deref(),
            Some("G2")
        );
        assert!(warnings.iter().any(|w| w.contains("Missing")));
        graph_info.match_target = None;
        assert_eq!(
            resolve_default_proxy_group(&cfg, &graph_info, &mut warnings).as_deref(),
            Some("G1")
        );
    }

    #[test]
    fn manual_dirty_lock_keeps_manual_dns_fields() {
        let profile = profile();
        let graph = graph::analyze(&profile);
        let mut cfg = base_cfg();
        cfg.dns.manual_dirty = "1".into();
        cfg.dns.fake_ip_filter = Some(vec![
            "DOMAIN-SUFFIX,manual.example,real-ip".into(),
            "MATCH,fake-ip".into(),
        ]);
        let mut policy = JsonMap::new();
        policy.insert(
            "rule-set:manual".into(),
            JsonValue::String("rcode://refused".into()),
        );
        cfg.dns.nameserver_policy = Some(policy);
        let overrides = vec![OverrideRule {
            action: OverrideAction::Block,
            domain: "ignored.example".into(),
            target_group: None,
        }];
        let outcome = compile_dns(&profile, None, &cfg, &graph, &overrides, None);
        assert_eq!(
            outcome.preview.fake_ip_filter,
            vec![
                "DOMAIN-SUFFIX,manual.example,real-ip",
                "MATCH,fake-ip"
            ]
        );
        assert_eq!(
            outcome
                .preview
                .nameserver_policy
                .get("rule-set:manual")
                .and_then(|v| v.as_str()),
            Some("rcode://refused")
        );
        assert!(!outcome
            .preview
            .nameserver_policy
            .contains_key("rule-set:chord_adblock_anti_ad"));
    }

    #[test]
    fn block_override_gets_rcode_nameserver_policy() {
        let profile = profile();
        let graph = graph::analyze(&profile);
        let cfg = base_cfg();
        let overrides = vec![OverrideRule {
            action: OverrideAction::Block,
            domain: "ads.example".into(),
            target_group: None,
        }];
        let outcome = compile_dns(&profile, None, &cfg, &graph, &overrides, None);
        assert_eq!(
            outcome
                .preview
                .nameserver_policy
                .get("+.ads.example")
                .and_then(|v| v.as_str()),
            Some("rcode://name_error")
        );
    }

    #[test]
    fn allow_override_wins_over_adblock_policy() {
        let profile = profile();
        let graph = graph::analyze(&profile);
        let cfg = base_cfg();
        let overrides = vec![OverrideRule {
            action: OverrideAction::Allow,
            domain: "good.example".into(),
            target_group: None,
        }];
        let outcome = compile_dns(&profile, None, &cfg, &graph, &overrides, None);
        // explicit key present to bypass rule-set:chord_adblock_anti_ad
        assert!(outcome
            .preview
            .nameserver_policy
            .contains_key("+.good.example"));
        assert!(outcome
            .preview
            .nameserver_policy
            .contains_key("rule-set:chord_adblock_anti_ad"));
        assert!(outcome
            .preview
            .fake_ip_filter
            .contains(&"DOMAIN-SUFFIX,good.example,fake-ip".to_string()));
    }

    #[test]
    fn parse_domain_specs() {
        assert_eq!(
            parse_domain_spec("example.com"),
            Some(DomainMatcher::Suffix("example.com".into()))
        );
        assert_eq!(
            parse_domain_spec("+.example.com"),
            Some(DomainMatcher::Suffix("example.com".into()))
        );
        assert_eq!(
            parse_domain_spec("full:exact.example"),
            Some(DomainMatcher::Exact("exact.example".into()))
        );
        assert_eq!(
            parse_domain_spec("keyword:tracker"),
            Some(DomainMatcher::Keyword("tracker".into()))
        );
        assert_eq!(parse_domain_spec("   "), None);
    }

    #[test]
    fn redir_host_omits_fake_ip_filter_and_maps_profile_direct_domains() {
        let profile = profile();
        let graph = graph::analyze(&profile);
        let mut cfg = base_cfg();
        cfg.dns.enhanced_mode = "redir-host".into();
        let outcome = compile_dns(&profile, None, &cfg, &graph, &[], None);
        let dns_map = outcome.dns.as_mapping().unwrap();
        assert_eq!(
            map_get(dns_map, "enhanced-mode").and_then(Value::as_str),
            Some("redir-host")
        );
        assert!(map_get(dns_map, "fake-ip-filter").is_none());
        assert!(map_get(dns_map, "fake-ip-range").is_none());
        assert!(map_get(dns_map, "fake-ip-filter-mode").is_none());
        assert!(outcome.preview.fake_ip_filter.is_empty());
        // Profile DIRECT domain rules are mapped into nameserver-policy for direct DNS resolution.
        assert!(outcome
            .preview
            .nameserver_policy
            .contains_key("+.corp.example"));
        assert!(outcome
            .preview
            .nameserver_policy
            .contains_key("+.direct-rule.example"));
    }
}
