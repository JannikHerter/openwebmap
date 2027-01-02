//! Where a block's junctions are and what its roads look like on the map, in 1e-6 degrees. A search doesn't
//! need this. It can only be read next to its [`Block`], whose lengths and headings say most of it already: the
//! end of a straight road is about its length away in the direction of its heading, and only the
//! difference to that place is stored.

use crate::angles::{COSINE, DIRECTION};
use crate::block::{ARMS, BORDER, Block};
use crate::rans::{Coder, Counter, Decoder, Encoder, Tables};

pub type Point = (i32, i32);

#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct Shapes {
    /// Per junction: (longitude, latitude)
    pub positions: Vec<Point>,
    /// The points between a road's ends, for one of its two directions: the one with the lower number
    /// in [`Block::edges`]. Of a road that leaves the block, only if it runs in the direction of its way: the
    /// other block has it otherwise.
    pub points: Vec<Point>,
    /// Per edge: from where to where in `points`.
    pub lines: Vec<(u32, u32)>,
}

impl Shapes {
    /// Whether the points of this edge are kept with it (and not with its other direction, or elsewhere).
    pub fn keeps(b: &Block, e: usize) -> bool {
        let edge = &b.edges[e];
        if edge.to & BORDER != 0 {
            return !edge.reversed;
        }
        (b.nodes[edge.to as usize].first + u32::from(edge.back)) as usize >= e
    }

    /// The points between the ends in the direction of an edge. `None`: the other block has them.
    pub fn line(&self, b: &Block, e: usize) -> Option<Vec<Point>> {
        let points = |e: usize| &self.points[self.lines[e].0 as usize..self.lines[e].1 as usize];
        if Self::keeps(b, e) {
            return Some(points(e).to_vec());
        }
        let edge = &b.edges[e];
        if edge.to & BORDER != 0 {
            return None;
        }
        let other = b.nodes[edge.to as usize].first as usize + usize::from(edge.back);
        Some(points(other).iter().rev().copied().collect())
    }
}

macro_rules! contexts {
    ($($name:ident $n:expr;)*) => { contexts!(@ 0; $($name $n;)*); };
    (@ $at:expr; $name:ident $n:expr; $($rest:tt)*) => {
        const $name: usize = $at;
        contexts!(@ $at + $n; $($rest)*);
    };
    (@ $at:expr;) => { pub const CONTEXTS: usize = $at; };
}
contexts! {
    COUNT 5 * 12;
    SEED 1;
    SEED_CELL 2;
    END 24;
    END_CELL 24;
    STEP 2 * 24;
    STEP_CELL 2 * 8;
}

pub const CONTEXT_NAMES: &[(&str, usize)] = &[
    ("shape: number of points", COUNT),
    ("shape: first junctions", SEED),
    ("shape: ends of straight roads", END),
    ("shape: points", STEP),
];

fn magnitude(v: i32) -> u32 {
    32 - v.unsigned_abs().leading_zeros()
}

/// Two numbers of about the same size: how many bits the larger one has, then the signs and the upper two bits
/// of both together, then the rest as plain bits.
fn pair<C: Coder>(c: &mut C, size: usize, cell: usize, v: &mut Point) {
    let mut bits = magnitude(v.0).max(magnitude(v.1));
    c.symbol(size, &mut bits);
    let bits = bits.min(31);
    if bits == 0 {
        *v = (0, 0);
        return;
    }
    let low = bits.saturating_sub(2);
    let (x, y) = (v.0.unsigned_abs(), v.1.unsigned_abs());
    let mut s = u32::from(v.0 < 0) | u32::from(v.1 < 0) << 1 | (x >> low) << 2 | (y >> low) << 4;
    c.symbol(cell, &mut s);
    let read = |c: &mut C, v: u32| {
        let mut rest = v & ((1 << low) - 1);
        c.raw(low, &mut rest);
        rest
    };
    let x = ((s >> 2 & 3) << low | read(c, x)) as i32;
    let y = ((s >> 4 & 3) << low | read(c, y)) as i32;
    *v = (if s & 1 == 1 { -x } else { x }, if s & 2 == 2 { -y } else { y });
}

/// Metres in the direction of a heading, as a difference in 1e-6 degrees at a latitude.
fn ahead(heading: u8, metres: u32, latitude: i32) -> Point {
    let (east, north) = DIRECTION[usize::from(heading)];
    // 8.983 units of latitude a metre
    let m = i64::from(metres.min(10_000_000)) * 9198;
    let d = latitude.unsigned_abs().min(89_999_999);
    let (whole, part) = ((d / 1_000_000) as usize, i64::from(d % 1_000_000));
    let (a, b) = (i64::from(COSINE[whole]), i64::from(COSINE[whole + 1]));
    let cosine = (a * (1_000_000 - part) + b * part) / 1_000_000;
    let round = |v: i64, by: i64| (if v < 0 { v - by / 2 } else { v + by / 2 }) / by;
    let y = round(m * i64::from(north), 1 << 24);
    let x = round(m * i64::from(east) / cosine.max(64), 1 << 10);
    (x as i32, y as i32)
}

fn add(a: Point, b: Point) -> Point {
    (a.0.wrapping_add(b.0), a.1.wrapping_add(b.1))
}
fn sub(a: Point, b: Point) -> Point {
    (a.0.wrapping_sub(b.0), a.1.wrapping_sub(b.1))
}

/// A step along a road, seen from the direction so far: mirrored so that this direction points to the
/// north-east, and compared with it by its slope.
fn step<C: Coder>(c: &mut C, last: bool, left: u32, direction: Point, v: &mut Point) {
    let mirror = |p: Point| {
        (
            if direction.0 < 0 { p.0.wrapping_neg() } else { p.0 },
            if direction.1 < 0 { p.1.wrapping_neg() } else { p.1 },
        )
    };
    let (x, y) = (i64::from(direction.0).abs(), i64::from(direction.1).abs());
    let slope = if y * 4 < x {
        0
    } else if y * 2 < x {
        1
    } else if y * 4 < x * 3 {
        2
    } else if y < x {
        3
    } else if x * 4 > y * 3 {
        4
    } else if x * 2 > y {
        5
    } else if x * 4 > y {
        6
    } else {
        7
    };
    let k = usize::from(last);
    let mut m = mirror(*v);
    pair(c, STEP + k * 24 + (32 - left.leading_zeros()).min(23) as usize, STEP_CELL + k * 8 + slope, &mut m);
    *v = mirror(m);
}

/// About the length of a step, in units of 1e-6 degrees of latitude.
fn reach(v: Point, latitude: i32) -> u32 {
    let d = (latitude.unsigned_abs() / 1_000_000).min(90) as usize;
    let x = (u64::from(v.0.unsigned_abs()) * COSINE[d] as u64) >> 14;
    let y = u64::from(v.1.unsigned_abs());
    // within 4 % of the root of the squares
    (x.max(y) + x.min(y) * 3 / 8).min(u64::from(u32::MAX)) as u32
}

/// A block may say it has so many: a few damaged bytes don't fill the memory.
const MOST_POINTS: usize = 1 << 20;

fn run<C: Coder>(b: &Block, s: &mut Shapes, c: &mut C) -> Result<(), &'static str> {
    let n = b.nodes.len();
    if C::DECODES {
        s.positions = vec![(0, 0); n];
        s.lines = vec![(0, 0); b.edges.len()];
    }
    let mut known = vec![false; n];
    for i in 0..n {
        let node = &b.nodes[i];
        if !known[i] {
            // the start of a walk: compared to the junction before
            let before = if i == 0 { (0, 0) } else { s.positions[i - 1] };
            let mut d = sub(s.positions[i], before);
            pair(c, SEED, SEED_CELL + usize::from(i > 0), &mut d);
            s.positions[i] = add(before, d);
            known[i] = true;
        }
        for k in 0..node.count as usize {
            let e = node.first as usize + k;
            if !Shapes::keeps(b, e) {
                continue;
            }
            let edge = &b.edges[e];
            let outside = edge.to & BORDER != 0;
            let to = edge.to as usize;
            let start = s.positions[i];
            let long = (32 - edge.length.leading_zeros()).min(11) as usize;
            let mut count = s.lines[e].1 - s.lines[e].0;
            let bend = usize::from(edge.curvature > 0) * (1 + usize::from(edge.curvature > 2));
            number(c, COUNT + bend * 12 + long, &mut count);
            if s.points.len() + if C::DECODES { count as usize } else { 0 } > MOST_POINTS {
                return Err("damaged block");
            }
            if C::DECODES {
                s.lines[e] = (s.points.len() as u32, s.points.len() as u32 + count);
            }
            // the end is new if the walk gets there by this road
            let end = !outside && !known[to];
            let heading = if k < ARMS { ahead(edge.heading, edge.length, start.1) } else { (1, 1) };
            if end && count == 0 {
                let guess = add(start, if k < ARMS { heading } else { (0, 0) });
                let mut d = sub(s.positions[to], guess);
                let size = (32 - edge.length.leading_zeros()).min(23) as usize;
                pair(c, END + size, END_CELL + size, &mut d);
                s.positions[to] = add(guess, d);
                known[to] = true;
                continue;
            }
            let mut left = edge.length.min(100_000_000).saturating_mul(9);
            let mut at = start;
            let mut direction = heading;
            for p in 0..count as usize + usize::from(end) {
                let last = p == count as usize;
                let place = s.lines[e].0 as usize + p;
                let mut d = if C::DECODES {
                    (0, 0)
                } else {
                    sub(if last { s.positions[to] } else { s.points[place] }, at)
                };
                step(c, last, left, direction, &mut d);
                at = add(at, d);
                if C::DECODES && !last {
                    s.points.push(at);
                } else if last {
                    s.positions[to] = at;
                }
                left = left.saturating_sub(reach(d, at.1));
                if d != (0, 0) {
                    direction = d;
                }
            }
            if end {
                known[to] = true;
            }
        }
    }
    Ok(())
}

fn number<C: Coder>(c: &mut C, context: usize, v: &mut u32) {
    let mut s = (*v).min(250);
    c.symbol(context, &mut s);
    if s < 250 {
        *v = s;
    } else {
        c.raw(20, v);
    }
}

/// Counts what the shapes hold, to train the tables with.
pub fn count(b: &Block, s: &mut Shapes, c: &mut Counter) -> Result<(), &'static str> {
    run(b, s, c)
}

pub fn encode(b: &Block, t: &Tables, s: &mut Shapes) -> Result<Vec<u8>, &'static str> {
    let mut e = Encoder::new(t);
    run(b, s, &mut e)?;
    Ok(e.finish())
}

pub fn decode(b: &Block, t: &Tables, bytes: &[u8]) -> Result<Shapes, &'static str> {
    let mut s = Shapes::default();
    let mut c = Decoder::new(t, bytes);
    run(b, &mut s, &mut c)?;
    if c.finished() { Ok(s) } else { Err("damaged block") }
}
