//! HTTP server with Photon's API: GET /api, GET /reverse, GET /status; and our GET /brand.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::brand;
use crate::engine::Engine;
use crate::format;
use crate::search::{self, ExtraFilter, ReverseParams, SearchParams, TagFilter};

fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() && b[i + 1].is_ascii_hexdigit() && b[i + 2].is_ascii_hexdigit() => {
                let hex = |c: u8| (c as char).to_digit(16).unwrap_or(0) as u8;
                out.push(hex(b[i + 1]) * 16 + hex(b[i + 2]));
                i += 2;
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn parse_query(q: &str) -> Vec<(String, String)> {
    q.split('&')
        .filter(|p| !p.is_empty())
        .map(|p| match p.split_once('=') {
            Some((k, v)) => (decode(k), decode(v)),
            None => (decode(p), String::new()),
        })
        .collect()
}

struct Params(Vec<(String, String)>);

/// Most values taken of a repeatable parameter (osm_tag, layer, countrycode).
const MAX_LIST: usize = 16;

/// Photon's layers (AddressType names): unknown ones are a 400, as in Photon.
fn layers(p: &Params) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for l in p.all("layer") {
        if !crate::store::KINDS.contains(&l) {
            return Err(format!("Unknown layer type '{l}'. Available layers: {:?}", crate::store::KINDS));
        }
        out.push(l.to_string());
    }
    Ok(out)
}

impl Params {
    fn get(&self, k: &str) -> Option<&str> {
        self.0.iter().find(|(x, _)| x == k).map(|(_, v)| v.as_str()).filter(|v| !v.is_empty())
    }
    /// All values of a repeatable parameter, without repeats and at most MAX_LIST.
    fn all(&self, k: &str) -> Vec<&str> {
        let mut out: Vec<&str> = Vec::new();
        for v in self.0.iter().filter(|(x, _)| x == k).map(|(_, v)| v.as_str()).filter(|v| !v.is_empty()) {
            if !out.contains(&v) {
                out.push(v);
                if out.len() == MAX_LIST {
                    break;
                }
            }
        }
        out
    }
    fn num<T: std::str::FromStr>(&self, k: &str) -> Result<Option<T>, String> {
        match self.get(k) {
            None => Ok(None),
            Some(v) => {
                v.trim().parse::<T>().map(Some).map_err(|_| format!("Invalid value for '{k}' parameter."))
            }
        }
    }
    /// A finite number (Java's Double.parseDouble, as Photon uses, rejects "nan" and "inf").
    fn float(&self, k: &str) -> Result<Option<f64>, String> {
        match self.num::<f64>(k)? {
            Some(v) if !v.is_finite() => Err(format!("Invalid value for '{k}' parameter.")),
            v => Ok(v),
        }
    }
}

fn lang(e: &Engine, p: &Params) -> String {
    match p.get("lang") {
        Some(l) if l == "default" || e.meta.languages.iter().chain(&e.meta.place_languages).any(|x| x == l) => {
            l.to_string()
        }
        _ => "default".to_string(),
    }
}

fn tags(p: &Params) -> Result<Vec<TagFilter>, String> {
    p.all("osm_tag")
        .into_iter()
        .map(|t| TagFilter::parse(t).ok_or_else(|| "Invalid format for osm_tag parameter.".to_string()))
        .collect()
}

fn lat_lon(p: &Params) -> Result<Option<(f64, f64)>, String> {
    match (p.float("lon")?, p.float("lat")?) {
        (Some(lon), Some(lat)) if (-180.0..=180.0).contains(&lon) && (-90.0..=90.0).contains(&lat) => {
            Ok(Some((lon, lat)))
        }
        (None, None) => Ok(None),
        _ => Err("Invalid or incomplete 'lat'/'lon' parameters.".into()),
    }
}

/// "minLon,minLat,maxLon,maxLat" (Photon's order), four finite numbers within the world.
fn parse_bbox(b: &str) -> Result<[f64; 4], String> {
    let v: Vec<f64> = b
        .split(',')
        .map(|x| x.trim().parse::<f64>())
        .collect::<Result<_, _>>()
        .map_err(|_| "Invalid bbox")?;
    if v.len() != 4
        || v.iter().any(|x| !x.is_finite())
        || v[0].abs() > 180.0
        || v[2].abs() > 180.0
        || v[1].abs() > 90.0
        || v[3].abs() > 90.0
    {
        return Err("Invalid bbox".into());
    }
    Ok([v[0].min(v[2]), v[1].min(v[3]), v[0].max(v[2]), v[1].max(v[3])])
}

pub fn handle_search(e: &Engine, query: &str) -> Result<String, String> {
    let p = Params(parse_query(query));
    let q = p.get("q").unwrap_or("").to_string();
    if q.trim().is_empty() {
        return Err("q parameter is required".into());
    }
    let bbox = match p.get("bbox") {
        Some(b) => Some(parse_bbox(b)?),
        None => None,
    };
    let lang = lang(e, &p);
    let sp = SearchParams {
        q,
        bias: lat_lon(&p)?,
        zoom: p.float("zoom")?.map(|z| (z as i32).clamp(0, 18)).unwrap_or(12),
        scale: p.float("location_bias_scale")?.map(|s| s.clamp(0.0, 1.0)).unwrap_or(0.4),
        limit: p.num::<usize>("limit")?.unwrap_or(15).clamp(1, 50),
        lang: lang.clone(),
        tags: tags(&p)?,
        bbox,
        countries: p
            .all("countrycode")
            .iter()
            .flat_map(|c| c.split(','))
            .map(|c| c.trim().to_lowercase())
            .collect(),
        layers: layers(&p)?,
        dedupe: p.get("dedupe") != Some("false"),
        debug: matches!(p.get("debug"), Some("1" | "true")),
    };
    let hits = search::search(e, &sp);
    Ok(format::collection(e, &hits, &lang))
}

pub fn handle_reverse(e: &Engine, query: &str) -> Result<String, String> {
    let p = Params(parse_query(query));
    let Some((lon, lat)) = lat_lon(&p)? else {
        return Err("lat and lon are required".into());
    };
    let lang = lang(e, &p);
    let mut rp = ReverseParams {
        lon,
        lat,
        radius: p.float("radius")?.unwrap_or(1.0).clamp(0.0, search::MAX_RADIUS_KM),
        limit: p.num::<usize>("limit")?.unwrap_or(1).clamp(1, 50),
        tags: tags(&p)?,
        layers: layers(&p)?,
        extra: p
            .all("osm_extra")
            .iter()
            .map(|t| ExtraFilter::parse(t).ok_or_else(|| "Invalid format for osm_extra parameter.".to_string()))
            .collect::<Result<_, _>>()?,
    };
    let Some(steps) = p.get("radius_steps") else {
        return Ok(format::collection(e, &search::reverse(e, &rp), &lang));
    };
    let minimum = p.num::<usize>("min_results")?.unwrap_or(rp.limit);
    if rp.tags.is_empty() || !(1..=rp.limit).contains(&minimum) {
        return Err("radius_steps requires osm_tag and min_results between 1 and limit".into());
    }
    let mut radii = Vec::new();
    for step in steps.split(',') {
        let km = step.parse::<f64>().unwrap_or(f64::NAN);
        let previous = radii.last().copied().unwrap_or(rp.radius);
        if radii.len() == 3 || !(km > previous && km <= search::MAX_RADIUS_KM) {
            return Err("Expected up to three increasing radii after radius, in km".into());
        }
        radii.push(km);
    }

    // Raw hits are an upper bound on the rows after the client's filters. Only skip
    // answers that cannot be enough. Each radius needs its own cells and match cap.
    let mut hits = search::reverse(e, &rp);
    for km in radii {
        if hits.len() >= minimum || search::past_deadline() {
            break;
        }
        let previous = rp.radius;
        rp.radius = km;
        let wider = search::reverse(e, &rp);
        if search::past_deadline() {
            // The wider search may be partial. Let the client try it with a fresh deadline.
            rp.radius = previous;
            break;
        }
        hits = wider;
    }
    let mut answer = format::collection_value(e, &hits, &lang);
    answer["radius_km"] = rp.radius.into();
    Ok(answer.to_string())
}

/// The places inside a venue ("At this place" on the place card, venues.rs): `lat`, `lon`,
/// `osm` (the place's own id, "W29989787"), `osm_key` + `osm_value` (for a station node: the
/// station building around it), `limit` (default 50, at most 200), `lang`. A Photon feature
/// collection plus `venue`: the venue found (its id, name and the box of all its parts);
/// none found: no features and no `venue`.
pub fn handle_inside(e: &Engine, query: &str) -> Result<String, String> {
    let p = Params(parse_query(query));
    let Some((lon, lat)) = lat_lon(&p)? else {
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
    let lang = lang(e, &p);
    let Some(found) = crate::venues::inside(e, &ip) else {
        return Ok(format::collection(e, &[], &lang));
    };
    let features: Vec<serde_json::Value> = found
        .hits
        .iter()
        .map(|h| format::feature(e, h, &lang))
        .filter(|f| !f.is_null())
        .collect();
    Ok(serde_json::json!({
        "type": "FeatureCollection",
        "features": features,
        "venue": { "osm": found.venue.osm, "name": found.venue.name, "bbox": found.bbox, "parts": found.parts.len() },
    })
    .to_string())
}

/// `/brand` (ours, not Photon's): the nearest stores of the chain the query names, nearest
/// first, one per site; an empty collection when it names no chain, or none near the
/// location asked about (see brand.rs).
pub fn handle_brand(e: &Engine, query: &str) -> Result<String, String> {
    let p = Params(parse_query(query));
    let q = p.get("q").unwrap_or("").to_string();
    if q.trim().is_empty() {
        return Err("q parameter is required".into());
    }
    let lang = lang(e, &p);
    let bp = brand::BrandParams {
        q,
        bias: lat_lon(&p)?,
        limit: p.num::<usize>("limit")?.unwrap_or(10).clamp(1, 50),
    };
    let hits = brand::stores(e, &bp);
    Ok(format::collection(e, &hits, &lang))
}

/// Status, content type and body of a request (path and query string).
pub fn route(engine: &Engine, path: &str, query: &str) -> (u16, String) {
    let result = match path {
        "/api" | "/api/" => Some(handle_search(engine, query)),
        "/reverse" | "/reverse/" => Some(handle_reverse(engine, query)),
        "/inside" => Some(handle_inside(engine, query)),
        "/brand" => Some(handle_brand(engine, query)),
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

fn response(status: u16, body: &str, keep_alive: bool, head: bool) -> Vec<u8> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        414 => "URI Too Long",
        431 => "Request Header Fields Too Large",
        503 => "Service Unavailable",
        _ => "Error",
    };
    let mut out = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: {}\r\n\r\n",
        body.len(),
        if keep_alive { "keep-alive" } else { "close" }
    )
    .into_bytes();
    if !head {
        out.extend_from_slice(body.as_bytes());
    }
    out
}

fn error_body(msg: &str) -> String {
    serde_json::json!({ "message": msg }).to_string()
}

pub fn serve(engine: Arc<Engine>, addr: &str, limits: Limits) -> std::io::Result<()> {
    let listener = TcpListener::bind(addr)?;
    eprintln!("listening on {addr} ({} documents, {} workers)", engine.n_docs, limits.workers);
    let open = Arc::new(AtomicUsize::new(0));
    let slots = Arc::new(Slots::new(limits.workers));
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
            let _ = stream.write_all(&response(503, &error_body("too many connections"), false, false));
            let _ = stream.shutdown(std::net::Shutdown::Write);
            let _ = reject_tx.try_send((stream, Instant::now()));
            continue;
        }
        open.fetch_add(1, Ordering::Relaxed);
        let guard = OpenGuard(open.clone());
        let (engine, slots, open) = (engine.clone(), slots.clone(), open.clone());
        let spawned = thread::Builder::new().stack_size(1 << 20).spawn(move || {
            let _guard = guard;
            let _ = connection(&engine, &stream, &slots, limits, (&open, max));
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
}

/// Why a request can't be served: the status to answer with (the connection is closed after).
#[derive(Debug, PartialEq)]
pub enum BadRequest {
    /// the client closed the connection (or sent nothing more): no answer
    Closed,
    Status(u16, &'static str),
}

/// One line up to CRLF/LF, at most MAX_LINE bytes.
fn read_line<R: BufRead>(r: &mut R, buf: &mut Vec<u8>) -> Result<bool, std::io::Error> {
    buf.clear();
    let n = r.take(MAX_LINE as u64 + 1).read_until(b'\n', buf)?;
    Ok(n > 0)
}

/// Reads the request line and headers. Requests must be GET/HEAD without a body: any
/// Transfer-Encoding, a repeated or non-numeric Content-Length or a body is rejected, so that a
/// proxy and this server can never disagree on where a request ends (request smuggling).
/// `before_read` is called before each line (to set the socket's remaining read timeout).
pub fn read_request<R: BufRead>(
    r: &mut R,
    mut before_read: impl FnMut() -> bool,
) -> Result<Request, BadRequest> {
    let mut buf = Vec::with_capacity(256);
    let io = |e: std::io::Error| match e.kind() {
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut => {
            BadRequest::Status(408, "request timeout")
        }
        _ => BadRequest::Closed,
    };
    if !read_line(r, &mut buf).map_err(io)? {
        return Err(BadRequest::Closed);
    }
    if buf.len() > MAX_LINE || !buf.ends_with(b"\n") {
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
    let mut req =
        Request { method: method.to_string(), target: target.to_string(), keep_alive: version == "HTTP/1.1" };
    let mut content_length: Option<&'static str> = None;
    for n in 0.. {
        if n > MAX_HEADERS {
            return Err(BadRequest::Status(431, "too many header lines"));
        }
        if !before_read() {
            return Err(BadRequest::Status(408, "request timeout"));
        }
        if !read_line(r, &mut buf).map_err(io)? {
            return Err(BadRequest::Closed);
        }
        if buf.len() > MAX_LINE || !buf.ends_with(b"\n") {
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
        let (k, v) = (k.to_ascii_lowercase(), v.trim().to_ascii_lowercase());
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

fn connection(
    engine: &Engine,
    stream: &TcpStream,
    slots: &Slots,
    limits: Limits,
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
        let req = read_request(&mut reader, || {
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
                let _ = writer.write_all(&response(code, &error_body(msg), false, false));
                return Ok(());
            }
        };
        let t = Instant::now();
        let head = req.method == "HEAD";
        let (path, query) = req.target.split_once('?').unwrap_or((req.target.as_str(), ""));
        let (status, body) = if req.method != "GET" && !head {
            (405, error_body("method not allowed"))
        } else if path == "/status" {
            route(engine, path, query)
        } else {
            match slots.acquire(limits.queue_wait) {
                Some(_slot) => {
                    search::set_deadline(Some(Instant::now() + limits.deadline));
                    let r = route(engine, path, query);
                    search::set_deadline(None);
                    r
                }
                None => (503, error_body("busy, try again")),
            }
        };
        writer.write_all(&response(status, &body, req.keep_alive, head))?;
        let ms = t.elapsed().as_millis();
        if ms >= limits.log_slow_ms {
            eprintln!("slow {ms} ms: {}", log_target(&req.target));
        }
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
        read_request(&mut std::io::Cursor::new(raw.to_vec()), || true)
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
        let r = read_request(&mut std::io::Cursor::new(b"GET / HTTP/1.1\r\nA: b\r\n\r\n".to_vec()), || false);
        assert_eq!(r, Err(BadRequest::Status(408, "request timeout")));
    }

    #[test]
    fn parameter_parsing() {
        // "%+5" is no escape: a literal "%", "+" (space), "5"
        assert_eq!(decode("%+5"), "% 5");
        assert_eq!(decode("%41%4a"), "AJ");
        let p = Params(parse_query(
            "location_bias_scale=nan&radius=inf&zoom=12&layer=house&layer=house&layer=city",
        ));
        assert!(p.float("location_bias_scale").is_err());
        assert!(p.float("radius").is_err());
        assert_eq!(p.float("zoom").unwrap(), Some(12.0));
        assert_eq!(layers(&p).unwrap(), vec!["house", "city"]);
        assert!(layers(&Params(parse_query("layer=bogus"))).is_err());
        let many = (0..1300).map(|_| "osm_tag=amenity:cafe").collect::<Vec<_>>().join("&");
        assert_eq!(Params(parse_query(&many)).all("osm_tag").len(), 1);
        assert!(
            parse_bbox("1,2,3").is_err()
                && parse_bbox("1,2,3,nan").is_err()
                && parse_bbox("0,0,200,1").is_err()
        );
        assert_eq!(parse_bbox("7,50,6,51").unwrap(), [6.0, 50.0, 7.0, 51.0]);
    }

    #[test]
    fn decodes_query_strings() {
        let p = parse_query("q=K%C3%B6ln+Hbf&osm_tag=amenity%3Acafe&osm_tag=shop:bakery&x");
        assert_eq!(p[0], ("q".to_string(), "Köln Hbf".to_string()));
        assert_eq!(p[1].1, "amenity:cafe");
        assert_eq!(p[2].1, "shop:bakery");
        assert_eq!(p[3], ("x".to_string(), String::new()));
        assert_eq!(decode("100%"), "100%");
        assert_eq!(decode("%zz"), "%zz");
    }
}
