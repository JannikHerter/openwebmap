//! Lines and polygons on the web mercator square (`World`), and what a tile needs done to them. Whole
//! numbers in, whole numbers out, in one order: the same shape on every machine.

use std::collections::BTreeMap;

use crate::cell::{Bounds, World};
use crate::model::{Pos, Way};

pub type Path = Vec<World>;

/// An outer ring and its holes. Rings are closed: the last point is the first one again.
#[derive(Clone, PartialEq, Debug)]
pub struct Polygon {
    pub outer: Path,
    pub holes: Vec<Path>,
}

impl Polygon {
    pub fn rings(&self) -> impl Iterator<Item = &Path> {
        std::iter::once(&self.outer).chain(&self.holes)
    }
}

/// Twice the area, positive for clockwise rings on a map (y goes down).
pub fn area2(ring: &[World]) -> i128 {
    let Some(first) = ring.first() else { return 0 };
    let at = |p: &World| (p.x as i128 - first.x as i128, p.y as i128 - first.y as i128);
    ring.windows(2)
        .map(|s| {
            let (a, b) = (at(&s[0]), at(&s[1]));
            a.0 * b.1 - b.0 * a.1
        })
        .sum()
}

pub fn bounds(path: &[World]) -> Option<Bounds> {
    Bounds::of(path.iter().copied())
}

fn covers(outer: Bounds, inner: Bounds) -> bool {
    outer.min.x <= inner.min.x
        && outer.min.y <= inner.min.y
        && outer.max.x >= inner.max.x
        && outer.max.y >= inner.max.y
}

/// Whether a point is inside a ring: a line from it to the right crosses the ring an odd number of times.
pub fn inside(ring: &[World], p: World) -> bool {
    ring.windows(2).fold(false, |inside, s| inside ^ crosses(s[0], s[1], p))
}

/// Whether the line from `p` to the right crosses an edge.
pub fn crosses(a: World, b: World, p: World) -> bool {
    if (a.y > p.y) == (b.y > p.y) {
        return false;
    }
    // the side of the edge the point is on, without dividing
    let cross = (b.x as i128 - a.x as i128) * (p.y as i128 - a.y as i128)
        - (p.x as i128 - a.x as i128) * (b.y as i128 - a.y as i128);
    (cross > 0) == (b.y > a.y)
}

/// Whether any of a segment is in the window.
pub fn segment_touches(a: World, b: World, w: &Window) -> bool {
    clip_segment((a.x as i64, a.y as i64), (b.x as i64, b.y as i64), w).is_some()
}

/// The lines of a way, without points on top of each other. Where a point isn't known the line ends, and the next
/// one starts after it: nobody knows where the way goes in between.
pub fn lines(way: &Way) -> impl Iterator<Item = Path> {
    way.nodes.split(|n| n.1.is_none()).map(line).filter(|line| line.len() >= 2)
}

fn line(nodes: &[(i64, Option<Pos>)]) -> Path {
    let mut path: Path = nodes.iter().filter_map(|n| n.1).map(World::from).collect();
    path.dedup();
    path
}

pub fn is_closed(way: &Way) -> bool {
    way.nodes.len() >= 4 && way.nodes.first() == way.nodes.last() && way.nodes.iter().all(|n| n.1.is_some())
}

/// Joins ways into rings where they share end nodes. What doesn't close is left out. `ways` in the order of
/// their ids: the result depends on the ways alone, not on their order in the relation.
pub fn rings(ways: &[&Way]) -> Vec<Path> {
    let mut rings = Vec::new();
    // open ends: node to the ways that end there
    let mut ends: BTreeMap<i64, Vec<usize>> = BTreeMap::new();
    let mut free: Vec<bool> =
        ways.iter().map(|w| w.nodes.len() >= 2 && w.nodes.iter().all(|n| n.1.is_some())).collect();
    for (at, way) in ways.iter().enumerate() {
        if free[at] && is_closed(way) {
            rings.push(line(&way.nodes));
            free[at] = false;
        } else if free[at] {
            ends.entry(way.nodes[0].0).or_default().push(at);
            ends.entry(way.nodes[way.nodes.len() - 1].0).or_default().push(at);
        }
    }
    for start in 0..ways.len() {
        if !std::mem::take(&mut free[start]) {
            continue;
        }
        let first = ways[start].nodes[0].0;
        let mut path = ways[start].nodes.clone();
        while let Some(end) = path.last().map(|n| n.0).filter(|end| *end != first) {
            let next = ends.get(&end).and_then(|list| list.iter().copied().find(|at| free[*at]));
            let Some(next) = next else { break };
            free[next] = false;
            let nodes = &ways[next].nodes;
            if nodes[0].0 == end {
                path.extend(&nodes[1..]);
            } else {
                path.extend(nodes.iter().rev().skip(1));
            }
        }
        if path.len() >= 4 && path.first() == path.last() {
            let mut ring: Path = path.iter().filter_map(|n| n.1).map(World::from).collect();
            ring.dedup();
            rings.push(ring);
        }
    }
    rings.retain(|r| r.len() >= 4 && area2(r) != 0);
    rings
}

/// Sorts rings into polygons with holes by what lies in what. The roles `outer` and `inner` are often
/// wrong in OSM, and not needed.
pub fn polygons(mut rings: Vec<Path>) -> Vec<Polygon> {
    rings.sort_by_cached_key(|r| (std::cmp::Reverse(area2(r).unsigned_abs()), r.iter().min().copied()));
    let boxes: Vec<Option<Bounds>> = rings.iter().map(|r| bounds(r)).collect();
    let mut polygons: Vec<Polygon> = Vec::new();
    // for each ring how deep it is nested, and the polygon it opened
    let mut depth: Vec<(usize, usize)> = Vec::new();
    for (at, ring) in rings.iter().enumerate() {
        let around = (0..at).rev().find(|&o| {
            matches!((boxes[o], boxes[at]), (Some(o), Some(i)) if covers(o, i))
                && ring_in_ring(ring, &rings[o])
        });
        match around {
            Some(o) if depth[o].0.is_multiple_of(2) => {
                polygons[depth[o].1].holes.push(ring.clone());
                depth.push((depth[o].0 + 1, 0));
            }
            around => {
                depth.push((around.map_or(0, |o| depth[o].0 + 1), polygons.len()));
                polygons.push(Polygon { outer: ring.clone(), holes: Vec::new() });
            }
        }
    }
    polygons
}

/// By most of its corners: rings may touch.
fn ring_in_ring(ring: &[World], outer: &[World]) -> bool {
    let mut votes = 0i32;
    for p in ring.iter().take(ring.len() - 1) {
        votes += if inside(outer, *p) { 1 } else { -1 };
        if votes.abs() > 8 {
            break;
        }
    }
    votes > 0
}

/// A ring from its smallest corner on, clockwise: where the way starts says nothing about the shape.
pub fn from_first_corner(ring: &[World]) -> Path {
    let mut ring = ring.to_vec();
    if ring.len() < 4 {
        return ring;
    }
    if area2(&ring) < 0 {
        ring.reverse();
    }
    ring.pop();
    // a ring can touch itself there: then what follows decides
    let from = |at: usize| ring[at..].iter().chain(&ring[..at]);
    let smallest = ring.iter().min().copied();
    let starts = (0..ring.len()).filter(|at| Some(ring[*at]) == smallest);
    let first = starts.min_by(|a, b| from(*a).cmp(from(*b))).unwrap_or(0);
    ring.rotate_left(first);
    ring.push(ring[0]);
    ring
}

/// Leaves out points that move the line by at most `tolerance` world units (Douglas–Peucker).
pub fn simplify(path: &[World], tolerance: f64) -> Path {
    if path.len() <= 2 || tolerance <= 0.0 {
        return path.to_vec();
    }
    let limit = tolerance * tolerance;
    let mut keep = vec![false; path.len()];
    keep[0] = true;
    keep[path.len() - 1] = true;
    let mut todo = vec![(0, path.len() - 1)];
    while let Some((from, to)) = todo.pop() {
        let (mut far, mut distance) = (0, limit);
        for at in from + 1..to {
            let d = distance2(path[at], path[from], path[to]);
            if d > distance {
                (far, distance) = (at, d);
            }
        }
        if far > 0 {
            keep[far] = true;
            todo.extend([(from, far), (far, to)]);
        }
    }
    path.iter().zip(keep).filter(|(_, k)| *k).map(|(p, _)| *p).collect()
}

/// The squared distance of a point to a segment. Only `+ - * /`, which IEEE 754 defines to the last bit.
fn distance2(p: World, a: World, b: World) -> f64 {
    let (px, py) = (p.x as f64 - a.x as f64, p.y as f64 - a.y as f64);
    let (dx, dy) = (b.x as f64 - a.x as f64, b.y as f64 - a.y as f64);
    let length = dx * dx + dy * dy;
    let t = if length > 0.0 { ((px * dx + py * dy) / length).clamp(0.0, 1.0) } else { 0.0 };
    let (x, y) = (px - t * dx, py - t * dy);
    x * x + y * y
}

/// The squared distance of two segments.
pub fn segments_distance2(a: (World, World), b: (World, World)) -> f64 {
    let side = |p: World, s: (World, World)| {
        let (p, a, b) =
            ((p.x as i128, p.y as i128), (s.0.x as i128, s.0.y as i128), (s.1.x as i128, s.1.y as i128));
        ((b.0 - a.0) * (p.1 - a.1) - (b.1 - a.1) * (p.0 - a.0)).signum()
    };
    if side(a.0, b) * side(a.1, b) < 0 && side(b.0, a) * side(b.1, a) < 0 {
        return 0.0;
    }
    [distance2(a.0, b.0, b.1), distance2(a.1, b.0, b.1), distance2(b.0, a.0, a.1), distance2(b.1, a.0, a.1)]
        .into_iter()
        .fold(f64::INFINITY, f64::min)
}

pub fn length(path: &[World]) -> f64 {
    path.windows(2)
        .map(|s| {
            let (dx, dy) = (s[1].x as f64 - s[0].x as f64, s[1].y as f64 - s[0].y as f64);
            (dx * dx + dy * dy).sqrt()
        })
        .sum()
}

/// How long all pieces are that a polygon fills of rows `step` apart, through the middle of each. By the even-odd rule,
/// as it is drawn: the signed area of a ring that crosses itself says nothing about that.
pub fn filled(polygon: &Polygon, step: u32) -> f64 {
    let mut crossings: Vec<(u32, u32)> = Vec::new();
    for s in polygon.rings().flat_map(|ring| ring.windows(2)) {
        let (a, b) = if s[0].y <= s[1].y { (s[0], s[1]) } else { (s[1], s[0]) };
        // the rows whose middle is after `a` and not after `b`: a corner counts for one of its two edges
        let row = |y: u32| (y as u64 + step as u64 / 2) / step as u64;
        for row in row(a.y)..row(b.y) {
            let y = row * step as u64 + step as u64 / 2;
            let along = (b.x as i128 - a.x as i128) * (y as i128 - a.y as i128);
            let x = a.x as i128 + along.div_euclid(b.y as i128 - a.y as i128);
            crossings.push((row as u32, x as u32));
        }
    }
    crossings.sort_unstable();
    crossings.as_chunks().0.iter().map(|[a, b]| (b.1 - a.1) as f64).sum()
}

/// A box to cut with. Signed and wider than the world, because a tile's buffer reaches over its edge.
#[derive(Clone, Copy, Debug)]
pub struct Window {
    pub min: (i64, i64),
    pub max: (i64, i64),
}

impl Window {
    /// A tile with a buffer in world units.
    pub fn tile(z: u8, x: u32, y: u32, buffer: i64) -> Window {
        let size = 1i64 << (32 - z);
        let (x, y) = (x as i64 * size, y as i64 * size);
        Window { min: (x - buffer, y - buffer), max: (x + size + buffer, y + size + buffer) }
    }

    pub fn touches(&self, b: Bounds) -> bool {
        self.min.0 <= b.max.x as i64
            && self.max.0 >= b.min.x as i64
            && self.min.1 <= b.max.y as i64
            && self.max.1 >= b.min.y as i64
    }

    pub fn holds(&self, b: Bounds) -> bool {
        self.min.0 <= b.min.x as i64
            && self.max.0 >= b.max.x as i64
            && self.min.1 <= b.min.y as i64
            && self.max.1 >= b.max.y as i64
    }

    pub fn has(&self, p: World) -> bool {
        self.touches(Bounds { min: p, max: p })
    }

    pub fn bounds(&self) -> Bounds {
        let at = |v: i64| v.clamp(0, u32::MAX as i64) as u32;
        Bounds {
            min: World { x: at(self.min.0), y: at(self.min.1) },
            max: World { x: at(self.max.0), y: at(self.max.1) },
        }
    }
}

/// `a + (b - a) * num / den`, rounded down. From `b` to `a` it is the same point: a ring that turns round looks
/// the same, and no tile is drawn again for it.
fn between(a: i64, b: i64, num: i64, den: i64) -> i64 {
    // `div_euclid` rounds up when it divides by less than nothing
    let (num, den) = if den < 0 { (-num, -den) } else { (num, den) };
    a + ((b - a) as i128 * num as i128).div_euclid(den as i128) as i64
}

fn world(p: (i64, i64)) -> World {
    let at = |v: i64| v.clamp(0, u32::MAX as i64) as u32;
    World { x: at(p.0), y: at(p.1) }
}

/// The parts of a line inside a window.
pub fn clip_line(path: &[World], w: &Window) -> Vec<Path> {
    match bounds(path) {
        Some(b) if w.holds(b) => return vec![path.to_vec()],
        Some(b) if w.touches(b) => {}
        _ => return Vec::new(),
    }
    let mut parts: Vec<Path> = Vec::new();
    let mut open = false;
    for s in path.windows(2) {
        let (a, b) = ((s[0].x as i64, s[0].y as i64), (s[1].x as i64, s[1].y as i64));
        let Some((from, to)) = clip_segment(a, b, w) else {
            open = false;
            continue;
        };
        if !open {
            parts.push(vec![world(from)]);
        }
        if let Some(part) = parts.last_mut() {
            part.push(world(to));
        }
        open = to == b;
    }
    parts.iter_mut().for_each(|p| p.dedup());
    parts.retain(|p| p.len() >= 2);
    parts
}

/// Cuts a segment at each side of the window in turn.
fn clip_segment(mut a: (i64, i64), mut b: (i64, i64), w: &Window) -> Option<((i64, i64), (i64, i64))> {
    let (first, last) = (a, b);
    for (side, limit) in [(0, w.min.0), (1, w.max.0), (2, w.min.1), (3, w.max.1)] {
        let (a_out, b_out) = (outside(a, side, limit), outside(b, side, limit));
        if a_out && b_out {
            return None;
        }
        if a_out {
            a = cross(first, last, side, limit);
        } else if b_out {
            b = cross(first, last, side, limit);
        }
    }
    Some((a, b))
}

fn outside(p: (i64, i64), side: u8, limit: i64) -> bool {
    match side {
        0 => p.0 < limit,
        1 => p.0 > limit,
        2 => p.1 < limit,
        _ => p.1 > limit,
    }
}

/// Where a segment crosses a side of the window.
fn cross(a: (i64, i64), b: (i64, i64), side: u8, limit: i64) -> (i64, i64) {
    if side < 2 {
        (limit, between(a.1, b.1, limit - a.0, b.0 - a.0))
    } else {
        (between(a.0, b.0, limit - a.1, b.1 - a.1), limit)
    }
}

/// The part of a ring inside a window (Sutherland–Hodgman): one ring, which may run along the window's sides.
pub fn clip_ring(ring: &[World], w: &Window) -> Path {
    match bounds(ring) {
        Some(b) if w.holds(b) => return ring.to_vec(),
        Some(b) if w.touches(b) => {}
        _ => return Path::new(),
    }
    let mut points: Vec<(i64, i64)> = ring.iter().map(|p| (p.x as i64, p.y as i64)).collect();
    for (side, limit) in [(0, w.min.0), (1, w.max.0), (2, w.min.1), (3, w.max.1)] {
        let mut out = Vec::with_capacity(points.len() + 4);
        for s in points.windows(2) {
            match (outside(s[0], side, limit), outside(s[1], side, limit)) {
                (false, false) => out.push(s[1]),
                (false, true) => out.push(cross(s[0], s[1], side, limit)),
                (true, false) => out.extend([cross(s[0], s[1], side, limit), s[1]]),
                (true, true) => {}
            }
        }
        if let Some(first) = out.first().copied() {
            out.push(first);
        }
        out.dedup();
        points = out;
    }
    if points.len() < 4 {
        return Path::new();
    }
    points.into_iter().map(world).collect()
}

/// A point that is surely inside: the middle of the widest part, about half way down.
pub fn point_on_surface(polygons: &[Polygon]) -> Option<World> {
    let mut best: Option<(i64, World)> = None;
    for polygon in polygons {
        let b = bounds(&polygon.outer)?;
        // between two corners' heights, so that the line never runs through a corner
        let middle = (b.min.y as i64 + b.max.y as i64) / 2;
        let (mut above, mut below) = (b.min.y as i64, b.max.y as i64);
        for p in polygon.rings().flatten() {
            let y = p.y as i64;
            if y <= middle {
                above = above.max(y);
            } else {
                below = below.min(y);
            }
        }
        // twice the height, so that half way between two neighbours is a whole number
        let y2 = above + below;
        let mut crossings: Vec<i64> = Vec::new();
        for ring in polygon.rings() {
            for s in ring.windows(2) {
                let (a, b) = ((s[0].x as i64, s[0].y as i64), (s[1].x as i64, s[1].y as i64));
                if (2 * a.1 > y2) != (2 * b.1 > y2) {
                    crossings.push(between(a.0, b.0, y2 - 2 * a.1, 2 * (b.1 - a.1)));
                }
            }
        }
        crossings.sort_unstable();
        for pair in crossings.as_chunks::<2>().0 {
            let width = pair[1] - pair[0];
            if best.is_none_or(|(w, _)| width > w) {
                best = Some((width, world(((pair[0] + pair[1]) / 2, y2 / 2))));
            }
        }
    }
    best.map(|b| b.1)
}

/// A square in the search for the innermost point.
struct Square {
    /// How far a point in it can be from the outline at most.
    most: f64,
    x: f64,
    y: f64,
    half: f64,
}

/// The middle of the largest circle that fits in, to a hundredth of the area's size: a name put there has the
/// most room. Squares that may hold a better point than the best one so far are cut in four, the most
/// promising first (as in https://github.com/mapbox/polylabel).
pub fn innermost_point(polygons: &[Polygon]) -> Option<World> {
    let area = |p: &&Polygon| area2(&p.outer).unsigned_abs();
    let polygon = polygons.iter().rev().max_by_key(area)?;
    let b = bounds(&polygon.outer)?;
    let edges: Vec<(World, World)> =
        polygon.rings().flat_map(|r| r.windows(2)).map(|s| (s[0], s[1])).collect();
    // from the outline, negative outside
    let distance = |x: f64, y: f64| {
        let p = world((x as i64, y as i64));
        let nearest = edges.iter().map(|e| distance2(p, e.0, e.1)).fold(f64::INFINITY, f64::min).sqrt();
        if edges.iter().fold(false, |inside, e| inside ^ crosses(e.0, e.1, p)) { nearest } else { -nearest }
    };
    let (width, height) = ((b.max.x - b.min.x) as f64, (b.max.y - b.min.y) as f64);
    let size = width.min(height).max(1.0);
    let precision = (width.max(height) / 100.0).max(1.0);
    let (mut best, mut at) = (f64::NEG_INFINITY, World { x: b.min.x, y: b.min.y });
    let mut todo: Vec<Square> = Vec::new();
    let mut look = |x: f64, y: f64, half: f64, todo: &mut Vec<Square>| {
        let d = distance(x, y);
        if d > best {
            (best, at) = (d, world((x as i64, y as i64)));
        }
        let most = d + half * std::f64::consts::SQRT_2;
        if most - best > precision {
            let place = todo.partition_point(|s| s.most <= most);
            todo.insert(place, Square { most, x, y, half });
        }
        best
    };
    let half = size / 2.0;
    // a long thin area has at most this many squares side by side
    let count = |side: f64| (side / size).ceil().clamp(1.0, 64.0) as u32;
    let half = half.max(width.max(height) / 128.0);
    for row in 0..count(height) {
        for column in 0..count(width) {
            let x = b.min.x as f64 + half * (2 * column + 1) as f64;
            look(x, b.min.y as f64 + half * (2 * row + 1) as f64, half, &mut todo);
        }
    }
    let mut found = f64::NEG_INFINITY;
    while let Some(s) = todo.pop() {
        if s.most - found <= precision {
            break;
        }
        let half = s.half / 2.0;
        for (dx, dy) in [(-half, -half), (half, -half), (-half, half), (half, half)] {
            found = look(s.x + dx, s.y + dy, half, &mut todo);
        }
    }
    Some(at)
}

/// The centre of gravity.
pub fn centroid(polygons: &[Polygon]) -> Option<World> {
    let origin = polygons.first()?.outer.first()?;
    let (mut sum, mut x, mut y) = (0i128, 0i128, 0i128);
    for polygon in polygons {
        for (at, ring) in polygon.rings().enumerate() {
            // holes count against, whichever way round they are drawn
            let sign = if (area2(ring) > 0) == (at == 0) { 1 } else { -1 };
            for s in ring.windows(2) {
                let p = |p: World| (p.x as i128 - origin.x as i128, p.y as i128 - origin.y as i128);
                let (a, b) = (p(s[0]), p(s[1]));
                let cross = sign * (a.0 * b.1 - b.0 * a.1);
                sum += cross;
                x += (a.0 + b.0) * cross;
                y += (a.1 + b.1) * cross;
            }
        }
    }
    if sum == 0 {
        return None;
    }
    Some(world(((origin.x as i128 + x / (3 * sum)) as i64, (origin.y as i128 + y / (3 * sum)) as i64)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Pos, Tags};

    fn path(points: &[(u32, u32)]) -> Path {
        points.iter().map(|&(x, y)| World { x, y }).collect()
    }

    fn square(x: u32, y: u32, size: u32) -> Path {
        path(&[(x, y), (x + size, y), (x + size, y + size), (x, y + size), (x, y)])
    }

    #[test]
    fn rings_nest() {
        let all =
            polygons(vec![square(40, 40, 5), square(0, 0, 100), square(30, 30, 30), square(200, 0, 10)]);
        assert_eq!(all.len(), 3, "a lake's island is a polygon of its own");
        assert_eq!(all[0], Polygon { outer: square(0, 0, 100), holes: vec![square(30, 30, 30)] });
    }

    #[test]
    fn ways_join_to_rings_in_either_direction() {
        let way = |id, nodes: &[(i64, i32, i32)]| Way {
            id,
            version: 1,
            tags: Tags::default(),
            nodes: nodes
                .iter()
                .map(|&(id, lon, lat)| (id, Some(Pos { lon: lon * 1000, lat: lat * 1000 })))
                .collect(),
        };
        let a = way(1, &[(1, 0, 0), (2, 10, 0), (3, 10, 10)]);
        let b = way(2, &[(1, 0, 0), (4, 0, 10), (3, 10, 10)]);
        let open = way(3, &[(7, 50, 50), (8, 60, 60)]);
        let all = rings(&[&a, &b, &open]);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].len(), 5);
    }

    #[test]
    fn cutting_keeps_what_is_inside() {
        let w = Window { min: (10, 10), max: (20, 20) };
        assert_eq!(
            clip_line(&path(&[(0, 15), (30, 15), (30, 12), (0, 12)]), &w),
            vec![path(&[(10, 15), (20, 15)]), path(&[(20, 12), (10, 12)]),]
        );
        assert_eq!(area2(&clip_ring(&square(0, 0, 15), &w)), 2 * 25);
        assert_eq!(area2(&clip_ring(&square(0, 0, 100), &w)), 2 * 100, "a tile inside a polygon is full");
        assert!(clip_ring(&square(30, 30, 5), &w).is_empty());
    }

    #[test]
    fn a_ring_is_cut_at_the_same_points_in_both_directions() {
        // no side goes through whole numbers where it leaves the window
        let ring = path(&[(3, 14), (31, 3), (47, 22), (24, 41), (3, 14)]);
        let w = Window { min: (10, 10), max: (40, 30) };
        let back: Path = ring.iter().rev().copied().collect();
        let cut = clip_ring(&ring, &w);
        assert!(cut.len() > ring.len(), "{cut:?}");
        assert_eq!(from_first_corner(&cut), from_first_corner(&clip_ring(&back, &w)));
    }

    #[test]
    fn points_in_shapes() {
        // a U: its centre of gravity is outside, the point on the surface isn't
        let u = path(&[(0, 0), (10, 0), (10, 90), (90, 90), (90, 0), (100, 0), (100, 100), (0, 100), (0, 0)]);
        let u = polygons(vec![u]);
        let p = point_on_surface(&u).unwrap();
        assert!(inside(&u[0].outer, p), "{p:?}");
        assert_eq!(centroid(&polygons(vec![square(0, 0, 10)])), Some(World { x: 5, y: 5 }));
    }

    #[test]
    fn simplifying_keeps_corners() {
        let line = path(&[(0, 0), (50, 1), (100, 0), (100, 50)]);
        assert_eq!(simplify(&line, 2.0), path(&[(0, 0), (100, 0), (100, 50)]));
        assert_eq!(simplify(&line, 0.5), line);
    }

    #[test]
    fn a_name_goes_where_the_most_room_is() {
        // a large square with a long thin arm to the right: the middle of the square, not of the whole
        let ring = path(&[
            (0, 0),
            (1000, 0),
            (1000, 450),
            (3000, 450),
            (3000, 550),
            (1000, 550),
            (1000, 1000),
            (0, 1000),
            (0, 0),
        ]);
        let at = innermost_point(&polygons(vec![ring])).unwrap();
        assert!(at.x.abs_diff(500) <= 40 && at.y.abs_diff(500) <= 40, "{at:?}");
    }
}
