use serde_json::Value as JsonValue;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::Duration;

/// Hard cap on a single HTTP response body, to prevent OOM on routers.
pub const MAX_HTTP_BODY_BYTES: usize = 8 * 1024 * 1024;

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
    // RFC 9112: strip #fragment before building the HTTP request-target.
    let rest = rest.split('#').next().unwrap_or(rest);
    let (authority, path) = match rest.find(|c| c == '/' || c == '?') {
        Some(idx) => {
            let tail = &rest[idx..];
            if tail.starts_with('/') {
                (&rest[..idx], tail.to_string())
            } else {
                (&rest[..idx], format!("/{tail}"))
            }
        }
        None => (rest, "/".to_string()),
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
        path,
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
    Trailers,
    Done,
}

struct ChunkedDecoder {
    buf: Vec<u8>,
    state: ChunkState,
    max_body: usize,
    decoded_total: usize,
}

impl ChunkedDecoder {
    fn new() -> Self {
        Self::with_limit(MAX_HTTP_BODY_BYTES)
    }

    fn with_limit(max_body: usize) -> Self {
        Self {
            buf: Vec::new(),
            state: ChunkState::Size,
            max_body,
            decoded_total: 0,
        }
    }

    fn is_done(&self) -> bool {
        self.state == ChunkState::Done
    }

    /// Called at EOF: a chunked body is only complete after the terminating
    /// zero-size chunk and its trailing CRLF.
    fn finish(&self) -> Result<(), String> {
        if self.state == ChunkState::Done {
            Ok(())
        } else {
            Err("incomplete chunked response: EOF before terminating chunk".into())
        }
    }

    fn feed(&mut self, input: &[u8]) -> Result<Vec<u8>, String> {
        if self.state == ChunkState::Done {
            return Ok(Vec::new());
        }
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
                    if size_text.is_empty()
                        || !size_text.bytes().all(|b| b.is_ascii_hexdigit())
                    {
                        return Err(format!(
                            "invalid chunk size '{size_text}' in chunked response"
                        ));
                    }
                    let size = usize::from_str_radix(size_text, 16)
                        .map_err(|_| format!("chunk size overflow '{size_text}' in chunked response"))?;
                    self.buf.drain(..pos + 2);
                    if size == 0 {
                        self.state = ChunkState::Trailers;
                    } else {
                        if size > self.max_body.saturating_sub(self.decoded_total) {
                            return Err(format!(
                                "HTTP response body exceeds limit of {} bytes",
                                self.max_body
                            ));
                        }
                        self.state = ChunkState::Data(size);
                    }
                }
                ChunkState::Data(remaining) => {
                    if self.buf.is_empty() {
                        break;
                    }
                    let take = remaining.min(self.buf.len());
                    if self.decoded_total.saturating_add(take) > self.max_body {
                        return Err(format!(
                            "HTTP response body exceeds limit of {} bytes",
                            self.max_body
                        ));
                    }
                    out.extend_from_slice(&self.buf[..take]);
                    self.buf.drain(..take);
                    self.decoded_total += take;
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
                    if self.buf.len() == 1 && self.buf[0] == b'\r' {
                        break;
                    }
                    if self.buf.starts_with(b"\r\n") {
                        self.buf.drain(..2);
                        self.state = ChunkState::Size;
                    } else {
                        return Err(
                            "malformed chunked response: missing CRLF after chunk data".into()
                        );
                    }
                }
                ChunkState::Trailers => {
                    let pos = match self.buf.windows(2).position(|w| w == b"\r\n") {
                        Some(p) => p,
                        None => break,
                    };
                    self.buf.drain(..pos + 2);
                    if pos == 0 {
                        self.buf.clear();
                        self.state = ChunkState::Done;
                        break;
                    }
                }
            }
        }
        Ok(out)
    }
}

#[derive(Debug)]
pub struct HttpResponse {
    pub status: u16,
    pub body: String,
}

/// Reads the complete HTTP response body after headers, enforcing
/// `max_body` and strict Content-Length / chunked framing.
fn read_body_from_stream(
    stream: &mut TcpStream,
    head: &ResponseHead,
    initial: Vec<u8>,
    max_body: usize,
) -> Result<Vec<u8>, String> {
    let chunked = header_is_chunked(&head.headers);
    let content_length = match header_value(&head.headers, "content-length") {
        Some(v) => {
            let n = v
                .trim()
                .parse::<u64>()
                .map_err(|_| format!("invalid Content-Length header '{v}'"))?;
            if n > max_body as u64 {
                return Err(format!(
                    "HTTP response body exceeds limit of {max_body} bytes (Content-Length {n})"
                ));
            }
            Some(n as usize)
        }
        None => None,
    };
    let mut tmp = [0u8; 4096];

    if chunked {
        let mut decoder = ChunkedDecoder::with_limit(max_body);
        let mut decoded = Vec::new();
        let mut raw = initial;
        loop {
            if !raw.is_empty() {
                decoded.extend_from_slice(&decoder.feed(&raw)?);
                raw.clear();
                if decoded.len() > max_body {
                    return Err(format!(
                        "HTTP response body exceeds limit of {max_body} bytes"
                    ));
                }
                if decoder.is_done() {
                    return Ok(decoded);
                }
            }
            match stream.read(&mut tmp) {
                Ok(0) => {
                    decoder.finish()?;
                    return Ok(decoded);
                }
                Ok(n) => raw.extend_from_slice(&tmp[..n]),
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(e) => return Err(format!("response read failed: {e}")),
            }
        }
    }

    if let Some(len) = content_length {
        let mut body = Vec::with_capacity(len);
        let take = len.min(initial.len());
        body.extend_from_slice(&initial[..take]);
        if body.len() >= len {
            return Ok(body);
        }
        loop {
            match stream.read(&mut tmp) {
                Ok(0) => {
                    return Err(format!(
                        "truncated HTTP response: expected {len} bytes, got {}",
                        body.len()
                    ));
                }
                Ok(n) => {
                    let need = len - body.len();
                    let take = need.min(n);
                    body.extend_from_slice(&tmp[..take]);
                    if body.len() >= len {
                        return Ok(body);
                    }
                }
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(e) => return Err(format!("response read failed: {e}")),
            }
        }
    }

    if initial.len() > max_body {
        return Err(format!(
            "HTTP response body exceeds limit of {max_body} bytes"
        ));
    }
    let mut body = initial;
    loop {
        match stream.read(&mut tmp) {
            Ok(0) => return Ok(body),
            Ok(n) => {
                if body.len().saturating_add(n) > max_body {
                    return Err(format!(
                        "HTTP response body exceeds limit of {max_body} bytes"
                    ));
                }
                body.extend_from_slice(&tmp[..n]);
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("response read failed: {e}")),
        }
    }
}

fn request_http(
    url: &Url,
    path_override: Option<&str>,
    timeout: Duration,
    bearer: Option<&str>,
) -> Result<HttpResponse, String> {
    request_http_with_limit(
        url,
        path_override,
        timeout,
        bearer,
        MAX_HTTP_BODY_BYTES,
    )
}

fn validate_bearer_token(token: &str) -> Result<(), String> {
    if token.contains(['\r', '\n']) {
        return Err("bearer token must not contain CR or LF characters".into());
    }
    Ok(())
}

fn request_http_with_limit(
    url: &Url,
    path_override: Option<&str>,
    timeout: Duration,
    bearer: Option<&str>,
    max_body: usize,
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
            validate_bearer_token(token)?;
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

    let initial = buf[head.body_start..].to_vec();
    let decoded = read_body_from_stream(&mut stream, &head, initial, max_body)?;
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
            validate_bearer_token(token)?;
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
                let decoded = decoder.feed(&raw)?;
                raw.clear();
                if !decoded.is_empty() {
                    emit_lines(&mut pending, &decoded, &mut on_line);
                }
                if decoder.is_done() {
                    return Ok(());
                }
            } else {
                let data = std::mem::take(&mut raw);
                emit_lines(&mut pending, &data, &mut on_line);
            }
        }
        match stream.read(&mut tmp) {
            Ok(0) => {
                if chunked {
                    decoder.finish()?;
                }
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
    native_proxy_http_get_with_limit(proxy_port, url, timeout_sec, MAX_HTTP_BODY_BYTES)
}

fn native_proxy_http_get_with_limit(
    proxy_port: u16,
    url: &str,
    timeout_sec: u64,
    max_body: usize,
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

    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let head = loop {
        if buf.len() > 256 * 1024 {
            return Err("proxy response headers too large".into());
        }
        match stream.read(&mut tmp) {
            Ok(0) => return Err("proxy closed connection before response headers".into()),
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("proxy read failed: {e}")),
        }
        if let Some(head) = parse_head(&buf) {
            break head;
        }
    };
    let initial = buf[head.body_start..].to_vec();
    let body_bytes = read_body_from_stream(&mut stream, &head, initial, max_body)?;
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
        out.extend_from_slice(&dec.feed(b"5\r\nhello\r\n").unwrap());
        out.extend_from_slice(&dec.feed(b"6\r\n world\r\n0\r\n\r\n").unwrap());
        assert_eq!(String::from_utf8(out).unwrap(), "hello world");
        assert_eq!(dec.state, ChunkState::Done);
        assert!(dec.finish().is_ok());
    }

    #[test]
    fn decodes_chunked_with_extensions_and_trailers() {
        let mut dec = ChunkedDecoder::new();
        let data = b"4;ext=1\r\nWiki\r\n5\r\npedia\r\n0\r\nX-Trailer: yes\r\n\r\n";
        let out = dec.feed(data).unwrap();
        assert_eq!(String::from_utf8(out).unwrap(), "Wikipedia");
        assert!(dec.is_done());
    }

    #[test]
    fn chunked_decoder_rejects_malformed_hex_size() {
        let mut dec = ChunkedDecoder::new();
        let err = dec.feed(b"zz\r\nhello\r\n").unwrap_err();
        assert!(err.contains("invalid chunk size"), "{err}");

        let mut dec = ChunkedDecoder::new();
        let huge = "f".repeat(32);
        let input = format!("{huge}\r\n");
        let err = dec.feed(input.as_bytes()).unwrap_err();
        assert!(
            err.contains("overflow") || err.contains("exceeds limit"),
            "{err}"
        );
    }

    #[test]
    fn chunked_decoder_rejects_missing_crlf_after_data() {
        let mut dec = ChunkedDecoder::new();
        let err = dec.feed(b"5\r\nhelloXX").unwrap_err();
        assert!(err.contains("missing CRLF"), "{err}");

        // A lone LF is also corrupted, not tolerated.
        let mut dec = ChunkedDecoder::new();
        let err = dec.feed(b"5\r\nhello\n").unwrap_err();
        assert!(err.contains("missing CRLF"), "{err}");
    }

    #[test]
    fn chunked_decoder_rejects_premature_eof() {
        let mut dec = ChunkedDecoder::new();
        dec.feed(b"5\r\nhel").unwrap();
        let err = dec.finish().unwrap_err();
        assert!(err.contains("incomplete chunked response"), "{err}");

        // Complete data chunk but no terminating zero chunk.
        let mut dec = ChunkedDecoder::new();
        dec.feed(b"5\r\nhello\r\n").unwrap();
        assert!(dec.finish().is_err());

        // Zero chunk seen but trailing CRLF missing.
        let mut dec = ChunkedDecoder::new();
        dec.feed(b"0\r\n").unwrap();
        assert!(dec.finish().is_err());
    }

    #[test]
    fn chunked_decoder_enforces_body_limit() {
        let mut dec = ChunkedDecoder::with_limit(4);
        let err = dec.feed(b"5\r\nhello\r\n").unwrap_err();
        assert!(err.contains("exceeds limit"), "{err}");

        let mut dec = ChunkedDecoder::with_limit(5);
        let out = dec.feed(b"5\r\nhello\r\n0\r\n\r\n").unwrap();
        assert_eq!(out, b"hello");

        let mut dec = ChunkedDecoder::with_limit(5);
        assert!(dec.feed(b"3\r\nabc\r\n3\r\ndef\r\n").is_err());
    }

    fn serve_once(response: Vec<u8>) -> u16 {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            if let Ok((mut conn, _)) = listener.accept() {
                let mut req = [0u8; 1024];
                let _ = conn.read(&mut req);
                let _ = conn.write_all(&response);
            }
        });
        port
    }

    fn make_response(headers: &str, body: &[u8]) -> Vec<u8> {
        let mut out = format!("HTTP/1.1 200 OK\r\n{headers}\r\n").into_bytes();
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn request_http_honors_content_length_exact() {
        let response = make_response("Content-Length: 5\r\nConnection: close\r\n", b"hello");
        let port = serve_once(response);
        let url = parse_url(&format!("http://127.0.0.1:{port}/")).unwrap();
        let resp = request_http_with_limit(
            &url,
            None,
            Duration::from_secs(2),
            None,
            MAX_HTTP_BODY_BYTES,
        )
        .unwrap();
        assert_eq!(resp.status, 200);
        assert_eq!(resp.body, "hello");
    }

    #[test]
    fn request_http_rejects_truncated_content_length() {
        let response = make_response("Content-Length: 10\r\nConnection: close\r\n", b"hello");
        let port = serve_once(response);
        let url = parse_url(&format!("http://127.0.0.1:{port}/")).unwrap();
        let err = request_http_with_limit(
            &url,
            None,
            Duration::from_secs(2),
            None,
            MAX_HTTP_BODY_BYTES,
        )
        .unwrap_err();
        assert!(err.contains("truncated HTTP response"), "{err}");
    }

    #[test]
    fn request_http_rejects_oversized_content_length_immediately() {
        let response = make_response("Content-Length: 999999999\r\nConnection: close\r\n", b"");
        let port = serve_once(response);
        let url = parse_url(&format!("http://127.0.0.1:{port}/")).unwrap();
        let err = request_http_with_limit(
            &url,
            None,
            Duration::from_secs(2),
            None,
            1024,
        )
        .unwrap_err();
        assert!(err.contains("exceeds limit"), "{err}");
    }

    #[test]
    fn request_http_enforces_body_limit_without_content_length() {
        let response = make_response("Connection: close\r\n", b"0123456789");
        let port = serve_once(response);
        let url = parse_url(&format!("http://127.0.0.1:{port}/")).unwrap();
        let err = request_http_with_limit(
            &url,
            None,
            Duration::from_secs(2),
            None,
            8,
        )
        .unwrap_err();
        assert!(err.contains("exceeds limit"), "{err}");
    }

    #[test]
    fn request_http_enforces_body_limit_on_chunked_body() {
        let chunked = b"5\r\nhello\r\n5\r\nworld\r\n0\r\n\r\n";
        let response = make_response("Transfer-Encoding: chunked\r\n", chunked);
        let port = serve_once(response.clone());
        let url = parse_url(&format!("http://127.0.0.1:{port}/")).unwrap();
        let err = request_http_with_limit(&url, None, Duration::from_secs(2), None, 8)
            .unwrap_err();
        assert!(err.contains("exceeds limit"), "{err}");

        let port = serve_once(response);
        let url = parse_url(&format!("http://127.0.0.1:{port}/")).unwrap();
        let resp = request_http_with_limit(&url, None, Duration::from_secs(2), None, 10).unwrap();
        assert_eq!(resp.body, "helloworld");
    }

    #[test]
    fn request_http_rejects_truncated_chunked_stream() {
        let response = make_response("Transfer-Encoding: chunked\r\n", b"5\r\nhello\r\n");
        let port = serve_once(response);
        let url = parse_url(&format!("http://127.0.0.1:{port}/")).unwrap();
        let err = request_http_with_limit(
            &url,
            None,
            Duration::from_secs(2),
            None,
            MAX_HTTP_BODY_BYTES,
        )
        .unwrap_err();
        assert!(err.contains("incomplete chunked response"), "{err}");
    }

    #[test]
    fn native_proxy_http_get_honors_content_length_and_limits() {
        // Exact Content-Length.
        let response = make_response("Content-Length: 5\r\nConnection: close\r\n", b"hello");
        let port = serve_once(response);
        let res = native_proxy_http_get_with_limit(
            port,
            "http://example.test/",
            2,
            MAX_HTTP_BODY_BYTES,
        )
        .unwrap();
        assert_eq!(res.status, Some(200));
        assert_eq!(res.body, "hello");

        // Oversized Content-Length rejected before body read.
        let response = make_response("Content-Length: 100\r\nConnection: close\r\n", b"");
        let port = serve_once(response);
        let err = native_proxy_http_get_with_limit(port, "http://example.test/", 2, 10)
            .unwrap_err();
        assert!(err.contains("exceeds limit"), "{err}");

        // Truncated Content-Length.
        let response = make_response("Content-Length: 10\r\nConnection: close\r\n", b"hello");
        let port = serve_once(response);
        let err = native_proxy_http_get_with_limit(
            port,
            "http://example.test/",
            2,
            MAX_HTTP_BODY_BYTES,
        )
        .unwrap_err();
        assert!(err.contains("truncated HTTP response"), "{err}");

        // Chunked malformed hex rejected.
        let response = make_response(
            "Transfer-Encoding: chunked\r\nConnection: close\r\n",
            b"zz\r\nboom\r\n",
        );
        let port = serve_once(response);
        let err = native_proxy_http_get_with_limit(
            port,
            "http://example.test/",
            2,
            MAX_HTTP_BODY_BYTES,
        )
        .unwrap_err();
        assert!(err.contains("invalid chunk size"), "{err}");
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

    #[test]
    fn parse_url_splits_authority_on_slash_query_and_fragment() {
        let u1 = parse_url("http://example.com?foo=1").unwrap();
        assert_eq!(u1.scheme, "http");
        assert_eq!(u1.host, "example.com");
        assert_eq!(u1.port, 80);
        assert_eq!(u1.path, "/?foo=1");

        let u2 = parse_url("https://example.com#section").unwrap();
        assert_eq!(u2.scheme, "https");
        assert_eq!(u2.host, "example.com");
        assert_eq!(u2.port, 443);
        assert_eq!(u2.path, "/");

        let u3 = parse_url("https://example.com:8443?a=1&b=2#top").unwrap();
        assert_eq!(u3.host, "example.com");
        assert_eq!(u3.port, 8443);
        assert_eq!(u3.path, "/?a=1&b=2");

        let u4 = parse_url("http://[::1]:8080?x=1").unwrap();
        assert_eq!(u4.host, "::1");
        assert_eq!(u4.port, 8080);
        assert_eq!(u4.path, "/?x=1");

        let u5 = parse_url("http://example.com/path?q=1").unwrap();
        assert_eq!(u5.host, "example.com");
        assert_eq!(u5.port, 80);
        assert_eq!(u5.path, "/path?q=1");

        let u6 = parse_url("http://example.com").unwrap();
        assert_eq!(u6.host, "example.com");
        assert_eq!(u6.path, "/");
    }
}
