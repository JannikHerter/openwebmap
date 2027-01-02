//! Where a tile's features are: the second half of [`Walk`].

use crate::contexts::*;
use crate::geometry::*;
use crate::known::Run;
use crate::rans::{Coder, size};
use crate::tile::*;
use crate::walk::{DAMAGED, Layer, Result, Walk};
use std::collections::HashMap;

/// What is known of the buildings before.
#[derive(Default)]
pub struct Buildings {
    /// The first walls of the last one, and of the last one before it that stood at another angle.
    walls: [Point; 2],
    /// Its first two walls' lengths, if they were along or across the last ones'.
    lengths: [i32; 2],
    /// How the last length compared.
    compared: usize,
    /// How many bits these lengths have: the wall across, the first and the second one.
    sizes: [u32; 3],
    first_turn: usize,
    /// The last two turns.
    turns: [usize; 2],
    /// The last address was at a building, and at which one.
    found: bool,
    cursor: i32,
    centres: Vec<Option<Point>>,
    /// The source's buildings by their centre.
    by_centre: Option<HashMap<Point, Vec<i32>>>,
}

/// A building's ring while it is drawn.
struct Ring {
    corners: usize,
    start: Point,
    first: Point,
}

/// As a wall's turn: neither along nor across the one before. Below it: [`turned`] from that one, above it from
/// [`Buildings::walls`]`[1]`.
const OTHER_ANGLE: u32 = 4;

/// (Damaged tiles have steps of any length.)
fn cut(v: i32) -> i32 {
    v.clamp(-LONGEST, LONGEST)
}

impl<C: Coder> Walk<'_, C> {
    pub fn geometry(&mut self, l: &mut Layer, shape: u32, wanted: (u32, u32)) -> Result<()> {
        let source = self.source;
        let kind = self.out.shape(self.d, l.layer, shape).ok_or(DAMAGED)?.kind;
        let c = (l.layer * K + usize::from(kind)) * N;
        let building = l.layer == BUILDINGS && kind == POLYGON;
        let first = self.out.points.len();
        let parts = self.c.number(PARTS + c, wanted.1 - wanted.0);
        if parts == 0 {
            return Err(DAMAGED);
        }
        for k in 0..parts {
            let part = if C::DECODES { &[] } else { source.part(wanted.0 + k) };
            let from = self.out.points.len();
            let count = self.c.number(POINTS + c, part.len() as u32) as usize;
            if count == 0 || count > self.most_points - from {
                return Err(DAMAGED);
            }
            if l.layer == BUILDINGS
                && kind == POINT
                && count == 1
                && let Some(p) = self.address(l, part)?
            {
                l.at = p;
                self.add(p)?;
                self.known.skip(1);
                self.out.ends.push(self.out.points.len() as u32);
                continue;
            }
            let start = self.start(l, kind, k > 0, part.first().copied().unwrap_or_default())?;
            l.gone = sub(start, l.at);
            l.at = start;
            self.add(start)?;
            if building {
                self.building(&mut l.buildings, part, count)?;
            } else {
                self.line(l.layer, kind, part, count)?;
            }
            if kind == POINT {
                self.known.skip(count);
            } else {
                self.known.add_line(&self.out.points, from, kind == POLYGON);
            }
            self.out.ends.push(self.out.points.len() as u32);
        }
        l.before = first..self.out.points.len();
        Ok(())
    }

    #[inline]
    fn add(&mut self, p: Point) -> Result<()> {
        self.out.points.push(p);
        if reach(p) > FURTHEST as u32 { Err(DAMAGED) } else { Ok(()) }
    }

    /// The part's point if it is in the middle of a building of this layer.
    fn address(&mut self, l: &mut Layer, part: &[Point]) -> Result<Option<Point>> {
        let found = part.first().and_then(|&p| self.find_building(l, p));
        let b = &mut l.buildings;
        b.found = self.c.bit(ADDRESS + usize::from(b.found), found.is_some());
        if !b.found {
            return Ok(None);
        }
        let (building, off) = found.unwrap_or((b.cursor, 0));
        let building = b.cursor.saturating_add(self.c.signed(ADDRESS_SKIP, building - b.cursor));
        let i = usize::try_from(building).map_err(|_| DAMAGED)?;
        if i >= self.out.features.len() - l.first_feature {
            return Err(DAMAGED);
        }
        b.cursor = building + 1;
        // (kept: a damaged tile could ask for a large one again and again)
        if b.centres.len() <= i {
            b.centres.resize(i + 1, None);
        }
        let out = &self.out;
        let centre = *b.centres[i].get_or_insert_with(|| centre(out, &out.features[l.first_feature + i]));
        Ok(Some(add(centre, from_small(self.c.symbol(ADDRESS_OFF, off)))))
    }

    /// The building with this centre, or a neighbour of it, that is nearest in the list: its number and the point's
    /// place beside the centre.
    fn find_building(&self, l: &mut Layer, p: Point) -> Option<(i32, u32)> {
        let (d, source) = (self.d, self.source);
        let b = &mut l.buildings;
        let by_centre = b.by_centre.get_or_insert_with(|| {
            let mut all: HashMap<Point, Vec<i32>> = HashMap::new();
            let features = source.layers.iter().find(|x| x.0 == BUILDINGS).map_or(0..0, |x| x.1.clone());
            for (i, f) in (0..).zip(&source.features[features]) {
                if source.shape(d, BUILDINGS, f.shape).is_some_and(|s| s.kind == POLYGON) {
                    all.entry(centre(source, f)).or_default().push(i);
                }
            }
            all
        });
        let here = (self.out.features.len() - l.first_feature) as i32;
        let far = |i: i32| (i - b.cursor).abs();
        let mut best: Option<(i32, u32)> = None;
        // (the centre itself first)
        for off in [4, 7, 1, 5, 3, 8, 0, 6, 2] {
            let same = by_centre.get(&sub(p, from_small(off))).into_iter().flatten().copied();
            if let Some(i) = same.filter(|&i| i < here).min_by_key(|&i| far(i))
                && best.is_none_or(|b| far(b.0) > far(i) * 4)
            {
                best = Some((i, off));
            }
        }
        best
    }

    /// Where a part starts.
    fn start(&mut self, l: &mut Layer, kind: u8, inner: bool, wanted: Point) -> Result<Point> {
        const IN_A_ROW: u32 = 14;
        const MEETS: u32 = 15;
        let layer = l.layer;
        let points = &self.out.points;
        let last = points.len().wrapping_sub(1);
        // as far from the last start as that one from the one before
        let row = add(l.at, l.gone.map(cut));
        let off = sub(wanted, row);
        // a point of this layer: streets meet
        let find = || self.known.find(points, wanted).map(|i| i as usize).filter(|&i| i >= l.first_point);
        let mode = if C::DECODES || kind == POINT {
            0
        } else if let Some(corner) =
            points[l.before.clone()].iter().take(13).position(|&p| p == wanted && layer != ROADS)
        {
            // a corner of the feature before: houses in a row
            corner as u32 + 1
        } else if l.gone != [0, 0] && reach(off) < 8 {
            IN_A_ROW
        } else if layer != BUILDINGS && find().is_some() {
            MEETS
        } else {
            0
        };
        let mode =
            if kind == POINT { 0 } else { self.c.symbol(START + layer * 2 + usize::from(inner), mode) };
        Ok(match mode {
            0 => {
                let c =
                    START_FAR + (layer * 3 + if kind == POINT { 0 } else { 2 - usize::from(inner) }) * 8 * S;
                let class = |bits: u32, least: u32| (bits.saturating_sub(least) as usize / 2).min(3);
                let x = cut(self.c.signed(c + l.far * S, wanted[0] - l.at[0]));
                let c = c + (4 + class(size(x.unsigned_abs()), 3)) * S;
                let y = cut(self.c.signed(c, wanted[1] - l.at[1]));
                l.far = class(size(reach([x, y])), 5);
                add(l.at, [x, y])
            }
            IN_A_ROW => {
                let c = START_ROW + usize::from(layer == BUILDINGS) * 3;
                let x = self.c.symbol(c, (off[0] + 8) as u32) as i32 - 8;
                let y = self.c.symbol(c + 1 + usize::from(x.abs() <= 1), (off[1] + 8) as u32) as i32 - 8;
                add(row, [x, y])
            }
            MEETS => {
                let back = if C::DECODES { 0 } else { last - find().unwrap_or(last) };
                let back = self.c.number(START_BACK + layer * N, back as u32) as usize;
                *last.checked_sub(back).and_then(|i| self.out.points.get(i)).ok_or(DAMAGED)?
            }
            corner => *self.out.points[l.before.clone()].get(corner as usize - 1).ok_or(DAMAGED)?,
        })
    }

    /// The next point if an earlier line goes there too. `on`: the earlier line we are on; `hits`: for how long.
    #[inline]
    fn way(
        &mut self,
        layer: usize,
        on: &mut Option<Run>,
        hits: &mut usize,
        from: usize,
        wanted: Point,
    ) -> Option<Point> {
        let points = &self.out.points;
        let last = points.len() - 1;
        let came = (last > from).then(|| points[last - 1]);
        let ways = self.known.ways(points, points[last], came, *on);
        let taken = if ways.count == 0 {
            None
        } else {
            let k = ways.points[..ways.count].iter().position(|&p| p == wanted).map_or(0, |k| k as u32 + 1);
            let k = self.c.symbol(WAY + (layer * 3 + *hits) * 4 + ways.count - 1, k) as usize;
            k.checked_sub(1).and_then(|k| ways.take(k))
        };
        *on = taken.map(|t| t.1);
        *hits = if taken.is_some() { (*hits + 1).min(2) } else { 0 };
        taken.map(|t| t.0)
    }

    /// The points of a line, a ring or a group after the first.
    fn line(&mut self, layer: usize, kind: u8, part: &[Point], count: usize) -> Result<()> {
        let from = self.out.points.len() - 1;
        let (mut on, mut hits) = (None, 0);
        let mut before = [0, 0];
        for i in 1..count {
            let at = self.out.points[from + i - 1];
            let wanted = part.get(i).copied().unwrap_or_default();
            let way = if kind == POINT { None } else { self.way(layer, &mut on, &mut hits, from, wanted) };
            let p = way.unwrap_or_else(|| add(at, self.step(layer, before, sub(wanted, at))));
            self.add(p)?;
            before = sub(p, at);
        }
        Ok(())
    }

    /// A building's corners after the first.
    fn building(&mut self, b: &mut Buildings, part: &[Point], count: usize) -> Result<()> {
        let from = self.out.points.len() - 1;
        let mut ring = Ring { corners: count, start: self.out.points[from], first: [0, 0] };
        let (mut on, mut hits) = (None, 0);
        let mut before = [0, 0];
        b.turns = [5; 2];
        for i in 1..count {
            let at = self.out.points[from + i - 1];
            let wanted = part.get(i).copied().unwrap_or_default();
            let p = match self.way(BUILDINGS, &mut on, &mut hits, from, wanted) {
                Some(p) => p,
                None => self.wall(b, &ring, i, at, before, wanted),
            };
            self.add(p)?;
            let wall = sub(p, at);
            if i == 1 {
                ring.first = wall;
            }
            if i < 3 {
                b.sizes[i] = size(reach(wall));
            }
            b.sizes[0] = size(reach(before));
            before = wall;
        }
        if ring.first != [0, 0] {
            let last = std::mem::replace(&mut b.walls[0], ring.first);
            if last != [0, 0] && !(0..4).any(|turn| runs_along(turned(last, turn), ring.first).is_some()) {
                b.walls[1] = last;
            }
        }
        Ok(())
    }

    /// Corner `i` of a building: where the right angles at both ends of the ring put it, or at a right angle to the
    /// wall before. The first wall is compared with those of the buildings before.
    #[inline]
    fn wall(
        &mut self,
        b: &mut Buildings,
        ring: &Ring,
        i: usize,
        at: Point,
        before: Point,
        wanted: Point,
    ) -> Point {
        let four = ring.corners == 4;
        if i >= 2
            && i == ring.corners - 1
            && let Some(corner) = last_corner(at, before, ring.start, ring.first)
        {
            let c = LAST_CORNER + if four { 0 } else { 1 + usize::from(b.turns[0] < 2) };
            let off = self.c.symbol(c, small(sub(wanted, corner)).unwrap_or(9));
            if off < 9 {
                return add(corner, from_small(off));
            }
        }
        let v = sub(wanted, at);
        let base = if i == 1 { b.walls[0] } else { before };
        let mut turn = OTHER_ANGLE;
        if base != [0, 0] {
            if !C::DECODES {
                turn = best_turn(base, if i == 1 { b.walls[1] } else { [0, 0] }, v);
            }
            let c = if i == 1 {
                FIRST_TURN + b.first_turn
            } else {
                let older = if i == 2 { 5 } else { b.turns[1].min(4) };
                TURN + ((usize::from(four) * 3 + i.min(4) - 2) * 6 + b.turns[0].min(5)) * 6 + older
            };
            turn = self.c.symbol(c, turn);
        }
        if i == 1 {
            b.first_turn = turn.min(8) as usize;
        } else {
            b.turns = [turn as usize, b.turns[0]];
        }
        if turn == OTHER_ANGLE {
            if i < 3 {
                b.lengths[i - 1] = 0;
            }
            return add(at, self.step(BUILDINGS, before, v));
        }
        let direction =
            if turn > OTHER_ANGLE { turned(b.walls[1], turn - OTHER_ANGLE - 1) } else { turned(base, turn) };
        let (far, off) = along(direction, v);
        // the first two may be as long as those of the building before
        let compared = if i < 3 && b.lengths[i - 1] > 2 {
            let same = match far - b.lengths[i - 1] {
                0 => 1,
                1 => 2,
                -1 => 3,
                _ => 0,
            };
            b.compared = self.c.symbol(AS_BEFORE + (i - 1) * 4 + b.compared, same).min(3) as usize;
            b.compared
        } else {
            0
        };
        let far = match compared {
            0 => {
                let (class, bits) = match i {
                    1 | 2 => (i - 1, b.sizes[i]),
                    _ => (3 - usize::from(four), b.sizes[0]),
                };
                cut(self.c.number(WALL + (class * 16 + bits.min(15) as usize) * N, far as u32) as i32)
            }
            1 => b.lengths[i - 1],
            2 => cut(b.lengths[i - 1] + 1),
            _ => b.lengths[i - 1] - 1,
        };
        if i < 3 {
            b.lengths[i - 1] = far;
        }
        let bits = (size(far as u32) as usize / 2).min(5);
        let c = OFF + ((usize::from(i == 1) * 2 + usize::from(!four)) * 6 + bits) * S;
        add(at, from_along(direction, far, cut(self.c.signed(c, off))))
    }

    /// Any step: its direction compared with the step before, the larger part, and the smaller as a share of it.
    #[inline]
    fn step(&mut self, layer: usize, before: Point, wanted: Point) -> Point {
        let (old_sector, old_large, old_small) = sector(before);
        let (sector, large, small) = sector(wanted);
        let first = before == [0, 0];
        let bits = size(old_large as u32) as usize;
        let slope = |parts: i32| (old_small * parts / (old_large + 1)) as usize;
        let c = SECTOR + ((layer * 4 + (bits / 3).min(3)) * 4 + slope(4)) * 2 + usize::from(first);
        let turn = self.c.symbol(c, sector.wrapping_sub(old_sector) & 7) & 7;
        let bent = !matches!(turn, 0 | 1 | 7);
        let c = LARGE + ((layer * 8 + bits.min(7)) * 2 + usize::from(bent)) * N;
        let large = cut(self.c.number(c, large as u32) as i32);
        if large == 0 {
            return [0, 0];
        }
        let straight = turn == 0 && !first;
        let small = if large < 16 {
            // straight on: near the same slope as before
            let slope = if straight { slope(4) + 1 } else { 0 };
            self.c.symbol(SMALL + slope * 16 + large as usize, small as u32) as i32
        } else {
            let c = SLOPE + (layer * 3 + if first { 0 } else { 2 - usize::from(straight) }) * 8 + slope(8);
            // sixteenths, and where in that part
            let from = |share: i32| (share * (large + 1) + 15) / 16;
            let share = self.c.symbol(c, (small * 16 / (large + 1)) as u32) as i32;
            let (low, end) = (from(share), from(share + 1));
            low + self.c.uniform((end - low) as u32, small.wrapping_sub(low) as u32) as i32
        };
        from_sector((turn + old_sector) & 7, large, small)
    }
}

/// How far along a direction and beside it a wall goes, if it is about in that direction.
fn runs_along(direction: Point, wall: Point) -> Option<(i32, i32)> {
    Some(along(direction, wall)).filter(|&(far, off)| far > 0 && off.abs() <= 2 + far / 12)
}

/// Which turn from `base`, or from `other` if that is better, comes closest to a wall.
fn best_turn(base: Point, other: Point, wall: Point) -> u32 {
    let mut best = (i32::MAX, OTHER_ANGLE);
    for (direction, first, handicap) in [(base, 0, 0), (other, OTHER_ANGLE + 1, 1)] {
        for turn in (0..4).filter(|_| direction != [0, 0]) {
            if let Some((_, off)) = runs_along(turned(direction, turn), wall)
                && off.abs() + handicap < best.0
            {
                best = (off.abs() + handicap, first + turn);
            }
        }
    }
    best.1
}

/// The centre of an area.
fn centre(t: &Tile, f: &Feature) -> Point {
    centroid((f.parts.0..f.parts.1).map(|p| t.part(p)))
}
