use crate::config::ChordConfig;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};

/// Public, anycast DoH resolvers used only as a last-resort fallback when
/// neither resolv.conf.auto nor UCI `direct_dns` provides an upstream.
/// We never hardcode private/personal or regional ISP resolvers.
pub const PUBLIC_FALLBACK_DOH: [&str; 2] = [
    "https://223.5.5.5/dns-query",
    "https://1.12.12.12/dns-query",
];

pub const DEFAULT_RESOLV_PATH: &str = "/tmp/resolv.conf.d/resolv.conf.auto";

#[derive(Debug, Clone, Default)]
pub struct DirectDnsDecision {
    pub direct_dns: Vec<String>,
    pub isp_dns: Vec<String>,
}

/// Parse `resolv.conf.auto` content and return non-loopback nameservers.
/// `include_ipv6` controls whether IPv6 nameservers are accepted.
pub fn parse_resolv_conf(content: &str, include_ipv6: bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw_line in content.trim_start_matches('\u{FEFF}').lines() {
        let no_hash = raw_line
            .split_once('#')
            .map(|(l, _)| l)
            .unwrap_or(raw_line);
        let line = no_hash
            .split_once(';')
            .map(|(l, _)| l)
            .unwrap_or(no_hash)
            .trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(kw) = parts.next() else {
            continue;
        };
        if !kw.eq_ignore_ascii_case("nameserver") {
            continue;
        }
        let Some(raw) = parts.next() else {
            continue;
        };
        let addr_str = raw.split('%').next().unwrap_or(raw);
        let Ok(ip) = addr_str.parse::<IpAddr>() else {
            continue;
        };
        if !is_usable_nameserver(ip, include_ipv6) {
            continue;
        }
        let normalized = match ip {
            IpAddr::V4(v4) => v4.to_string(),
            IpAddr::V6(v6) => v6.to_string(),
        };
        if !out.iter().any(|s| s == &normalized) {
            out.push(normalized);
        }
    }
    out
}

fn is_usable_nameserver(ip: IpAddr, include_ipv6: bool) -> bool {
    match ip {
        IpAddr::V4(v4) => is_usable_v4(v4),
        IpAddr::V6(v6) => include_ipv6 && is_usable_v6(v6),
    }
}

fn is_usable_v4(v4: Ipv4Addr) -> bool {
    if v4.is_loopback() || v4.is_unspecified() || v4.is_multicast() {
        return false;
    }
    // 169.254.0.0/16 link-local is not a usable DNS upstream.
    let octets = v4.octets();
    !(octets[0] == 169 && octets[1] == 254)
}

fn is_usable_v6(v6: Ipv6Addr) -> bool {
    if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
        return false;
    }
    // Link-local fe80::/10 is not a usable upstream without an interface scope.
    let seg0 = v6.segments()[0];
    (seg0 & 0xffc0) != 0xfe80
}

pub fn read_resolv_nameservers(path: &Path, include_ipv6: bool) -> Result<Vec<String>, String> {
    let content = std::fs::read_to_string(path)
        .map_err(|e| format!("unable to read {}: {e}", path.display()))?;
    Ok(parse_resolv_conf(&content, include_ipv6))
}

/// Decide the direct/ISP upstream DNS list.
///
/// Order of precedence:
/// 1. Manual lock (`manual_dirty=1`) with explicit UCI `direct_dns`
/// 2. `auto_isp_dns=1`: non-loopback nameservers from resolv.conf.auto
/// 3. Configured UCI `direct_dns`
/// 4. Public fallback DoH (two anycast resolvers)
pub fn resolve_direct_dns(
    cfg: &ChordConfig,
    resolv_path: Option<&Path>,
    warnings: &mut Vec<String>,
) -> DirectDnsDecision {
    let manual_locked = cfg.manual_dns_locked();
    let configured_direct: Vec<String> = cfg
        .dns
        .direct_dns
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let fallback = || PUBLIC_FALLBACK_DOH.iter().map(|s| s.to_string()).collect();

    if manual_locked {
        if configured_direct.is_empty() {
            warnings.push(
                "manual_dirty=1 but direct_dns is empty; using public fallback DoH".to_string(),
            );
            return DirectDnsDecision {
                direct_dns: fallback(),
                isp_dns: Vec::new(),
            };
        }
        return DirectDnsDecision {
            direct_dns: configured_direct,
            isp_dns: Vec::new(),
        };
    }

    if cfg.dns.auto_isp_dns {
        let path: PathBuf = match resolv_path {
            Some(p) => p.to_path_buf(),
            None => PathBuf::from(DEFAULT_RESOLV_PATH),
        };
        match read_resolv_nameservers(&path, cfg.dns.ipv6_dns) {
            Ok(list) if !list.is_empty() => {
                return DirectDnsDecision {
                    direct_dns: list.clone(),
                    isp_dns: list,
                };
            }
            Ok(_) => {
                warnings.push(format!(
                    "{} contains no usable nameserver; falling back to configured/public DNS",
                    path.display()
                ));
            }
            Err(_) => {
                warnings.push(format!(
                    "{} unavailable; falling back to configured/public DNS",
                    path.display()
                ));
            }
        }
    }

    if !configured_direct.is_empty() {
        return DirectDnsDecision {
            direct_dns: configured_direct,
            isp_dns: Vec::new(),
        };
    }

    DirectDnsDecision {
        direct_dns: fallback(),
        isp_dns: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn parses_resolv_conf_and_filters_loopback() {
        let content = r#"
# generated
search lan
nameserver 127.0.0.1
nameserver 192.168.1.1 # upstream
nameserver ::1
nameserver 2408:8207::1
nameserver 8.8.8.8
nameserver 192.168.1.1
nameserver fe80::1%eth0
"#;
        let list = parse_resolv_conf(content, true);
        assert_eq!(list, vec!["192.168.1.1", "2408:8207::1", "8.8.8.8"]);
        let list_v4 = parse_resolv_conf(content, false);
        assert_eq!(list_v4, vec!["192.168.1.1", "8.8.8.8"]);
    }

    #[test]
    fn comment_styles_are_stripped_in_any_order() {
        let content = "\
nameserver 192.0.2.1#hash-only-no-space
nameserver 192.0.2.2;semi-only-no-space
nameserver 192.0.2.3 # hash first ; semi second
nameserver 192.0.2.4 ; semi first # hash second
#nameserver 192.0.2.99
;nameserver 192.0.2.98
";
        let list = parse_resolv_conf(content, false);
        assert_eq!(
            list,
            vec!["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4"]
        );
    }

    #[test]
    fn handles_zone_and_invalid_lines() {
        let content = "nameserver not-an-ip\nnameserver 2001:db8::53%br-lan\nnameserver 169.254.1.1\n";
        let list = parse_resolv_conf(content, true);
        assert_eq!(list, vec!["2001:db8::53"]);
    }

    #[test]
    fn auto_isp_reads_resolv_file() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp");
        std::fs::create_dir_all(&dir).unwrap();
        let tmp = dir.join(format!("chord-helper-resolv-{}.conf", std::process::id()));
        std::fs::write(&tmp, "nameserver 127.0.0.1\nnameserver 10.0.0.2\n").unwrap();
        let mut cfg = ChordConfig::default();
        cfg.dns.auto_isp_dns = true;
        cfg.dns.direct_dns = vec!["https://configured.example/dns-query".into()];
        let mut warnings = Vec::new();
        let decision = resolve_direct_dns(&cfg, Some(&tmp), &mut warnings);
        assert_eq!(decision.isp_dns, vec!["10.0.0.2"]);
        assert_eq!(decision.direct_dns, vec!["10.0.0.2"]);
        assert!(warnings.is_empty());
        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn falls_back_to_public_doh_when_no_auto_and_no_config() {
        let mut cfg = ChordConfig::default();
        cfg.dns.auto_isp_dns = false;
        cfg.dns.direct_dns.clear();
        let mut warnings = Vec::new();
        let decision = resolve_direct_dns(&cfg, None, &mut warnings);
        assert_eq!(
            decision.direct_dns,
            PUBLIC_FALLBACK_DOH
                .iter()
                .map(|s| s.to_string())
                .collect::<Vec<_>>()
        );
        assert!(decision.isp_dns.is_empty());
    }

    #[test]
    fn missing_resolv_warns_and_uses_configured_direct() {
        let mut cfg = ChordConfig::default();
        cfg.dns.auto_isp_dns = true;
        cfg.dns.direct_dns = vec!["https://223.5.5.5/dns-query".into()];
        let mut warnings = Vec::new();
        let missing = PathBuf::from("/definitely/missing/resolv.conf.auto");
        let decision = resolve_direct_dns(&cfg, Some(&missing), &mut warnings);
        assert_eq!(decision.direct_dns, vec!["https://223.5.5.5/dns-query"]);
        assert!(decision.isp_dns.is_empty());
        assert_eq!(warnings.len(), 1);
    }

    #[test]
    fn manual_lock_uses_configured_direct_without_touching_resolv() {
        let mut cfg = ChordConfig::default();
        cfg.dns.auto_isp_dns = true;
        cfg.dns.manual_dirty = "1".into();
        cfg.dns.direct_dns = vec!["https://manual.example/dns-query".into()];
        let mut warnings = Vec::new();
        let decision = resolve_direct_dns(
            &cfg,
            Some(Path::new("/definitely/missing/resolv.conf.auto")),
            &mut warnings,
        );
        assert_eq!(decision.direct_dns, vec!["https://manual.example/dns-query"]);
        assert!(decision.isp_dns.is_empty());
        assert!(warnings.is_empty());
    }
}
