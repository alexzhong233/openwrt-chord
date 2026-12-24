use serde_json::Value as JsonValue;

#[derive(Debug, Clone)]
pub struct TelegramConfig {
    pub enabled: bool,
    pub bot_token: String,
    pub chat_id: String,
    pub proxy: String,
}

#[derive(Debug, Clone)]
pub struct DingTalkConfig {
    pub enabled: bool,
    pub webhook_url: String,
    pub secret: String,
    pub proxy: String,
    pub dashboard_url: String,
    pub trigger_mode: String,
}

impl DingTalkConfig {
    pub fn normalize_trigger_mode(raw: &str) -> &'static str {
        match raw.trim().to_ascii_lowercase().as_str() {
            "on_warning" | "warning" | "alert" => "on_warning",
            "scheduled_only" | "scheduled" | "cron" => "scheduled_only",
            _ => "always",
        }
    }
}

pub fn validate_dashboard_url(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("dashboard URL contains control characters");
    }
    let parsed = crate::http::parse_url(trimmed).map_err(|_| "invalid dashboard URL")?;
    if parsed.scheme != "http" && parsed.scheme != "https" {
        return Err("dashboard URL must use http:// or https://");
    }
    Ok(trimmed.to_string())
}

#[derive(Debug, Clone)]
pub struct ProbeEndpoint {
    pub key: String,
    pub url: String,
}

#[derive(Debug, Clone)]
pub struct AuditConfig {
    pub runtime_config: String,
    pub controller_api: String,
    pub api_secret: String,
    pub concord_bin: String,
    pub isolated_ctrl_port: u16,
    pub base_port: u16,
    pub workers: usize,
    pub timeout_sec: u64,
    pub min_grade: String,
    pub update_pure_group: bool,
    pub pure_min_nodes: usize,
    pub skip_providers: Vec<String>,
    pub probe_streaming: bool,
    pub history_file: String,
    pub results_file: String,
    pub report_file: String,
    pub pure_provider_file: String,
    pub pure_overlay_file: String,
    pub reload_after_pure: bool,
    pub echo_v4: Vec<String>,
    pub echo_v6: Vec<String>,
    pub geo_api: Vec<String>,
    pub ai_endpoints: Vec<ProbeEndpoint>,
    pub stream_endpoints: Vec<ProbeEndpoint>,
    pub telegram: TelegramConfig,
    pub dingtalk: DingTalkConfig,
}

#[derive(Debug, Clone)]
pub struct MonitorConfig {
    pub agg_dir: String,
    pub api_url: String,
    pub api_secret: String,
    pub helper_url: String,
    pub log_level: String,
    pub persist: bool,
    pub flush_interval: u64,
    pub persist_dir: String,
    pub pid_file: String,
}

fn section<'a>(root: &'a JsonValue, name: &str) -> Option<&'a JsonValue> {
    root.get(name).filter(|v| v.is_object())
}

fn lookup<'a>(
    section_obj: Option<&'a JsonValue>,
    root: &'a JsonValue,
    key: &str,
) -> Option<&'a JsonValue> {
    if let Some(sec) = section_obj {
        if let Some(v) = sec.get(key) {
            if !v.is_null() {
                return Some(v);
            }
        }
    }
    root.get(key).filter(|v| !v.is_null())
}

fn as_bool(v: Option<&JsonValue>, default: bool) -> bool {
    match v {
        Some(JsonValue::Bool(b)) => *b,
        Some(JsonValue::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        Some(JsonValue::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" | "on" | "enabled" => true,
            "0" | "false" | "no" | "off" | "disabled" => false,
            _ => default,
        },
        _ => default,
    }
}

fn as_string(v: Option<&JsonValue>, default: &str) -> String {
    let out = match v {
        Some(JsonValue::String(s)) => s.trim().to_string(),
        Some(JsonValue::Number(n)) => n.to_string(),
        Some(JsonValue::Bool(b)) => {
            if *b {
                "1".to_string()
            } else {
                "0".to_string()
            }
        }
        Some(JsonValue::Array(items)) => items
            .iter()
            .filter_map(|item| match item {
                JsonValue::String(s) => Some(s.trim().to_string()),
                JsonValue::Number(n) => Some(n.to_string()),
                _ => None,
            })
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(","),
        _ => default.to_string(),
    };
    if out.is_empty() {
        default.to_string()
    } else {
        out
    }
}

fn as_u64(v: Option<&JsonValue>, default: u64) -> u64 {
    match v {
        Some(JsonValue::Number(n)) => n.as_u64().unwrap_or(default),
        Some(JsonValue::String(s)) => s.trim().parse::<u64>().unwrap_or(default),
        _ => default,
    }
}

fn as_list(v: Option<&JsonValue>) -> Vec<String> {
    match v {
        Some(JsonValue::Array(items)) => items
            .iter()
            .filter_map(|item| match item {
                JsonValue::String(s) => {
                    let t = s.trim();
                    if t.is_empty() {
                        None
                    } else {
                        Some(t.to_string())
                    }
                }
                _ => None,
            })
            .collect(),
        Some(JsonValue::String(s)) => s
            .split(|c: char| c == ',' || c == '\n' || c == '\r' || c == ';')
            .map(|part| part.trim().to_string())
            .filter(|part| !part.is_empty())
            .collect(),
        _ => Vec::new(),
    }
}

fn as_endpoint_list(v: Option<&JsonValue>, defaults: &[(&str, &str)]) -> Vec<ProbeEndpoint> {
    let mut out = Vec::new();
    match v {
        Some(JsonValue::Array(items)) => {
            for item in items {
                match item {
                    JsonValue::String(url) => {
                        let u = url.trim();
                        if !u.is_empty() {
                            out.push(ProbeEndpoint {
                                key: format!("probe{}", out.len() + 1),
                                url: u.to_string(),
                            });
                        }
                    }
                    JsonValue::Object(obj) => {
                        let key = obj
                            .get("key")
                            .or_else(|| obj.get("name"))
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_ascii_lowercase();
                        let url = obj
                            .get("url")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim();
                        if !url.is_empty() {
                            out.push(ProbeEndpoint {
                                key: if key.is_empty() {
                                    format!("probe{}", out.len() + 1)
                                } else {
                                    key
                                },
                                url: url.to_string(),
                            });
                        }
                    }
                    _ => {}
                }
            }
        }
        Some(JsonValue::String(s)) => {
            for part in s.split(|c: char| c == ',' || c == '\n' || c == '\r' || c == ';') {
                let u = part.trim();
                if !u.is_empty() {
                    out.push(ProbeEndpoint {
                        key: format!("probe{}", out.len() + 1),
                        url: u.to_string(),
                    });
                }
            }
        }
        _ => {}
    }
    if out.is_empty() {
        out = defaults
            .iter()
            .map(|(k, u)| ProbeEndpoint {
                key: (*k).to_string(),
                url: (*u).to_string(),
            })
            .collect();
    }
    out
}

impl AuditConfig {
    pub fn from_root(root: &JsonValue) -> Result<Self, String> {
        let sec = section(root, "audit");
        let tg_sec = sec.and_then(|s| s.get("telegram")).filter(|v| v.is_object());
        let root_tg = root.get("telegram").filter(|v| v.is_object());

        let tg_lookup = |key: &str| -> Option<&JsonValue> {
            if let Some(t) = tg_sec {
                if let Some(v) = t.get(key) {
                    if !v.is_null() {
                        return Some(v);
                    }
                }
            }
            match root_tg {
                Some(t) => match t.get(key) {
                    Some(v) if !v.is_null() => return Some(v),
                    _ => {}
                },
                None => {}
            }
            let prefixed = format!("tg_{key}");
            lookup(sec, root, &prefixed)
        };

        let dt_sec = sec.and_then(|s| s.get("dingtalk")).filter(|v| v.is_object());
        let root_dt = root.get("dingtalk").filter(|v| v.is_object());

        let dt_lookup = |key: &str| -> Option<&JsonValue> {
            if let Some(d) = dt_sec {
                if let Some(v) = d.get(key) {
                    if !v.is_null() {
                        return Some(v);
                    }
                }
            }
            match root_dt {
                Some(d) => match d.get(key) {
                    Some(v) if !v.is_null() => return Some(v),
                    _ => {}
                },
                None => {}
            }
            let prefixed = format!("dt_{key}");
            lookup(sec, root, &prefixed)
        };

        let workers = as_u64(lookup(sec, root, "workers"), 4).clamp(1, 32) as usize;
        let timeout_sec = as_u64(lookup(sec, root, "timeout_sec"), 8).clamp(1, 120);
        let pure_min_nodes = as_u64(lookup(sec, root, "pure_min_nodes"), 5) as usize;
        let isolated_ctrl_port =
            as_u64(lookup(sec, root, "isolated_ctrl_port"), 19091).clamp(1, 65535) as u16;
        let base_port =
            as_u64(lookup(sec, root, "base_port"), 18100).clamp(1024, 60000) as u16;

        let mut echo_v4 = as_list(lookup(sec, root, "echo_v4"));
        if echo_v4.is_empty() {
            echo_v4.push("https://api.ipify.org".to_string());
        }
        let mut echo_v6 = as_list(lookup(sec, root, "echo_v6"));
        if echo_v6.is_empty() {
            echo_v6.push("https://api64.ipify.org".to_string());
        }
        let mut geo_api = as_list(lookup(sec, root, "geo_api"));
        if geo_api.is_empty() {
            geo_api.push(
                "http://ip-api.com/json/{ip}?fields=status,message,country,countryCode,city,isp,org,as,mobile,proxy,hosting,query"
                    .to_string(),
            );
            geo_api.push("https://ipwho.is/{ip}".to_string());
        }

        let min_grade = as_string(lookup(sec, root, "min_grade"), "B")
            .trim()
            .to_ascii_uppercase();
        let min_grade = match min_grade.as_str() {
            "S" | "A" | "B" | "C" | "D" => min_grade,
            _ => "B".to_string(),
        };

        let concord_bin = as_string(
            lookup(sec, root, "concord_bin"),
            &std::env::var("CHORD_CONCORD_BIN").unwrap_or_else(|_| "/usr/bin/concord".into()),
        );

        let telegram = TelegramConfig {
            enabled: as_bool(tg_lookup("enabled"), false),
            bot_token: as_string(tg_lookup("bot_token"), ""),
            chat_id: as_string(tg_lookup("chat_id"), ""),
            proxy: as_string(tg_lookup("proxy"), ""),
        };

        let dashboard_url = validate_dashboard_url(&as_string(dt_lookup("dashboard_url"), ""))
            .map_err(|e| format!("invalid dt_dashboard_url: {e}"))?;
        let dingtalk = DingTalkConfig {
            enabled: as_bool(dt_lookup("enabled"), false),
            webhook_url: as_string(dt_lookup("webhook_url"), ""),
            secret: as_string(dt_lookup("secret"), ""),
            proxy: as_string(dt_lookup("proxy"), ""),
            dashboard_url,
            trigger_mode: DingTalkConfig::normalize_trigger_mode(&as_string(
                dt_lookup("trigger_mode"),
                "always",
            ))
            .to_string(),
        };

        let runtime_config = match lookup(sec, root, "runtime_config") {
            Some(v) => as_string(Some(v), "/tmp/chord/run/config.yaml"),
            None => match lookup(sec, root, "profile_path")
                .or_else(|| lookup(sec, root, "profile"))
            {
                Some(v) => as_string(Some(v), "/tmp/chord/run/config.yaml"),
                None => "/tmp/chord/run/config.yaml".to_string(),
            },
        };

        Ok(Self {
            runtime_config,
            controller_api: as_string(
                lookup(sec, root, "controller_api"),
                "http://127.0.0.1:9090",
            ),
            api_secret: as_string(lookup(sec, root, "api_secret"), ""),
            concord_bin,
            isolated_ctrl_port,
            base_port,
            workers,
            timeout_sec,
            min_grade,
            update_pure_group: as_bool(lookup(sec, root, "update_pure_group"), false),
            pure_min_nodes,
            skip_providers: as_list(lookup(sec, root, "skip_providers")),
            probe_streaming: as_bool(lookup(sec, root, "probe_streaming"), false),
            history_file: as_string(
                lookup(sec, root, "history_file"),
                "/etc/chord/cleanip/ip-history.json",
            ),
            results_file: as_string(
                lookup(sec, root, "results_file"),
                "/tmp/chord-cleanip/results.json",
            ),
            report_file: as_string(
                lookup(sec, root, "report_file"),
                "/tmp/chord-cleanip/report.md",
            ),
            pure_provider_file: as_string(
                lookup(sec, root, "pure_provider_file"),
                "/etc/chord/proxy_provider/cleanip-pure.yaml",
            ),
            pure_overlay_file: as_string(
                lookup(sec, root, "pure_overlay_file"),
                "/etc/chord/overrides.d/30-cleanip-pure.json",
            ),
            reload_after_pure: as_bool(lookup(sec, root, "reload_after_pure"), true),
            echo_v4,
            echo_v6,
            geo_api,
            ai_endpoints: as_endpoint_list(
                lookup(sec, root, "ai_endpoints"),
                &[
                    ("openai", "https://api.openai.com/v1/models"),
                    ("claude", "https://api.anthropic.com/v1/messages"),
                    ("gemini", "https://generativelanguage.googleapis.com/"),
                ],
            ),
            stream_endpoints: as_endpoint_list(
                lookup(sec, root, "stream_endpoints"),
                &[
                    ("netflix", "https://www.netflix.com/"),
                    ("disney", "https://www.disneyplus.com/"),
                    ("youtube", "https://www.youtube.com/"),
                    ("tiktok", "https://www.tiktok.com/"),
                ],
            ),
            telegram,
            dingtalk,
        })
    }
}

impl MonitorConfig {
    pub fn from_root(root: &JsonValue) -> Result<Self, String> {
        let sec = section(root, "monitor");
        let flush_interval = as_u64(lookup(sec, root, "flush_interval"), 1800).clamp(5, 86400);
        let log_level = as_string(lookup(sec, root, "log_level"), "info").to_ascii_lowercase();
        let api_url = as_string(lookup(sec, root, "api_url"), "http://127.0.0.1:9090");
        let helper_url = as_string(lookup(sec, root, "helper_url"), "http://127.0.0.1:1058");
        let persist_dir = as_string(
            lookup(sec, root, "persist_dir"),
            "/etc/chord/cleanip/agg",
        );
        let persist = as_bool(lookup(sec, root, "persist"), false);
        Ok(Self {
            agg_dir: as_string(
                lookup(sec, root, "agg_dir"),
                "/tmp/chord-cleanip/agg",
            ),
            api_url,
            api_secret: as_string(lookup(sec, root, "api_secret"), ""),
            helper_url,
            log_level,
            persist,
            flush_interval,
            persist_dir,
            pid_file: as_string(
                lookup(sec, root, "pid_file"),
                "/tmp/chord-cleanip/monitor.pid",
            ),
        })
    }
}

pub fn load_json(path: &str) -> Result<JsonValue, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("unable to read config {path}: {e}"))?;
    let text = text.trim_start_matches('\u{FEFF}').trim();
    if text.is_empty() {
        return Ok(JsonValue::Object(Default::default()));
    }
    serde_json::from_str(text).map_err(|e| format!("invalid config JSON {path}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_section_and_flat_config() {
        let root = json!({
            "audit": {
                "workers": "6",
                "timeout_sec": 5,
                "min_grade": "a",
                "skip_providers": "p1, p2",
                "update_pure_group": "1",
                "tg_enabled": true,
                "tg_bot_token": "tok"
            },
            "monitor": {
                "persist": "1",
                "flush_interval": "30",
                "agg_dir": "/tmp/test-agg"
            }
        });
        let audit = AuditConfig::from_root(&root).unwrap();
        assert_eq!(audit.workers, 6);
        assert_eq!(audit.timeout_sec, 5);
        assert_eq!(audit.min_grade, "A");
        assert_eq!(audit.skip_providers, vec!["p1", "p2"]);
        assert!(audit.update_pure_group);
        assert!(audit.telegram.enabled);
        assert_eq!(audit.telegram.bot_token, "tok");
        let monitor = MonitorConfig::from_root(&root).unwrap();
        assert!(monitor.persist);
        assert_eq!(monitor.flush_interval, 30);
        assert_eq!(monitor.agg_dir, "/tmp/test-agg");
    }

    #[test]
    fn parses_flat_and_nested_dingtalk_config() {
        let webhook = format!("{}//example.test/robot/send?access_token=abc", "https:");
        let flat = json!({
            "audit": {
                "dt_enabled": "1",
                "dt_webhook_url": webhook,
                "dt_secret": "SECflat",
                "dt_dashboard_url": "http://192.168.88.1/cgi-bin/luci/admin/services/chord/cleanip",
                "dt_proxy": format!("{}//127.0.0.1:7890", "http:")
            }
        });
        let audit_flat = AuditConfig::from_root(&flat).unwrap();
        assert!(audit_flat.dingtalk.enabled);
        assert_eq!(audit_flat.dingtalk.webhook_url, webhook);
        assert_eq!(audit_flat.dingtalk.secret, "SECflat");
        assert_eq!(
            audit_flat.dingtalk.dashboard_url,
            "http://192.168.88.1/cgi-bin/luci/admin/services/chord/cleanip"
        );
        assert_eq!(
            audit_flat.dingtalk.proxy,
            format!("{}//127.0.0.1:7890", "http:")
        );

        let nested = json!({
            "audit": {
                "dingtalk": {
                    "enabled": true,
                    "webhook_url": webhook,
                    "secret": "SECnested"
                }
            }
        });
        let audit_nested = AuditConfig::from_root(&nested).unwrap();
        assert!(audit_nested.dingtalk.enabled);
        assert_eq!(audit_nested.dingtalk.webhook_url, webhook);
        assert_eq!(audit_nested.dingtalk.secret, "SECnested");
        assert!(audit_nested.dingtalk.proxy.is_empty());
        assert!(audit_nested.dingtalk.dashboard_url.is_empty());
    }

    #[test]
    fn validates_dashboard_url_schemes_and_control_chars() {
        assert_eq!(validate_dashboard_url("").unwrap(), "");
        assert_eq!(validate_dashboard_url("   ").unwrap(), "");
        assert_eq!(
            validate_dashboard_url("http://192.168.88.1/cgi-bin/luci/admin/services/chord/cleanip")
                .unwrap(),
            "http://192.168.88.1/cgi-bin/luci/admin/services/chord/cleanip"
        );
        assert_eq!(
            validate_dashboard_url("https://router.local/cleanip").unwrap(),
            "https://router.local/cleanip"
        );
        assert!(validate_dashboard_url("javascript:alert(1)").is_err());
        assert!(validate_dashboard_url("ftp://example.test/cleanip").is_err());
        assert!(validate_dashboard_url("http://example.test/\r\nX-Injected: 1").is_err());

        let bad = json!({
            "audit": { "dt_dashboard_url": "file:///etc/passwd" }
        });
        assert!(AuditConfig::from_root(&bad).is_err());
    }
}
