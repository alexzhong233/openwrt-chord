use serde_yaml::Value;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Default)]
pub struct GraphInfo {
    /// Proxy group names in profile order.
    pub groups: Vec<String>,
    /// Target of the `MATCH` rule in the profile (last MATCH wins).
    pub match_target: Option<String>,
    /// Rule provider names declared under `rule-providers`.
    pub rule_providers: Vec<String>,
    /// Proxy group reference cycles (each cycle starts and ends with the same group
    /// when rendered, e.g. ["A", "B", "A"]).
    pub cycles: Vec<Vec<String>>,
}

impl GraphInfo {
    pub fn has_cycles(&self) -> bool {
        !self.cycles.is_empty()
    }
}

pub fn analyze(root: &Value) -> GraphInfo {
    let Some(map) = root.as_mapping() else {
        return GraphInfo::default();
    };

    let mut groups = Vec::new();
    let mut group_proxies: HashMap<String, Vec<String>> = HashMap::new();

    if let Some(Value::Sequence(seq)) = map_get(map, "proxy-groups") {
        for item in seq {
            let Some(gmap) = item.as_mapping() else {
                continue;
            };
            let name = match map_get(gmap, "name").and_then(Value::as_str) {
                Some(s) if !s.trim().is_empty() => s.trim().to_string(),
                _ => continue,
            };
            if group_proxies.contains_key(&name) {
                continue;
            }
            let mut refs = Vec::new();
            if let Some(Value::Sequence(proxies)) = map_get(gmap, "proxies") {
                for p in proxies {
                    if let Some(s) = p.as_str() {
                        let s = s.trim();
                        if !s.is_empty() {
                            refs.push(s.to_string());
                        }
                    }
                }
            }
            groups.push(name.clone());
            group_proxies.insert(name, refs);
        }
    }

    let match_target = extract_match_target(map);

    let mut rule_providers = Vec::new();
    if let Some(Value::Mapping(rp)) = map_get(map, "rule-providers") {
        for (k, _) in rp {
            if let Some(s) = k.as_str() {
                rule_providers.push(s.to_string());
            }
        }
    }

    let cycles = find_cycles(&groups, &group_proxies);

    GraphInfo {
        groups,
        match_target,
        rule_providers,
        cycles,
    }
}

pub fn extract_match_target(map: &serde_yaml::Mapping) -> Option<String> {
    let mut target = None;
    if let Some(Value::Sequence(seq)) = map_get(map, "rules") {
        for rule in seq {
            let Some(s) = rule.as_str() else {
                continue;
            };
            let s = s.trim();
            if let Some(rest) = strip_match_prefix(s) {
                let mut fields = rest.split(',');
                if let Some(t) = fields.next() {
                    let t = t.trim();
                    if !t.is_empty() {
                        target = Some(t.to_string());
                    }
                }
            }
        }
    }
    target
}

fn strip_match_prefix(rule: &str) -> Option<&str> {
    // Clash rules are `MATCH,<target>` (optionally with surrounding whitespace).
    let mut parts = rule.splitn(2, ',');
    let kind = parts.next()?.trim();
    if kind.eq_ignore_ascii_case("MATCH") {
        parts.next()
    } else {
        None
    }
}

fn find_cycles(groups: &[String], edges: &HashMap<String, Vec<String>>) -> Vec<Vec<String>> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Color {
        White,
        Gray,
        Black,
    }

    let group_set: HashSet<&str> = groups.iter().map(String::as_str).collect();
    let mut color: HashMap<String, Color> =
        groups.iter().map(|g| (g.clone(), Color::White)).collect();
    let mut stack: Vec<String> = Vec::new();
    let mut cycles: Vec<Vec<String>> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    fn visit(
        node: &str,
        edges: &HashMap<String, Vec<String>>,
        group_set: &HashSet<&str>,
        color: &mut HashMap<String, Color>,
        stack: &mut Vec<String>,
        cycles: &mut Vec<Vec<String>>,
        seen: &mut HashSet<String>,
    ) {
        if let Some(c) = color.get_mut(node) {
            *c = Color::Gray;
        }
        stack.push(node.to_string());

        if let Some(nexts) = edges.get(node) {
            for next in nexts {
                if !group_set.contains(next.as_str()) {
                    continue;
                }
                match color.get(next.as_str()).copied().unwrap_or(Color::White) {
                    Color::White => {
                        visit(next, edges, group_set, color, stack, cycles, seen);
                    }
                    Color::Gray => {
                        if let Some(pos) = stack.iter().position(|n| n == next) {
                            let mut cyc: Vec<String> = stack[pos..].to_vec();
                            cyc.push(next.clone());
                            let key = cyc.join("\u{1f}");
                            if seen.insert(key) {
                                cycles.push(cyc);
                            }
                        }
                    }
                    Color::Black => {}
                }
            }
        }

        stack.pop();
        if let Some(c) = color.get_mut(node) {
            *c = Color::Black;
        }
    }

    for g in groups {
        if color.get(g.as_str()).copied().unwrap_or(Color::White) == Color::White {
            visit(
                g,
                edges,
                &group_set,
                &mut color,
                &mut stack,
                &mut cycles,
                &mut seen,
            );
        }
    }

    cycles
}

pub fn map_get<'a>(map: &'a serde_yaml::Mapping, key: &str) -> Option<&'a Value> {
    for (k, v) in map {
        if k.as_str() == Some(key) {
            return Some(v);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_yaml::Value;

    fn parse(s: &str) -> Value {
        serde_yaml::from_str(s).unwrap()
    }

    #[test]
    fn extracts_groups_match_and_providers() {
        let root = parse(
            r#"
proxy-groups:
  - name: Auto
    type: url-test
    proxies: [HK, US]
  - name: Proxy
    type: select
    proxies: [Auto, DIRECT]
rules:
  - DOMAIN-SUFFIX,example.com,DIRECT
  - MATCH,Proxy
rule-providers:
  geosite_cn:
    type: file
  adblock:
    type: file
"#,
        );
        let info = analyze(&root);
        assert_eq!(info.groups, vec!["Auto", "Proxy"]);
        assert_eq!(info.match_target.as_deref(), Some("Proxy"));
        assert_eq!(info.rule_providers, vec!["geosite_cn", "adblock"]);
        assert!(!info.has_cycles());
    }

    #[test]
    fn detects_direct_and_indirect_cycles() {
        let root = parse(
            r#"
proxy-groups:
  - name: A
    type: select
    proxies: [B]
  - name: B
    type: select
    proxies: [C]
  - name: C
    type: select
    proxies: [A]
  - name: D
    type: select
    proxies: [A]
  - name: Self
    type: select
    proxies: [Self]
rules:
  - MATCH,D
"#,
        );
        let info = analyze(&root);
        assert!(info.has_cycles());
        let joined: Vec<String> = info.cycles.iter().map(|c| c.join("->")).collect();
        assert!(joined.iter().any(|c| c == "A->B->C->A"), "{joined:?}");
        assert!(joined.iter().any(|c| c == "Self->Self"), "{joined:?}");
        assert_eq!(info.match_target.as_deref(), Some("D"));
    }

    #[test]
    fn tolerates_cycles_only_through_non_groups() {
        let root = parse(
            r#"
proxy-groups:
  - name: Proxy
    type: select
    proxies: [DIRECT, node-a, Auto]
  - name: Auto
    type: url-test
    proxies: [node-b]
"#,
        );
        let info = analyze(&root);
        assert!(!info.has_cycles());
        assert_eq!(info.groups, vec!["Proxy", "Auto"]);
        assert_eq!(info.match_target, None);
    }
}
