use serde_json::Value as JsonValue;

const MAX_ERROR_CHARS: usize = 240;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LogEvent {
    Hit(String),
    DialError(String),
}

fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            match chars.next() {
                Some('[') => {
                    while let Some(n) = chars.next() {
                        if ('@'..='~').contains(&n) {
                            break;
                        }
                    }
                }
                Some(_) => {}
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

pub fn truncate_chars(input: &str, max: usize) -> String {
    if input.chars().count() <= max {
        input.to_string()
    } else {
        input.chars().take(max).collect()
    }
}

/// Parses a concord/mihomo rule match log payload into the normalized key
/// `<dst> | <rule> => <target>`.
pub fn parse_rule_hit(payload: &str) -> Option<String> {
    let clean = strip_ansi(payload);
    let line = clean.trim();
    let arrow = line.find("-->")?;
    let after_arrow = line[arrow + 3..].trim_start();
    let dst = after_arrow.split_whitespace().next()?;
    let dst = dst.trim_matches(|c| c == '"' || c == '\'');
    if dst.is_empty() {
        return None;
    }

    let match_idx = after_arrow.find(" match ")?;
    let after_match = after_arrow[match_idx + " match ".len()..].trim_start();
    let using_idx = after_match.find(" using ")?;
    let rule = after_match[..using_idx].trim();
    let target = after_match[using_idx + " using ".len()..].trim();
    if rule.is_empty() || target.is_empty() {
        return None;
    }
    let target = target.trim_end_matches(|c| c == '\r' || c == '\n' || c == '.');
    if target.is_empty() {
        return None;
    }
    Some(format!("{dst} | {rule} => {target}"))
}

fn parse_ipv4_at(chars: &[char], start: usize) -> Option<usize> {
    let mut i = start;
    let mut octets = 0;
    let mut digits = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_digit() {
            digits += 1;
            if digits > 3 {
                return None;
            }
            i += 1;
        } else if c == '.' {
            if digits == 0 || octets >= 3 {
                return None;
            }
            // Validate the octet that just ended.
            let begin = i - digits;
            let octet: String = chars[begin..i].iter().collect();
            if octet.parse::<u16>().ok()? > 255 {
                return None;
            }
            octets += 1;
            digits = 0;
            i += 1;
        } else {
            break;
        }
    }
    if octets != 3 || digits == 0 {
        return None;
    }
    let begin = i - digits;
    let octet: String = chars[begin..i].iter().collect();
    if octet.parse::<u16>().ok()? > 255 {
        return None;
    }
    Some(i)
}

/// Normalizes a dial error line: strips ANSI escapes, removes ephemeral
/// ports from IPv4/IPv6 socket addresses, collapses whitespace and caps the
/// result at 240 characters.
pub fn normalize_dial_error(line: &str) -> String {
    let clean = strip_ansi(line);
    let chars: Vec<char> = clean.chars().collect();
    let arrow_pos = chars.windows(3).position(|w| w == ['-', '-', '>']);
    let mut stripped_once = false;
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '[' {
            // Bracketed IPv6 address, optionally followed by :port.
            let mut j = i + 1;
            let mut inner = String::new();
            let mut closed = false;
            while j < chars.len() {
                let ch = chars[j];
                if ch == ']' {
                    closed = true;
                    break;
                }
                if !(ch.is_ascii_hexdigit() || ch == ':' || ch == '.') {
                    break;
                }
                inner.push(ch);
                j += 1;
            }
            if closed && inner.contains(':') {
                let strip_port = match arrow_pos {
                    Some(pos) => i < pos,
                    None => !stripped_once,
                };
                out.push('[');
                out.push_str(&inner);
                out.push(']');
                stripped_once = true;
                i = j + 1;
                if strip_port && i < chars.len() && chars[i] == ':' {
                    let mut k = i + 1;
                    while k < chars.len() && chars[k].is_ascii_digit() {
                        k += 1;
                    }
                    if k > i + 1 {
                        i = k;
                    }
                }
                continue;
            }
        }
        if c.is_ascii_digit() && (i == 0 || !(chars[i - 1].is_ascii_digit() || chars[i - 1] == '.')) {
            if let Some(end) = parse_ipv4_at(&chars, i) {
                let ip: String = chars[i..end].iter().collect();
                let starts_ip = i == 0
                    || !(chars[i - 1].is_ascii_alphanumeric() || chars[i - 1] == '_');
                let ends_ok = end >= chars.len()
                    || !chars[end].is_ascii_alphanumeric();
                if starts_ip && ends_ok && ip.split('.').count() == 4 {
                    let strip_port = match arrow_pos {
                        Some(pos) => i < pos,
                        None => !stripped_once,
                    };
                    out.push_str(&ip);
                    stripped_once = true;
                    let mut k = end;
                    if strip_port && k < chars.len() && chars[k] == ':' {
                        let mut p = k + 1;
                        while p < chars.len() && chars[p].is_ascii_digit() {
                            p += 1;
                        }
                        if p > k + 1 {
                            k = p;
                        }
                    }
                    i = k;
                    continue;
                }
            }
        }
        out.push(c);
        i += 1;
    }

    let mut collapsed = String::with_capacity(out.len());
    let mut last_space = false;
    for ch in out.trim().chars() {
        if ch.is_whitespace() {
            if !last_space {
                collapsed.push(' ');
                last_space = true;
            }
        } else {
            collapsed.push(ch);
            last_space = false;
        }
    }
    truncate_chars(&collapsed, MAX_ERROR_CHARS)
}

fn looks_like_error(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    if lower.contains("error") || lower.contains("failed") || lower.contains("failure") {
        return true;
    }
    if lower.contains("dial") {
        return lower.contains("timeout")
            || lower.contains("refused")
            || lower.contains("reset")
            || lower.contains("unreachable")
            || lower.contains("no route")
            || lower.contains("eof");
    }
    false
}

/// Classifies one log payload line into a rule hit, a normalized dial error,
/// or `None` when the line is ordinary informational noise.
pub fn classify_log_payload(payload: &str) -> Option<LogEvent> {
    let clean = strip_ansi(payload);
    let line = clean.trim();
    if line.is_empty() {
        return None;
    }
    if let Some(hit) = parse_rule_hit(line) {
        return Some(LogEvent::Hit(hit));
    }
    if looks_like_error(line) {
        return Some(LogEvent::DialError(normalize_dial_error(line)));
    }
    None
}

/// Extracts the message payload from a controller `/logs` stream line. The
/// stream can be JSON objects or server-sent-events style `data:` lines.
pub fn extract_log_payload(line: &str) -> Option<String> {
    let mut text = line.trim();
    if let Some(rest) = text.strip_prefix("data:") {
        text = rest.trim();
    }
    if text.is_empty() {
        return None;
    }
    if text.starts_with('{') {
        if let Ok(value) = serde_json::from_str::<JsonValue>(text) {
            for key in ["payload", "message", "msg"] {
                if let Some(s) = value.get(key).and_then(|v| v.as_str()) {
                    let payload = strip_ansi(s);
                    let trimmed = payload.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                }
            }
            return None;
        }
    }
    Some(strip_ansi(text).trim().to_string())
}

/// Builds the aggregated DNS key `<status> | <domain>` from one helper API
/// log item.
pub fn dns_key_from_item(item: &JsonValue) -> Option<String> {
    let domain = item
        .get("domain")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if domain.is_empty() {
        return None;
    }
    let status = item
        .get("status")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            item.get("rcode")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| "unknown".to_string());
    Some(format!("{status} | {domain}"))
}

pub fn item_id(item: &JsonValue) -> Option<u64> {
    match item.get("id") {
        Some(JsonValue::Number(n)) => n.as_u64(),
        Some(JsonValue::String(s)) => s.trim().parse::<u64>().ok(),
        _ => None,
    }
}

pub fn sanitize_tsv_key(key: &str) -> String {
    let mut out = String::with_capacity(key.len());
    for ch in key.chars() {
        match ch {
            '\t' | '\n' | '\r' => out.push(' '),
            _ => out.push(ch),
        }
    }
    let trimmed = out.trim();
    truncate_chars(trimmed, 512)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_rule_hits() {
        let payload = "[TCP] 192.168.1.5:51234 --> www.example.com:443 match Match using Proxy";
        assert_eq!(
            parse_rule_hit(payload).as_deref(),
            Some("www.example.com:443 | Match => Proxy")
        );

        let payload2 = "[UDP] 10.0.0.2:5353 --> 1.1.1.1:53 match RuleSet(ads) using REJECT";
        assert_eq!(
            parse_rule_hit(payload2).as_deref(),
            Some("1.1.1.1:53 | RuleSet(ads) => REJECT")
        );
        assert!(parse_rule_hit("plain info message").is_none());
    }

    #[test]
    fn normalizes_dial_errors() {
        let raw = "[TCP] dial Proxy (match Match/example.com:443) 127.0.0.1:54321 --> example.com:443 error: i/o timeout";
        let norm = normalize_dial_error(raw);
        assert!(norm.contains("127.0.0.1"));
        assert!(!norm.contains("54321"));
        assert!(norm.contains("example.com:443"));

        let v6 = "dial failed from [2001:db8::1]:44321 to [2001:db8::2]:443";
        let norm6 = normalize_dial_error(v6);
        assert!(norm6.contains("[2001:db8::1]"));
        assert!(!norm6.contains("44321"));
        assert!(norm6.contains("[2001:db8::2]:443"));

        let long = format!("error: {}", "x".repeat(400));
        assert_eq!(normalize_dial_error(&long).chars().count(), MAX_ERROR_CHARS);
    }

    #[test]
    fn classifies_payloads() {
        assert_eq!(
            classify_log_payload("[TCP] 10.0.0.1:1111 --> a.test:443 match DomainSuffix using Auto"),
            Some(LogEvent::Hit("a.test:443 | DomainSuffix => Auto".into()))
        );
        match classify_log_payload("[TCP] dial DIRECT (match Match/a.test:443) error: EOF") {
            Some(LogEvent::DialError(e)) => assert!(e.contains("error: EOF")),
            other => panic!("unexpected {other:?}"),
        }
        assert!(classify_log_payload("[INFO] listening at :9090").is_none());
    }

    #[test]
    fn extracts_payloads_and_dns_keys() {
        let line = r#"{"type":"log","payload":"[TCP] 10.0.0.1:1234 --> b.test:443 match Match using Auto"}"#;
        assert_eq!(
            extract_log_payload(line).as_deref(),
            Some("[TCP] 10.0.0.1:1234 --> b.test:443 match Match using Auto")
        );
        assert_eq!(
            extract_log_payload("data: {\"payload\":\"hello\"}").as_deref(),
            Some("hello")
        );

        let item = json!({"id": 42, "domain": "Example.COM.", "status": "ok"});
        assert_eq!(dns_key_from_item(&item).as_deref(), Some("ok | example.com"));
        assert_eq!(item_id(&item), Some(42));
        let blocked = json!({"id": "7", "domain": "ads.test", "rcode": "NXDOMAIN"});
        assert_eq!(dns_key_from_item(&blocked).as_deref(), Some("nxdomain | ads.test"));
        assert_eq!(item_id(&blocked), Some(7));
    }

    #[test]
    fn sanitizes_tsv_keys() {
        assert_eq!(sanitize_tsv_key("a\tb\nc"), "a b c");
    }
}
