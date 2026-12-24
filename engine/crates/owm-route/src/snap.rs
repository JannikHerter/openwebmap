//! The road next to a point.

use crate::data::{Data, gather};
use crate::files::{Around, Links, PLACES_ZOOM};
use crate::states::{BlockKey, NONE, Roads};
use owm_graph::angles::COSINE;
use owm_graph::block::Block;
use owm_graph::shapes::{Point, Shapes};
use owm_store::{Stop, Store};
use std::collections::{BTreeMap, BTreeSet};

/// Web mercator as numbers from 0 to 2^32, without a sine: that could differ between processors.
/// x to the east, y to the south.
pub fn mercator(p: Point) -> (u32, u32) {
    let x = (i64::from(p.0) + 180_000_000) as f64 / 360_000_000.0;
    let y = 0.5 - gudermann(f64::from(p.1.clamp(-85_000_000, 85_000_000)) * 1e-6) / std::f64::consts::TAU;
    let f = |v: f64| (v * 4_294_967_296.0).clamp(0.0, 4_294_967_295.0) as u32;
    (f(x), f(y))
}

/// atanh(sin(latitude)), with additions and multiplications only.
fn gudermann(degrees: f64) -> f64 {
    let half = degrees.to_radians() / 2.0;
    // tan of half the angle; |half| < 0.75
    let (mut sin, mut cos, mut term) = (0.0, 0.0, 1.0);
    for n in 0..20 {
        let sign = if n % 4 < 2 { 1.0 } else { -1.0 };
        *(if n % 2 == 0 { &mut cos } else { &mut sin }) += sign * term;
        term *= half / f64::from(n + 1);
    }
    let t = sin / cos;
    // 2 atanh(t); |t| < 0.92
    let (mut sum, mut power) = (0.0, t);
    for n in 0..200 {
        sum += power / f64::from(2 * n + 1);
        power *= t * t;
    }
    2.0 * sum
}

/// The key of a map cell: Morton code.
pub fn morton(x: u32, y: u32) -> u64 {
    let spread = |v: u32| (0..32).fold(0u64, |a, i| a | u64::from(v >> i & 1) << (2 * i));
    spread(x) | spread(y) << 1
}

/// The small cell of a point: (x, y) at zoom [`PLACES_ZOOM`] + 4.
pub fn small_cell(p: Point) -> (u32, u32) {
    let (x, y) = mercator(p);
    (x >> (28 - PLACES_ZOOM), y >> (28 - PLACES_ZOOM))
}

/// The map cell of a point: (x, y) at zoom [`PLACES_ZOOM`].
pub fn cell(p: Point) -> (u32, u32) {
    let (x, y) = small_cell(p);
    (x >> 4, y >> 4)
}

/// The key of the map cell a small one is in, and which one of it.
pub fn cell_of(small: (u32, u32)) -> (u64, usize) {
    (morton(small.0 >> 4, small.1 >> 4), (small.0 & 15 | (small.1 & 15) << 4) as usize)
}

/// A place on a road.
#[derive(Clone, Debug, PartialEq)]
pub struct Snap {
    pub block: BlockKey,
    /// The road's number there: the direction whose shape the block keeps.
    pub edge: u32,
    /// How far along that direction, of 65536.
    pub share: u32,
    pub at: Point,
    /// From the point asked for, in centimetres.
    pub away: u64,
    /// What a route needs that begins or ends here.
    pub near: Around,
}

/// Units of a millionth of a degree of latitude: (east, north) of `from`.
fn offset(p: Point, from: Point) -> (i64, i64) {
    let d = (from.1.unsigned_abs() / 1_000_000).min(89) as usize;
    let rest = i64::from(from.1.unsigned_abs() % 1_000_000);
    let (a, b) = (i64::from(COSINE[d]), i64::from(COSINE[d + 1]));
    let cosine = a + (b - a) * rest / 1_000_000;
    (((i64::from(p.0) - i64::from(from.0)) * cosine) >> 14, i64::from(p.1) - i64::from(from.1))
}

/// 111.32 km a degree.
const CENTIMETRES: u64 = 11;

/// The small cells within so many metres, by map cell.
fn cells_within(p: Point, metres: i32) -> BTreeMap<u64, Vec<usize>> {
    let north = metres * 9;
    let east = i64::from(north) * 1_000_000 / offset((p.0 + 1_000_000, p.1), p).0.max(1);
    let (west_x, north_y) = small_cell((p.0.saturating_sub(east as i32), p.1.saturating_add(north)));
    let (east_x, south_y) = small_cell((p.0.saturating_add(east as i32), p.1.saturating_sub(north)));
    let mut cells: BTreeMap<u64, Vec<usize>> = BTreeMap::new();
    for y in north_y..=south_y {
        for x in west_x..=east_x {
            let (key, small) = cell_of((x, y));
            cells.entry(key).or_default().push(small);
        }
    }
    cells
}

pub fn root(v: u64) -> u64 {
    // exact enough on every processor: IEEE prescribes the square root
    (v as f64).sqrt() as u64
}

pub fn metres(a: Point, b: Point) -> u64 {
    let (x, y) = offset(b, a);
    root((x * x + y * y) as u64) * 1113 / 10_000
}

/// The whole line of a road whose shape this block keeps. The last point is `None` where it lies in another block.
fn line(b: &Block, s: &Shapes, from: usize, e: usize) -> Vec<Point> {
    let mut all = vec![s.positions[from]];
    all.extend(s.line(b, e).unwrap_or_default());
    if let Some(p) = s.positions.get(b.edges[e].to as usize) {
        all.push(*p);
    }
    all
}

/// The nearest place on a line: (square of the distance, share of 65536, point).
fn nearest(line: &[Point], p: Point) -> (u64, u32, Point) {
    let mut best = (u64::MAX, 0, line[0]);
    let (mut length, mut at) = (0u64, 0u64);
    if line.len() == 1 {
        let (x, y) = offset(line[0], p);
        return ((x * x + y * y) as u64, 0, line[0]);
    }
    for w in line.windows(2) {
        let (a, b) = (offset(w[0], p), offset(w[1], p));
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let whole = dx * dx + dy * dy;
        let t = if whole == 0 { 0 } else { (-(a.0 * dx + a.1 * dy)).clamp(0, whole) };
        let part = |from: i64, d: i64| {
            from + if whole == 0 { 0 } else { (i128::from(d) * i128::from(t) / i128::from(whole)) as i64 }
        };
        let (x, y) = (part(a.0, dx), part(a.1, dy));
        let far = (x * x + y * y) as u64;
        let step = root(whole as u64);
        if far < best.0 {
            let on = |a: i32, b: i32| part(a.into(), i64::from(b) - i64::from(a)) as i32;
            best = (far, 0, (on(w[0].0, w[1].0), on(w[0].1, w[1].1)));
            at = length + if whole == 0 { 0 } else { (u128::from(step) * t as u128 / whole as u128) as u64 };
        }
        length += step;
    }
    best.1 = (at * 65536 / length.max(1)) as u32;
    best
}

/// Looks for the road next to a point, first close by. `ready` is given what a route from there needs and may
/// ask for it before the shapes are there. `Ok(None)`: no road within some kilometres.
pub fn snap(
    data: &Data,
    s: &Store,
    p: Point,
    leaving: bool,
    ready: &dyn Fn(&Around) -> Result<(), Stop>,
) -> Result<Option<Snap>, Stop> {
    for within in [150, 600, 2_400, 9_600] {
        let cells = cells_within(p, within);
        let mut blocks: BTreeSet<BlockKey> = BTreeSet::new();
        let mut near = Around::default();
        let found = gather(cells.keys().map(|&key| data.places(s, key)))?;
        for (small, found) in cells.values().zip(found) {
            let Some((places, around)) = found else { continue };
            for &c in small {
                blocks.extend(places.cells[c].iter().map(|&k| places.blocks[k as usize]));
                around.add(c, &mut near);
            }
        }
        let end = ready(&near);
        let loaded =
            gather(blocks.iter().map(|&b| Ok((data.block(s, b), data.shapes(s, b), data.links(s, b)))))?;
        end?;
        // the other ends of roads that leave their block
        let roads: BTreeSet<BlockKey> = blocks.union(&near.blocks).copied().collect();
        let mut best: Option<Snap> = None;
        let mut parts = Vec::new();
        for (key, (b, shapes, links)) in blocks.iter().zip(loaded) {
            parts.push((*key, b?, shapes?, links?));
        }
        let all = data.roads(s, &roads)?;
        let other_links: BTreeMap<BlockKey, Links> =
            gather(roads.iter().map(|&k| Ok((k, data.links(s, k)?))))?.into_iter().collect();
        for (key, b, shapes, _) in &parts {
            let first = all.edges[all.find(*key).ok_or(Stop::Damaged)? as usize];
            for (n, node) in b.nodes.iter().enumerate() {
                for e in node.first..node.first + node.count {
                    if !Shapes::keeps(b, e as usize) {
                        continue;
                    }
                    let mut l = line(b, shapes, n, e as usize);
                    let road = first + e;
                    if b.edges[e as usize].to as usize >= b.nodes.len() {
                        // its last point is a junction of another block; a straight road up to its last bend does
                        // when that block isn't one of the near ones
                        if let Some(p) = parts.iter().find_map(|x| {
                            let ((to, n), _) = all.end(road)?;
                            (all.keys[to as usize] == x.0).then(|| x.2.positions[n as usize])
                        }) {
                            l.push(p);
                        }
                    }
                    let (far, share, at) = nearest(&l, p);
                    let away = root(far) * CENTIMETRES;
                    if best.as_ref().is_some_and(|s| s.away <= away)
                        || !usable(&all, &other_links, road, leaving)
                    {
                        continue;
                    }
                    best = Some(Snap { block: *key, edge: e, share, at, away, near: near.clone() });
                }
            }
        }
        // a nearer one could be outside the cells we looked at
        if best.as_ref().is_some_and(|b| b.away <= within as u64 * 100) {
            return Ok(best);
        }
    }
    Ok(None)
}

/// Whether a car can start on this road, in one of its directions, and get away; or get there and stop.
fn usable(all: &Roads, links: &BTreeMap<BlockKey, Links>, road: u32, leaving: bool) -> bool {
    directions(all, links, road, leaving).iter().any(|&r| r != NONE)
}

/// The road and its other direction, `NONE` where a car can't use it for its start or its end.
pub fn directions(all: &Roads, links: &BTreeMap<BlockKey, Links>, road: u32, leaving: bool) -> [u32; 2] {
    [road, all.opposite(road)].map(|r| {
        if r == NONE || !all.lane(r).open {
            return NONE;
        }
        let (b, k) = all.place(r);
        let island = links.get(&all.keys[b as usize]).is_some_and(|l| {
            let list = if leaving { &l.no_exit } else { &l.no_entry };
            list.binary_search(&k).is_ok()
        });
        if island { NONE } else { r }
    })
}
