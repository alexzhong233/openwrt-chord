use std::collections::HashMap;
use std::net::IpAddr;
use std::path::Path;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DeviceInfo {
    pub name: String,
    pub mac: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeaseEntry {
    pub expiry: String,
    pub mac: String,
    pub ip: IpAddr,
    pub hostname: String,
    pub client_id: String,
}

#[derive(Debug, Clone, Default)]
pub struct DeviceTable {
    by_ip: HashMap<IpAddr, DeviceInfo>,
}

impl DeviceTable {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn from_contents(leases: &str, hosts: &str) -> Self {
        let mut by_ip: HashMap<IpAddr, DeviceInfo> = HashMap::new();

        for lease in parse_dhcp_leases(leases) {
            let ent = by_ip.entry(lease.ip).or_default();
            if !lease.hostname.is_empty() {
                ent.name = lease.hostname;
            }
            if !lease.mac.is_empty() {
                ent.mac = lease.mac;
            }
        }

        for (ip, names) in parse_hosts(hosts) {
            let host_name = choose_host_name(&names);
            if host_name.is_empty() {
                continue;
            }
            let ent = by_ip.entry(ip).or_default();
            if ent.name.is_empty() {
                ent.name = host_name;
            }
        }

        Self { by_ip }
    }

    pub fn load(leases_path: &Path, hosts_path: &Path) -> Self {
        let leases = std::fs::read_to_string(leases_path).unwrap_or_default();
        let hosts = std::fs::read_to_string(hosts_path).unwrap_or_default();
        Self::from_contents(&leases, &hosts)
    }

    #[allow(dead_code)]
    pub fn lookup_ip(&self, ip: &IpAddr) -> Option<&DeviceInfo> {
        self.by_ip.get(ip)
    }

    pub fn lookup(&self, ip: &str) -> Option<&DeviceInfo> {
        let ip: IpAddr = ip.trim().parse().ok()?;
        self.by_ip.get(&ip)
    }

    pub fn name_and_mac(&self, ip: &str) -> (String, String) {
        match self.lookup(ip) {
            Some(d) => (d.name.clone(), d.mac.clone()),
            None => (String::new(), String::new()),
        }
    }

    #[allow(dead_code)]
    pub fn get_or_empty(&self, ip: &str) -> DeviceInfo {
        self.lookup(ip).cloned().unwrap_or_default()
    }

    #[allow(dead_code)]
    pub fn len(&self) -> usize {
        self.by_ip.len()
    }

    #[allow(dead_code)]
    pub fn is_empty(&self) -> bool {
        self.by_ip.is_empty()
    }
}

fn choose_host_name(names: &[String]) -> String {
    for n in names {
        let lower = n.to_ascii_lowercase();
        if lower != "localhost" && lower != "localhost.localdomain" && !n.is_empty() {
            return n.trim_end_matches('.').to_string();
        }
    }
    String::new()
}

/// Parse dnsmasq DHCP lease lines:
/// `<expiry> <mac> <ip> <hostname> <client-id>`
pub fn parse_dhcp_leases(content: &str) -> Vec<LeaseEntry> {
    let mut out = Vec::new();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 4 {
            continue;
        }
        let Ok(ip) = fields[2].parse::<IpAddr>() else {
            continue;
        };
        let mac = fields[1].trim().to_ascii_lowercase();
        let host_raw = fields[3].trim();
        let hostname = if host_raw == "*" {
            String::new()
        } else {
            host_raw.trim_end_matches('.').to_string()
        };
        let client_id = fields.get(4).copied().unwrap_or("").to_string();
        out.push(LeaseEntry {
            expiry: fields[0].to_string(),
            mac,
            ip,
            hostname,
            client_id,
        });
    }
    out
}

/// Parse `/etc/hosts` lines into `(ip, names)` pairs.
pub fn parse_hosts(content: &str) -> Vec<(IpAddr, Vec<String>)> {
    let mut out = Vec::new();
    for raw in content.lines() {
        let line = raw.split_once('#').map(|(l, _)| l).unwrap_or(raw).trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(ip_raw) = parts.next() else {
            continue;
        };
        let Ok(ip) = ip_raw.parse::<IpAddr>() else {
            continue;
        };
        let names: Vec<String> = parts.map(str::to_string).collect();
        if names.is_empty() {
            continue;
        }
        out.push((ip, names));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_dhcp_leases() {
        let content = r#"
1700000000 aa:bb:cc:dd:ee:01 192.168.1.10 phone 01:aa:bb:cc:dd:ee:01
1700000000 aa:bb:cc:dd:ee:02 192.168.1.11 * *
bad line
1700000000 aa:bb:cc:dd:ee:03 not-an-ip tv *
"#;
        let leases = parse_dhcp_leases(content);
        assert_eq!(leases.len(), 2);
        assert_eq!(leases[0].ip, "192.168.1.10".parse::<IpAddr>().unwrap());
        assert_eq!(leases[0].hostname, "phone");
        assert_eq!(leases[0].mac, "aa:bb:cc:dd:ee:01");
        assert_eq!(leases[1].hostname, "");
    }

    #[test]
    fn parses_hosts_with_comments_and_ipv6() {
        let content = r#"
127.0.0.1 localhost
# comment
192.168.1.20 nas.lan nas
fd00::20 v6box.lan v6box # trailing
"#;
        let hosts = parse_hosts(content);
        assert_eq!(hosts.len(), 3);
        assert_eq!(hosts[1].0, "192.168.1.20".parse::<IpAddr>().unwrap());
        assert_eq!(hosts[1].1, vec!["nas.lan", "nas"]);
        assert_eq!(hosts[2].1, vec!["v6box.lan", "v6box"]);
    }

    #[test]
    fn device_table_merges_leases_and_hosts() {
        let leases = "1700000000 aa:bb:cc:dd:ee:01 192.168.1.10 phone *\n\
                      1700000000 aa:bb:cc:dd:ee:02 192.168.1.11 * *\n";
        let hosts = "192.168.1.11 printer.lan printer\n\
                     192.168.1.12 nas.lan nas\n";
        let table = DeviceTable::from_contents(leases, hosts);
        let phone = table.lookup("192.168.1.10").unwrap();
        assert_eq!(phone.name, "phone");
        assert_eq!(phone.mac, "aa:bb:cc:dd:ee:01");
        let printer = table.lookup("192.168.1.11").unwrap();
        assert_eq!(printer.name, "printer.lan");
        assert_eq!(printer.mac, "aa:bb:cc:dd:ee:02");
        let nas = table.lookup("192.168.1.12").unwrap();
        assert_eq!(nas.name, "nas.lan");
        assert_eq!(nas.mac, "");
        assert!(table.lookup("10.0.0.1").is_none());
        assert!(table.lookup("not-an-ip").is_none());
    }

    #[test]
    fn missing_files_yield_empty_table() {
        let table = DeviceTable::load(
            Path::new("/definitely/missing/dhcp.leases"),
            Path::new("/definitely/missing/hosts"),
        );
        assert!(table.is_empty());
    }
}
