use serde_json::{Map, Value as JsonValue};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct ChordConfig {
    pub global: GlobalConfig,
    pub proxy: ProxyConfig,
    pub dns: DnsConfig,
    pub adblock: AdblockConfig,
    pub tailscale: TailscaleConfig,
    pub overrides: Vec<OverrideRule>,
    pub addons: AddonConfig,
}

/// Origin of a generated rule, surfaced in `rule_preview`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuleSource {
    UserOverride,
    Addon,
    Adblock,
    ProfileBuiltin,
    SystemDefault,
}

impl RuleSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::UserOverride => "user_override",
            Self::Addon => "addon",
            Self::Adblock => "adblock",
            Self::ProfileBuiltin => "profile_builtin",
            Self::SystemDefault => "system_default",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct AddonConfig {
    pub overrides: Vec<OverrideRule>,
    pub hosts: Vec<AddonHost>,
    /// Pure provider objects merged into compiled `proxy-providers:`.
    pub proxy_providers: Vec<(String, JsonValue)>,
    /// Proxy-group objects merged/replaced by `name` into compiled `proxy-groups:`.
    pub proxy_groups_append: Vec<JsonValue>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddonHost {
    pub domain: String,
    pub targets: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct SourcedOverride {
    pub rule: OverrideRule,
    pub source: RuleSource,
}

#[derive(Debug, Clone)]
pub struct GlobalConfig {
    pub enabled: bool,
    pub core: String,
    pub profile: String,
    pub log_level: String,
    pub api_listen: String,
    pub api_secret: String,
    pub external_ui_enabled: bool,
    pub helper_api_listen: String,
    pub home_dir: String,
    pub run_dir: String,
    pub routing_mark: String,
    pub github_mirror: String,
}

impl GlobalConfig {
    pub fn normalize_core(raw: &str) -> &'static str {
        match raw.trim().to_ascii_lowercase().as_str() {
            "mihomo" | "clash-meta" | "clash.meta" => "mihomo",
            _ => "concord",
        }
    }

    pub fn is_mihomo(&self) -> bool {
        Self::normalize_core(&self.core) == "mihomo"
    }
}

#[derive(Debug, Clone)]
pub struct ProxyConfig {
    pub mode: String,
    pub tcp_mode: String,
    pub udp_mode: String,
    pub redir_port: String,
    pub tproxy_port: String,
    pub mixed_port: String,
    pub ipv4_proxy: bool,
    pub ipv6_proxy: bool,
    pub china_ip_bypass: bool,
    pub sniffer: bool,
    pub router_proxy: bool,
    #[allow(dead_code)]
    pub bypass_cgroups: Vec<String>,
    pub access_control_mode: String,
    pub tproxy_mark: String,
    pub tproxy_table: String,
}

#[derive(Debug, Clone)]
pub struct DnsConfig {
    pub access_mode: String,
    pub tap_port: String,
    pub core_dns_port: String,
    pub dnsmasq_backup_port: String,
    /// "managed" (dual-axis auto compiler) or "passthrough" (keep profile DNS)
    pub mode: String,
    /// "fake-ip" or "redir-host"
    pub enhanced_mode: String,
    pub rule_mode: String,
    /// "0" = auto-derived DNS allowed, "1" = manual DNS lock
    pub manual_dirty: String,
    pub fake_ip_range: String,
    pub ipv6_dns: bool,
    pub auto_isp_dns: bool,
    pub direct_dns: Vec<String>,
    pub proxy_dns: Vec<String>,
    /// "group_suffix" or "respect_rules"
    pub real_ip_proxy_mode: String,
    pub default_proxy_group: String,
    pub local_domain: String,
    /// Optional UCI manual fields written by `import_auto_dns`
    pub fake_ip_filter: Option<Vec<String>>,
    pub nameserver_policy: Option<Map<String, JsonValue>>,
}

#[derive(Debug, Clone)]
pub struct AdblockConfig {
    pub enabled: bool,
    pub block_action: String,
    pub auto_update: bool,
    pub update_interval_hours: u32,
    pub presets: Vec<String>,
    /// Raw `adblock.custom_mrs` entries: local `/.../x.mrs` paths or
    /// `https://...` URLs (optionally `name|https://...`).
    pub custom_mrs: Vec<String>,
    pub ring_capacity: usize,
}

#[derive(Debug, Clone)]
pub struct TailscaleConfig {
    pub enabled: bool,
    pub hostname: String,
    pub auth_key: String,
    pub control_url: String,
    pub state_dir: String,
    pub ephemeral: bool,
    pub accept_routes: bool,
    pub exit_node: String,
    pub exit_node_allow_lan_access: bool,
    pub dialer_proxy: String,
    pub interface_name: String,
    pub routing_mark: String,
    pub inbound_tcp: Vec<String>,
    pub inbound_udp: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomMrsRule {
    pub provider_name: String,
    pub path: String,
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OverrideAction {
    Direct,
    Proxy,
    Block,
    Allow,
}

impl OverrideAction {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "direct" | "dir" => Some(Self::Direct),
            "proxy" | "prox" => Some(Self::Proxy),
            "block" | "reject" => Some(Self::Block),
            "allow" | "whitelist" => Some(Self::Allow),
            _ => None,
        }
    }

    #[allow(dead_code)]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::Proxy => "proxy",
            Self::Block => "block",
            Self::Allow => "allow",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverrideRule {
    pub action: OverrideAction,
    pub domain: String,
    pub target_group: Option<String>,
}

impl Default for GlobalConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            core: "concord".into(),
            profile: String::new(),
            log_level: "warning".into(),
            api_listen: "0.0.0.0:9090".into(),
            api_secret: String::new(),
            external_ui_enabled: true,
            helper_api_listen: "127.0.0.1:1058".into(),
            home_dir: "/tmp/chord/home".into(),
            run_dir: "/tmp/chord/run".into(),
            routing_mark: "9011".into(),
            github_mirror: String::new(),
        }
    }
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self {
            mode: "redirect".into(),
            tcp_mode: "redirect".into(),
            udp_mode: "disabled".into(),
            redir_port: "7891".into(),
            tproxy_port: "7892".into(),
            mixed_port: "7890".into(),
            ipv4_proxy: true,
            ipv6_proxy: true,
            china_ip_bypass: true,
            sniffer: true,
            router_proxy: true,
            bypass_cgroups: Vec::new(),
            access_control_mode: "all".into(),
            tproxy_mark: "0x2334".into(),
            tproxy_table: "233".into(),
        }
    }
}

impl Default for DnsConfig {
    fn default() -> Self {
        Self {
            access_mode: "dnat".into(),
            tap_port: "1053".into(),
            core_dns_port: "1054".into(),
            dnsmasq_backup_port: "5354".into(),
            mode: "managed".into(),
            enhanced_mode: "fake-ip".into(),
            rule_mode: "auto".into(),
            manual_dirty: "0".into(),
            fake_ip_range: "198.18.0.1/16".into(),
            ipv6_dns: true,
            auto_isp_dns: true,
            direct_dns: Vec::new(),
            proxy_dns: Vec::new(),
            real_ip_proxy_mode: "group_suffix".into(),
            default_proxy_group: String::new(),
            local_domain: "lan".into(),
            fake_ip_filter: None,
            nameserver_policy: None,
        }
    }
}

impl Default for AdblockConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            block_action: "nxdomain".into(),
            auto_update: true,
            update_interval_hours: 24,
            presets: vec!["anti_ad".into()],
            custom_mrs: Vec::new(),
            ring_capacity: 2000,
        }
    }
}

impl Default for TailscaleConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            hostname: String::new(),
            auth_key: String::new(),
            control_url: String::new(),
            state_dir: "tsnet".into(),
            ephemeral: false,
            accept_routes: false,
            exit_node: String::new(),
            exit_node_allow_lan_access: false,
            dialer_proxy: String::new(),
            interface_name: String::new(),
            routing_mark: String::new(),
            inbound_tcp: Vec::new(),
            inbound_udp: Vec::new(),
        }
    }
}

impl Default for ChordConfig {
    fn default() -> Self {
        Self {
            global: GlobalConfig::default(),
            proxy: ProxyConfig::default(),
            dns: DnsConfig::default(),
            adblock: AdblockConfig::default(),
            tailscale: TailscaleConfig::default(),
            overrides: Vec::new(),
            addons: AddonConfig::default(),
        }
    }
}

impl ChordConfig {
    pub fn from_json_str(s: &str) -> Result<Self, String> {
        let v: JsonValue =
            serde_json::from_str(s).map_err(|e| format!("invalid config JSON: {e}"))?;
        Self::from_json_value(&v)
    }

    pub fn from_json_value(v: &JsonValue) -> Result<Self, String> {
        let mut sections = Vec::new();
        collect_sections(v, &mut sections);

        let mut cfg = Self::default();
        let mut seen_global = false;
        let mut seen_proxy = false;
        let mut seen_dns = false;
        let mut seen_adblock = false;
        let mut seen_tailscale = false;

        for sec in sections {
            let name = sec.name.to_ascii_lowercase();
            let stype = sec.section_type.to_ascii_lowercase();
            let opts = &sec.options;

            let is_override = name == "override"
                || name == "overrides"
                || name.starts_with("override")
                || stype == "override"
                || stype == "overrides";

            if is_override {
                parse_override_section(opts, &mut cfg.overrides);
                continue;
            }

            if !seen_global && (name == "global" || stype == "global") {
                cfg.global = parse_global(opts);
                seen_global = true;
            } else if !seen_proxy && (name == "proxy" || stype == "proxy") {
                cfg.proxy = parse_proxy(opts);
                seen_proxy = true;
            } else if !seen_dns && (name == "dns" || stype == "dns") {
                cfg.dns = parse_dns(opts);
                seen_dns = true;
            } else if !seen_adblock && (name == "adblock" || stype == "adblock") {
                cfg.adblock = parse_adblock(opts);
                seen_adblock = true;
            } else if !seen_tailscale && (name == "tailscale" || stype == "tailscale") {
                cfg.tailscale = parse_tailscale(opts);
                seen_tailscale = true;
            }
        }

        Ok(cfg)
    }

    pub fn adblock_rule_sets(&self) -> Vec<String> {
        if !self.adblock.enabled {
            return Vec::new();
        }
        let mut out = Vec::new();
        for entry in self.adblock_preset_entries() {
            if !out.iter().any(|x: &String| x == &entry.provider_name) {
                out.push(entry.provider_name);
            }
        }
        for entry in self.custom_mrs_entries() {
            if !out.iter().any(|x: &String| x == &entry.provider_name) {
                out.push(entry.provider_name);
            }
        }
        out
    }

    /// Resolve `adblock.preset` entries into deterministic `chord_adblock_<slug>`
    /// rule-provider definitions so they never collide with user profile providers
    /// such as `anti_ad`. Must stay in sync with `geo.uc`'s preset downloader.
    pub fn adblock_preset_entries(&self) -> Vec<AdblockPresetRule> {
        if !self.adblock.enabled {
            return Vec::new();
        }
        let mut out: Vec<AdblockPresetRule> = Vec::new();
        for raw in &self.adblock.presets {
            let preset = raw.trim();
            if preset.is_empty()
                || preset.contains("..")
                || preset.contains('/')
                || preset.contains('\\')
            {
                continue;
            }
            let slug = safe_slug(preset);
            let provider_name = if slug.starts_with("chord_adblock_") {
                slug
            } else {
                format!("chord_adblock_{slug}")
            };
            if out.iter().any(|x| x.provider_name == provider_name) {
                continue;
            }
            let remote = resolve_adblock_preset_remote(preset);
            let raw_url = format!(
                "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/{remote}.mrs"
            );
            let url = apply_github_mirror(&raw_url, &self.global.github_mirror);
            out.push(AdblockPresetRule {
                preset: preset.to_string(),
                provider_name,
                path: format!("./geodata/{preset}.mrs"),
                url,
            });
        }
        out
    }

    /// Resolve `adblock.custom_mrs` entries into deterministic rule-provider
    /// definitions. Must stay in sync with `geo.uc`'s custom `.mrs` downloader.
    pub fn custom_mrs_entries(&self) -> Vec<CustomMrsRule> {
        if !self.adblock.enabled {
            return Vec::new();
        }
        let mut out: Vec<CustomMrsRule> = Vec::new();
        for raw in &self.adblock.custom_mrs {
            let entry = raw.trim();
            if entry.is_empty() {
                continue;
            }
            let parsed = if entry.starts_with('/') {
                if !is_valid_local_mrs_path(entry) {
                    None
                } else {
                    let stem = strip_mrs_suffix(entry.rsplit('/').next().unwrap_or(entry));
                    let slug = safe_slug(stem);
                    let path = entry
                        .strip_prefix("/etc/chord/geodata/")
                        .map(|rel| format!("./geodata/{rel}"))
                        .unwrap_or_else(|| entry.to_string());
                    Some(CustomMrsRule {
                        provider_name: format!("custom_{slug}"),
                        path,
                        url: None,
                    })
                }
            } else if let Some((name, url)) = split_named_url(entry) {
                let slug = safe_slug(name);
                Some(CustomMrsRule {
                    provider_name: format!("custom_{slug}"),
                    path: format!("./geodata/custom_{slug}.mrs"),
                    url: Some(url.to_string()),
                })
            } else if is_valid_https_mrs_url(entry) {
                let base = custom_url_basename(entry);
                let slug = safe_slug(base);
                Some(CustomMrsRule {
                    provider_name: format!("custom_{slug}"),
                    path: format!("./geodata/custom_{slug}.mrs"),
                    url: Some(entry.to_string()),
                })
            } else {
                None
            };
            if let Some(rule) = parsed {
                if !out
                    .iter()
                    .any(|x| x.provider_name == rule.provider_name)
                {
                    out.push(rule);
                }
            }
        }
        out
    }

    pub fn manual_dns_locked(&self) -> bool {
        parse_bool(&self.dns.manual_dirty)
    }

    /// Load addon drop-in JSON files from `dir` into `self.addons`.
    pub fn load_addons(&mut self, dir: &Path) {
        self.addons = load_addons_from_dir(dir);
    }

    /// UCI overrides tagged as `user_override`, followed by addon overrides.
    pub fn merged_overrides(&self, user_overrides: &[OverrideRule]) -> Vec<SourcedOverride> {
        let mut out = Vec::with_capacity(user_overrides.len() + self.addons.overrides.len());
        for rule in user_overrides {
            out.push(SourcedOverride {
                rule: rule.clone(),
                source: RuleSource::UserOverride,
            });
        }
        for rule in &self.addons.overrides {
            out.push(SourcedOverride {
                rule: rule.clone(),
                source: RuleSource::Addon,
            });
        }
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdblockPresetRule {
    pub preset: String,
    pub provider_name: String,
    pub path: String,
    pub url: String,
}

fn resolve_adblock_preset_remote(preset: &str) -> &str {
    match preset {
        "anti_ad" | "anti-ad" | "adblock" | "ads" | "adguard" => "category-ads-all",
        other => other,
    }
}

fn apply_github_mirror(url: &str, mirror: &str) -> String {
    let m = mirror.trim();
    if m.is_empty() || !m.starts_with("https://") {
        return url.to_string();
    }
    if !(url.starts_with("https://github.com/")
        || url.starts_with("https://raw.githubusercontent.com/"))
    {
        return url.to_string();
    }
    if m.contains("{url}") {
        return m.replace("{url}", url);
    }
    let trimmed = m.trim_end_matches('/');
    if trimmed.is_empty() {
        return url.to_string();
    }
    format!("{trimmed}/{url}")
}

/// Deterministic filesystem/provider slug shared with `chord/files/lib/geo.uc`.
/// Lowercases ASCII alphanumerics, collapses every other character to `_`,
/// trims trailing `_`, caps at 64 chars, and falls back to `custom`.
pub fn safe_slug(input: &str) -> String {
    let mut out = String::new();
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            if out.len() >= 64 {
                break;
            }
        } else if !out.is_empty() && !out.ends_with('_') {
            out.push('_');
            if out.len() >= 64 {
                break;
            }
        }
    }
    while out.ends_with('_') {
        out.pop();
    }
    if out.is_empty() {
        "custom".to_string()
    } else {
        out
    }
}

fn is_valid_local_mrs_path(s: &str) -> bool {
    if !s.starts_with('/') || s.len() > 1024 || s.chars().any(char::is_whitespace) {
        return false;
    }
    if !s.to_ascii_lowercase().ends_with(".mrs") {
        return false;
    }
    if s.split('/').any(|seg| seg == ".." || seg == ".") {
        return false;
    }
    s.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'))
}

fn is_valid_https_mrs_url(s: &str) -> bool {
    if s.len() > 1024 || s.chars().any(char::is_whitespace) {
        return false;
    }
    let lower = s.to_ascii_lowercase();
    if !lower.starts_with("https://") {
        return false;
    }
    let no_frag = lower.split('#').next().unwrap_or(&lower);
    let no_query = no_frag.split('?').next().unwrap_or(no_frag);
    no_query.ends_with(".mrs")
}

fn split_named_url(entry: &str) -> Option<(&str, &str)> {
    if entry.to_ascii_lowercase().starts_with("https://") {
        return None;
    }
    let (name, rest) = entry.split_once('|')?;
    let name = name.trim();
    let url = rest.trim();
    let valid_name = !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ' '));
    if !valid_name || !is_valid_https_mrs_url(url) {
        return None;
    }
    Some((name, url))
}

fn strip_mrs_suffix(s: &str) -> &str {
    let lower = s.to_ascii_lowercase();
    if lower.ends_with(".mrs") {
        &s[..s.len() - 4]
    } else {
        s
    }
}

fn custom_url_basename(url: &str) -> &str {
    let no_frag = url.split('#').next().unwrap_or(url);
    let no_query = no_frag.split('?').next().unwrap_or(no_frag);
    let seg = no_query.rsplit('/').next().unwrap_or("");
    let stem = strip_mrs_suffix(seg);
    if stem.is_empty() {
        "custom"
    } else {
        stem
    }
}

pub fn load_addons_from_dir(dir: &Path) -> AddonConfig {
    let mut out = AddonConfig::default();
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return out,
    };
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.to_ascii_lowercase().ends_with(".json") {
            continue;
        }
        files.push((name, path));
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));

    for (name, path) in files {
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(e) => {
                out.warnings
                    .push(format!("addon file {name} skipped: unable to read: {e}"));
                continue;
            }
        };
        let value: JsonValue = match serde_json::from_str(text.trim_start_matches('\u{FEFF}')) {
            Ok(value) => value,
            Err(e) => {
                out.warnings
                    .push(format!("addon file {name} skipped: invalid JSON: {e}"));
                continue;
            }
        };
        parse_addon_document(&value, &name, &mut out);
    }
    out
}

fn parse_addon_document(value: &JsonValue, name: &str, out: &mut AddonConfig) {
    let Some(obj) = value.as_object() else {
        out.warnings
            .push(format!("addon file {name} skipped: root must be a JSON object"));
        return;
    };

    if let Some(v) = obj.get("overrides") {
        match v {
            JsonValue::Null => {}
            JsonValue::Array(items) => {
                for item in items {
                    parse_addon_override(item, name, out);
                }
            }
            _ => out
                .warnings
                .push(format!("addon file {name}: 'overrides' must be an array")),
        }
    }

    if let Some(v) = obj.get("hosts") {
        match v {
            JsonValue::Null => {}
            JsonValue::Object(map) => {
                for (domain, targets) in map {
                    parse_addon_host(domain, targets, name, out);
                }
            }
            _ => out
                .warnings
                .push(format!("addon file {name}: 'hosts' must be an object")),
        }
    }

    if let Some(v) = obj.get("proxy_providers") {
        match v {
            JsonValue::Null => {}
            JsonValue::Object(map) => {
                for (provider_name, provider) in map {
                    let pname = provider_name.trim();
                    if pname.is_empty() || !provider.is_object() {
                        out.warnings.push(format!(
                            "addon file {name}: invalid proxy_providers entry '{provider_name}'"
                        ));
                        continue;
                    }
                    out.proxy_providers.push((pname.to_string(), provider.clone()));
                }
            }
            JsonValue::Array(items) => {
                for item in items {
                    let Some(item_obj) = item.as_object() else {
                        out.warnings.push(format!(
                            "addon file {name}: proxy_providers entry must be an object"
                        ));
                        continue;
                    };
                    let pname = item_obj
                        .get("name")
                        .and_then(JsonValue::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let Some(pname) = pname else {
                        out.warnings.push(format!(
                            "addon file {name}: proxy_providers entry missing name"
                        ));
                        continue;
                    };
                    let mut provider = item_obj.clone();
                    provider.remove("name");
                    out.proxy_providers
                        .push((pname.to_string(), JsonValue::Object(provider)));
                }
            }
            _ => out.warnings.push(format!(
                "addon file {name}: 'proxy_providers' must be an object or array"
            )),
        }
    }

    if let Some(v) = obj.get("proxy_groups_append") {
        match v {
            JsonValue::Null => {}
            JsonValue::Array(items) => {
                for item in items {
                    let Some(item_obj) = item.as_object() else {
                        out.warnings.push(format!(
                            "addon file {name}: proxy_groups_append entry must be an object"
                        ));
                        continue;
                    };
                    let gname = item_obj
                        .get("name")
                        .and_then(JsonValue::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    if gname.is_none() {
                        out.warnings.push(format!(
                            "addon file {name}: proxy_groups_append entry missing name"
                        ));
                        continue;
                    }
                    out.proxy_groups_append.push(item.clone());
                }
            }
            JsonValue::Object(map) => {
                for (gname, group) in map {
                    let gname = gname.trim();
                    if gname.is_empty() || !group.is_object() {
                        out.warnings.push(format!(
                            "addon file {name}: invalid proxy_groups_append entry '{gname}'"
                        ));
                        continue;
                    }
                    let mut group_obj = group.as_object().cloned().unwrap_or_default();
                    group_obj
                        .entry("name".to_string())
                        .or_insert_with(|| JsonValue::String(gname.to_string()));
                    out.proxy_groups_append
                        .push(JsonValue::Object(group_obj));
                }
            }
            _ => out.warnings.push(format!(
                "addon file {name}: 'proxy_groups_append' must be an array or object"
            )),
        }
    }
}

fn parse_addon_override(value: &JsonValue, name: &str, out: &mut AddonConfig) {
    let Some(obj) = value.as_object() else {
        out.warnings
            .push(format!("addon file {name}: override entry must be an object"));
        return;
    };
    let action_str = obj
        .get("action")
        .and_then(JsonValue::as_str)
        .unwrap_or("");
    let Some(action) = OverrideAction::parse(action_str) else {
        out.warnings.push(format!(
            "addon file {name}: invalid override action '{action_str}'"
        ));
        return;
    };
    let domain = obj
        .get("domain")
        .and_then(JsonValue::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let Some(domain) = domain else {
        out.warnings
            .push(format!("addon file {name}: override entry missing domain"));
        return;
    };
    let target_group = obj
        .get("target_group")
        .and_then(JsonValue::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    out.overrides.push(OverrideRule {
        action,
        domain: domain.to_string(),
        target_group,
    });
}

fn parse_addon_host(domain: &str, value: &JsonValue, name: &str, out: &mut AddonConfig) {
    let domain = domain.trim().trim_end_matches('.').to_ascii_lowercase();
    if domain.is_empty() {
        return;
    }
    let mut targets: Vec<String> = Vec::new();
    match value {
        JsonValue::String(s) => {
            let t = s.trim();
            if !t.is_empty() {
                targets.push(t.to_string());
            }
        }
        JsonValue::Array(arr) => {
            for item in arr {
                let Some(s) = item.as_str() else {
                    continue;
                };
                let t = s.trim();
                if !t.is_empty() && !targets.iter().any(|x| x == t) {
                    targets.push(t.to_string());
                }
            }
        }
        _ => {
            out.warnings
                .push(format!("addon file {name}: invalid host target for '{domain}'"));
            return;
        }
    }
    if targets.is_empty() {
        return;
    }
    if let Some(existing) = out.hosts.iter_mut().find(|h| h.domain == domain) {
        for t in targets {
            if !existing.targets.iter().any(|x| x == &t) {
                existing.targets.push(t);
            }
        }
    } else {
        out.hosts.push(AddonHost { domain, targets });
    }
}

#[derive(Debug, Clone)]
struct RawSection {
    name: String,
    section_type: String,
    options: Map<String, JsonValue>,
}

fn scalar_to_string(v: &JsonValue) -> Option<String> {
    match v {
        JsonValue::String(s) => Some(s.clone()),
        JsonValue::Number(n) => Some(n.to_string()),
        JsonValue::Bool(b) => Some(if *b { "1".into() } else { "0".into() }),
        _ => None,
    }
}

fn parse_bool(s: &str) -> bool {
    matches!(
        s.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on" | "enabled"
    )
}

fn get_str(opts: &Map<String, JsonValue>, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(v) = opts.get(*k) {
            if let Some(s) = scalar_to_string(v) {
                return Some(s);
            }
        }
    }
    None
}

fn get_bool_or(opts: &Map<String, JsonValue>, keys: &[&str], default: bool) -> bool {
    match get_str(opts, keys) {
        Some(s) => parse_bool(&s),
        None => default,
    }
}

fn get_list(opts: &Map<String, JsonValue>, keys: &[&str]) -> Vec<String> {
    for k in keys {
        if let Some(v) = opts.get(*k) {
            match v {
                JsonValue::Array(arr) => {
                    let mut out = Vec::new();
                    for item in arr {
                        if let Some(s) = scalar_to_string(item) {
                            let s = s.trim();
                            if !s.is_empty() {
                                out.push(s.to_string());
                            }
                        }
                    }
                    return out;
                }
                JsonValue::String(s) => {
                    let trimmed = s.trim();
                    if trimmed.is_empty() {
                        return Vec::new();
                    }
                    if trimmed.starts_with('[') {
                        if let Ok(JsonValue::Array(arr)) =
                            serde_json::from_str::<JsonValue>(trimmed)
                        {
                            let mut out = Vec::new();
                            for item in arr {
                                if let Some(s) = scalar_to_string(&item) {
                                    let s = s.trim();
                                    if !s.is_empty() {
                                        out.push(s.to_string());
                                    }
                                }
                            }
                            return out;
                        }
                    }
                    if trimmed.contains('\n') {
                        return trimmed
                            .lines()
                            .map(str::trim)
                            .filter(|l| !l.is_empty() && !l.starts_with('#'))
                            .map(str::to_string)
                            .collect();
                    }
                    return vec![trimmed.to_string()];
                }
                _ => {
                    if let Some(s) = scalar_to_string(v) {
                        if !s.trim().is_empty() {
                            return vec![s.trim().to_string()];
                        }
                    }
                    return Vec::new();
                }
            }
        }
    }
    Vec::new()
}

fn parse_u32(s: Option<String>, default: u32) -> u32 {
    s.and_then(|v| v.trim().parse::<u32>().ok()).unwrap_or(default)
}

fn parse_usize(s: Option<String>, default: usize) -> usize {
    s.and_then(|v| v.trim().parse::<usize>().ok())
        .filter(|v| *v > 0)
        .unwrap_or(default)
}

fn parse_global(opts: &Map<String, JsonValue>) -> GlobalConfig {
    let d = GlobalConfig::default();
    GlobalConfig {
        enabled: get_bool_or(opts, &["enabled"], d.enabled),
        core: GlobalConfig::normalize_core(
            &get_str(opts, &["core"]).unwrap_or(d.core),
        ).into(),
        profile: get_str(opts, &["profile"]).unwrap_or(d.profile),
        log_level: get_str(opts, &["log_level"]).unwrap_or(d.log_level),
        api_listen: get_str(opts, &["api_listen"]).unwrap_or(d.api_listen),
        api_secret: get_str(opts, &["api_secret"]).unwrap_or(d.api_secret),
        external_ui_enabled: get_bool_or(
            opts,
            &["external_ui_enabled"],
            d.external_ui_enabled,
        ),
        helper_api_listen: get_str(opts, &["helper_api_listen"]).unwrap_or(d.helper_api_listen),
        home_dir: get_str(opts, &["home_dir"]).unwrap_or(d.home_dir),
        run_dir: get_str(opts, &["run_dir"]).unwrap_or(d.run_dir),
        routing_mark: get_str(opts, &["routing_mark"]).unwrap_or(d.routing_mark),
        github_mirror: get_str(opts, &["github_mirror"]).unwrap_or(d.github_mirror),
    }
}

fn parse_proxy(opts: &Map<String, JsonValue>) -> ProxyConfig {
    let d = ProxyConfig::default();
    let legacy_mode = get_str(opts, &["mode"])
        .unwrap_or_else(|| d.mode.clone())
        .trim()
        .to_ascii_lowercase();
    let legacy_tproxy = legacy_mode == "tproxy";

    let tcp_raw = get_str(opts, &["tcp_mode"])
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let tcp_mode = match tcp_raw.as_str() {
        "" => {
            if legacy_tproxy {
                "tproxy".to_string()
            } else {
                "redirect".to_string()
            }
        }
        "tproxy" | "redirect" | "disabled" => tcp_raw,
        _ => {
            if legacy_tproxy {
                "tproxy".to_string()
            } else {
                "redirect".to_string()
            }
        }
    };

    let udp_raw = get_str(opts, &["udp_mode"])
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let udp_mode = match udp_raw.as_str() {
        "" => {
            if legacy_tproxy {
                "tproxy".to_string()
            } else {
                "disabled".to_string()
            }
        }
        "tproxy" => "tproxy".to_string(),
        "disabled" => "disabled".to_string(),
        _ => {
            if legacy_tproxy {
                "tproxy".to_string()
            } else {
                "disabled".to_string()
            }
        }
    };

    ProxyConfig {
        mode: legacy_mode.clone(),
        tcp_mode,
        udp_mode,
        redir_port: get_str(opts, &["redir_port"]).unwrap_or(d.redir_port),
        tproxy_port: get_str(opts, &["tproxy_port"]).unwrap_or(d.tproxy_port),
        mixed_port: get_str(opts, &["mixed_port"]).unwrap_or(d.mixed_port),
        ipv4_proxy: get_bool_or(opts, &["ipv4_proxy"], d.ipv4_proxy),
        ipv6_proxy: get_bool_or(opts, &["ipv6_proxy"], d.ipv6_proxy),
        china_ip_bypass: get_bool_or(opts, &["china_ip_bypass"], d.china_ip_bypass),
        sniffer: get_bool_or(opts, &["sniffer"], d.sniffer),
        router_proxy: get_bool_or(opts, &["router_proxy"], d.router_proxy),
        bypass_cgroups: get_list(opts, &["bypass_cgroup", "bypass_cgroups"]),
        access_control_mode: get_str(opts, &["access_control_mode"])
            .unwrap_or(d.access_control_mode),
        tproxy_mark: get_str(opts, &["tproxy_mark"]).unwrap_or(d.tproxy_mark),
        tproxy_table: get_str(opts, &["tproxy_table"]).unwrap_or(d.tproxy_table),
    }
}

fn parse_dns(opts: &Map<String, JsonValue>) -> DnsConfig {
    let d = DnsConfig::default();
    DnsConfig {
        access_mode: get_str(opts, &["access_mode"]).unwrap_or(d.access_mode),
        tap_port: get_str(opts, &["tap_port"]).unwrap_or(d.tap_port),
        core_dns_port: get_str(opts, &["core_dns_port"]).unwrap_or(d.core_dns_port),
        dnsmasq_backup_port: get_str(opts, &["dnsmasq_backup_port"])
            .unwrap_or(d.dnsmasq_backup_port),
        mode: get_str(opts, &["mode"])
            .unwrap_or(d.mode)
            .trim()
            .to_ascii_lowercase(),
        enhanced_mode: get_str(opts, &["enhanced_mode"])
            .unwrap_or(d.enhanced_mode)
            .trim()
            .to_ascii_lowercase(),
        rule_mode: get_str(opts, &["rule_mode"]).unwrap_or(d.rule_mode),
        manual_dirty: get_str(opts, &["manual_dirty"]).unwrap_or(d.manual_dirty),
        fake_ip_range: get_str(opts, &["fake_ip_range"]).unwrap_or(d.fake_ip_range),
        ipv6_dns: get_bool_or(opts, &["ipv6_dns"], d.ipv6_dns),
        auto_isp_dns: get_bool_or(opts, &["auto_isp_dns"], d.auto_isp_dns),
        direct_dns: get_list(opts, &["direct_dns", "direct_domain_dns"]),
        proxy_dns: get_list(opts, &["proxy_dns"]),
        real_ip_proxy_mode: get_str(opts, &["real_ip_proxy_mode"])
            .unwrap_or(d.real_ip_proxy_mode)
            .trim()
            .to_ascii_lowercase(),
        default_proxy_group: get_str(opts, &["default_proxy_group"])
            .unwrap_or(d.default_proxy_group),
        local_domain: get_str(opts, &["local_domain"]).unwrap_or(d.local_domain),
        fake_ip_filter: parse_fake_ip_filter(opts),
        nameserver_policy: parse_nameserver_policy(opts),
    }
}

fn parse_fake_ip_filter(opts: &Map<String, JsonValue>) -> Option<Vec<String>> {
    let v = opts
        .get("fake_ip_filter")
        .or_else(|| opts.get("dns_fake_ip_filter"))
        .or_else(|| opts.get("manual_fake_ip_filter"))?;
    match v {
        JsonValue::Null => None,
        JsonValue::String(s) if s.trim().is_empty() => None,
        JsonValue::Array(arr) => {
            let mut out = Vec::new();
            for item in arr {
                if let Some(s) = scalar_to_string(item) {
                    let s = s.trim();
                    if !s.is_empty() {
                        out.push(s.to_string());
                    }
                }
            }
            Some(out)
        }
        JsonValue::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('[') {
                if let Ok(JsonValue::Array(arr)) = serde_json::from_str::<JsonValue>(trimmed) {
                    let out: Vec<String> = arr
                        .into_iter()
                        .filter_map(|item| scalar_to_string(&item))
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect();
                    return Some(out);
                }
            }
            Some(
                trimmed
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty() && !l.starts_with('#'))
                    .map(str::to_string)
                    .collect(),
            )
        }
        _ => scalar_to_string(v).map(|s| vec![s]),
    }
}

fn parse_nameserver_policy(opts: &Map<String, JsonValue>) -> Option<Map<String, JsonValue>> {
    let v = opts
        .get("nameserver_policy")
        .or_else(|| opts.get("dns_nameserver_policy"))
        .or_else(|| opts.get("manual_nameserver_policy"))?;
    policy_from_value(v)
}

fn policy_from_value(v: &JsonValue) -> Option<Map<String, JsonValue>> {
    match v {
        JsonValue::Null => None,
        JsonValue::Object(obj) => Some(obj.clone()),
        JsonValue::Array(arr) => {
            let mut map = Map::new();
            for item in arr {
                if let Some(s) = scalar_to_string(item) {
                    insert_policy_pair(&mut map, &s);
                }
            }
            if map.is_empty() {
                None
            } else {
                Some(map)
            }
        }
        JsonValue::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            if trimmed.starts_with('{') {
                if let Ok(JsonValue::Object(obj)) =
                    serde_json::from_str::<JsonValue>(trimmed)
                {
                    return Some(obj);
                }
            }
            let mut map = Map::new();
            for line in trimmed.lines() {
                insert_policy_pair(&mut map, line);
            }
            if map.is_empty() {
                None
            } else {
                Some(map)
            }
        }
        _ => None,
    }
}

fn insert_policy_pair(map: &mut Map<String, JsonValue>, line: &str) {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return;
    }
    let (k, v) = match line.split_once('=') {
        Some((k, v)) => (k.trim(), v.trim()),
        None => match line.rsplit_once(':') {
            Some((k, v)) => (k.trim(), v.trim()),
            None => return,
        },
    };
    if k.is_empty() {
        return;
    }
    let val = if v.starts_with('[') {
        serde_json::from_str::<JsonValue>(v).unwrap_or_else(|_| JsonValue::String(v.to_string()))
    } else {
        JsonValue::String(v.to_string())
    };
    map.insert(k.to_string(), val);
}

fn parse_adblock(opts: &Map<String, JsonValue>) -> AdblockConfig {
    let d = AdblockConfig::default();
    let presets = get_list(opts, &["preset", "presets"]);
    AdblockConfig {
        enabled: get_bool_or(opts, &["enabled"], d.enabled),
        block_action: get_str(opts, &["block_action"])
            .unwrap_or(d.block_action)
            .trim()
            .to_ascii_lowercase(),
        auto_update: get_bool_or(opts, &["auto_update"], d.auto_update),
        update_interval_hours: parse_u32(
            get_str(opts, &["update_interval_hours"]),
            d.update_interval_hours,
        ),
        presets: if presets.is_empty() {
            d.presets
        } else {
            presets
        },
        custom_mrs: get_list(opts, &["custom_mrs"]),
        ring_capacity: parse_usize(get_str(opts, &["ring_capacity"]), d.ring_capacity),
    }
}

fn parse_tailscale(opts: &Map<String, JsonValue>) -> TailscaleConfig {
    let d = TailscaleConfig::default();
    TailscaleConfig {
        enabled: get_bool_or(opts, &["enabled"], d.enabled),
        hostname: get_str(opts, &["hostname"]).unwrap_or(d.hostname),
        auth_key: get_str(opts, &["auth_key", "auth-key"]).unwrap_or(d.auth_key),
        control_url: get_str(opts, &["control_url", "control-url"]).unwrap_or(d.control_url),
        state_dir: get_str(opts, &["state_dir", "state-dir"]).unwrap_or(d.state_dir),
        ephemeral: get_bool_or(opts, &["ephemeral"], d.ephemeral),
        accept_routes: get_bool_or(opts, &["accept_routes", "accept-routes"], d.accept_routes),
        exit_node: get_str(opts, &["exit_node", "exit-node"]).unwrap_or(d.exit_node),
        exit_node_allow_lan_access: get_bool_or(
            opts,
            &["exit_node_allow_lan_access", "exit-node-allow-lan-access"],
            d.exit_node_allow_lan_access,
        ),
        dialer_proxy: get_str(opts, &["dialer_proxy", "dialer-proxy"]).unwrap_or(d.dialer_proxy),
        interface_name: get_str(opts, &["interface_name", "interface-name"])
            .unwrap_or(d.interface_name),
        routing_mark: get_str(opts, &["routing_mark", "routing-mark"]).unwrap_or(d.routing_mark),
        inbound_tcp: get_list(opts, &["inbound_tcp", "inbound-tcp"]),
        inbound_udp: get_list(opts, &["inbound_udp", "inbound-udp"]),
    }
}

fn parse_override_section(opts: &Map<String, JsonValue>, out: &mut Vec<OverrideRule>) {
    if !get_bool_or(opts, &["enabled"], true) {
        return;
    }
    let action_str = match get_str(opts, &["action", "type", "action_type", "mode", "rule"]) {
        Some(s) => s,
        None => return,
    };
    let action = match OverrideAction::parse(&action_str) {
        Some(a) => a,
        None => return,
    };
    let domains = get_list(opts, &["domain", "value", "domains", "domain_list", "payload"]);
    if domains.is_empty() {
        return;
    }
    let target = get_str(opts, &["target_group", "group", "proxy_group", "target"])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    for d in domains {
        let domain = d.trim();
        if domain.is_empty() {
            continue;
        }
        out.push(OverrideRule {
            action: action.clone(),
            domain: domain.to_string(),
            target_group: target.clone(),
        });
        // parsed from UCI; source is tracked by ChordConfig::merged_overrides
    }
}

fn collect_sections(v: &JsonValue, out: &mut Vec<RawSection>) {
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                collect_sections(item, out);
            }
        }
        JsonValue::Object(map) => {
            if let Some(secs) = map.get("sections") {
                collect_sections(secs, out);
            }
            if map.keys().any(|k| k.contains('.')) {
                collect_flat_sections(map, out);
            }
            // Single section descriptors (with .name/.type/options)
            if is_section_descriptor(map) {
                let sec = make_section(map);
                if !sec.name.is_empty() {
                    out.push(sec);
                }
                return;
            }
            for (k, val) in map {
                if k == "sections" || k.contains('.') {
                    continue;
                }
                match val {
                    JsonValue::Object(inner) => {
                        if is_section_descriptor(inner) {
                            let mut sec = make_section(inner);
                            if sec.name.is_empty() {
                                sec.name = k.clone();
                            }
                            if sec.section_type.is_empty() {
                                sec.section_type = sec.name.clone();
                            }
                            out.push(sec);
                        } else if k == "override" || k == "overrides" || k.starts_with("override") {
                            if has_override_fields(inner) {
                                out.push(RawSection {
                                    name: k.clone(),
                                    section_type: "override".into(),
                                    options: normalize_options(inner),
                                });
                            } else {
                                let mut emitted = false;
                                for (ck, cv) in inner {
                                    if let JsonValue::Object(co) = cv {
                                        let mut sec = make_section(co);
                                        if sec.name.is_empty() {
                                            sec.name = ck.clone();
                                        }
                                        if sec.section_type.is_empty()
                                            || sec.section_type == "override"
                                        {
                                            sec.section_type = "override".into();
                                        }
                                        out.push(sec);
                                        emitted = true;
                                    }
                                }
                                if !emitted {
                                    out.push(RawSection {
                                        name: k.clone(),
                                        section_type: "override".into(),
                                        options: normalize_options(inner),
                                    });
                                }
                            }
                        } else {
                            let opts = normalize_options(inner);
                            let stype = inner
                                .get(".type")
                                .or_else(|| inner.get("type"))
                                .and_then(scalar_to_string)
                                .unwrap_or_else(|| k.clone());
                            out.push(RawSection {
                                name: k.clone(),
                                section_type: stype,
                                options: opts,
                            });
                        }
                    }
                    JsonValue::Array(arr) => {
                        for item in arr {
                            if let JsonValue::Object(inner) = item {
                                let mut sec = if is_section_descriptor(inner) {
                                    make_section(inner)
                                } else {
                                    RawSection {
                                        name: k.clone(),
                                        section_type: k.clone(),
                                        options: normalize_options(inner),
                                    }
                                };
                                if sec.name.is_empty() {
                                    sec.name = k.clone();
                                }
                                if sec.section_type.is_empty() {
                                    sec.section_type = k.clone();
                                }
                                out.push(sec);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
}

fn has_override_fields(map: &Map<String, JsonValue>) -> bool {
    map.contains_key("action")
        || map.contains_key("action_type")
        || map.contains_key("domain")
        || map.contains_key("domains")
}

fn is_section_descriptor(map: &Map<String, JsonValue>) -> bool {
    if map.contains_key(".type") {
        return true;
    }
    if map.contains_key("options") && map.contains_key("type") {
        return true;
    }
    if map.contains_key(".name") {
        return true;
    }
    false
}

fn make_section(map: &Map<String, JsonValue>) -> RawSection {
    let name = map
        .get(".name")
        .or_else(|| map.get("name"))
        .and_then(scalar_to_string)
        .unwrap_or_default();
    let section_type = map
        .get(".type")
        .or_else(|| map.get("type"))
        .and_then(scalar_to_string)
        .unwrap_or_default();
    RawSection {
        name,
        section_type,
        options: normalize_options(map),
    }
}

fn normalize_options(map: &Map<String, JsonValue>) -> Map<String, JsonValue> {
    let mut out = Map::new();
    for nested_key in ["options", "values"] {
        if let Some(JsonValue::Object(nested)) = map.get(nested_key) {
            for (k, v) in nested {
                out.insert(k.clone(), v.clone());
            }
        }
    }
    for (k, v) in map {
        if k.starts_with('.')
            || matches!(
                k.as_str(),
                "name" | "options" | "values" | "section" | "index"
            )
            || (k == "type" && !scalar_to_string(v).and_then(|s| OverrideAction::parse(&s)).is_some())
        {
            continue;
        }
        out.entry(k.clone()).or_insert_with(|| v.clone());
    }
    out
}

fn collect_flat_sections(map: &Map<String, JsonValue>, out: &mut Vec<RawSection>) {
    // Support flat UCI snapshots like:
    //   "chord.dns.mode": "managed"
    //   "chord.@override[0].action": "direct"
    //   "dns.direct_dns": ["https://..."]
    let mut grouped: Vec<(String, String, Map<String, JsonValue>)> = Vec::new();
    for (k, v) in map {
        if !k.contains('.') {
            continue;
        }
        let mut parts: Vec<&str> = k.split('.').collect();
        if parts.first().map(|p| *p == "chord").unwrap_or(false) {
            parts.remove(0);
        }
        if parts.len() < 2 {
            continue;
        }
        let section_raw = parts[0];
        let option = parts[1..].join(".");
        if option.is_empty() {
            continue;
        }
        let (section_name, section_type) = normalize_section_token(section_raw);
        let idx = match grouped
            .iter()
            .position(|(n, t, _)| n == &section_name && t == &section_type)
        {
            Some(i) => i,
            None => {
                grouped.push((
                    section_name.clone(),
                    section_type.clone(),
                    Map::new(),
                ));
                grouped.len() - 1
            }
        };
        grouped[idx].2.insert(option, v.clone());
    }
    for (name, stype, options) in grouped {
        out.push(RawSection {
            name,
            section_type: stype,
            options,
        });
    }
}

fn normalize_section_token(token: &str) -> (String, String) {
    if let Some(rest) = token.strip_prefix('@') {
        let base = rest.split('[').next().unwrap_or(rest);
        let idx = rest
            .split('[')
            .nth(1)
            .and_then(|s| s.split(']').next())
            .unwrap_or("");
        let sec_type = if base.is_empty() { "override" } else { base };
        let sec_name = if idx.is_empty() {
            sec_type.to_string()
        } else if sec_type == "override" {
            format!("override{idx}")
        } else {
            sec_type.to_string()
        };
        return (sec_name, sec_type.to_string());
    }
    (token.to_string(), token.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_chord_style_sections() {
        let json = r#"{
          "global": {"enabled": "0", "profile": "", "log_level": "warning"},
          "proxy": {"mode": "redirect", "ipv4_proxy": "1", "bypass_cgroup": ["a", "b"]},
          "dns": {
            "access_mode": "dnat",
            "mode": "managed",
            "enhanced_mode": "fake-ip",
            "manual_dirty": "0",
            "auto_isp_dns": "1",
            "direct_dns": ["https://223.5.5.5/dns-query"],
            "proxy_dns": ["https://1.1.1.1/dns-query", "https://8.8.8.8/dns-query"],
            "real_ip_proxy_mode": "group_suffix",
            "local_domain": "lan"
          },
          "adblock": {
            "enabled": "1",
            "block_action": "nxdomain",
            "preset": ["anti_ad"],
            "ring_capacity": "2000"
          },
          "override": [
            {"action": "direct", "domain": "example.org"},
            {"action": "proxy", "domain": "@@|foo.com", "target_group": "Proxy"},
            {"action": "block", "domains": ["ads.example.com", "tracker.example.com"]},
            {"action": "allow", "domain": "allowed.example.com"}
          ]
        }"#;
        let cfg = ChordConfig::from_json_str(json).unwrap();
        assert_eq!(cfg.proxy.mode, "redirect");
        assert!(cfg.proxy.ipv4_proxy);
        assert_eq!(cfg.proxy.bypass_cgroups, vec!["a", "b"]);
        assert_eq!(cfg.dns.mode, "managed");
        assert_eq!(cfg.dns.enhanced_mode, "fake-ip");
        assert!(cfg.dns.auto_isp_dns);
        assert_eq!(cfg.dns.direct_dns.len(), 1);
        assert_eq!(cfg.dns.proxy_dns.len(), 2);
        assert_eq!(cfg.adblock.presets, vec!["anti_ad"]);
        assert_eq!(cfg.adblock.ring_capacity, 2000);
        assert_eq!(cfg.overrides.len(), 5);
        assert_eq!(cfg.overrides[0].action, OverrideAction::Direct);
        assert_eq!(cfg.overrides[1].target_group.as_deref(), Some("Proxy"));
        assert_eq!(cfg.overrides[2].action, OverrideAction::Block);
        assert_eq!(cfg.overrides[4].action, OverrideAction::Allow);
    }

    #[test]
    fn parses_array_section_export() {
        let json = r#"[
          {".name": "dns", ".type": "dns", ".index": "0", "mode": "managed", "manual_dirty": "1", "direct_dns": ["1.1.1.1"], "proxy_dns": ["8.8.8.8"]},
          {".name": "override", ".type": "override", "action": "block", "domain": "ads.test", "target_group": ""},
          {"name": "adblock", "type": "adblock", "options": {"enabled": true, "preset": "anti_ad"}}
        ]"#;
        let cfg = ChordConfig::from_json_str(json).unwrap();
        assert_eq!(cfg.dns.mode, "managed");
        assert!(cfg.manual_dns_locked());
        assert_eq!(cfg.dns.direct_dns, vec!["1.1.1.1"]);
        assert_eq!(cfg.overrides.len(), 1);
        assert_eq!(cfg.overrides[0].action, OverrideAction::Block);
        assert_eq!(cfg.adblock.presets, vec!["anti_ad"]);
    }

    #[test]
    fn parses_flat_uci_export() {
        let json = r#"{
          "chord.dns.mode": "managed",
          "chord.dns.auto_isp_dns": "1",
          "chord.dns.direct_dns": ["https://223.5.5.5/dns-query"],
          "chord.@override[0].action": "proxy",
          "chord.@override[0].domain": "foo.test",
          "chord.@override[0].target_group": "Missing",
          "chord.@override[1].action": "block",
          "chord.@override[1].domain": "bar.test"
        }"#;
        let cfg = ChordConfig::from_json_str(json).unwrap();
        assert_eq!(cfg.dns.mode, "managed");
        assert!(cfg.dns.auto_isp_dns);
        assert_eq!(cfg.overrides.len(), 2);
        assert_eq!(cfg.overrides[0].action, OverrideAction::Proxy);
        assert_eq!(cfg.overrides[0].target_group.as_deref(), Some("Missing"));
        assert_eq!(cfg.overrides[1].action, OverrideAction::Block);
    }

    #[test]
    fn parses_manual_dns_fields() {
        let json = r#"{
          "dns": {
            "manual_dirty": "1",
            "fake_ip_filter": ["DOMAIN-SUFFIX,example.test,real-ip", "MATCH,fake-ip"],
            "nameserver_policy": {"rule-set:custom": "rcode://refused"}
          }
        }"#;
        let cfg = ChordConfig::from_json_str(json).unwrap();
        assert!(cfg.manual_dns_locked());
        let filter = cfg.dns.fake_ip_filter.as_ref().unwrap();
        assert_eq!(filter.len(), 2);
        let policy = cfg.dns.nameserver_policy.as_ref().unwrap();
        assert_eq!(
            policy.get("rule-set:custom").and_then(|v| v.as_str()),
            Some("rcode://refused")
        );
    }

    #[test]
    fn defaults_follow_chord_config() {
        let cfg = ChordConfig::default();
        assert_eq!(cfg.adblock.ring_capacity, 2000);
        assert_eq!(cfg.dns.enhanced_mode, "fake-ip");
        assert_eq!(cfg.dns.real_ip_proxy_mode, "group_suffix");
        assert_eq!(cfg.adblock.block_action, "nxdomain");
    }

    #[test]
    fn proxy_tcp_udp_modes_parse_with_legacy_fallback() {
        let legacy_tproxy = ChordConfig::from_json_str(
            r#"{"proxy": {"mode": "tproxy"}}"#,
        )
        .unwrap();
        assert_eq!(legacy_tproxy.proxy.tcp_mode, "tproxy");
        assert_eq!(legacy_tproxy.proxy.udp_mode, "tproxy");

        let legacy_redirect = ChordConfig::from_json_str(
            r#"{"proxy": {"mode": "redirect"}}"#,
        )
        .unwrap();
        assert_eq!(legacy_redirect.proxy.tcp_mode, "redirect");
        assert_eq!(legacy_redirect.proxy.udp_mode, "disabled");

        let explicit = ChordConfig::from_json_str(
            r#"{"proxy": {"mode": "tproxy", "tcp_mode": "redirect", "udp_mode": "disabled"}}"#,
        )
        .unwrap();
        assert_eq!(explicit.proxy.tcp_mode, "redirect");
        assert_eq!(explicit.proxy.udp_mode, "disabled");

        let empty = ChordConfig::from_json_str(
            r#"{"proxy": {"mode": "tproxy", "tcp_mode": "", "udp_mode": ""}}"#,
        )
        .unwrap();
        assert_eq!(empty.proxy.tcp_mode, "tproxy");
        assert_eq!(empty.proxy.udp_mode, "tproxy");
    }

    #[test]
    fn parses_custom_mrs_entries_deterministically() {
        let json = r#"{
          "adblock": {
            "enabled": "1",
            "preset": ["anti_ad"],
            "custom_mrs": [
              "My Rules|https://github.com/example/rules.mrs",
              "/etc/chord/geodata/local.mrs",
              "https://raw.githubusercontent.com/example/ads-list.MRS"
            ]
          }
        }"#;
        let cfg = ChordConfig::from_json_str(json).unwrap();
        assert_eq!(cfg.adblock.custom_mrs.len(), 3);
        let entries = cfg.custom_mrs_entries();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].provider_name, "custom_my_rules");
        assert_eq!(entries[0].path, "./geodata/custom_my_rules.mrs");
        assert_eq!(
            entries[0].url.as_deref(),
            Some("https://github.com/example/rules.mrs")
        );
        assert_eq!(entries[1].provider_name, "custom_local");
        assert_eq!(entries[1].path, "./geodata/local.mrs");
        assert!(entries[1].url.is_none());
        assert_eq!(entries[2].provider_name, "custom_ads_list");
        assert_eq!(entries[2].path, "./geodata/custom_ads_list.mrs");
        let sets = cfg.adblock_rule_sets();
        assert!(sets.contains(&"chord_adblock_anti_ad".to_string()));
        assert!(sets.contains(&"custom_my_rules".to_string()));

        let presets = cfg.adblock_preset_entries();
        assert_eq!(presets.len(), 1);
        assert_eq!(presets[0].provider_name, "chord_adblock_anti_ad");
        assert_eq!(presets[0].path, "./geodata/anti_ad.mrs");
        assert!(presets[0].url.ends_with("/category-ads-all.mrs"));

        let mut disabled = cfg.clone();
        disabled.adblock.enabled = false;
        assert!(disabled.adblock_rule_sets().is_empty());
        assert!(disabled.custom_mrs_entries().is_empty());

        // Reject plaintext http://, non-.mrs URLs, and traversal paths.
        let bad_json = r#"{
          "adblock": {
            "enabled": "1",
            "custom_mrs": [
              "http://example.com/ads.mrs",
              "https://example.com/ads.txt",
              "/etc/chord/../secret.mrs",
              "/etc/chord/geodata/not_mrs.yaml"
            ]
          }
        }"#;
        let bad_cfg = ChordConfig::from_json_str(bad_json).unwrap();
        assert!(bad_cfg.custom_mrs_entries().is_empty());
    }

    #[test]
    fn parses_tailscale_section_and_defaults() {
        let json = r#"{
          "tailscale": {
            "enabled": "1",
            "hostname": "router",
            "auth_key": "tskey-test",
            "control_url": "https://control.example",
            "state_dir": "var/lib/tsnet",
            "ephemeral": "1",
            "accept_routes": "true",
            "exit_node": "100.64.0.2",
            "exit_node_allow_lan_access": "1",
            "dialer_proxy": "Proxy",
            "interface_name": "tailscale0",
            "routing_mark": "256",
            "inbound_tcp": ["443", 8443],
            "inbound_udp": "53\n5353"
          }
        }"#;
        let cfg = ChordConfig::from_json_str(json).unwrap();
        let ts = &cfg.tailscale;
        assert!(ts.enabled);
        assert_eq!(ts.hostname, "router");
        assert_eq!(ts.auth_key, "tskey-test");
        assert_eq!(ts.control_url, "https://control.example");
        assert_eq!(ts.state_dir, "var/lib/tsnet");
        assert!(ts.ephemeral);
        assert!(ts.accept_routes);
        assert_eq!(ts.exit_node, "100.64.0.2");
        assert!(ts.exit_node_allow_lan_access);
        assert_eq!(ts.dialer_proxy, "Proxy");
        assert_eq!(ts.interface_name, "tailscale0");
        assert_eq!(ts.routing_mark, "256");
        assert_eq!(ts.inbound_tcp, vec!["443", "8443"]);
        assert_eq!(ts.inbound_udp, vec!["53", "5353"]);

        let defaults = ChordConfig::default().tailscale;
        assert!(!defaults.enabled);
        assert_eq!(defaults.state_dir, "tsnet");
        assert!(defaults.hostname.is_empty());
        assert!(defaults.inbound_tcp.is_empty());
        assert!(defaults.inbound_udp.is_empty());
    }
}
