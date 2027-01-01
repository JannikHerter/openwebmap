//! Places along a route (`/along`): every place of some kinds, of a chain or with some words in
//! its name that is close to a line, however long the line is.
//!
//! The clients asked `/reverse` around points of the route before. That needs a request every few
//! kilometres to miss nothing, and each only answers the places nearest to its point. Here the map
//! cells the line runs through are asked one row after another, and every place in them is measured
//! against the parts of the line near its cell. A long route has far more places than anyone reads,
//! so the answer is spread over the route: each stretch of it gets its share, the closest to the
//! line first.

use std::collections::{BTreeMap, HashSet};
use std::panic::resume_unwind;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use owm_search::index::{Ask, Cells, Filter, Index, Need, Part};
use owm_search::model;
use owm_search::search::{ExtraFilter, Hit, TagFilter, Target, dist_km, extras_pass, tags_pass};
use tantivy::query::BooleanQuery;

use crate::brand;
use crate::deadline;
use crate::engine::Engine;
use crate::keep;
use crate::store::DocRec;
use crate::text;

/// Farthest from the line a place may be (km).
pub const MAX_WITHIN_KM: f64 = 10.0;
/// Longest line (km): the router's longest routes are 2,500 km as the crow flies.
const MAX_LENGTH_KM: f64 = 5000.0;
/// Longer straight stretches are divided, so that each only touches the map cells near it.
const MAX_STRETCH_KM: f64 = 2.0;
/// Zoom of the map cells asked for (6 km wide in the middle of Germany). Of zoom 14 fewer places
/// would be too far off, but there are many more cells to look up: three times the work for the
/// same answer on Hamburg–Barcelona.
const ZOOM: u32 = 12;
/// Matches read in one row of cells at most.
const MAX_ROW: usize = 50_000;
/// The rows are asked in this many rounds over the whole route: when time runs out, what was found
/// is from everywhere along it, not from its beginning.
const ROUNDS: usize = 8;
/// Threads that read the rows of a long line. An index that isn't in memory answers a row after
/// some reads from the disk, one after another: Hamburg–Barcelona is hundreds to some thousand.
/// The threads wait for the disk side by side, there is little to compute (0.1 s for its
/// restaurants).
const READERS: usize = 8;
/// Rows a further thread is worth.
const MIN_ROWS: usize = 32;
/// Documents of a chain looked at to tell what its stores are.
const CHAIN_SAMPLE: usize = 300;
const KM_PER_DEGREE: f64 = 111.195;

pub struct AlongParams {
    /// (longitude, latitude)
    pub line: Vec<(f64, f64)>,
    pub within_km: f64,
    pub limit: usize,
    pub tags: Vec<TagFilter>,
    pub extra: Vec<ExtraFilter>,
    /// a chain ("Lidl") or words of a name; empty: every place of the kinds
    pub q: String,
}

pub struct Along {
    /// in the order they come along the line
    pub hits: Vec<Hit>,
    /// how many places there are, with those left out
    pub total: usize,
    /// the whole line was searched
    pub complete: bool,
}

/// Google's encoded polyline with 5 decimals (latitude first), as (longitude, latitude).
pub fn decode_line(s: &str) -> Option<Vec<(f64, f64)>> {
    let mut numbers = Vec::new();
    let (mut value, mut shift) = (0i64, 0);
    for b in s.bytes() {
        let b = b.checked_sub(63).filter(|b| *b < 64)? as i64;
        value |= (b & 31) << shift;
        shift += 5;
        if b < 32 {
            numbers.push(if value & 1 == 1 { !(value >> 1) } else { value >> 1 });
            (value, shift) = (0, 0);
        } else if shift > 30 {
            return None;
        }
    }
    if shift > 0 || numbers.len() % 2 == 1 {
        return None;
    }
    let (mut lon, mut lat) = (0i64, 0i64);
    numbers
        .chunks_exact(2)
        .map(|d| {
            (lat, lon) = (lat + d[0], lon + d[1]);
            let at = (lon as f64 / 1e5, lat as f64 / 1e5);
            (at.0.abs() <= 180.0 && at.1.abs() <= 90.0).then_some(at)
        })
        .collect()
}

/// A line, and which parts of it are near each map cell.
struct Corridor {
    points: Vec<(f64, f64)>,
    /// how far along the line each point is (km)
    at: Vec<f64>,
    within_km: f64,
    /// cell (y, x) → the stretches (index of their first point) that may be within reach of it
    cells: BTreeMap<(u32, u32), Vec<u32>>,
}

impl Corridor {
    fn new(line: &[(f64, f64)], within_km: f64) -> Result<Corridor, String> {
        let length: f64 = line.windows(2).map(|w| dist_km(w[0].0, w[0].1, w[1].0, w[1].1)).sum();
        if line.len() < 2 || length > MAX_LENGTH_KM {
            return Err(format!("line must have two points or more and be at most {MAX_LENGTH_KM} km long"));
        }
        let (mut points, mut at) = (vec![line[0]], vec![0.0]);
        for w in line.windows(2) {
            let (a, b) = (w[0], w[1]);
            let km = dist_km(a.0, a.1, b.0, b.1);
            let parts = (km / MAX_STRETCH_KM).ceil().max(1.0);
            let from = at[at.len() - 1];
            for i in 1..=parts as usize {
                let t = i as f64 / parts;
                points.push((a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t));
                at.push(from + km * t);
            }
        }
        let mut cells: BTreeMap<(u32, u32), Vec<u32>> = BTreeMap::new();
        for (i, w) in points.windows(2).enumerate() {
            let (a, b) = (w[0], w[1]);
            let dy = within_km / KM_PER_DEGREE;
            let dx = dy / a.1.abs().max(b.1.abs()).min(85.0).to_radians().cos();
            let (x0, y0) = model::tile(a.0.min(b.0) - dx, a.1.max(b.1) + dy, ZOOM);
            let (x1, y1) = model::tile(a.0.max(b.0) + dx, a.1.min(b.1) - dy, ZOOM);
            for y in y0..=y1 {
                for x in x0..=x1 {
                    cells.entry((y, x)).or_default().push(i as u32);
                }
            }
        }
        Ok(Corridor { points, at, within_km, cells })
    }

    fn length(&self) -> f64 {
        self.at[self.at.len() - 1]
    }

    /// Cells next to each other in a row, asked for together.
    fn rows(&self) -> Vec<Cells> {
        let mut rows: Vec<Cells> = Vec::new();
        for &(y, x) in self.cells.keys() {
            match rows.last_mut() {
                Some(r) if r.y.0 == y && r.x.1 + 1 == x => r.x.1 = x,
                _ => rows.push(Cells { z: ZOOM, x: (x, x), y: (y, y) }),
            }
        }
        rows
    }

    /// How far along the line the nearest point of it is, and how far off (km). None: too far.
    fn nearest(&self, lon: f64, lat: f64) -> Option<(f64, f64)> {
        let (x, y) = model::tile(lon, lat, ZOOM);
        let kx = lat.to_radians().cos() * KM_PER_DEGREE;
        let mut best: Option<(f64, f64)> = None;
        for &i in self.cells.get(&(y, x))? {
            let i = i as usize;
            let (a, b) = (self.points[i], self.points[i + 1]);
            let (ax, ay) = ((a.0 - lon) * kx, (a.1 - lat) * KM_PER_DEGREE);
            let (dx, dy) = ((b.0 - a.0) * kx, (b.1 - a.1) * KM_PER_DEGREE);
            let len2 = dx * dx + dy * dy;
            let t = if len2 == 0.0 { 0.0 } else { (-(ax * dx + ay * dy) / len2).clamp(0.0, 1.0) };
            let off = (ax + dx * t).hypot(ay + dy * t);
            if off <= self.within_km && best.is_none_or(|b| off < b.1) {
                best = Some((self.at[i] + (self.at[i + 1] - self.at[i]) * t, off));
            }
        }
        best
    }
}

/// A place close to the line.
struct Near {
    along: f64,
    off: f64,
    /// better ones of a stretch first, whatever their distance (a place called just that)
    rank: u8,
    id: u32,
    lon: f64,
    lat: f64,
}

/// Which `limit` of the places to answer: the line in as many equal stretches, and from each its
/// best place, then its second best and so on. In the order they come.
fn spread(mut found: Vec<Near>, length: f64, limit: usize) -> Vec<Near> {
    found.sort_by(|a, b| (a.rank, a.off).partial_cmp(&(b.rank, b.off)).unwrap_or(std::cmp::Ordering::Equal));
    let mut taken = vec![0u32; limit];
    let mut order: Vec<(u32, usize)> = found
        .iter()
        .enumerate()
        .map(|(i, n)| {
            let stretch = ((n.along / length.max(1e-9) * limit as f64) as usize).min(limit - 1);
            taken[stretch] += 1;
            (taken[stretch], i)
        })
        .collect();
    // (of one round the best first: the last round may not fit whole)
    order.sort_unstable();
    let chosen: HashSet<usize> = order.into_iter().take(limit).map(|(_, i)| i).collect();
    let mut out: Vec<Near> =
        found.into_iter().enumerate().filter(|(i, _)| chosen.contains(i)).map(|(_, n)| n).collect();
    out.sort_by(|a, b| a.along.total_cmp(&b.along));
    out
}

/// The places along the line. A name is a chain's first ("Lidl": its stores, not a street or bus
/// stop called so); of a name no chain near the line has, the places with all of its words.
pub fn along(e: &Engine, p: &AlongParams) -> Result<Along, String> {
    let corridor = Corridor::new(&p.line, p.within_km)?;
    let q: String = p.q.chars().take(crate::search::MAX_QUERY_CHARS).collect();
    let words: Vec<String> = text::words(&q).into_iter().take(crate::search::MAX_QUERY_WORDS).collect();
    if words.is_empty() && p.tags.is_empty() {
        return Err("osm_tag or q is required".into());
    }
    let mut found = Vec::new();
    if let Some(chain) = brand::chain(e, &q, CHAIN_SAMPLE) {
        let searcher = e.searcher();
        let stores = |row| {
            let query = BooleanQuery::intersection(vec![chain.query.box_clone(), e.cells(row)]);
            e.all(&searcher, &query, MAX_ROW)
        };
        found = near_line(e, &corridor, stores, |id, d| {
            let (k, v) = e.kv(d);
            let asked = d.kv == chain.class && tags_pass(&p.tags, k, v) && extras_pass(e, id, &p.extra).unwrap_or(false);
            asked.then_some(0)
        });
    }
    if found.is_empty() {
        found = by_kind_and_words(e, p, &words, &corridor);
    }
    let total = found.len();
    let hits = spread(found, corridor.length(), p.limit)
        .into_iter()
        .map(|n| Hit { target: Target::Doc(n.id), score: -n.off, lon: n.lon, lat: n.lat, debug: None })
        .collect();
    Ok(Along { hits, total, complete: !deadline::past() })
}

/// The places of the kinds asked for that have all of the words in their name.
fn by_kind_and_words(e: &Engine, p: &AlongParams, words: &[String], corridor: &Corridor) -> Vec<Near> {
    let filter = Filter { tags: p.tags.clone(), ..Filter::default() };
    let matches = |row| {
        let ask = Ask {
            words: words.iter().map(|w| Need { word: w, part: Part::NameWord, same: &[] }).collect(),
            one_in_name: false,
            streets: false,
            filter: &filter,
            country: None,
            number: "",
            cells: Some(row),
        };
        // (this index has everything at hand: it never stops)
        Index::first_k(e, &ask, MAX_ROW).map(|f| f.ids).unwrap_or_default()
    };
    near_line(e, corridor, matches, |id, d| {
        let (k, v) = e.kv(d);
        if !tags_pass(&p.tags, k, v) || !extras_pass(e, id, &p.extra).unwrap_or(false) {
            return None;
        }
        if words.is_empty() {
            return Some(0);
        }
        let called_so = e.names(d).is_some_and(|names| names.values().any(|n| text::words(n) == words));
        is_a_stop(k, v).then_some(u8::from(!called_so))
    })
}

/// Those of the `matches` in the line's cells that are within reach of it and have a `rank`.
fn near_line(
    e: &Engine,
    corridor: &Corridor,
    matches: impl Fn(Cells) -> Vec<u32> + Sync,
    rank: impl Fn(u32, &DocRec) -> Option<u8> + Sync,
) -> Vec<Near> {
    let rows = corridor.rows();
    let rows: Vec<Cells> = (0..ROUNDS).flat_map(|r| rows.iter().skip(r).step_by(ROUNDS).copied()).collect();
    let next = AtomicUsize::new(0);
    let read = || {
        let mut found = Vec::new();
        while let Some(row) = rows.get(next.fetch_add(1, Ordering::Relaxed)) {
            if deadline::past() {
                break;
            }
            for id in matches(*row) {
                let Some(d) = e.doc(id) else { continue };
                if d.flags & model::F_NO_NEARBY != 0 { continue; }
                let (lon, lat) = (model::dec_coord(d.lon), model::dec_coord(d.lat));
                let Some((along, off)) = corridor.nearest(lon, lat) else { continue };
                let Some(rank) = rank(id, &d) else { continue };
                found.push(Near { along, off, rank, id, lon, lat });
            }
            // (a long line reads much of the index: not only once the search is over, as for others)
            keep::check();
        }
        found
    };
    let until = deadline::get();
    let mut found = thread::scope(|s| {
        let helpers: Vec<_> = (1..READERS.min(rows.len() / MIN_ROWS))
            .map(|_| {
                s.spawn(|| {
                    deadline::set(until);
                    read()
                })
            })
            .collect();
        let mut found = read();
        for h in helpers {
            found.extend(h.join().unwrap_or_else(|panic| resume_unwind(panic)));
        }
        found
    });
    // (whichever thread was first, the same answer) one object is a document under each of its
    // tags, all at the same point
    found.sort_unstable_by_key(|n| n.id);
    let mut seen = HashSet::new();
    found.retain(|n| seen.insert((n.lon.to_bits(), n.lat.to_bits())));
    found
}

/// Something to stop at: not the street, bus stop, building or village that has the name too.
fn is_a_stop(k: &str, v: &str) -> bool {
    matches!((k, v), ("highway", "services" | "rest_area"))
        || !matches!(k, "boundary" | "waterway" | "power") && !brand::is_beside(&format!("{k}={v}"))
}
