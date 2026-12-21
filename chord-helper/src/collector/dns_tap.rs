use super::ring::DnsLogEntry;
use super::CollectorState;
use std::fmt;
use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::time::timeout;

const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_DNS_TCP_LEN: usize = 65_535;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DnsQuestion {
    pub name: String,
    pub qtype: u16,
    pub qclass: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DnsAnswer {
    pub name: String,
    pub rtype: u16,
    pub rclass: u16,
    pub ttl: u32,
    pub data: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedDns {
    pub id: u16,
    pub is_response: bool,
    pub opcode: u8,
    pub rcode: u8,
    pub questions: Vec<DnsQuestion>,
    pub answers: Vec<DnsAnswer>,
}

impl ParsedDns {
    pub fn first_qname(&self) -> String {
        self.questions
            .first()
            .map(|q| q.name.clone())
            .unwrap_or_default()
    }

    pub fn first_qtype(&self) -> u16 {
        self.questions.first().map(|q| q.qtype).unwrap_or(0)
    }

    pub fn rcode_name(&self) -> String {
        rcode_name(self.rcode)
    }

    pub fn human_answers(&self) -> Vec<String> {
        self.answers
            .iter()
            .map(|a| a.data.clone())
            .filter(|s| !s.is_empty())
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DnsParseError {
    TooShort,
    Truncated(&'static str),
    InvalidPointer,
    PointerLoop,
    InvalidLabel,
    NameTooLong,
    InvalidRdata(&'static str),
}

impl fmt::Display for DnsParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DnsParseError::TooShort => write!(f, "DNS packet shorter than 12-byte header"),
            DnsParseError::Truncated(what) => write!(f, "DNS packet truncated at {what}"),
            DnsParseError::InvalidPointer => write!(f, "invalid DNS compression pointer"),
            DnsParseError::PointerLoop => write!(f, "DNS compression pointer loop detected"),
            DnsParseError::InvalidLabel => write!(f, "invalid DNS label"),
            DnsParseError::NameTooLong => write!(f, "DNS name exceeds 255 bytes"),
            DnsParseError::InvalidRdata(what) => write!(f, "invalid DNS rdata: {what}"),
        }
    }
}

impl std::error::Error for DnsParseError {}

fn be_u16(packet: &[u8], off: usize) -> Result<u16, DnsParseError> {
    if off + 2 > packet.len() {
        return Err(DnsParseError::Truncated("u16 field"));
    }
    Ok(u16::from_be_bytes([packet[off], packet[off + 1]]))
}

fn be_u32(packet: &[u8], off: usize) -> Result<u32, DnsParseError> {
    if off + 4 > packet.len() {
        return Err(DnsParseError::Truncated("u32 field"));
    }
    Ok(u32::from_be_bytes([
        packet[off],
        packet[off + 1],
        packet[off + 2],
        packet[off + 3],
    ]))
}

/// Decode a (possibly compressed) DNS name.
/// Returns `(name, next_offset_in_original_stream)`.
pub fn read_dns_name(
    packet: &[u8],
    start: usize,
) -> Result<(String, usize), DnsParseError> {
    let mut pos = start;
    let mut end_offset: Option<usize> = None;
    let mut labels: Vec<String> = Vec::new();
    let mut jumps: usize = 0;
    let mut total_len: usize = 0;

    loop {
        if pos >= packet.len() {
            return Err(DnsParseError::Truncated("name"));
        }
        let len_byte = packet[pos];
        if len_byte & 0xC0 == 0xC0 {
            if pos + 1 >= packet.len() {
                return Err(DnsParseError::Truncated("compression pointer"));
            }
            let ptr = (((len_byte & 0x3F) as usize) << 8) | packet[pos + 1] as usize;
            if end_offset.is_none() {
                end_offset = Some(pos + 2);
            }
            if ptr < 12 || ptr >= packet.len() {
                return Err(DnsParseError::InvalidPointer);
            }
            // Compression pointers must point backwards to a prior occurrence;
            // enforcing that plus a jump cap prevents any pointer cycle.
            if ptr >= pos {
                return Err(DnsParseError::PointerLoop);
            }
            jumps += 1;
            if jumps > 64 {
                return Err(DnsParseError::PointerLoop);
            }
            pos = ptr;
            continue;
        }
        if len_byte & 0xC0 != 0 {
            return Err(DnsParseError::InvalidLabel);
        }
        if len_byte == 0 {
            pos += 1;
            break;
        }
        let label_len = len_byte as usize;
        if label_len > 63 {
            return Err(DnsParseError::InvalidLabel);
        }
        let label_start = pos + 1;
        let label_end = label_start + label_len;
        if label_end > packet.len() {
            return Err(DnsParseError::Truncated("label"));
        }
        total_len += label_len + 1;
        if total_len > 255 {
            return Err(DnsParseError::NameTooLong);
        }
        labels.push(
            String::from_utf8_lossy(&packet[label_start..label_end]).to_ascii_lowercase(),
        );
        pos = label_end;
    }

    Ok((labels.join("."), end_offset.unwrap_or(pos)))
}

fn parse_rdata(
    packet: &[u8],
    rtype: u16,
    rdata_start: usize,
    rdlength: usize,
) -> Result<String, DnsParseError> {
    let end = rdata_start + rdlength;
    if end > packet.len() {
        return Err(DnsParseError::Truncated("rdata"));
    }
    match rtype {
        1 => {
            if rdlength != 4 {
                return Err(DnsParseError::InvalidRdata("A length"));
            }
            Ok(Ipv4Addr::new(
                packet[rdata_start],
                packet[rdata_start + 1],
                packet[rdata_start + 2],
                packet[rdata_start + 3],
            )
            .to_string())
        }
        28 => {
            if rdlength != 16 {
                return Err(DnsParseError::InvalidRdata("AAAA length"));
            }
            let mut octets = [0u8; 16];
            octets.copy_from_slice(&packet[rdata_start..end]);
            Ok(Ipv6Addr::from(octets).to_string())
        }
        2 | 5 | 12 => {
            // NS, CNAME, PTR
            let (name, _) = read_dns_name(packet, rdata_start)?;
            Ok(name)
        }
        15 => {
            // MX: 2-byte preference + name
            if rdlength < 3 {
                return Err(DnsParseError::InvalidRdata("MX length"));
            }
            let (name, _) = read_dns_name(packet, rdata_start + 2)?;
            let pref = be_u16(packet, rdata_start)?;
            Ok(format!("{pref} {name}"))
        }
        16 => {
            // TXT: one or more length-prefixed strings
            let mut pos = rdata_start;
            let mut parts: Vec<String> = Vec::new();
            while pos < end {
                let l = packet[pos] as usize;
                pos += 1;
                if pos + l > end {
                    return Err(DnsParseError::Truncated("TXT string"));
                }
                parts.push(String::from_utf8_lossy(&packet[pos..pos + l]).to_string());
                pos += l;
            }
            Ok(parts.join(" "))
        }
        33 => {
            // SRV: priority, weight, port, target
            if rdlength < 7 {
                return Err(DnsParseError::InvalidRdata("SRV length"));
            }
            let port = be_u16(packet, rdata_start + 4)?;
            let (target, _) = read_dns_name(packet, rdata_start + 6)?;
            Ok(format!("{target}:{port}"))
        }
        _ => {
            let mut hex = String::with_capacity(rdlength * 2 + 8);
            hex.push_str(&format!("TYPE{rtype}:"));
            for b in &packet[rdata_start..end] {
                hex.push_str(&format!("{b:02x}"));
            }
            Ok(hex)
        }
    }
}

pub fn parse_dns_packet(packet: &[u8]) -> Result<ParsedDns, DnsParseError> {
    if packet.len() < 12 {
        return Err(DnsParseError::TooShort);
    }
    let id = be_u16(packet, 0)?;
    let flags = be_u16(packet, 2)?;
    let qdcount = be_u16(packet, 4)? as usize;
    let ancount = be_u16(packet, 6)? as usize;
    // ns/ar counts parsed only for bounds; we do not decode authority/additional.
    let is_response = flags & 0x8000 != 0;
    let opcode = ((flags >> 11) & 0x0F) as u8;
    let rcode = (flags & 0x000F) as u8;

    let mut offset = 12usize;
    let mut questions = Vec::with_capacity(qdcount.min(8));
    for _ in 0..qdcount {
        let (name, next) = read_dns_name(packet, offset)?;
        if next + 4 > packet.len() {
            return Err(DnsParseError::Truncated("question"));
        }
        let qtype = be_u16(packet, next)?;
        let qclass = be_u16(packet, next + 2)?;
        questions.push(DnsQuestion {
            name,
            qtype,
            qclass,
        });
        offset = next + 4;
    }

    let mut answers = Vec::with_capacity(ancount.min(16));
    for _ in 0..ancount {
        let (name, next) = read_dns_name(packet, offset)?;
        if next + 10 > packet.len() {
            return Err(DnsParseError::Truncated("answer header"));
        }
        let rtype = be_u16(packet, next)?;
        let rclass = be_u16(packet, next + 2)?;
        let ttl = be_u32(packet, next + 4)?;
        let rdlength = be_u16(packet, next + 8)? as usize;
        let rdata_start = next + 10;
        if rdata_start + rdlength > packet.len() {
            return Err(DnsParseError::Truncated("answer rdata"));
        }
        let data = parse_rdata(packet, rtype, rdata_start, rdlength)?;
        answers.push(DnsAnswer {
            name,
            rtype,
            rclass,
            ttl,
            data,
        });
        offset = rdata_start + rdlength;
    }

    Ok(ParsedDns {
        id,
        is_response,
        opcode,
        rcode,
        questions,
        answers,
    })
}

pub fn rcode_name(rcode: u8) -> String {
    match rcode {
        0 => "NOERROR".into(),
        1 => "FORMERR".into(),
        2 => "SERVFAIL".into(),
        3 => "NXDOMAIN".into(),
        4 => "NOTIMP".into(),
        5 => "REFUSED".into(),
        6 => "YXDOMAIN".into(),
        7 => "YXRRSET".into(),
        8 => "NXRRSET".into(),
        9 => "NOTAUTH".into(),
        10 => "NOTZONE".into(),
        other => format!("RCODE{other}"),
    }
}

pub fn qtype_name(qtype: u16) -> String {
    match qtype {
        1 => "A".into(),
        2 => "NS".into(),
        5 => "CNAME".into(),
        6 => "SOA".into(),
        12 => "PTR".into(),
        15 => "MX".into(),
        16 => "TXT".into(),
        28 => "AAAA".into(),
        33 => "SRV".into(),
        41 => "OPT".into(),
        43 => "DS".into(),
        46 => "RRSIG".into(),
        47 => "NSEC".into(),
        48 => "DNSKEY".into(),
        64 => "SVCB".into(),
        65 => "HTTPS".into(),
        255 => "ANY".into(),
        257 => "CAA".into(),
        other => format!("TYPE{other}"),
    }
}

pub fn normalize_client_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => IpAddr::V6(v6),
        },
        v4 => v4,
    }
}

fn is_sinkhole_answer(a: &str) -> bool {
    matches!(a, "0.0.0.0" | "::")
}

/// Record one query/response exchange in the collector state.
pub fn record_dns_exchange(
    state: &CollectorState,
    client_ip: IpAddr,
    query: &[u8],
    response: Option<&[u8]>,
    latency_us: u64,
) {
    let client_ip = normalize_client_ip(client_ip);
    let parsed_query = parse_dns_packet(query).ok();
    let domain = parsed_query
        .as_ref()
        .map(ParsedDns::first_qname)
        .unwrap_or_default();
    let qtype = parsed_query
        .as_ref()
        .map(|q| qtype_name(q.first_qtype()))
        .unwrap_or_else(|| "UNKNOWN".into());

    let mut answers: Vec<String> = Vec::new();
    let (status, rcode): (&str, String) = match response {
        None => ("error", "TIMEOUT".into()),
        Some(bytes) => match parse_dns_packet(bytes) {
            Ok(parsed) => {
                let rcode_num = parsed.rcode;
                let rcode_str = parsed.rcode_name();
                answers = parsed.human_answers();
                let hinted = state.is_adblock_hint(&domain);
                let sinkholed = answers.iter().any(|a| is_sinkhole_answer(a));
                let status = if hinted || rcode_num == 3 || rcode_num == 5 || sinkholed {
                    "blocked"
                } else if rcode_num == 0 {
                    "ok"
                } else {
                    "error"
                };
                (status, rcode_str)
            }
            Err(_) => ("error", "FORMERR".into()),
        },
    };

    let client_name = state.resolve_client_name(&client_ip.to_string());
    let ts = state.now_unix();
    let id = state.allocate_id();
    let entry = DnsLogEntry {
        id,
        ts,
        client_ip: client_ip.to_string(),
        client_name,
        domain,
        qtype,
        rcode,
        status: status.to_string(),
        answers,
        latency_us,
    };
    state.record(entry);
}

async fn forward_udp(query: &[u8], upstream: SocketAddr) -> Result<Vec<u8>, String> {
    let bind_addr = if upstream.is_ipv4() {
        "0.0.0.0:0"
    } else {
        "[::]:0"
    };
    let sock = UdpSocket::bind(bind_addr)
        .await
        .map_err(|e| format!("udp bind: {e}"))?;
    sock.connect(upstream)
        .await
        .map_err(|e| format!("udp connect: {e}"))?;
    sock.send(query)
        .await
        .map_err(|e| format!("udp send: {e}"))?;
    let mut buf = vec![0u8; 4096];
    let n = timeout(UPSTREAM_TIMEOUT, sock.recv(&mut buf))
        .await
        .map_err(|_| "udp timeout".to_string())?
        .map_err(|e| format!("udp recv: {e}"))?;
    buf.truncate(n);
    Ok(buf)
}

async fn forward_tcp(query: &[u8], upstream: SocketAddr) -> Result<Vec<u8>, String> {
    let mut stream = timeout(UPSTREAM_TIMEOUT, TcpStream::connect(upstream))
        .await
        .map_err(|_| "tcp connect timeout".to_string())?
        .map_err(|e| format!("tcp connect: {e}"))?;
    let len = query.len();
    if len == 0 || len > MAX_DNS_TCP_LEN {
        return Err("invalid DNS TCP query length".into());
    }
    timeout(UPSTREAM_TIMEOUT, async {
        stream
            .write_all(&(len as u16).to_be_bytes())
            .await
            .map_err(|e| format!("tcp write len: {e}"))?;
        stream
            .write_all(query)
            .await
            .map_err(|e| format!("tcp write query: {e}"))?;
        stream
            .flush()
            .await
            .map_err(|e| format!("tcp flush: {e}"))?;
        let mut len_buf = [0u8; 2];
        stream
            .read_exact(&mut len_buf)
            .await
            .map_err(|e| format!("tcp read len: {e}"))?;
        let rlen = u16::from_be_bytes(len_buf) as usize;
        if rlen == 0 {
            return Err("empty DNS TCP response".into());
        }
        let mut resp = vec![0u8; rlen];
        stream
            .read_exact(&mut resp)
            .await
            .map_err(|e| format!("tcp read resp: {e}"))?;
        Ok(resp)
    })
    .await
    .map_err(|_| "tcp exchange timeout".to_string())?
}

pub async fn run_udp_tap(
    listener: Arc<UdpSocket>,
    upstream: SocketAddr,
    state: Arc<CollectorState>,
) {
    let mut buf = vec![0u8; 4096];
    loop {
        let (len, client_addr) = match listener.recv_from(&mut buf).await {
            Ok(v) => v,
            Err(_) => continue,
        };
        let query = buf[..len].to_vec();
        let listener = listener.clone();
        let state = state.clone();
        tokio::spawn(async move {
            let start = Instant::now();
            let result = forward_udp(&query, upstream).await;
            let latency_us = start.elapsed().as_micros() as u64;
            match result {
                Ok(resp) => {
                    let _ = listener.send_to(&resp, client_addr).await;
                    record_dns_exchange(
                        &state,
                        client_addr.ip(),
                        &query,
                        Some(&resp),
                        latency_us,
                    );
                }
                Err(_) => {
                    record_dns_exchange(&state, client_addr.ip(), &query, None, latency_us);
                }
            }
        });
    }
}

async fn handle_tcp_connection(
    mut stream: TcpStream,
    peer: SocketAddr,
    upstream: SocketAddr,
    state: Arc<CollectorState>,
) {
    loop {
        let mut len_buf = [0u8; 2];
        match timeout(UPSTREAM_TIMEOUT, stream.read_exact(&mut len_buf)).await {
            Ok(Ok(_)) => {}
            _ => break,
        }
        let qlen = u16::from_be_bytes(len_buf) as usize;
        if qlen == 0 {
            break;
        }
        let mut query = vec![0u8; qlen];
        match timeout(UPSTREAM_TIMEOUT, stream.read_exact(&mut query)).await {
            Ok(Ok(_)) => {}
            _ => break,
        }
        let start = Instant::now();
        let result = forward_tcp(&query, upstream).await;
        let latency_us = start.elapsed().as_micros() as u64;
        match result {
            Ok(resp) => {
                if resp.len() > MAX_DNS_TCP_LEN {
                    break;
                }
                let len_bytes = (resp.len() as u16).to_be_bytes();
                let write_ok = timeout(UPSTREAM_TIMEOUT, async {
                    stream.write_all(&len_bytes).await?;
                    stream.write_all(&resp).await?;
                    stream.flush().await
                })
                .await;
                record_dns_exchange(&state, peer.ip(), &query, Some(&resp), latency_us);
                if write_ok.is_err() || !matches!(write_ok, Ok(Ok(()))) {
                    break;
                }
            }
            Err(_) => {
                record_dns_exchange(&state, peer.ip(), &query, None, latency_us);
                break;
            }
        }
    }
}

pub async fn run_tcp_tap(
    listener: TcpListener,
    upstream: SocketAddr,
    state: Arc<CollectorState>,
) {
    loop {
        match listener.accept().await {
            Ok((stream, peer)) => {
                let state = state.clone();
                tokio::spawn(async move {
                    handle_tcp_connection(stream, peer, upstream, state).await;
                });
            }
            Err(_) => continue,
        }
    }
}

/// Helper used by tests and callers that want a simple boxed exchange future.
#[allow(dead_code)]
async fn await_exchange<F: Future<Output = Result<Vec<u8>, String>>>(
    fut: F,
) -> Result<Vec<u8>, String> {
    fut.await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_query(id: u16, name: &str, qtype: u16) -> Vec<u8> {
        let mut p = Vec::new();
        p.extend_from_slice(&id.to_be_bytes());
        p.extend_from_slice(&0x0100u16.to_be_bytes()); // RD
        p.extend_from_slice(&1u16.to_be_bytes()); // QDCOUNT
        p.extend_from_slice(&0u16.to_be_bytes());
        p.extend_from_slice(&0u16.to_be_bytes());
        p.extend_from_slice(&0u16.to_be_bytes());
        for label in name.split('.') {
            if label.is_empty() {
                continue;
            }
            p.push(label.len() as u8);
            p.extend_from_slice(label.as_bytes());
        }
        p.push(0);
        p.extend_from_slice(&qtype.to_be_bytes());
        p.extend_from_slice(&1u16.to_be_bytes());
        p
    }

    #[test]
    fn parses_query() {
        let q = build_query(0x1234, "www.Example.COM", 1);
        let parsed = parse_dns_packet(&q).unwrap();
        assert_eq!(parsed.id, 0x1234);
        assert!(!parsed.is_response);
        assert_eq!(parsed.questions.len(), 1);
        assert_eq!(parsed.first_qname(), "www.example.com");
        assert_eq!(parsed.first_qtype(), 1);
        assert_eq!(qtype_name(parsed.first_qtype()), "A");
        assert!(parsed.answers.is_empty());
    }

    #[test]
    fn parses_response_with_compression_and_a_answer() {
        // header: id=1, flags=0x8180 (response, NOERROR), qd=1, an=1
        let mut p = vec![0x00, 0x01, 0x81, 0x80, 0x00, 0x01, 0x00, 0x01, 0, 0, 0, 0];
        // question at offset 12: example.com
        p.extend_from_slice(&[7]);
        p.extend_from_slice(b"example");
        p.extend_from_slice(&[3]);
        p.extend_from_slice(b"com");
        p.push(0);
        p.extend_from_slice(&1u16.to_be_bytes()); // A
        p.extend_from_slice(&1u16.to_be_bytes()); // IN
        // answer name pointer to offset 12
        p.extend_from_slice(&[0xC0, 0x0C]);
        p.extend_from_slice(&1u16.to_be_bytes()); // A
        p.extend_from_slice(&1u16.to_be_bytes());
        p.extend_from_slice(&60u32.to_be_bytes());
        p.extend_from_slice(&4u16.to_be_bytes());
        p.extend_from_slice(&[1, 2, 3, 4]);
        let parsed = parse_dns_packet(&p).unwrap();
        assert!(parsed.is_response);
        assert_eq!(parsed.rcode_name(), "NOERROR");
        assert_eq!(parsed.answers.len(), 1);
        assert_eq!(parsed.answers[0].name, "example.com");
        assert_eq!(parsed.answers[0].rtype, 1);
        assert_eq!(parsed.answers[0].ttl, 60);
        assert_eq!(parsed.human_answers(), vec!["1.2.3.4"]);
    }

    #[test]
    fn parses_cname_and_aaaa_answers() {
        let mut p = vec![0x00, 0x02, 0x81, 0x80, 0x00, 0x01, 0x00, 0x02, 0, 0, 0, 0];
        // question: a.test
        p.extend_from_slice(&[1]);
        p.extend_from_slice(b"a");
        p.extend_from_slice(&[4]);
        p.extend_from_slice(b"test");
        p.push(0);
        p.extend_from_slice(&28u16.to_be_bytes());
        p.extend_from_slice(&1u16.to_be_bytes());
        // answer 1: CNAME a.test -> b.test
        p.extend_from_slice(&[0xC0, 0x0C]);
        p.extend_from_slice(&5u16.to_be_bytes());
        p.extend_from_slice(&1u16.to_be_bytes());
        p.extend_from_slice(&30u32.to_be_bytes());
        // rdata: b + pointer to "test" at question offset 12+2+2? compute:
        // question starts 12: [1]'a' at 12-13, [4]'test' at 14..19? offset:
        // 12 len(1), 13 'a', 14 len(4), 15..18 'test', 19 root, 20 qtype...
        let test_off: u16 = 14;
        let rdata: Vec<u8> = vec![1, b'b', 0xC0, test_off as u8];
        p.extend_from_slice(&(rdata.len() as u16).to_be_bytes());
        p.extend_from_slice(&rdata);
        // answer 2: AAAA pointer to question
        p.extend_from_slice(&[0xC0, 0x0C]);
        p.extend_from_slice(&28u16.to_be_bytes());
        p.extend_from_slice(&1u16.to_be_bytes());
        p.extend_from_slice(&30u32.to_be_bytes());
        p.extend_from_slice(&16u16.to_be_bytes());
        p.extend_from_slice(&[0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
        let parsed = parse_dns_packet(&p).unwrap();
        assert_eq!(parsed.answers.len(), 2);
        assert_eq!(parsed.answers[0].data, "b.test");
        assert_eq!(parsed.answers[1].data, "2001:db8::1");
        assert_eq!(parsed.human_answers(), vec!["b.test", "2001:db8::1"]);
    }

    #[test]
    fn rejects_truncated_packets_and_fields() {
        assert_eq!(parse_dns_packet(&[0u8; 11]).unwrap_err(), DnsParseError::TooShort);
        // header claims one question but no bytes follow
        let mut p = vec![0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
        assert!(matches!(
            parse_dns_packet(&p).unwrap_err(),
            DnsParseError::Truncated(_)
        ));
        // truncated label
        p.extend_from_slice(&[5, b'a', b'b']);
        assert!(matches!(
            parse_dns_packet(&p).unwrap_err(),
            DnsParseError::Truncated(_)
        ));
        // truncated answer header
        let mut q = build_query(1, "a.test", 1);
        q[6] = 0;
        q[7] = 1;
        assert!(matches!(
            parse_dns_packet(&q).unwrap_err(),
            DnsParseError::Truncated(_)
        ));
    }

    #[test]
    fn rejects_compression_pointer_loops_and_bounds() {
        // self pointer at offset 12
        let mut p = vec![0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
        p.extend_from_slice(&[0xC0, 0x0C]);
        p.extend_from_slice(&[0, 1, 0, 1]);
        assert_eq!(
            parse_dns_packet(&p).unwrap_err(),
            DnsParseError::PointerLoop
        );
        // pointer to out-of-bounds
        let mut p2 = vec![0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
        p2.extend_from_slice(&[0xC0, 0xFF]);
        p2.extend_from_slice(&[0, 1, 0, 1]);
        assert_eq!(
            parse_dns_packet(&p2).unwrap_err(),
            DnsParseError::InvalidPointer
        );
        // reserved label type 0x40
        let mut p3 = build_query(1, "a.test", 1);
        p3[12] = 0x41;
        assert_eq!(
            parse_dns_packet(&p3).unwrap_err(),
            DnsParseError::InvalidLabel
        );
    }

    #[test]
    fn rejects_bad_rdata_lengths() {
        let mut p = vec![0x00, 0x01, 0x81, 0x80, 0x00, 0x01, 0x00, 0x01, 0, 0, 0, 0];
        p.extend_from_slice(&[1, b'a', 0]);
        p.extend_from_slice(&1u16.to_be_bytes());
        p.extend_from_slice(&1u16.to_be_bytes());
        p.extend_from_slice(&[0xC0, 0x0C]);
        p.extend_from_slice(&1u16.to_be_bytes()); // A
        p.extend_from_slice(&1u16.to_be_bytes());
        p.extend_from_slice(&0u32.to_be_bytes());
        p.extend_from_slice(&3u16.to_be_bytes()); // invalid A length
        p.extend_from_slice(&[1, 2, 3]);
        assert_eq!(
            parse_dns_packet(&p).unwrap_err(),
            DnsParseError::InvalidRdata("A length")
        );
    }

    #[test]
    fn name_too_long_is_rejected() {
        let mut p = vec![0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
        for _ in 0..5 {
            p.push(63);
            p.extend(std::iter::repeat(b'a').take(63));
        }
        p.push(0);
        p.extend_from_slice(&[0, 1, 0, 1]);
        assert_eq!(
            parse_dns_packet(&p).unwrap_err(),
            DnsParseError::NameTooLong
        );
    }

    #[test]
    fn rcode_and_qtype_names() {
        assert_eq!(rcode_name(0), "NOERROR");
        assert_eq!(rcode_name(3), "NXDOMAIN");
        assert_eq!(rcode_name(5), "REFUSED");
        assert_eq!(rcode_name(15), "RCODE15");
        assert_eq!(qtype_name(28), "AAAA");
        assert_eq!(qtype_name(65), "HTTPS");
        assert_eq!(qtype_name(999), "TYPE999");
    }

    #[test]
    fn normalizes_ipv4_mapped_clients() {
        let mapped: IpAddr = "::ffff:192.168.1.5".parse().unwrap();
        assert_eq!(
            normalize_client_ip(mapped),
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 5))
        );
        let plain: IpAddr = "192.168.1.5".parse().unwrap();
        assert_eq!(normalize_client_ip(plain), plain);
    }

    fn make_a_response(query: &[u8], ip: [u8; 4]) -> Vec<u8> {
        let mut r = query.to_vec();
        r[2] = 0x81;
        r[3] = 0x80;
        r[6] = 0x00;
        r[7] = 0x01; // ANCOUNT = 1
        r[8..12].copy_from_slice(&[0, 0, 0, 0]);
        r.extend_from_slice(&[0xC0, 0x0C]); // name pointer to question
        r.extend_from_slice(&1u16.to_be_bytes()); // A
        r.extend_from_slice(&1u16.to_be_bytes()); // IN
        r.extend_from_slice(&60u32.to_be_bytes());
        r.extend_from_slice(&4u16.to_be_bytes());
        r.extend_from_slice(&ip);
        r
    }

    #[test]
    fn udp_tap_forwards_records_and_preserves_client_ip() {
        use crate::collector::{CollectorState, HintSet};
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async move {
            let upstream = UdpSocket::bind("127.0.0.1:0").await.unwrap();
            let upstream_addr = upstream.local_addr().unwrap();
            tokio::spawn(async move {
                let mut buf = [0u8; 1024];
                let (n, peer) = upstream.recv_from(&mut buf).await.unwrap();
                let resp = make_a_response(&buf[..n], [93, 184, 216, 34]);
                upstream.send_to(&resp, peer).await.unwrap();
            });

            let state = Arc::new(CollectorState::new(
                100,
                upstream_addr.to_string(),
                "127.0.0.1:0".into(),
                std::path::PathBuf::new(),
                std::path::PathBuf::new(),
                HintSet::new(),
            ));
            let tap = UdpSocket::bind("127.0.0.1:0").await.unwrap();
            let tap_addr = tap.local_addr().unwrap();
            tokio::spawn(run_udp_tap(Arc::new(tap), upstream_addr, state.clone()));

            let client = UdpSocket::bind("127.0.0.1:0").await.unwrap();
            let query = build_query(0x4242, "example.com", 1);
            client.send_to(&query, tap_addr).await.unwrap();
            let mut buf = [0u8; 1024];
            let (n, _) = timeout(Duration::from_secs(2), client.recv_from(&mut buf))
                .await
                .unwrap()
                .unwrap();
            let parsed = parse_dns_packet(&buf[..n]).unwrap();
            assert!(parsed.is_response);
            assert_eq!(parsed.human_answers(), vec!["93.184.216.34"]);

            // Allow spawned recording task to finish.
            tokio::time::sleep(Duration::from_millis(20)).await;
            let status = state.status_json();
            assert_eq!(status["total_queries"], 1);
            assert_eq!(status["blocked_queries"], 0);
            let logs = state.logs_json(10, None, None, None);
            assert_eq!(logs.len(), 1);
            assert_eq!(logs[0]["domain"], "example.com");
            assert_eq!(logs[0]["client_ip"], "127.0.0.1");
            assert_eq!(logs[0]["qtype"], "A");
            assert_eq!(logs[0]["rcode"], "NOERROR");
            assert_eq!(logs[0]["status"], "ok");
            assert_eq!(logs[0]["answers"], serde_json::json!(["93.184.216.34"]));
        });
    }

    #[test]
    fn tcp_tap_frames_dns_and_records_blocked() {
        use crate::collector::{CollectorState, HintSet};
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async move {
            let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let upstream_addr = upstream_listener.local_addr().unwrap();
            tokio::spawn(async move {
                let (mut conn, _) = upstream_listener.accept().await.unwrap();
                let mut len_buf = [0u8; 2];
                conn.read_exact(&mut len_buf).await.unwrap();
                let qlen = u16::from_be_bytes(len_buf) as usize;
                let mut q = vec![0u8; qlen];
                conn.read_exact(&mut q).await.unwrap();
                let mut resp = make_a_response(&q, [0, 0, 0, 0]);
                // NXDOMAIN response
                resp[3] = 0x83;
                let rlen = (resp.len() as u16).to_be_bytes();
                conn.write_all(&rlen).await.unwrap();
                conn.write_all(&resp).await.unwrap();
                conn.flush().await.unwrap();
            });

            let ambient = HintSet::from_text("ads.test");
            let state = Arc::new(CollectorState::new(
                100,
                upstream_addr.to_string(),
                "127.0.0.1:0".into(),
                std::path::PathBuf::new(),
                std::path::PathBuf::new(),
                ambient,
            ));
            let tap_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let tap_addr = tap_listener.local_addr().unwrap();
            tokio::spawn(run_tcp_tap(tap_listener, upstream_addr, state.clone()));

            let mut client = TcpStream::connect(tap_addr).await.unwrap();
            let query = build_query(0x7777, "ads.test", 1);
            client
                .write_all(&(query.len() as u16).to_be_bytes())
                .await
                .unwrap();
            client.write_all(&query).await.unwrap();
            client.flush().await.unwrap();
            let mut len_buf = [0u8; 2];
            timeout(Duration::from_secs(2), client.read_exact(&mut len_buf))
                .await
                .unwrap()
                .unwrap();
            let rlen = u16::from_be_bytes(len_buf) as usize;
            let mut resp = vec![0u8; rlen];
            timeout(Duration::from_secs(2), client.read_exact(&mut resp))
                .await
                .unwrap()
                .unwrap();
            let parsed = parse_dns_packet(&resp).unwrap();
            assert_eq!(parsed.rcode_name(), "NXDOMAIN");

            tokio::time::sleep(Duration::from_millis(20)).await;
            let status = state.status_json();
            assert_eq!(status["total_queries"], 1);
            assert_eq!(status["blocked_queries"], 1);
            let logs = state.logs_json(10, None, None, Some("blocked"));
            assert_eq!(logs.len(), 1);
            assert_eq!(logs[0]["domain"], "ads.test");
            assert_eq!(logs[0]["rcode"], "NXDOMAIN");
            assert_eq!(logs[0]["client_ip"], "127.0.0.1");
        });
    }
}
