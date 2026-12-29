//! The road next to a point.

use crate::data::{Data, gather};
use crate::files::{Around, Links, PLACES_ZOOM};
use crate::live::Frame;
use crate::states::{BlockKey, NONE, Roads};
use owm_graph::angles::COSINE;
use owm_graph::block::{BORDER, Block};
use owm_graph::shapes::{Point, Shapes};
use owm_store::cell;
use owm_store::{Stop, Store};
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

/// The small cell of a point: (x, y) at zoom [`PLACES_ZOOM`] + 4.
pub fn small_cell(p: Point) -> (u32, u32) {
    let (x, y) = cell::mercator(p.0.saturating_mul(10), p.1.saturating_mul(10));
    (x >> (28 - PLACES_ZOOM), y >> (28 - PLACES_ZOOM))
}

/// The map cell of a point: (x, y) at zoom [`PLACES_ZOOM`].
pub fn cell(p: Point) -> (u32, u32) {
    let (x, y) = small_cell(p);
    (x >> 4, y >> 4)
}

/// The key of the map cell a small one is in, and which one of it.
pub fn cell_of(small: (u32, u32)) -> (u64, usize) {
    (
        cell::from_place(small.0 >> 4, small.1 >> 4, PLACES_ZOOM).unwrap_or(0),
        (small.0 & 15 | (small.1 & 15) << 4) as usize,
    )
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
    /// The place is at a junction (block and number there): a route can begin or end on each of its roads.
    pub junction: Option<(BlockKey, u32)>,
    /// A nearer road on which no route begins or ends: how far away in centimetres, and why.
    pub missed: Option<(u64, Why)>,
    /// Only the other roads of an island lead here or away from here.
    pub island: bool,
    /// What a route needs that begins or ends here.
    pub near: Around,
}

/// Why a route doesn't begin or end on the nearest road.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// Closed now, or closed roads cut it off with a few others.
    Closed,
    /// No road leads to it, or away from it, that this vehicle may use.
    Island,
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

/// As near to a junction as this, a place is at the junction: Valhalla's `node_snap_tolerance`.
const AT_JUNCTION: u64 = 500;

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

/// The square of the distance, in units of a millionth of a degree of latitude.
fn square(a: Point, b: Point) -> u64 {
    let (x, y) = offset(b, a);
    (x * x + y * y) as u64
}

pub fn metres(a: Point, b: Point) -> u64 {
    root(square(a, b)) * 1113 / 10_000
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

/// [`Data::links`] as of now: a route begins and ends on the nearest road that isn't closed or cut off with only a few others, as with
/// Valhalla. `islands`: large islands count as well.
pub fn links(
    data: &Data,
    s: &Store,
    key: BlockKey,
    islands: bool,
    now: Option<&Frame>,
) -> Result<Links, Stop> {
    let mut l = data.links(s, key)?;
    if islands {
        l.no_exit.retain(|r| l.large_exit.binary_search(r).is_err());
        l.no_entry.retain(|r| l.large_entry.binary_search(r).is_err());
    }
    if let Some(now) = now {
        for (list, leaving) in [(&mut l.no_exit, true), (&mut l.no_entry, false)] {
            list.extend(now.barred(key, leaving, islands)?);
            list.sort_unstable();
        }
    }
    Ok(l)
}

/// Looks for the road next to a point, first close by. `ready` is given what a route from there needs and may
/// ask for it before the shapes are there. `Ok(None)`: no road within some kilometres.
pub fn snap(
    data: &Data,
    s: &Store,
    p: Point,
    leaving: bool,
    islands: bool,
    now: Option<&Frame>,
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
        let mut roads: BTreeSet<BlockKey> = blocks.union(&near.blocks).copied().collect();
        let mut parts = Vec::new();
        for (key, (b, shapes, links)) in blocks.iter().zip(loaded) {
            links?;
            parts.push((*key, b?, shapes?));
        }
        // the other ends of roads that leave their block, for those that could be the nearest
        let mut ends: BTreeMap<BlockKey, Shapes> = BTreeMap::new();
        let best = loop {
            let all = data.roads(s, &roads)?;
            let links = |islands: bool, now: Option<&Frame>| -> Result<BTreeMap<BlockKey, Links>, Stop> {
                Ok(gather(roads.iter().map(|&k| Ok((k, links(data, s, k, islands, now)?))))?
                    .into_iter()
                    .collect())
            };
            let (best, missed, missing) =
                nearest_road(&parts, &ends, &all, &links(islands, now)?, p, leaving)?;
            if missing.is_empty() {
                let Some(b) = best else { break None };
                let usable = |links: &BTreeMap<BlockKey, Links>, (key, k): (BlockKey, u32)| {
                    let b = all.find(key).ok_or(Stop::Damaged)?;
                    Ok(usable(&all, links, all.edges[b as usize] + k, leaving))
                };
                let why = |road| {
                    let usual = now.is_some() && usable(&links(islands, None)?, road)?;
                    Ok(if usual { Why::Closed } else { Why::Island })
                };
                let missed = missed.map(|(away, road)| Ok((away, why(road)?))).transpose()?;
                let island = islands && !usable(&links(false, now)?, (b.block, b.edge))?;
                break Some(Snap { near: near.clone(), missed, island, ..b });
            }
            ends.extend(gather(missing.iter().map(|&k| Ok((k, data.shapes(s, k)?))))?);
            roads.extend(missing);
        };
        // a nearer one could be outside the cells we looked at
        if best.as_ref().is_some_and(|b| b.away <= within as u64 * 100) {
            return Ok(best);
        }
    }
    Ok(None)
}

/// How near a road is, in centimetres, and which one.
type Missed = Option<(u64, (BlockKey, u32))>;

/// The nearest road of some blocks, a nearer one that can't be used, and the blocks still missing to be sure of it:
/// a road that leaves its block has its last point in the next one.
fn nearest_road(
    parts: &[(BlockKey, Rc<Block>, Shapes)],
    ends: &BTreeMap<BlockKey, Shapes>,
    all: &Roads,
    links: &BTreeMap<BlockKey, Links>,
    p: Point,
    leaving: bool,
) -> Result<(Option<Snap>, Missed, BTreeSet<BlockKey>), Stop> {
    let mut best: Option<Snap> = None;
    let mut missed: Missed = None;
    // the block of the last point, and how near the piece up to it can be at most
    let mut open: Vec<(BlockKey, u64)> = Vec::new();
    let mut open_best = None;
    for (key, b, shapes) in parts {
        let first = all.edges[all.find(*key).ok_or(Stop::Damaged)? as usize];
        for (n, node) in b.nodes.iter().enumerate() {
            for e in node.first..node.first + node.count {
                if !Shapes::keeps(b, e as usize) {
                    continue;
                }
                let mut l = line(b, shapes, n, e as usize);
                let edge = &b.edges[e as usize];
                let mut next = None;
                if edge.to & BORDER != 0 {
                    let to = b.border[(edge.to & !BORDER) as usize].cell;
                    let there = parts.iter().find(|x| x.0 == to).map(|x| &x.2).or_else(|| ends.get(&to));
                    match (there, all.end(first + e)) {
                        (Some(there), Some(((_, n), _))) => l.push(there.positions[n as usize]),
                        (None, _) if to != 0 => next = Some(to),
                        // the graph ends there: nobody knows where
                        _ => {}
                    }
                }
                let (far, share, at) = nearest(&l, p);
                let away = root(far) * CENTIMETRES;
                if let Some(to) = next {
                    let known: u64 = l.windows(2).map(|w| metres(w[0], w[1])).sum();
                    // lengths are whole metres, and ours are measured in another way
                    let rest = (u64::from(edge.length) + 5).saturating_mul(101) / 100;
                    let last = metres(l[l.len() - 1], p);
                    open.push((to, last.saturating_sub(rest.saturating_sub(known)) * 100));
                }
                if best.as_ref().is_some_and(|s| s.away <= away) {
                    continue;
                }
                if !usable(all, links, first + e, leaving) {
                    if missed.is_none_or(|m| away < m.0) && usable(all, &BTreeMap::new(), first + e, leaving)
                    {
                        missed = Some((away, (*key, e)));
                    }
                    continue;
                }
                let ends = [
                    (l[0], all.find(*key).map(|b| (b, n as u32))),
                    (l[l.len() - 1], all.end(first + e).map(|x| x.0)),
                ];
                let junction = ends
                    .into_iter()
                    .filter(|&(q, _)| q == at || root(square(q, p)) * CENTIMETRES < AT_JUNCTION)
                    .filter_map(|(q, j)| Some((square(q, p), j?)))
                    // both ends of a very short road can be that near
                    .min_by_key(|x| x.0)
                    .map(|x| x.1)
                    .filter(|&j| !roads_at(all, links, j, leaving).is_empty())
                    .map(|(b, n)| (all.keys[b as usize], n));
                open_best = next;
                best = Some(Snap {
                    block: *key,
                    edge: e,
                    share,
                    at,
                    away,
                    junction,
                    missed: None,
                    island: false,
                    near: Around::default(),
                });
            }
        }
    }
    let away = best.as_ref().map_or(u64::MAX, |b| b.away);
    let mut missing: BTreeSet<BlockKey> = open.iter().filter(|o| o.1 < away).map(|o| o.0).collect();
    missing.extend(open_best);
    Ok((best, missed.filter(|m| m.0 < away), missing))
}

/// Whether one can start on this road, in one of its directions, and get away; or get there and stop.
fn usable(all: &Roads, links: &BTreeMap<BlockKey, Links>, road: u32, leaving: bool) -> bool {
    directions(all, links, road, leaving).iter().any(|&r| r != NONE)
}

/// The road and its other direction, `NONE` where it can't be used for a start or an end.
fn directions(all: &Roads, links: &BTreeMap<BlockKey, Links>, road: u32, leaving: bool) -> [u32; 2] {
    [road, all.opposite(road)].map(|r| {
        if r == NONE || !all.mode.begins_on(&all.lane(r)) {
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

/// The roads to leave a junction by, or those by which to get there.
fn roads_at(
    all: &Roads,
    links: &BTreeMap<BlockKey, Links>,
    (b, n): (u32, u32),
    leaving: bool,
) -> Vec<(u32, u32)> {
    let first = all.road(b, n);
    let count = all.blocks[b as usize].nodes[n as usize].count;
    let ways = (first..first + count).map(|r| directions(all, links, r, leaving));
    ways.map(|[out, back]| if leaving { (out, 0) } else { (back, 65536) }).filter(|x| x.0 != NONE).collect()
}

impl Snap {
    /// The roads, each in one direction, on which a route can begin or end here, and how much of each lies behind
    /// this place, of 65536.
    pub fn sides(
        &self,
        all: &Roads,
        links: &BTreeMap<BlockKey, Links>,
        leaving: bool,
    ) -> Result<Vec<(u32, u32)>, Stop> {
        let number = |key| all.find(key).ok_or(Stop::Damaged);
        if let Some((key, n)) = self.junction {
            return Ok(roads_at(all, links, (number(key)?, n), leaving));
        }
        let road = all.edges[number(self.block)? as usize] + self.edge;
        let both = directions(all, links, road, leaving).into_iter().zip([self.share, 65536 - self.share]);
        Ok(both.filter(|x| x.0 != NONE).collect())
    }
}
