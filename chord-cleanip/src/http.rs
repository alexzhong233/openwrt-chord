use serde_json::Value as JsonValue;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct Url {
    pub scheme: String,
    pub host: String,
    pub port: u16,
    pub path: String,
}

impl Url {
    pub fn host_header(&self) -> String {
        let host = if self.host.contains(':') {
            format!("[{}]", self.host)
        } else {
            self.host.clone()
        };
        let default_port = if self.scheme == "https" { 443 } else { 80 };
        if self.port == default_port {
            host
        } else {
            format!("{host}:{}", self.port)
        }
    }

    pub fn origin(&self) -> String {
        format!("{}://{}", self.scheme, self.host_header())
    }
}

pub fn parse_url(raw: &str) -> Result<Url, String> {
    let raw = raw.trim();
    let (scheme, rest) = raw
        .split_once("://")
        .ok_or_else(|| format!("invalid URL '{raw}'"))?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err(format!("unsupported URL scheme '{scheme}'"));
    }
    let (authority, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    let (host, port) = if let Some(stripped) = authority.strip_prefix('[') {
        let close = stripped
            .find(']')
            .ok_or_else(|| format!("invalid IPv6 URL '{raw}'"))?;
        let host = stripped[..close].to_string();
        let rest = &stripped[close + 1..];
        let port = if let Some(p) = rest.strip_prefix(':') {
            p.parse::<u16>()
                .map_err(|_| format!("invalid port in URL '{raw}'"))?
        } else if scheme == "https" {
            443
        } else {
            80
        };
        (host, port)
    } else if let Some((h, p)) = authority.rsplit_once(':') {
        if authority.matches(':').count() == 1 {
            (
                h.to_string(),
                p.parse::<u16>()
                    .map_err(|_| format!("invalid port in URL '{raw}'"))?,
            )
        } else {
            (
                authority.to_string(),
                if scheme == "https" { 443 } else { 80 },
            )
        }
    } else {
        (
            authority.to_string(),
            if scheme == "https" { 443 } else { 80 },
        )
    };
    if host.is_empty() {
        return Err(format!("missing host in URL '{raw}'"));
    }
    Ok(Url {
        scheme,
        host,
        port,
        path: path.to_string(),
    })
}

pub fn encode_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for b in value.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            other => {
                out.push('%');
                out.push_str(&format!("{other:02X}"));
            }
        }
    }
    out
}

fn connect(url: &Url, timeout: Duration) -> Result<TcpStream, String> {
    let addrs: Vec<_> = (url.host.as_str(), url.port)
        .to_socket_addrs()
        .map_err(|e| format!("unable to resolve {}: {e}", url.host))?
        .collect();
    let mut last_err = None;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, timeout) {
            Ok(stream) => {
                let _ = stream.set_read_timeout(Some(timeout));
                let _ = stream.set_write_timeout(Some(timeout));
                return Ok(stream);
            }
            Err(e) => last_err = Some(e),
        }
    }
    Err(match last_err {
        Some(e) => format!("unable to connect to {}:{}: {e}", url.host, url.port),
        None => format!("no addresses for {}:{}", url.host, url.port),
    })
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

struct ResponseHead {
    status: u16,
    headers: Vec<(String, String)>,
    body_start: usize,
}

fn parse_head(buf: &[u8]) -> Option<ResponseHead> {
    let end = find_header_end(buf)?;
    let text = String::from_utf8_lossy(&buf[..end]);
    let mut lines = text.lines();
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let _proto = parts.next().unwrap_or("");
    let status = parts
        .next()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    let mut headers = Vec::new();
    for line in lines {
        let line = line.trim_end_matches('\r');
        if let Some((k, v)) = line.split_once(':') {
            headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
        }
    }
    Some(ResponseHead {
        status,
        headers,
        body_start: end + 4,
    })
}

fn header_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.as_str())
}

fn header_is_chunked(headers: &[(String, String)]) -> bool {
    header_value(headers, "transfer-encoding")
        .map(|v| v.to_ascii_lowercase().contains("chunked"))
        .unwrap_or(false)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChunkState {
    Size,
    Data(usize),
    DataCrlf,
    Done,
}

struct ChunkedDecoder {
    buf: Vec<u8>,
    state: ChunkState,
}

impl ChunkedDecoder {
    fn new() -> Self {
        Self {
            buf: Vec::new(),
            state: ChunkState::Size,
        }
    }

    fn feed(&mut self, input: &[u8]) -> Vec<u8> {
        self.buf.extend_from_slice(input);
        let mut out = Vec::new();
        loop {
            match self.state {
                ChunkState::Done => {
                    self.buf.clear();
                    break;
                }
                ChunkState::Size => {
                    let pos = match self.buf.windows(2).position(|w| w == b"\r\n") {
                        Some(p) => p,
                        None => break,
                    };
                    let line = String::from_utf8_lossy(&self.buf[..pos]);
                    let size_text = line.split(';').next().unwrap_or("").trim();
                    let size = match usize::from_str_radix(size_text, 16) {
                        Ok(n) => n,
                        Err(_) => {
                            self.state = ChunkState::Done;
                            self.buf.clear();
                            break;
                        }
                    };
                    self.buf.drain(..pos + 2);
                    if size == 0 {
                        self.state = ChunkState::Done;
                        self.buf.clear();
                        break;
                    }
                    self.state = ChunkState::Data(size);
                }
                ChunkState::Data(remaining) => {
                    if self.buf.is_empty() {
                        break;
                    }
                    let take = remaining.min(self.buf.len());
                    out.extend_from_slice(&self.buf[..take]);
                    self.buf.drain(..take);
                    if take == remaining {
                        self.state = ChunkState::DataCrlf;
                    } else {
                        self.state = ChunkState::Data(remaining - take);
                    }
                }
                ChunkState::DataCrlf => {
                    if self.buf.is_empty() {
                        break;
                    }
                    if self.buf.starts_with(b"\r\n") {
                        self.buf.drain(..2);
                    } else if self.buf[0] == b'\n' {
                        self.buf.drain(..1);
                    } else {
                        // Tolerate a missing CRLF; continue with the next size.
                    }
                    self.state = ChunkState::Size;
                }
            }
        }
        out
    }
}

pub struct HttpResponse {
    pub status: u16,
    pub body: String,
}

fn request_http(
    url: &Url,
    path_override: Option<&str>,
    timeout: Duration,
    bearer: Option<&str>,
) -> Result<HttpResponse, String> {
    if url.scheme != "http" {
        return Err(format!(
            "https request requires curl: {}",
            url.origin()
        ));
    }
    let mut stream = connect(url, timeout)?;
    let path = path_override.unwrap_or(&url.path);
    let mut req = format!(
        "GET {path} HTTP/1.1\r\nHost: {}\r\nUser-Agent: chord-cleanip/1.0\r\nAccept: application/json, text/plain, */*\r\nConnection: close\r\n",
        url.host_header()
    );
    if let Some(token) = bearer {
        if !token.is_empty() {
            req.push_str(&format!("Authorization: Bearer {token}\r\n"));
        }
    }
    req.push_str("\r\n");
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("request write failed: {e}"))?;

    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let head = loop {
        if buf.len() > 256 * 1024 {
            return Err("response headers too large".into());
        }
        let n = stream
            .read(&mut tmp)
            .map_err(|e| format!("response read failed: {e}"))?;
        if n == 0 {
            return Err("connection closed before response headers".into());
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(head) = parse_head(&buf) {
            break head;
        }
    };

    let chunked = header_is_chunked(&head.headers);
    let content_length = header_value(&head.headers, "content-length")
        .and_then(|v| v.trim().parse::<usize>().ok());
    let mut raw = buf[head.body_start..].to_vec();
    let mut decoder = ChunkedDecoder::new();
    let mut decoded = Vec::new();
    let mut eof = false;
    loop {
        if chunked {
            if !raw.is_empty() {
                decoded.extend_from_slice(&decoder.feed(&raw));
                raw.clear();
            }
            if decoder.state == ChunkState::Done {
                break;
            }
        } else if let Some(len) = content_length {
            if raw.len() >= len {
                raw.truncate(len);
                break;
            }
        }
        if eof {
            break;
        }
        match stream.read(&mut tmp) {
            Ok(0) => {
                eof = true;
                if !chunked && content_length.is_none() {
                    decoded.extend_from_slice(&raw);
                    raw.clear();
                } else if !chunked {
                    decoded.extend_from_slice(&raw);
                    raw.clear();
                }
            }
            Ok(n) => raw.extend_from_slice(&tmp[..n]),
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("response read failed: {e}")),
        }
    }
    if !chunked {
        if content_length.is_some() && decoded.is_empty() {
            decoded = raw;
        } else if decoded.is_empty() {
            decoded = raw;
        }
    }
    Ok(HttpResponse {
        status: head.status,
        body: String::from_utf8_lossy(&decoded).to_string(),
    })
}

pub fn http_get_json(
    url: &str,
    timeout_sec: u64,
    bearer: Option<&str>,
) -> Result<JsonValue, String> {
    let parsed = parse_url(url)?;
    let timeout = Duration::from_secs(timeout_sec.max(1));
    let resp = request_http(&parsed, None, timeout, bearer)
        .map_err(|e| format!("GET {url} failed: {e}"))?;
    if resp.status < 200 || resp.status >= 300 {
        return Err(format!(
            "GET {url} returned HTTP {}: {}",
            resp.status,
            crate::parse::truncate_chars(resp.body.trim(), 160)
        ));
    }
    serde_json::from_str(resp.body.trim())
        .map_err(|e| format!("invalid JSON from {url}: {e}"))
}

pub fn join_api(base: &str, path: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    if path.starts_with('/') {
        format!("{base}{path}")
    } else {
        format!("{base}/{path}")
    }
}

fn emit_lines(
    pending: &mut Vec<u8>,
    data: &[u8],
    on_line: &mut dyn FnMut(&str),
) {
    pending.extend_from_slice(data);
    loop {
        let pos = match pending.iter().position(|b| *b == b'\n') {
            Some(p) => p,
            None => break,
        };
        let mut line: Vec<u8> = pending.drain(..=pos).collect();
        if line.last() == Some(&b'\n') {
            line.pop();
        }
        if line.last() == Some(&b'\r') {
            line.pop();
        }
        let text = String::from_utf8_lossy(&line).to_string();
        on_line(&text);
    }
}

/// Opens a streaming HTTP GET (for `/logs?level=...`) and invokes `on_line`
/// for every line received. Reconnects are handled by the caller.
pub fn stream_http_lines<F, S>(
    url: &str,
    connect_timeout: Duration,
    bearer: Option<&str>,
    mut on_line: F,
    should_stop: S,
) -> Result<(), String>
where
    F: FnMut(&str),
    S: Fn() -> bool,
{
    let parsed = parse_url(url)?;
    if parsed.scheme != "http" {
        return Err(format!(
            "streaming /logs requires plain http, got {}",
            parsed.origin()
        ));
    }
    let mut stream = connect(&parsed, connect_timeout)?;
    let mut req = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nUser-Agent: chord-cleanip/1.0\r\nAccept: application/json, text/event-stream\r\nConnection: keep-alive\r\n",
        parsed.path,
        parsed.host_header()
    );
    if let Some(token) = bearer {
        if !token.is_empty() {
            req.push_str(&format!("Authorization: Bearer {token}\r\n"));
        }
    }
    req.push_str("\r\n");
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("stream request write failed: {e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1000)));

    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 8192];
    let head = loop {
        if should_stop() {
            return Ok(());
        }
        if buf.len() > 256 * 1024 {
            return Err("stream headers too large".into());
        }
        match stream.read(&mut tmp) {
            Ok(0) => return Err("stream closed before headers".into()),
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
            Err(e)
                if e.kind() == ErrorKind::WouldBlock
                    || e.kind() == ErrorKind::TimedOut
                    || e.kind() == ErrorKind::Interrupted =>
            {
                continue;
            }
            Err(e) => return Err(format!("stream header read failed: {e}")),
        }
        if let Some(head) = parse_head(&buf) {
            break head;
        }
    };
    if head.status < 200 || head.status >= 300 {
        return Err(format!("logs stream returned HTTP {}", head.status));
    }
    let chunked = header_is_chunked(&head.headers);
    let mut decoder = ChunkedDecoder::new();
    let mut pending = Vec::new();
    let mut raw = buf[head.body_start..].to_vec();

    loop {
        if should_stop() {
            return Ok(());
        }
        if !raw.is_empty() {
            if chunked {
                let decoded = decoder.feed(&raw);
                raw.clear();
                if !decoded.is_empty() {
                    emit_lines(&mut pending, &decoded, &mut on_line);
                }
                if decoder.state == ChunkState::Done {
                    return Ok(());
                }
            } else {
                let data = std::mem::take(&mut raw);
                emit_lines(&mut pending, &data, &mut on_line);
            }
        }
        match stream.read(&mut tmp) {
            Ok(0) => {
                if !pending.is_empty() {
                    let text = String::from_utf8_lossy(&pending).to_string();
                    let text = text.trim_end_matches(|c| c == '\r' || c == '\n');
                    if !text.is_empty() {
                        on_line(text);
                    }
                }
                return Ok(());
            }
            Ok(n) => raw.extend_from_slice(&tmp[..n]),
            Err(e)
                if e.kind() == ErrorKind::WouldBlock
                    || e.kind() == ErrorKind::TimedOut
                    || e.kind() == ErrorKind::Interrupted =>
            {
                continue;
            }
            Err(e) => return Err(format!("stream read failed: {e}")),
        }
    }
}

pub fn curl_available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        Command::new("curl")
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    })
}

#[derive(Debug, Clone)]
pub struct ProxyFetch {
    pub body: String,
    pub status: Option<u16>,
}

fn null_device() -> &'static str {
    if cfg!(windows) {
        "NUL"
    } else {
        "/dev/null"
    }
}

pub fn curl_fetch(
    proxy_port: Option<u16>,
    url: &str,
    timeout_sec: u64,
    status_only: bool,
) -> Result<ProxyFetch, String> {
    let timeout_sec = timeout_sec.max(1);
    let mut cmd = Command::new("curl");
    cmd.arg("-sS")
        .arg("--connect-timeout")
        .arg(timeout_sec.min(10).to_string())
        .arg("--max-time")
        .arg(timeout_sec.to_string())
        .arg("-A")
        .arg("chord-cleanip/1.0");
    if let Some(port) = proxy_port {
        cmd.arg("--noproxy")
            .arg("")
            .arg("-x")
            .arg(format!("http://127.0.0.1:{port}"));
    }
    if status_only {
        cmd.arg("-o").arg(null_device()).arg("-w").arg("%{http_code}");
    }
    cmd.arg("--").arg(url);
    let output = cmd
        .output()
        .map_err(|e| format!("unable to run curl: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(crate::parse::truncate_chars(stderr.trim(), 200));
    }
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    if status_only {
        let code = stdout.trim().parse::<u16>().unwrap_or(0);
        return Ok(ProxyFetch {
            body: String::new(),
            status: Some(code),
        });
    }
    Ok(ProxyFetch {
        body: stdout,
        status: None,
    })
}

fn native_proxy_http_get(
    proxy_port: u16,
    url: &str,
    timeout_sec: u64,
) -> Result<ProxyFetch, String> {
    let parsed = parse_url(url)?;
    if parsed.scheme != "http" {
        return Err("HTTPS probe requires curl".into());
    }
    let timeout = Duration::from_secs(timeout_sec.max(1));
    let addr = ("127.0.0.1", proxy_port)
        .to_socket_addrs()
        .map_err(|e| format!("unable to resolve local proxy: {e}"))?
        .next()
        .ok_or_else(|| "no loopback address".to_string())?;
    let mut stream = TcpStream::connect_timeout(&addr, timeout)
        .map_err(|e| format!("proxy connect failed: {e}"))?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let req = format!(
        "GET {url} HTTP/1.1\r\nHost: {}\r\nUser-Agent: chord-cleanip/1.0\r\nAccept: */*\r\nConnection: close\r\n\r\n",
        parsed.host_header()
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("proxy write failed: {e}"))?;
    let mut raw = Vec::new();
    let mut tmp = [0u8; 4096];
    loop {
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => raw.extend_from_slice(&tmp[..n]),
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => {
                if raw.is_empty() {
                    return Err(format!("proxy read failed: {e}"));
                }
                break;
            }
        }
    }
    let head = parse_head(&raw).ok_or_else(|| "invalid proxy response".to_string())?;
    let chunked = header_is_chunked(&head.headers);
    let body_bytes = if chunked {
        let mut decoder = ChunkedDecoder::new();
        decoder.feed(&raw[head.body_start..])
    } else {
        raw[head.body_start..].to_vec()
    };
    Ok(ProxyFetch {
        body: String::from_utf8_lossy(&body_bytes).to_string(),
        status: Some(head.status),
    })
}

/// Fetches a URL through a local HTTP/mixed proxy port. Uses `curl` when
/// available, with a minimal std-only HTTP proxy fallback.
pub fn probe_via_proxy(
    proxy_port: u16,
    url: &str,
    timeout_sec: u64,
    status_only: bool,
) -> Result<ProxyFetch, String> {
    if curl_available() {
        curl_fetch(Some(proxy_port), url, timeout_sec, status_only)
    } else {
        let res = native_proxy_http_get(proxy_port, url, timeout_sec)?;
        if status_only {
            Ok(ProxyFetch {
                body: String::new(),
                status: res.status,
            })
        } else {
            Ok(res)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_urls_and_encodes_components() {
        let u = parse_url("http://127.0.0.1:9090/proxies?x=1").unwrap();
        assert_eq!(u.scheme, "http");
        assert_eq!(u.host, "127.0.0.1");
        assert_eq!(u.port, 9090);
        assert_eq!(u.path, "/proxies?x=1");
        assert_eq!(u.host_header(), "127.0.0.1:9090");

        let v6 = parse_url("https://[::1]:8443/path").unwrap();
        assert_eq!(v6.host, "::1");
        assert_eq!(v6.port, 8443);
        assert_eq!(v6.host_header(), "[::1]:8443");

        assert_eq!(encode_component("node a/b"), "node%20a%2Fb");
        assert_eq!(join_api("http://127.0.0.1:9090/", "/proxies"), "http://127.0.0.1:9090/proxies");
    }

    #[test]
    fn decodes_chunked_streams() {
        let mut dec = ChunkedDecoder::new();
        let mut out = Vec::new();
        out.extend_from_slice(&dec.feed(b"5\r\nhello\r\n"));
        out.extend_from_slice(&dec.feed(b"6\r\n world\r\n0\r\n\r\n"));
        assert_eq!(String::from_utf8(out).unwrap(), "hello world");
        assert_eq!(dec.state, ChunkState::Done);
    }

    #[test]
    fn emits_split_lines() {
        let mut pending = Vec::new();
        let mut lines = Vec::new();
        let mut collect = |s: &str| lines.push(s.to_string());
        emit_lines(&mut pending, b"one\ntw", &mut collect);
        emit_lines(&mut pending, b"o\r\nthree\n", &mut collect);
        assert_eq!(lines, vec!["one", "two", "three"]);
    }
}
