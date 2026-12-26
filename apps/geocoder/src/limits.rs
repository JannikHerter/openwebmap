//! What one client may ask of routing, search and the map's tiles (ADR 0030): `geocoder limits`.
//!
//! The gateway asks this server before it passes such a request on (infra/caddy/Caddyfile). It is
//! in the geocoder's program because its HTTP server is, but it runs as a container of its own:
//! it needs no index and ~3 MB, and neither one's restart touches the other.
//!
//! A client has a bucket of points for each of the three. A request takes out what it costs, and
//! the bucket fills up again by the second. Clients are kept as salted hashes in memory only, and
//! forgotten once their buckets are full (the privacy page promises both). The log has counts.

use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, RandomState};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde::de::IgnoredAny;

use crate::server::{self, Request};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Route,
    Search,
    Tiles,
}
const KINDS: [(Kind, &str); 3] = [(Kind::Route, "route"), (Kind::Search, "search"), (Kind::Tiles, "tiles")];

/// Points a client can use at once, and gets back per second.
#[derive(Clone, Copy, Debug)]
pub struct Amount {
    pub burst: f64,
    pub per_second: f64,
}

/// Far above what people use (`journeys` in the tests: 20 of them at once behind one
/// address), and little enough that the server has room for everybody else. A point of routing is
/// about 20 ms of one of Valhalla's six threads on openwebmap.org: a client that never stops gets
/// two of them, after at most ~10 s with all. A search is ~3 ms, and a point of the map's tiles
/// 50 kB, or 1 MB of a larger piece.
pub const AMOUNTS: [Amount; 3] = [
    Amount { burst: 3000.0, per_second: 100.0 },
    Amount { burst: 2400.0, per_second: 80.0 },
    Amount { burst: 10000.0, per_second: 200.0 },
];

/// "3000/100": the burst and the points per second (compose's LIMIT_ROUTE and so on).
pub fn amount(text: &str) -> Option<Amount> {
    let (burst, per_second) = text.split_once('/')?;
    let a = Amount { burst: burst.trim().parse().ok()?, per_second: per_second.trim().parse().ok()? };
    (a.burst >= 1.0 && a.per_second > 0.0 && a.burst.is_finite() && a.per_second.is_finite()).then_some(a)
}

/// More clients than this at once (made-up IPv6 networks): the ones too many aren't counted.
const MAX_CLIENTS: usize = 100_000;
const SWEEP: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Default)]
struct Bucket {
    /// points taken and not back yet, at the time `at`
    used: f64,
    at: u64,
}

impl Bucket {
    fn used(&self, a: &Amount, now: u64) -> f64 {
        (self.used - now.saturating_sub(self.at) as f64 / 1000.0 * a.per_second).max(0.0)
    }
}

#[derive(Default)]
struct State {
    clients: HashMap<u64, [Bucket; 3]>,
    refused: [u64; 3],
    refused_clients: HashSet<u64>,
}

pub struct Limiter {
    amounts: [Amount; 3],
    /// whether clients on a private network count too (`RATE_LIMIT_PRIVATE_CLIENTS`, as in
    /// packages/shared/src/limits.ts: off only on a development machine)
    private_too: bool,
    /// (a hash with random keys of this process: nothing outside it can tell whose it is)
    salt: RandomState,
    state: Mutex<State>,
}

impl Limiter {
    pub fn new(amounts: [Amount; 3], private_too: bool) -> Limiter {
        Limiter { amounts, private_too, salt: RandomState::new(), state: Mutex::default() }
    }

    /// Takes `cost` points of the client's, or says in how many seconds there are enough. `now` in ms.
    /// A search that nobody waits for leaves a third for the ones somebody does: the times on the other
    /// tabs and the search for other ways to ride can't use up what the next route needs.
    pub fn take(&self, client: &str, kind: Kind, cost: f64, background: bool, now: u64) -> Result<(), u64> {
        let who = network(client);
        if !self.private_too && matches!(who, Client::Address(a) if is_private(a)) {
            return Ok(());
        }
        let key = self.salt.hash_one(&who);
        let i = kind as usize;
        let a = &self.amounts[i];
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.clients.len() >= MAX_CLIENTS && !state.clients.contains_key(&key) {
            return Ok(());
        }
        let bucket = &mut state.clients.entry(key).or_default()[i];
        let used = bucket.used(a, now);
        let room = if background { a.burst * 2.0 / 3.0 } else { a.burst };
        // one that costs more than there ever is needs a full bucket
        let cost = cost.min(room);
        // (not kept as `used`: a refused request changes nothing)
        if used + cost > room {
            state.refused[i] += 1;
            state.refused_clients.insert(key);
            return Err(((used + cost - room) / a.per_second).ceil().max(1.0) as u64);
        }
        *bucket = Bucket { used: used + cost, at: now };
        Ok(())
    }

    /// Forgets the clients whose buckets are full again; what the log says about the last minute.
    pub fn sweep(&self, now: u64) -> Option<String> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.clients.retain(|_, b| b.iter().zip(&self.amounts).any(|(b, a)| b.used(a, now) > 0.0));
        let refused = std::mem::take(&mut state.refused);
        let clients = std::mem::take(&mut state.refused_clients).len();
        if clients == 0 {
            return None;
        }
        let counts: Vec<String> =
            KINDS.iter().map(|&(k, name)| format!("{name} {}", refused[k as usize])).collect();
        Some(format!("refused in the last minute: {} (clients: {clients})", counts.join(", ")))
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.state.lock().unwrap().clients.len()
    }
}

/// Who a limit is for: an IPv4 address or an IPv6 /64, so that one host can't dodge it by
/// changing addresses.
#[derive(Clone, Copy, Debug, Hash, PartialEq)]
enum Client<'a> {
    Address(IpAddr),
    Unknown(&'a str),
}

fn network(client: &str) -> Client<'_> {
    // (without a zone: "fe80::1%eth0")
    match client.split('%').next().unwrap_or("").parse::<IpAddr>().map(|a| a.to_canonical()) {
        Ok(IpAddr::V6(a)) if !a.is_loopback() => {
            Client::Address(Ipv6Addr::from_bits(a.to_bits() >> 64 << 64).into())
        }
        Ok(a) => Client::Address(a),
        Err(_) => Client::Unknown(client),
    }
}

fn is_private(a: IpAddr) -> bool {
    match a {
        IpAddr::V4(a) => a.is_loopback() || a.is_private() || a.is_link_local() || a == Ipv4Addr::UNSPECIFIED,
        IpAddr::V6(a) => a.is_loopback() || a.is_unique_local() || a.is_unicast_link_local(),
    }
}

// What a request costs

#[derive(Deserialize)]
struct Place {
    lat: f64,
    lon: f64,
}

#[derive(Deserialize)]
struct Contour {
    time: Option<f64>,
}

/// The parts of a question to Valhalla that say how much work it is.
#[derive(Deserialize)]
struct Question {
    #[serde(default)]
    locations: Vec<Place>,
    #[serde(default)]
    sources: Vec<Place>,
    #[serde(default)]
    targets: Vec<Place>,
    #[serde(default)]
    contours: Vec<Contour>,
    costing: Option<String>,
    #[serde(default)]
    costing_options: Options,
    linear_cost_factors: Option<IgnoredAny>,
    exclude_polygons: Option<IgnoredAny>,
    avoid_polygons: Option<IgnoredAny>,
}

#[derive(Default, Deserialize)]
struct Options {
    bicycle: Option<Ride>,
}

fn km(a: &Place, b: &Place) -> f64 {
    let h = ((b.lat - a.lat).to_radians() / 2.0).sin().powi(2)
        + a.lat.to_radians().cos()
            * b.lat.to_radians().cos()
            * ((b.lon - a.lon).to_radians() / 2.0).sin().powi(2);
    12_742.0 * h.sqrt().min(1.0).asin()
}

const ROUTE: f64 = 5.0;
/// All places along a whole route: 0.1 to 0.3 s of work across Europe the first time (along.rs).
const ALONG: f64 = 50.0;
/// A question that can't be read. Valhalla refuses most of those at once; one that it can read
/// after all must not be a cheap way in.
const UNREADABLE: f64 = 1000.0;
/// A whole archive, or an offline region's file: up to 43 GB.
const DOWNLOAD: f64 = 50.0;
const MB: f64 = 1_048_576.0;

/// How many times as much as a short route one costs that is so long as the crow flies: fitted to what
/// they take on openwebmap.org (docs/research/2026-12-long-routes.md). Without a car the work grows with
/// the area. Lower bounds (ADR 0023) spare most of it, but only on rides that fit them (`bounded`): 300 km
/// take 3 s with and up to 16 s without them.
fn far(costing: &str, bounded: bool, km: f64) -> f64 {
    1.0 + match costing {
        "auto" | "truck" | "motorcycle" | "bus" | "taxi" => km / 75.0,
        "bicycle" if bounded => km / 50.0 + (km / 110.0).powi(3),
        "bicycle" => (km / 26.0).powi(2),
        _ => (km / 37.0).powi(2),
    }
}

/// The options of a bike ride.
#[derive(Default, Deserialize)]
struct Ride {
    bicycle_type: Option<String>,
    cycling_speed: Option<f64>,
    use_roads: Option<f64>,
    use_hills: Option<f64>,
    avoid_bad_surfaces: Option<f64>,
    use_ferry: Option<f64>,
    #[serde(flatten)]
    others: HashMap<String, IgnoredAny>,
}

impl Ride {
    /// Whether the router has lower bounds for it: one of the apps' four kinds of bike, at about its usual
    /// speed (infra/valhalla/lower-bounds/lower_bounds.cc, `NothingCheaper` and `Scale`).
    fn bounded(&self) -> bool {
        // (as in costingOptions of apps/web's valhalla.ts)
        let (speed, weights) = match (self.bicycle_type.as_deref(), self.use_hills) {
            (None | Some("Hybrid"), None) => (18.0, [None, None, None]),
            // (without a speed it is the city bike's: too slow for the e-bike's bounds)
            (Some("Hybrid"), Some(_)) if self.cycling_speed.is_some() => (22.0, [None, Some(0.8), None]),
            (Some("Road"), _) => (25.0, [Some(0.6), None, None]),
            (Some("Mountain"), _) => (16.0, [None, None, Some(0.0)]),
            _ => return false,
        };
        self.others.is_empty()
            && [self.use_roads, self.use_hills, self.avoid_bad_surfaces] == weights
            && self.use_ferry.unwrap_or(0.5) <= 0.5
            // (in single precision, as there)
            && (0.85f32..=1.4).contains(&(self.cycling_speed.unwrap_or(speed) as f32 / speed as f32))
    }
}

/// Valhalla refuses matrices with more pairs (scripts/data/valhalla-limits.sh).
const MAX_PAIRS: usize = 100;

fn matrix(costing: &str, from: &[Place], to: &[Place]) -> f64 {
    let pairs = from.len() * to.len();
    // (not looked at: thousands of places would keep the limits busy, and so out of the way)
    if pairs > MAX_PAIRS {
        return UNREADABLE;
    }
    let longest = from.iter().flat_map(|a| to.iter().map(move |b| km(a, b))).fold(0.0, f64::max);
    10.0 * (pairs as f64 / 25.0).ceil().max(1.0) * far(costing, false, longest)
}

/// The points of a question to one of Valhalla's actions (its JSON, as the gateway sent it: base64).
fn routing(action: &str, question: &str) -> f64 {
    let read = decode(question).and_then(|json| serde_json::from_slice::<Question>(&json).ok());
    let Some(q) = read else { return UNREADABLE };
    // What no app asks for and makes a short route a long search: weights for single roads (no lower
    // bounds then), and an area closed off, which the router looks for a way into.
    if [q.linear_cost_factors, q.exclude_polygons, q.avoid_polygons].iter().any(Option::is_some) {
        return UNREADABLE;
    }
    let costing = q.costing.as_deref().unwrap_or("");
    // (from stop to stop: each is a search of its own)
    let bounded = q.costing_options.bicycle.as_ref().is_none_or(Ride::bounded);
    let route = || {
        let legs = q.locations.windows(2).map(|w| far(costing, bounded, km(&w[0], &w[1])) - 1.0);
        ROUTE * (1.0 + legs.sum::<f64>())
    };
    match action {
        // (an area by distance is 25 km at most: scripts/data/valhalla-limits.sh)
        "isochrone" => {
            let minutes = q.contours.iter().map(|c| c.time.unwrap_or(30.0)).fold(0.0, f64::max);
            10.0 * (minutes / 15.0).ceil().clamp(1.0, 20.0)
        }
        "sources_to_targets" => matrix(costing, &q.sources, &q.targets),
        // first a matrix of all stops, for their order
        "optimized_route" => route() + matrix(costing, &q.locations, &q.locations),
        _ => route(),
    }
}

/// Base64 as Go writes it.
fn decode(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut bits, mut n) = (0u32, 0);
    for c in text.trim_end_matches('=').bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        bits = bits << 6 | v as u32;
        n += 6;
        if n >= 8 {
            n -= 8;
            out.push((bits >> n) as u8);
        }
    }
    Some(out)
}

/// The points of a piece of a tile archive, by its Range header.
fn piece(range: &str) -> f64 {
    let bytes = range.trim().strip_prefix("bytes=").and_then(|r| r.split_once('-'));
    match bytes.and_then(|(a, b)| Some((a.parse::<u64>().ok()?, b.parse::<u64>().ok()?))) {
        Some((first, last)) => 1.0 + (last.saturating_sub(first) as f64 / MB).floor(),
        // all of it, from somewhere to the end, or several at once
        None => DOWNLOAD,
    }
}

/// What a request of the gateway is about: `/route/<Valhalla's action>`, `/search`, `/along`, `/archive` (a tile
/// archive or an offline region's file) and `/file` (the small ones next to them).
fn cost(req: &Request) -> Option<(Kind, f64)> {
    let header = |name: &str| req.header(name).unwrap_or("");
    let path = req.target.to_ascii_lowercase();
    Some(match path.as_str() {
        "/search" => (Kind::Search, 1.0),
        "/along" => (Kind::Search, ALONG),
        "/file" => (Kind::Tiles, 1.0),
        "/archive" => (Kind::Tiles, piece(header("x-range"))),
        // following a line that is known already: by the length of the line
        "/route/trace_route" | "/route/trace_attributes" => {
            let bytes = header("x-size").parse::<f64>().unwrap_or(MB);
            (Kind::Route, ROUTE * (bytes / 32_768.0).ceil().clamp(1.0, 40.0))
        }
        _ => (Kind::Route, routing(path.strip_prefix("/route/")?, header("x-question"))),
    })
}

/// The service for other websites reads it, which counts what all of them use (apps/platform).
fn price(points: f64) -> String {
    format!("X-Points: {}\r\n", points.ceil())
}

/// The longest header line: a question of 64 kB (the gateway's limit) in base64.
const MAX_LINE: usize = 96 * 1024;

pub fn serve(limiter: Limiter, addr: &str) -> std::io::Result<()> {
    let limiter = Arc::new(limiter);
    let start = Instant::now();
    let ms = move || start.elapsed().as_millis() as u64;
    let sweeper = limiter.clone();
    thread::Builder::new().stack_size(64 << 10).spawn(move || {
        loop {
            thread::sleep(SWEEP);
            if let Some(line) = sweeper.sweep(ms()) {
                eprintln!("{line}");
            }
        }
    })?;
    eprintln!("limits: listening on {addr} {:?}", limiter.amounts);
    server::listen(addr, MAX_LINE, move |req| {
        if req.target == "/status" {
            return (200, "{\"status\":\"Ok\"}".into(), String::new());
        }
        let Some((kind, points)) = cost(req) else {
            return (404, server::error_body("not found"), String::new());
        };
        let background = req.header("x-owm-lane").is_some_and(|lane| lane.starts_with("background"));
        match limiter.take(req.header("x-client-ip").unwrap_or(""), kind, points, background, ms()) {
            Ok(()) => (200, String::new(), price(points)),
            // the gateway hands this to the client as it is
            Err(seconds) => (
                429,
                "{\"error\":\"too many requests, try later\"}".into(),
                format!("Retry-After: {seconds}\r\nCache-Control: no-store\r\n"),
            ),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEN: Amount = Amount { burst: 10.0, per_second: 1.0 };

    fn limiter() -> Limiter {
        Limiter::new([TEN; 3], true)
    }

    #[test]
    fn a_bucket_empties_by_cost_and_fills_by_the_second() {
        let l = limiter();
        assert_eq!(l.take("203.0.113.5", Kind::Route, 6.0, false, 0), Ok(()));
        // 4 left: 6 more in two seconds, and until then the client loses nothing by asking
        assert_eq!(l.take("203.0.113.5", Kind::Route, 6.0, false, 0), Err(2));
        assert_eq!(l.take("203.0.113.5", Kind::Route, 6.0, false, 1900), Err(1));
        assert_eq!(l.take("203.0.113.5", Kind::Route, 6.0, false, 2000), Ok(()));
        // others, and the same client's searches, have their own
        assert_eq!(l.take("203.0.113.6", Kind::Route, 10.0, false, 2000), Ok(()));
        assert_eq!(l.take("203.0.113.5", Kind::Search, 10.0, false, 2000), Ok(()));
        // dearer than a full bucket: once it is full
        assert_eq!(l.take("203.0.113.7", Kind::Route, 99.0, false, 0), Ok(()));
        assert_eq!(l.take("203.0.113.7", Kind::Route, 99.0, false, 0), Err(10));
    }

    #[test]
    fn a_client_is_an_ipv4_address_or_an_ipv6_64() {
        let l = limiter();
        let full = |client: &str| l.take(client, Kind::Tiles, 10.0, false, 0).is_err();
        assert!(!full("2001:db8:1:2::1"));
        assert!(full("2001:db8:1:2:ffff::9"));
        assert!(!full("2001:db8:1:3::1"));
        assert!(!full("203.0.113.5"));
        assert!(full("::ffff:203.0.113.5"));
        assert!(!full("203.0.113.6"));
        assert!(!full("nonsense"));
        assert!(full("nonsense"));
    }

    #[test]
    fn private_clients_count_unless_switched_off() {
        let private =
            ["127.0.0.1", "::1", "192.168.1.2", "172.18.0.1", "fd00::1", "fe80::1%eth0", "::ffff:10.0.0.1"];
        for client in private {
            assert_eq!(limiter().take(client, Kind::Search, 11.0, false, 0), Ok(()));
            let l = limiter();
            l.take(client, Kind::Search, 10.0, false, 0).unwrap();
            assert!(l.take(client, Kind::Search, 1.0, false, 0).is_err(), "{client}");
            let dev = Limiter::new([TEN; 3], false);
            for _ in 0..3 {
                assert_eq!(dev.take(client, Kind::Search, 10.0, false, 0), Ok(()));
            }
        }
        let dev = Limiter::new([TEN; 3], false);
        dev.take("203.0.113.5", Kind::Search, 10.0, false, 0).unwrap();
        assert!(dev.take("203.0.113.5", Kind::Search, 1.0, false, 0).is_err());
    }

    #[test]
    fn forgets_a_client_once_its_buckets_are_full_and_logs_only_counts() {
        let l = limiter();
        l.take("203.0.113.5", Kind::Route, 10.0, false, 0).unwrap();
        l.take("203.0.113.5", Kind::Search, 1.0, false, 0).unwrap();
        for _ in 0..3 {
            l.take("203.0.113.5", Kind::Route, 5.0, false, 0).unwrap_err();
        }
        let line = l.sweep(9_999).unwrap();
        assert_eq!(line, "refused in the last minute: route 3, search 0, tiles 0 (clients: 1)");
        assert_eq!(l.len(), 1);
        assert_eq!(l.sweep(10_000), None);
        assert_eq!(l.len(), 0);
    }

    #[test]
    fn made_up_networks_dont_fill_the_memory() {
        let l = limiter();
        for i in 0..MAX_CLIENTS as u32 + 10 {
            l.take(&Ipv4Addr::from_bits(0x5000_0000 + i).to_string(), Kind::Tiles, 1.0, false, 0).unwrap();
        }
        assert_eq!(l.len(), MAX_CLIENTS);
    }

    fn encode(text: &str) -> String {
        const ABC: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for c in text.as_bytes().chunks(3) {
            let n = (0..3).fold(0u32, |n, i| n << 8 | *c.get(i).unwrap_or(&0) as u32);
            for i in 0..4 {
                out.push(if i <= c.len() { ABC[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
            }
        }
        out
    }

    fn points(action: &str, question: &str) -> f64 {
        routing(action, &encode(question))
    }

    #[test]
    fn the_price_of_a_question_to_the_router() {
        assert_eq!(decode("eyJhIjoi/+8ifQ==").unwrap(), b"{\"a\":\"\xff\xef\"}");
        let trip = |costing: &str, km: f64| {
            let to = 50.0 + km / 111.195;
            format!(
                r#"{{"locations":[{{"lat":50,"lon":7}},{{"lat":{to},"lon":7.0,"type":"break"}}],"costing":"{costing}","alternates":2}}"#
            )
        };
        for (costing, km, expected) in [
            ("auto", 3.0, 5.0),
            ("auto", 900.0, 65.0),
            ("bicycle", 10.0, 6.0),
            ("bicycle", 100.0, 19.0),
            ("bicycle", 440.0, 369.0),
            ("pedestrian", 10.0, 5.0),
            ("pedestrian", 100.0, 42.0),
            ("motor_scooter", 100.0, 42.0),
        ] {
            assert_eq!(points("route", &trip(costing, km)).round(), expected, "{costing} {km} km");
        }
        // the kinds of bike the apps know, and rides without lower bounds
        let ride = |options: &str| {
            let trip = trip("bicycle", 100.0);
            points("route", &format!("{},{options}}}", &trip[..trip.len() - 1])).round()
        };
        for usual in [
            r#""use_ferry":0.5,"bicycle_type":"Hybrid""#,
            r#""use_ferry":0,"bicycle_type":"Road","use_roads":0.6,"cycling_speed":35"#,
            r#""bicycle_type":"Mountain","avoid_bad_surfaces":0"#,
            r#""bicycle_type":"Hybrid","cycling_speed":22,"use_hills":0.8"#,
        ] {
            assert_eq!(ride(&format!(r#""costing_options":{{"bicycle":{{{usual}}}}}"#)), 19.0, "{usual}");
        }
        for other in [
            r#""bicycle_type":"Hybrid","cycling_speed":8"#,
            r#""bicycle_type":"Hybrid","use_roads":1"#,
            r#""bicycle_type":"Hybrid","use_hills":0.8"#,
            r#""shortest":true"#,
        ] {
            assert_eq!(ride(&format!(r#""costing_options":{{"bicycle":{{{other}}}}}"#)), 79.0, "{other}");
        }
        for odd in [r#""linear_cost_factors":[]"#, r#""exclude_polygons":[]"#] {
            assert_eq!(ride(odd), UNREADABLE, "{odd}");
        }
        // more than a route: a matrix, an area, the best order
        let places = r#"[{"lat":50,"lon":7},{"lat":50.1,"lon":7},{"lat":50,"lon":7.1}]"#;
        let matrix = |n: usize| {
            let targets = vec![r#"{"lat":50,"lon":7.2}"#; n].join(",");
            format!(r#"{{"sources":{places},"targets":[{targets}],"costing":"auto"}}"#)
        };
        assert_eq!(points("sources_to_targets", &matrix(3)).round(), 12.0);
        assert_eq!(points("sources_to_targets", &matrix(33)).round(), 50.0);
        // (one that Valhalla refuses isn't worked out: 13 million distances)
        let many = vec![r#"{"lat":1,"lon":1}"#; 3600].join(",");
        assert_eq!(points("optimized_route", &format!(r#"{{"locations":[{many}]}}"#)), 5.0 + UNREADABLE);
        let area = |m: u32| {
            format!(r#"{{"locations":[{{"lat":50,"lon":7}}],"costing":"auto","contours":[{{"time":{m}}}]}}"#)
        };
        assert_eq!(points("isochrone", &area(10)), 10.0);
        assert_eq!(points("isochrone", &area(60)), 40.0);
        assert_eq!(
            points("optimized_route", &format!(r#"{{"locations":{places},"costing":"auto"}}"#)).round(),
            18.0
        );
        // no cheap way round the price
        for odd in ["", "{", r#"{"locations":[{"lat":"50","lon":7}]}"#, r#"{"locations":[],"locations":[]}"#]
        {
            assert_eq!(points("route", odd), UNREADABLE, "{odd}");
        }
    }

    #[test]
    fn an_answer_names_the_price_in_whole_points() {
        assert_eq!(price(1.0), "X-Points: 1\r\n");
        assert_eq!(price(24.01), "X-Points: 25\r\n");
    }

    #[test]
    fn a_search_along_a_route_costs_more_than_others() {
        let price = |target: &str| cost(&Request::of(target, &[])).unwrap();
        assert_eq!(price("/search"), (Kind::Search, 1.0));
        assert_eq!(price("/along"), (Kind::Search, ALONG));
        // 20 people behind one address, each trying two kinds of place in the same second
        assert!(40.0 * ALONG < AMOUNTS[Kind::Search as usize].burst);
    }

    #[test]
    fn the_price_of_a_piece_of_the_map() {
        assert_eq!(piece("bytes=0-16383"), 1.0);
        assert_eq!(piece("bytes=5242880-15728639"), 10.0);
        for whole in ["", "bytes=5-", "bytes=-5", "bytes=0-1,5-6"] {
            assert_eq!(piece(whole), DOWNLOAD, "{whole}");
        }
    }

    /// What a visit asked of openwebmap.org, recorded in a browser on 2026-12-24
    /// (testdata/limits/README.md): when, what kind, how many points.
    fn recorded(file: &str) -> Vec<(u64, Kind, f64)> {
        let path = format!("{}/testdata/limits/{file}.tsv", env!("CARGO_MANIFEST_DIR"));
        let text = std::fs::read_to_string(path).unwrap();
        text.lines()
            .map(|line| {
                let mut parts = line.split('\t');
                let (at, target) = (parts.next().unwrap().parse().unwrap(), parts.next().unwrap());
                let price = parts.next().unwrap_or("");
                let headers =
                    [("x-question", encode(price)), ("x-size", price.into()), ("x-range", price.into())];
                let (kind, points) = cost(&Request::of(target, &headers)).unwrap();
                (at, kind, points)
            })
            .collect()
    }

    /// `people` with one address, each doing `visits` with `pause` ms in
    /// between, for `minutes`, all starting within a minute. How many requests are refused, and the fullest each bucket got.
    fn crowd(people: u64, visits: &[Vec<(u64, Kind, f64)>], minutes: u64, pause: u64) -> (usize, [f64; 3]) {
        let mut all = Vec::new();
        for person in 0..people {
            // (7919: spread over the first minute, the same in every run)
            let mut start = person * 7919 % 60_000;
            for i in person as usize.. {
                let visit = &visits[i % visits.len()];
                all.extend(visit.iter().map(|&(at, kind, points)| (start + at, kind, points)));
                start += visit.last().unwrap().0 + pause;
                if start > minutes * 60_000 {
                    break;
                }
            }
        }
        all.sort_by_key(|r| r.0);
        let l = Limiter::new(AMOUNTS, true);
        let mut most = [0.0f64; 3];
        let mut refused = 0;
        for (at, kind, points) in all {
            refused += l.take("203.0.113.5", kind, points, false, at).is_err() as usize;
            let state = l.state.lock().unwrap();
            let a = &AMOUNTS[kind as usize];
            let used = state.clients.values().map(|b| b[kind as usize].used(a, at)).fold(0.0, f64::max);
            most[kind as usize] = most[kind as usize].max(used / a.burst);
        }
        (refused, most)
    }

    #[test]
    fn journeys_stay_far_below_the_limits() {
        let [visit, bike, drive] = ["visit", "bike", "drive"].map(recorded);
        for (who, visits) in [
            ("planning", vec![visit.clone()]),
            ("cycling", vec![bike.clone()]),
            ("driving", vec![drive.clone()]),
        ] {
            let (refused, most) = crowd(1, &visits, 60, 5_000);
            println!("{who} for an hour: {most:.3?} of the buckets");
            assert_eq!(refused, 0, "{who}");
            assert!(most.iter().all(|&m| m < 0.25), "{who}: {most:?}");
        }
        // the dearest rides: of 440 km, and just under 300 km at a speed without lower bounds. With all the
        // app asks in the background, and again and again with other options
        let ride = |km: f64, speed: u32| {
            let to = 50.0 + km / 111.195;
            points(
                "route",
                &format!(
                    r#"{{"locations":[{{"lat":50,"lon":7}},{{"lat":{to},"lon":7}}],"costing":"bicycle","costing_options":{{"bicycle":{{"cycling_speed":{speed}}}}}}}"#
                ),
            )
        };
        for (cost, extras) in [(ride(440.0, 18), 0), (ride(290.0, 15), 7)] {
            let l = Limiter::new(AMOUNTS, true);
            for i in 0..10 {
                let now = i * 10_000;
                assert_eq!(l.take("203.0.113.5", Kind::Route, cost, false, now), Ok(()), "{cost} {i}");
                for _ in 0..extras {
                    let _ = l.take("203.0.113.5", Kind::Route, cost, true, now + 5_000);
                }
            }
        }
        // one address for many (a mobile network's, a school's), all starting within a minute:
        // 15 people who never pause, 20 who look at what they found for two minutes in between. A third of
        // them plan rides of 160 km, with all the searches for other ways that the app adds
        let all = [visit, bike, drive];
        for (people, pause) in [(15, 5_000), (20, 120_000)] {
            let (refused, most) = crowd(people, &all, 15, pause);
            println!("{people} people behind one address: {most:.2?} of the buckets");
            assert_eq!(refused, 0, "{people} people");
            assert!(most.iter().all(|&m| m < 0.6), "{people} people: {most:?}");
        }
    }

    #[test]
    fn a_script_gets_its_share_and_not_more() {
        let l = Limiter::new(AMOUNTS, true);
        let route = points(
            "route",
            r#"{"locations":[{"lat":52.5,"lon":13.4},{"lat":48.1,"lon":11.6}],"costing":"auto"}"#,
        );
        // 200 routes across the country a second, for ten minutes
        let asked = 120_000;
        let answered =
            (0..asked).filter(|i| l.take("203.0.113.5", Kind::Route, route, false, i * 5).is_ok()).count();
        let share = (AMOUNTS[0].burst + 600.0 * AMOUNTS[0].per_second) / route;
        assert!((answered as f64 - share).abs() < 2.0, "{answered} of {asked}, {share}");
        // meanwhile somebody else has everything
        assert_eq!(l.take("203.0.113.6", Kind::Route, AMOUNTS[0].burst, false, 600_000), Ok(()));
    }
}
