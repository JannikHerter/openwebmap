//! HTTP server with Photon's API: GET /api, GET /reverse, GET /status; and our GET /brand and
//! GET /along.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use owm_search::Stop;
use owm_search::api::{self, Params};

use crate::ahead;
use crate::along;
use crate::brand;
use crate::deadline;
use crate::engine::Engine;
use crate::format;

/// The message of a request without an answer. (This index has everything at hand: it never
/// stops.)
fn message(e: api::Error) -> String {
    match e {
        api::Error::Request(m) => m,
        api::Error::Stop(s) => stopped(s),
    }
}

fn stopped(s: Stop) -> String {
    format!("the index can't be read: {s:?}")
}

pub fn handle_search(e: &Engine, query: &str) -> Result<String, String> {
    ahead::search(e, query).map_err(message)
}

pub fn handle_reverse(e: &Engine, query: &str) -> Result<String, String> {
    api::reverse(e, query).map_err(message)
}

/// The places inside a venue ("At this place" on the place card, venues.rs): `lat`, `lon`,
/// `osm` (the place's own id, "W29989787"), `osm_key` + `osm_value` (for a station node: the
/// station building around it), `limit` (default 50, at most 200), `lang`. A Photon feature
/// collection plus `venue`: the venue found (its id, name and the box of all its parts);
/// none found: no features and no `venue`.
pub fn handle_inside(e: &Engine, query: &str) -> Result<String, String> {
    let p = Params::new(query);
    let Some((lon, lat)) = p.lat_lon()? else {
        return Err("lat and lon are required".into());
    };
    let osm = match p.get("osm") {
        Some(o) if o.strip_prefix(['N', 'W', 'R']).is_some_and(|n| n.parse::<u64>().is_ok()) => {
            Some(o.to_string())
        }
        Some(_) => return Err("Invalid value for 'osm' parameter.".into()),
        None => None,
    };
    let kind = match (p.get("osm_key"), p.get("osm_value")) {
        (Some(k), Some(v)) if crate::venues::group_of(k, v).is_some() => Some(format!("{k}={v}")),
        _ => None,
    };
    let ip = crate::venues::InsideParams {
        lon,
        lat,
        osm,
        kind,
        limit: p.num::<usize>("limit")?.unwrap_or(50).clamp(1, crate::venues::MAX_LIMIT),
    };
    let found = crate::venues::inside(e, &ip);
    let hits = found.as_ref().map(|f| f.hits.as_slice()).unwrap_or_default();
    let mut answer = format::collection_value(e, hits, &p.lang(e)).map_err(stopped)?;
    if let Some(f) = &found {
        answer["venue"] = serde_json::json!({
            "osm": f.venue.osm, "name": f.venue.name, "bbox": f.bbox, "parts": f.parts.len(),
        });
    }
    Ok(answer.to_string())
}

/// `/brand` (ours, not Photon's): the nearest stores of the chain the query names, nearest
/// first, one per site; an empty collection when it names no chain, or none near the
/// location asked about (see brand.rs).
pub fn handle_brand(e: &Engine, query: &str) -> Result<String, String> {
    let p = Params::new(query);
    let q = p.get("q").unwrap_or("").to_string();
    if q.trim().is_empty() {
        return Err("q parameter is required".into());
    }
    let bp = brand::BrandParams {
        q,
        bias: p.lat_lon()?,
        limit: p.num::<usize>("limit")?.unwrap_or(10).clamp(1, 50),
    };
    format::collection(e, &brand::stores(e, &bp), &p.lang(e)).map_err(stopped)
}

/// `/along` (ours): the places along a route (along.rs). `line`: an encoded polyline with 5
/// decimals; `within`: metres from it (default 1,500, at most 10,000); `osm_tag`, `osm_extra` as
/// for /reverse; `q`: a chain or words of a name; `limit` (default 40, at most 100), `lang`. A
/// Photon feature collection in the order the places come along the line, plus `total` (how many
/// there are, `limit` of them spread over the line are answered) and `complete` (false: the time
/// was up before the whole line was searched).
pub fn handle_along(e: &Engine, query: &str) -> Result<String, String> {
    let p = Params::new(query);
    let line = along::decode_line(p.get("line").unwrap_or("")).ok_or("Invalid value for 'line' parameter.")?;
    let ap = along::AlongParams {
        line,
        within_km: (p.float("within")?.unwrap_or(1500.0) / 1000.0).clamp(0.1, along::MAX_WITHIN_KM),
        limit: p.num::<usize>("limit")?.unwrap_or(40).clamp(1, 100),
        tags: p.tags()?,
        extra: p.extra()?,
        q: p.get("q").unwrap_or("").to_string(),
    };
    let found = along::along(e, &ap)?;
    let mut answer = format::collection_value(e, &found.hits, &p.lang(e)).map_err(stopped)?;
    answer["total"] = found.total.into();
    answer["complete"] = found.complete.into();
    Ok(answer.to_string())
}

/// Status, content type and body of a request (path and query string).
pub fn route(engine: &Engine, path: &str, query: &str) -> (u16, String) {
    let result = match path {
        "/api" | "/api/" => Some(handle_search(engine, query)),
        "/reverse" | "/reverse/" => Some(handle_reverse(engine, query)),
        "/inside" => Some(handle_inside(engine, query)),
        "/brand" => Some(handle_brand(engine, query)),
        "/along" => Some(handle_along(engine, query)),
        "/status" => {
            Some(Ok(format!("{{\"status\":\"Ok\",\"import_date\":\"{}\"}}", engine.meta.data_timestamp)))
        }
        _ => None,
    };
    match result {
        Some(Ok(body)) => (200, body),
        Some(Err(msg)) => (400, serde_json::json!({ "message": msg }).to_string()),
        None => (404, "{\"message\":\"not found\"}".into()),
    }
}

const MAX_CONNECTIONS: usize = 512;
const IDLE: Duration = Duration::from_secs(15);
const BUSY_IDLE: Duration = Duration::from_secs(2);

/// A minimal HTTP/1.1 server (GET, keep-alive), one thread per connection. Each response is
/// one write with TCP_NODELAY, so keep-alive clients don't wait for delayed ACKs.
/// Limits of the server (see `Limits::default`).
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// requests processed at the same time (more wait for a slot)
    pub workers: usize,
    /// how long a request may wait for a slot before it gets a 503
    pub queue_wait: Duration,
    /// after this, a request stops optional work and answers with what it has
    pub deadline: Duration,
    pub log_slow_ms: u128,
}

impl Default for Limits {
    fn default() -> Self {
        let cores = thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
        Limits {
            workers: cores.clamp(2, 16),
            queue_wait: Duration::from_secs(5),
            deadline: Duration::from_millis(1500),
            log_slow_ms: 1000,
        }
    }
}

/// A counting semaphore: at most `max` requests are worked on at once, so that a burst of
/// expensive requests can't take every core (Valhalla and MOTIS share the machine).
pub struct Slots {
    used: Mutex<usize>,
    freed: Condvar,
    max: usize,
}

impl Slots {
    pub fn new(max: usize) -> Slots {
        Slots { used: Mutex::new(0), freed: Condvar::new(), max: max.max(1) }
    }

    pub fn acquire(&self, wait: Duration) -> Option<SlotGuard<'_>> {
        let start = Instant::now();
        let mut used = self.used.lock().unwrap_or_else(|e| e.into_inner());
        while *used >= self.max {
            let left = wait.checked_sub(start.elapsed())?;
            used = self.freed.wait_timeout(used, left).unwrap_or_else(|e| e.into_inner()).0;
        }
        *used += 1;
        Some(SlotGuard(self))
    }
}

pub struct SlotGuard<'a>(&'a Slots);

impl Drop for SlotGuard<'_> {
    fn drop(&mut self) {
        let mut used = self.0.used.lock().unwrap_or_else(|e| e.into_inner());
        *used -= 1;
        self.0.freed.notify_one();
    }
}

/// Decrements the open-connection counter when the connection thread ends, also on a panic.
struct OpenGuard(Arc<AtomicUsize>);

impl Drop for OpenGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

/// `more`: header lines, each with its line end.
fn response(status: u16, body: &str, more: &str, keep_alive: bool, head: bool) -> Vec<u8> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        414 => "URI Too Long",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        503 => "Service Unavailable",
        _ => "Error",
    };
    let mut out = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\n{more}Connection: {}\r\n\r\n",
        body.len(),
        if keep_alive { "keep-alive" } else { "close" }
    )
    .into_bytes();
    if !head {
        out.extend_from_slice(body.as_bytes());
    }
    out
}

pub(crate) fn error_body(msg: &str) -> String {
    serde_json::json!({ "message": msg }).to_string()
}

pub fn serve(engine: Arc<Engine>, addr: &str, limits: Limits) -> std::io::Result<()> {
    let slots = Slots::new(limits.workers);
    eprintln!("listening on {addr} ({} documents, {} workers)", engine.n_docs, limits.workers);
    listen(addr, MAX_LINE, move |req| {
        let (status, body) = answer(&engine, req, &slots, limits);
        (status, body, String::new())
    })
}

/// Status, body and more header lines (each with its line end).
pub(crate) type Answer = (u16, String, String);

/// Serves `answer` on `addr`. `max_line`: the longest request line or header line it takes.
pub(crate) fn listen(
    addr: &str,
    max_line: usize,
    answer: impl Fn(&Request) -> Answer + Send + Sync + 'static,
) -> std::io::Result<()> {
    let listener = TcpListener::bind(addr)?;
    let answer = Arc::new(answer);
    let open = Arc::new(AtomicUsize::new(0));
    // refused connections are closed a moment after their 503, once the client's request
    // arrived: closing a socket with unread data resets it, and the client would lose the 503
    let (reject_tx, reject_rx) = std::sync::mpsc::sync_channel::<(TcpStream, Instant)>(256);
    thread::Builder::new().stack_size(64 << 10).spawn(move || {
        let mut buf = [0u8; 16 << 10];
        for (mut stream, at) in reject_rx {
            if let Some(wait) = Duration::from_millis(200).checked_sub(at.elapsed()) {
                thread::sleep(wait);
            }
            if stream.set_nonblocking(true).is_ok() {
                while matches!(stream.read(&mut buf), Ok(n) if n > 0) {}
            }
        }
    })?;
    let max = max_connections();
    for stream in listener.incoming() {
        let mut stream = match stream {
            Ok(s) => s,
            Err(_) => {
                // e.g. out of file descriptors: don't spin
                thread::sleep(Duration::from_millis(10));
                continue;
            }
        };
        if open.load(Ordering::Relaxed) >= max {
            // an answer, not a silent close: a proxy would mark us down
            let _ = stream.set_write_timeout(Some(Duration::from_millis(200)));
            let _ = stream.write_all(&response(503, &error_body("too many connections"), "", false, false));
            let _ = stream.shutdown(std::net::Shutdown::Write);
            let _ = reject_tx.try_send((stream, Instant::now()));
            continue;
        }
        open.fetch_add(1, Ordering::Relaxed);
        let guard = OpenGuard(open.clone());
        let (answer, open) = (answer.clone(), open.clone());
        let spawned = thread::Builder::new().stack_size(1 << 20).spawn(move || {
            let _guard = guard;
            let _ = connection(&stream, max_line, &*answer, (&open, max));
        });
        // on a failed spawn the closure (and the guard) was dropped already
        drop(spawned);
    }
    Ok(())
}

/// Longest request line or header line (Photon's Jetty: 8 KB), most header lines, and how
/// long a client may take to send the request line and headers (slowloris).
const MAX_LINE: usize = 8 * 1024;
const MAX_HEADERS: usize = 100;
const HEADER_DEADLINE: Duration = Duration::from_secs(10);

#[derive(Debug, PartialEq)]
pub struct Request {
    pub method: String,
    pub target: String,
    pub keep_alive: bool,
    /// the X- headers: name in lower case, value
    extra: Vec<(String, String)>,
}

impl Request {
    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        self.extra.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    #[cfg(test)]
    pub(crate) fn of(target: &str, headers: &[(&str, String)]) -> Request {
        let extra = headers.iter().map(|(k, v)| (k.to_string(), v.clone())).collect();
        Request { method: "GET".into(), target: target.into(), keep_alive: true, extra }
    }
}

/// Why a request can't be served: the status to answer with (the connection is closed after).
#[derive(Debug, PartialEq)]
pub enum BadRequest {
    /// the client closed the connection (or sent nothing more): no answer
    Closed,
    Status(u16, &'static str),
}

/// One line up to CRLF/LF, at most `max` bytes.
fn read_line<R: BufRead>(r: &mut R, max: usize, buf: &mut Vec<u8>) -> Result<bool, std::io::Error> {
    buf.clear();
    let n = r.take(max as u64 + 1).read_until(b'\n', buf)?;
    Ok(n > 0)
}

/// Reads the request line and headers. Requests must be GET/HEAD without a body: any
/// Transfer-Encoding, a repeated or non-numeric Content-Length or a body is rejected, so that a
/// proxy and this server can never disagree on where a request ends (request smuggling).
/// `before_read` is called before each line (to set the socket's remaining read timeout).
pub fn read_request<R: BufRead>(
    r: &mut R,
    max_line: usize,
    mut before_read: impl FnMut() -> bool,
) -> Result<Request, BadRequest> {
    let mut buf = Vec::with_capacity(256);
    let io = |e: std::io::Error| match e.kind() {
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut => {
            BadRequest::Status(408, "request timeout")
        }
        _ => BadRequest::Closed,
    };
    if !read_line(r, max_line, &mut buf).map_err(io)? {
        return Err(BadRequest::Closed);
    }
    if buf.len() > max_line || !buf.ends_with(b"\n") {
        return Err(BadRequest::Status(414, "request line too long"));
    }
    let line = std::str::from_utf8(&buf).map_err(|_| BadRequest::Status(400, "request line is not UTF-8"))?;
    let mut parts = line.split_ascii_whitespace();
    let (Some(method), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(BadRequest::Status(400, "bad request line"));
    };
    if !matches!(version, "HTTP/1.1" | "HTTP/1.0") || !target.starts_with('/') {
        return Err(BadRequest::Status(400, "bad request line"));
    }
    let mut req = Request {
        method: method.to_string(),
        target: target.to_string(),
        keep_alive: version == "HTTP/1.1",
        extra: Vec::new(),
    };
    let mut content_length: Option<&'static str> = None;
    for n in 0.. {
        if n > MAX_HEADERS {
            return Err(BadRequest::Status(431, "too many header lines"));
        }
        if !before_read() {
            return Err(BadRequest::Status(408, "request timeout"));
        }
        if !read_line(r, max_line, &mut buf).map_err(io)? {
            return Err(BadRequest::Closed);
        }
        if buf.len() > max_line || !buf.ends_with(b"\n") {
            return Err(BadRequest::Status(431, "header line too long"));
        }
        let h =
            std::str::from_utf8(&buf).map_err(|_| BadRequest::Status(400, "header is not UTF-8"))?.trim_end();
        if h.is_empty() {
            break;
        }
        let Some((k, v)) = h.split_once(':') else {
            return Err(BadRequest::Status(400, "bad header line"));
        };
        if k.is_empty() || k.ends_with(|c: char| c.is_whitespace()) || h.starts_with([' ', '\t']) {
            return Err(BadRequest::Status(400, "bad header line"));
        }
        let k = k.to_ascii_lowercase();
        if k.starts_with("x-") {
            req.extra.push((k, v.trim().to_string()));
            continue;
        }
        let v = v.trim().to_ascii_lowercase();
        match k.as_str() {
            "transfer-encoding" => return Err(BadRequest::Status(400, "request bodies are not supported")),
            "content-length" => {
                if content_length.is_some() {
                    return Err(BadRequest::Status(400, "repeated Content-Length"));
                }
                if v.is_empty() || !v.bytes().all(|c| c.is_ascii_digit()) {
                    return Err(BadRequest::Status(400, "bad Content-Length"));
                }
                if v.trim_start_matches('0') != "" {
                    return Err(BadRequest::Status(400, "request bodies are not supported"));
                }
                content_length = Some("0");
            }
            "connection" => {
                if v.contains("close") {
                    req.keep_alive = false;
                } else if v.contains("keep-alive") {
                    req.keep_alive = true;
                }
            }
            _ => {}
        }
    }
    Ok(req)
}

/// Only the parameter names of a query, for log lines (the values can reveal where someone is).
pub fn log_target(target: &str) -> String {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let mut names: Vec<&str> =
        query.split('&').filter_map(|p| p.split('=').next()).filter(|n| !n.is_empty()).collect();
    names.sort_unstable();
    names.dedup();
    names.truncate(20);
    format!("{} [{}]", &path[..path.len().min(64)], names.join(","))
}

/// Open connections at most: 512, fewer if the file descriptor limit is lower (each takes one).
fn max_connections() -> usize {
    let soft = std::fs::read_to_string("/proc/self/limits").ok().and_then(|l| {
        let line = l.lines().find(|l| l.starts_with("Max open files"))?.to_string();
        line.split_whitespace().nth(3)?.parse::<usize>().ok()
    });
    soft.map_or(MAX_CONNECTIONS, |n| n.saturating_sub(128).clamp(16, MAX_CONNECTIONS))
}

fn answer(engine: &Engine, req: &Request, slots: &Slots, limits: Limits) -> (u16, String) {
    let t = Instant::now();
    let (path, query) = req.target.split_once('?').unwrap_or((req.target.as_str(), ""));
    let answer = if path == "/status" {
        route(engine, path, query)
    } else {
        match slots.acquire(limits.queue_wait) {
            Some(_slot) => {
                deadline::set(Some(Instant::now() + limits.deadline));
                let r = route(engine, path, query);
                deadline::set(None);
                crate::keep::check();
                r
            }
            None => (503, error_body("busy, try again")),
        }
    };
    let ms = t.elapsed().as_millis();
    if ms >= limits.log_slow_ms {
        eprintln!("slow {ms} ms: {}", log_target(&req.target));
    }
    answer
}

fn connection(
    stream: &TcpStream,
    max_line: usize,
    answer: &impl Fn(&Request) -> Answer,
    (open, max): (&AtomicUsize, usize),
) -> std::io::Result<()> {
    stream.set_nodelay(true)?;
    // one file descriptor per connection: reader and writer share the socket
    let mut reader = BufReader::with_capacity(8192, stream);
    let mut writer = stream;
    loop {
        // idle keep-alive: IDLE (BUSY_IDLE when over half the connections are open, so idle
        // ones can't crowd out real requests); once a request started, all its headers
        // within HEADER_DEADLINE
        let idle = if open.load(Ordering::Relaxed) > max / 2 { BUSY_IDLE } else { IDLE };
        stream.set_read_timeout(Some(idle))?;
        let mut started: Option<Instant> = None;
        let req = read_request(&mut reader, max_line, || {
            let start = *started.get_or_insert_with(Instant::now);
            match HEADER_DEADLINE.checked_sub(start.elapsed()) {
                Some(left) if !left.is_zero() => stream.set_read_timeout(Some(left)).is_ok(),
                _ => false,
            }
        });
        let req = match req {
            Ok(r) => r,
            Err(BadRequest::Closed) => return Ok(()),
            Err(BadRequest::Status(code, msg)) => {
                let _ = writer.write_all(&response(code, &error_body(msg), "", false, false));
                return Ok(());
            }
        };
        let head = req.method == "HEAD";
        let (status, body, more) = if req.method != "GET" && !head {
            (405, error_body("method not allowed"), String::new())
        } else {
            answer(&req)
        };
        writer.write_all(&response(status, &body, &more, req.keep_alive, head))?;
        if !req.keep_alive {
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slots_limit_concurrency() {
        let s = Slots::new(2);
        let a = s.acquire(Duration::from_millis(10)).unwrap();
        let _b = s.acquire(Duration::from_millis(10)).unwrap();
        assert!(s.acquire(Duration::from_millis(20)).is_none());
        drop(a);
        assert!(s.acquire(Duration::from_millis(10)).is_some());
    }

    #[test]
    fn logs_only_parameter_names() {
        assert_eq!(log_target("/api?q=K%C3%B6ln&lat=50.9&lon=6.9&lat=1"), "/api [lat,lon,q]");
        let long = format!("/api?q={}", "x".repeat(5000));
        assert!(log_target(&long).len() < 100);
    }

    fn parse(raw: &[u8]) -> Result<Request, BadRequest> {
        read_request(&mut std::io::Cursor::new(raw.to_vec()), MAX_LINE, || true)
    }

    #[test]
    fn http_parser_accepts_plain_gets() {
        let r = parse(b"GET /api?q=a HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n").unwrap();
        assert_eq!((r.method.as_str(), r.target.as_str(), r.keep_alive), ("GET", "/api?q=a", true));
        let r = parse(b"GET / HTTP/1.0\r\n\r\n").unwrap();
        assert!(!r.keep_alive);
        let r = parse(b"GET / HTTP/1.1\r\nConnection: close\r\n\r\n").unwrap();
        assert!(!r.keep_alive);
        assert_eq!(parse(b""), Err(BadRequest::Closed));
    }

    #[test]
    fn http_parser_rejects_smuggling() {
        let bad = |raw: &[u8]| matches!(parse(raw), Err(BadRequest::Status(400, _)));
        assert!(bad(b"GET / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n"));
        assert!(bad(b"GET / HTTP/1.1\r\nTransfer-Encoding : chunked\r\n\r\n"));
        assert!(bad(b"GET / HTTP/1.1\r\nContent-Length: 5\r\n\r\nhello"));
        assert!(bad(b"GET / HTTP/1.1\r\nContent-Length: 0\r\nContent-Length: 0\r\n\r\n"));
        assert!(bad(b"GET / HTTP/1.1\r\nContent-Length: abc\r\n\r\n"));
        assert!(bad(b"GET / HTTP/1.1\r\nContent-Length: -1\r\n\r\n"));
        assert!(bad(b"GET / HTTP/1.1\r\n folded: x\r\n\r\n"));
        assert!(bad(b"GET / HTTP/1.1\r\nno colon\r\n\r\n"));
        assert!(bad(b"GET / HTTP/2\r\n\r\n"));
        assert!(bad(b"GET /\xff HTTP/1.1\r\n\r\n"));
        assert!(bad(b"GET x HTTP/1.1\r\n\r\n"));
    }

    #[test]
    fn http_parser_limits() {
        let long = format!("GET /{} HTTP/1.1\r\n\r\n", "a".repeat(9000));
        assert_eq!(parse(long.as_bytes()), Err(BadRequest::Status(414, "request line too long")));
        let mut many = String::from("GET / HTTP/1.1\r\n");
        for i in 0..200 {
            many.push_str(&format!("X-{i}: y\r\n"));
        }
        many.push_str("\r\n");
        assert!(matches!(parse(many.as_bytes()), Err(BadRequest::Status(431, _))));
        // a header deadline that has passed
        let r = read_request(
            &mut std::io::Cursor::new(b"GET / HTTP/1.1\r\nA: b\r\n\r\n".to_vec()),
            MAX_LINE,
            || false,
        );
        assert_eq!(r, Err(BadRequest::Status(408, "request timeout")));
    }
}
