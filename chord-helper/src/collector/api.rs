use super::CollectorState;
use serde_json::{json, Value as JsonValue};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;

const MAX_HEADER_BYTES: usize = 16 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(5);

pub fn parse_query_string(raw: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for pair in raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let k = percent_decode(k);
        let v = percent_decode(v);
        if !k.is_empty() {
            out.insert(k, v);
        }
    }
    out
}

pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let h = hex_val(bytes[i + 1]);
                let l = hex_val(bytes[i + 2]);
                if let (Some(h), Some(l)) = (h, l) {
                    out.push((h << 4) | l);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Pure routing entry point used by the HTTP server and unit tests.
pub fn route(state: &CollectorState, method: &str, target: &str) -> (u16, JsonValue) {
    if !method.eq_ignore_ascii_case("GET") {
        return (405, json!({"error": "method not allowed"}));
    }
    let (path, query_raw) = match target.split_once('?') {
        Some((p, q)) => (p, q),
        None => (target, ""),
    };
    let query = parse_query_string(query_raw);
    match path {
        "/api/status" => (200, state.status_json()),
        "/api/logs" => {
            state.refresh_devices();
            let limit = query
                .get("limit")
                .and_then(|v| v.trim().parse::<usize>().ok())
                .unwrap_or(200)
                .min(10_000);
            let q = query.get("q").map(String::as_str).filter(|s| !s.is_empty());
            let client = query
                .get("client")
                .map(String::as_str)
                .filter(|s| !s.is_empty());
            let status = query
                .get("status")
                .map(String::as_str)
                .filter(|s| !s.is_empty());
            let since_id = query
                .get("since_id")
                .and_then(|v| v.trim().parse::<u64>().ok());
            let items = state.logs_json_since(limit, q, client, status, since_id);
            let latest_id = state.latest_id();
            (200, json!({ "items": items, "latest_id": latest_id }))
        }
        "/api/stats" => (200, state.stats_json()),
        "/api/devices" => {
            state.refresh_devices();
            (200, state.devices_json())
        }
        _ => (404, json!({"error": "not found"})),
    }
}

fn status_text(code: u16) -> &'static str {
    match code {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        431 => "Request Header Fields Too Large",
        _ => "Internal Server Error",
    }
}

async fn write_json_response(
    stream: &mut TcpStream,
    code: u16,
    body: &JsonValue,
) {
    let body_bytes = serde_json::to_vec(body)
        .unwrap_or_else(|_| b"{\"error\":\"serialization failed\"}".to_vec());
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n",
        code,
        status_text(code),
        body_bytes.len()
    );
    let _ = timeout(READ_TIMEOUT, async {
        stream.write_all(head.as_bytes()).await?;
        stream.write_all(&body_bytes).await?;
        stream.flush().await
    })
    .await;
    let _ = stream.shutdown().await;
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

async fn handle_connection(mut stream: TcpStream, state: Arc<CollectorState>) {
    let mut buf: Vec<u8> = Vec::with_capacity(1024);
    let mut tmp = [0u8; 1024];
    let end = loop {
        if buf.len() > MAX_HEADER_BYTES {
            write_json_response(
                &mut stream,
                431,
                &json!({"error": "request header too large"}),
            )
            .await;
            return;
        }
        let n = match timeout(READ_TIMEOUT, stream.read(&mut tmp)).await {
            Ok(Ok(n)) if n > 0 => n,
            _ => return,
        };
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
    };
    let head = String::from_utf8_lossy(&buf[..end]);
    let request_line = head.lines().next().unwrap_or("").trim_end_matches('\r');
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if method.is_empty() || target.is_empty() {
        write_json_response(
            &mut stream,
            400,
            &json!({"error": "bad request"}),
        )
        .await;
        return;
    }
    let (code, body) = route(&state, method, target);
    write_json_response(&mut stream, code, &body).await;
}

pub async fn run_api(listener: TcpListener, state: Arc<CollectorState>) {
    loop {
        match listener.accept().await {
            Ok((stream, _peer)) => {
                let state = state.clone();
                tokio::spawn(async move {
                    handle_connection(stream, state).await;
                });
            }
            Err(_) => continue,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collector::leases::DeviceTable;
    use crate::collector::ring::DnsLogEntry;
    use crate::collector::HintSet;

    fn test_state() -> Arc<CollectorState> {
        let table = DeviceTable::from_contents(
            "1700000000 aa:bb:cc:dd:ee:01 192.168.1.10 phone *\n",
            "",
        );
        let state = Arc::new(CollectorState::new_with_table(
            2000,
            "127.0.0.1:1054".into(),
            "0.0.0.0:1053".into(),
            table,
            HintSet::from_text("ads.test"),
        ));
        state.record(DnsLogEntry {
            id: 1,
            ts: 1_700_000_000,
            client_ip: "192.168.1.10".into(),
            client_name: String::new(),
            domain: "www.example".into(),
            qtype: "A".into(),
            rcode: "NOERROR".into(),
            status: "ok".into(),
            answers: vec!["93.184.216.34".into()],
            latency_us: 1234,
        });
        state.record(DnsLogEntry {
            id: 2,
            ts: 1_700_000_100,
            client_ip: "192.168.1.10".into(),
            client_name: String::new(),
            domain: "ads.test".into(),
            qtype: "AAAA".into(),
            rcode: "NXDOMAIN".into(),
            status: "blocked".into(),
            answers: vec![],
            latency_us: 500,
        });
        state
    }

    #[test]
    fn parses_percent_encoded_query() {
        let q = parse_query_string("q=hello+world%2Etest&status=blocked&empty=&x=%ZZ");
        assert_eq!(q.get("q").map(String::as_str), Some("hello world.test"));
        assert_eq!(q.get("status").map(String::as_str), Some("blocked"));
        assert_eq!(q.get("empty").map(String::as_str), Some(""));
        assert_eq!(q.get("x").map(String::as_str), Some("%ZZ"));
    }

    #[test]
    fn routes_status_logs_stats_devices() {
        let state = test_state();

        let (code, status) = route(&state, "GET", "/api/status");
        assert_eq!(code, 200);
        assert_eq!(status["total_queries"], 2);
        assert_eq!(status["blocked_queries"], 1);
        assert_eq!(status["ring_size"], 2);
        assert_eq!(status["ring_capacity"], 2000);
        assert_eq!(status["upstream"], "127.0.0.1:1054");
        assert_eq!(status["tap_listen"], "0.0.0.0:1053");

        let (code, logs) = route(&state, "GET", "/api/logs?limit=1");
        assert_eq!(code, 200);
        let items = logs["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["domain"], "ads.test");
        assert_eq!(items[0]["client_name"], "phone");
        assert_eq!(items[0]["qtype"], "AAAA");
        assert_eq!(items[0]["rcode"], "NXDOMAIN");
        assert_eq!(items[0]["status"], "blocked");
        assert_eq!(items[0]["latency_us"], 500);
        assert!(items[0]["answers"].is_array());

        let (code, filtered) =
            route(&state, "GET", "/api/logs?q=example&client=phone&status=ok");
        assert_eq!(code, 200);
        let items = filtered["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["domain"], "www.example");
        assert_eq!(items[0]["answers"], json!(["93.184.216.34"]));

        let (code, stats) = route(&state, "GET", "/api/stats");
        assert_eq!(code, 200);
        assert_eq!(stats["total"], 2);
        assert_eq!(stats["blocked"], 1);
        assert_eq!(stats["top_domains"].as_array().unwrap().len(), 2);
        assert_eq!(stats["top_blocked"][0]["domain"], "ads.test");
        assert_eq!(stats["top_clients"][0]["ip"], "192.168.1.10");
        assert_eq!(stats["hourly"].as_array().unwrap().len(), 1);

        let (code, devices) = route(&state, "GET", "/api/devices");
        assert_eq!(code, 200);
        let devs = devices["devices"].as_array().unwrap();
        assert_eq!(devs.len(), 1);
        assert_eq!(devs[0]["ip"], "192.168.1.10");
        assert_eq!(devs[0]["name"], "phone");
        assert_eq!(devs[0]["mac"], "aa:bb:cc:dd:ee:01");
        assert_eq!(devs[0]["queries"], 2);
        assert_eq!(devs[0]["blocked"], 1);
    }

    #[test]
    fn logs_since_id_cursor_and_latest_id() {
        let state = test_state();
        let (code, all) = route(&state, "GET", "/api/logs?since_id=0");
        assert_eq!(code, 200);
        let items = all["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["id"], 2);
        assert_eq!(items[1]["id"], 1);
        assert_eq!(all["latest_id"], 2);

        let (code, cursor) = route(&state, "GET", "/api/logs?since_id=1");
        assert_eq!(code, 200);
        let items = cursor["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["id"], 2);
        assert_eq!(items[0]["domain"], "ads.test");
        assert_eq!(cursor["latest_id"], 2);

        let (code, empty) = route(&state, "GET", "/api/logs?since_id=2");
        assert_eq!(code, 200);
        assert!(empty["items"].as_array().unwrap().is_empty());
        assert_eq!(empty["latest_id"], 2);
    }

    #[test]
    fn rejects_unknown_routes_and_methods() {
        let state = test_state();
        let (code, body) = route(&state, "GET", "/api/nope");
        assert_eq!(code, 404);
        assert_eq!(body["error"], "not found");
        let (code, _) = route(&state, "POST", "/api/status");
        assert_eq!(code, 405);
        let (code, _) = route(&state, "DELETE", "/api/status");
        assert_eq!(code, 405);
    }

    #[test]
    fn http_server_serves_status_json() {
        let state = test_state();
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async move {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            tokio::spawn(run_api(listener, state));
            let mut client = TcpStream::connect(addr).await.unwrap();
            client
                .write_all(b"GET /api/status HTTP/1.1\r\nHost: localhost\r\n\r\n")
                .await
                .unwrap();
            let mut resp = Vec::new();
            timeout(Duration::from_secs(3), client.read_to_end(&mut resp))
                .await
                .unwrap()
                .unwrap();
            let text = String::from_utf8_lossy(&resp);
            assert!(text.starts_with("HTTP/1.1 200 OK\r\n"), "{text}");
            assert!(text.contains("Content-Type: application/json"));
            let body = text.split("\r\n\r\n").nth(1).unwrap();
            let val: JsonValue = serde_json::from_str(body).unwrap();
            assert_eq!(val["total_queries"], 2);
            assert_eq!(val["ring_capacity"], 2000);
        });
    }

    #[test]
    fn http_server_handles_404_and_method() {
        let state = test_state();
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async move {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            tokio::spawn(run_api(listener, state));
            let mut client = TcpStream::connect(addr).await.unwrap();
            client
                .write_all(b"POST /api/status HTTP/1.1\r\nHost: x\r\n\r\n")
                .await
                .unwrap();
            let mut resp = Vec::new();
            timeout(Duration::from_secs(3), client.read_to_end(&mut resp))
                .await
                .unwrap()
                .unwrap();
            let text = String::from_utf8_lossy(&resp);
            assert!(text.starts_with("HTTP/1.1 405 Method Not Allowed\r\n"));
        });
    }

    #[test]
    fn handles_fragmented_http_request() {
        let state = test_state();
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async move {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            tokio::spawn(run_api(listener, state));
            let mut client = TcpStream::connect(addr).await.unwrap();
            client.write_all(b"GET /api/logs?limit=1").await.unwrap();
            tokio::time::sleep(Duration::from_millis(20)).await;
            client
                .write_all(b" HTTP/1.1\r\nHost: localhost\r\n\r\n")
                .await
                .unwrap();
            let mut resp = Vec::new();
            timeout(Duration::from_secs(3), client.read_to_end(&mut resp))
                .await
                .unwrap()
                .unwrap();
            let text = String::from_utf8_lossy(&resp);
            assert!(text.starts_with("HTTP/1.1 200 OK\r\n"));
            let body = text.split("\r\n\r\n").nth(1).unwrap();
            let val: JsonValue = serde_json::from_str(body).unwrap();
            assert_eq!(val["items"].as_array().unwrap().len(), 1);
        });
    }
}
