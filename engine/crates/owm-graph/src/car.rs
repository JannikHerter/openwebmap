//! What a car pays, by the rules of Valhalla's `auto` costing with its defaults (`sif/autocost.cc`,
//! `sif/dynamiccost.h`), without live or typical speeds. In whole milliseconds, so that every processor gets
//! the same sum.

<<<<<<< HEAD
use crate::block::{Edge, Node, Way, side};
=======
use crate::block::{Block, Dictionary, Edge, Limit, Node, side};
>>>>>>> t3/search-small-tables
use crate::turns::Turn;

/// Cars, and cars with several people in them. A road only for the second kind isn't one for us (`is_hov_only`):
/// many farm tracks have just that bit.
const CAR: u64 = 1 | 1 << 7;
const RAMP: u32 = 1;
const TRACK: u32 = 3;
const ALLEY: u32 = 5;
const LIVING_STREET: u32 = 10;
const SERVICE: u32 = 11;
const FERRY: u32 = 41;
const RAIL_FERRY: u32 = 42;
const IMPASSABLE: u32 = 7;
/// km/h
const TOP_SPEED: u32 = 140;

/// By [`Turn::kind`], for driving on the right.
const TURN: [u32; 8] = [500, 750, 1000, 1500, 9500, 3500, 2500, 750];
/// Tenths, by how dense the roads are around a junction.
const DENSITY: [u32; 16] = [10, 10, 10, 10, 10, 11, 12, 13, 14, 16, 19, 22, 25, 28, 31, 35];

<<<<<<< HEAD
=======
/// How large the car is, by what a limit limits: height, width and length in centimetres, weight in hundredths of a
/// tonne (`sif/dynamiccost.cc`).
const SIZE: [(u32, u64); 4] = [(1, 160), (2, 190), (3, 270), (4, 80)];

/// Whether a limit is one for cars that the car is too large for. (Limits by the hour need a time of departure.)
pub fn too_large(x: &Limit) -> bool {
    u64::from(x.kind >> 6) & CAR != 0
        && SIZE.iter().any(|&(what, size)| x.kind & 63 == what && size > x.value)
}

>>>>>>> t3/search-small-tables
/// One direction of a road, as far as a car cares.
#[derive(Clone, Copy, Debug, Default)]
pub struct Lane {
    pub open: bool,
<<<<<<< HEAD
=======
    /// A road that is too narrow or low for the car may be the first and the last one of a route, as in Valhalla:
    /// whoever stands there got there. (But a route needs another one between two of them.)
    pub fits: bool,
>>>>>>> t3/search-small-tables
    pub destination_only: bool,
    pub internal: bool,
    pub toll: bool,
    pub link: bool,
    pub named: bool,
    pub roundabout: bool,
    pub kind: u32,
    /// km/h
    speed: u32,
    /// What a bad surface adds to the factor, in fortieths.
    surface: u32,
}

impl Lane {
<<<<<<< HEAD
    pub fn new(way: &Way, reversed: bool) -> Self {
        let s = side(way, reversed);
        let bits = |w: u64, at: u32, n: u32| (w >> at) as u32 & ((1 << n) - 1);
        let surface = bits(s[0], 57, 3);
        Lane {
            open: s[1] & 1 == 1 && surface != IMPASSABLE,
            destination_only: s[2] & 1 == 1,
=======
    /// Number `k` of the block's roads.
    pub fn new(d: &Dictionary, b: &Block, k: u32) -> Self {
        let e = &b.edges[k as usize];
        let s = side(d.way(b, e.way), e.reversed);
        let bits = |w: u64, at: u32, n: u32| (w >> at) as u32 & ((1 << n) - 1);
        let surface = bits(s[0], 57, 3);
        // (one bit per kind of vehicle says whether there are limits for it)
        let limits = if s[2] >> 25 & CAR != 0 { b.limits_of(k) } else { &[] };
        let for_all = |x: &Limit| x.kind >> 18 & 1 == 0;
        Lane {
            open: s[1] & 1 == 1 && surface != IMPASSABLE,
            fits: !limits.iter().any(|x| too_large(x) && for_all(x)),
            destination_only: s[2] & 1 == 1 || limits.iter().any(too_large),
>>>>>>> t3/search-small-tables
            internal: bits(s[1], 48, 1) == 1,
            toll: bits(s[0], 60, 1) == 1,
            link: bits(s[2], 63, 1) == 1,
            named: bits(s[2], 62, 1) == 1,
            roundabout: bits(s[0], 61, 1) == 1,
            kind: bits(s[0], 40, 6),
            speed: bits(s[0], 0, 8).clamp(1, TOP_SPEED),
            surface: [0, 0, 0, 2, 4, 10, 20, 20][surface as usize],
        }
    }

    /// What the length of a road costs.
    pub fn along(&self, e: &Edge) -> u32 {
        // in fortieths
        let mut factor = match self.kind {
            FERRY => 40,
            RAIL_FERRY => 112,
            _ => 34 + u32::from(e.density),
        } + self.surface;
        factor *= match self.kind {
            TRACK => 40,
            LIVING_STREET => 26,
            _ => 10,
        };
        // length / speed in ms is length * 3600 / speed
<<<<<<< HEAD
        (u64::from(e.length) * 9 * u64::from(factor) / u64::from(self.speed)) as u32
=======
        let ms = u64::from(e.length) * 9 * u64::from(factor) / u64::from(self.speed);
        ms.min(u32::MAX.into()) as u32
>>>>>>> t3/search-small-tables
    }
}

pub fn passable(n: &Node) -> bool {
    u64::from(n.access) & CAR != 0
}

<<<<<<< HEAD
/// A left turn onto a very short road inside a junction: another left turn after it is a U-turn.
pub fn begins_u_turn(n: &Node, onto: &Lane, e: &Edge, turn: Turn) -> bool {
    let across = if drives_right(n) { matches!(turn.kind, 5 | 6) } else { matches!(turn.kind, 2 | 3) };
    onto.internal && e.length <= 8 && across
=======
/// A very short road inside a junction: with a left turn onto it, another left turn after it is a U-turn. (Right turns
/// where one drives on the left.)
pub fn in_a_junction(lane: &Lane, e: &Edge) -> bool {
    lane.internal && e.length <= 8
}

pub fn begins_u_turn(n: &Node, onto: &Lane, e: &Edge, turn: Turn) -> bool {
    let across = if drives_right(n) { matches!(turn.kind, 5 | 6) } else { matches!(turn.kind, 2 | 3) };
    in_a_junction(onto, e) && across
>>>>>>> t3/search-small-tables
}

fn drives_right(n: &Node) -> bool {
    n.flags >> 3 & 1 == 1
}

/// From one road onto the next. `e`: the road it goes onto, `slot`: which of the junction's roads we come by.
#[allow(clippy::too_many_arguments)]
pub fn across(
    n: &Node,
    from: &Lane,
    onto: &Lane,
    e: &Edge,
    slot: usize,
    turn: Turn,
    u_turn_begun: bool,
) -> u32 {
    let mut ms = 0;
    let (gate, bollard, toll_booth, border) = (n.kind == 1, n.kind == 2, n.kind == 3, n.kind == 10);
    let same_name = slot < 8 && e.same_name >> slot & 1 == 1;
    let enters = |kind| onto.kind == kind && from.kind != kind;
    if border {
        ms += 600_000;
    }
    if gate && n.flags >> 4 & 1 == 0 {
        ms += 330_000;
    }
    if (gate || bollard) && n.flags >> 5 & 1 == 1 {
        ms += 480_000;
    }
    if toll_booth || (onto.toll && !from.toll) {
        ms += 15_000;
    }
    if enters(FERRY) {
        ms += 300_000;
    }
    if enters(RAIL_FERRY) {
        ms += 4_620_000;
    }
    if onto.destination_only && !from.destination_only {
        ms += 600_000;
    }
    if enters(ALLEY) || (!onto.link && !same_name) {
        ms += 5_000 * (u32::from(enters(ALLEY)) + u32::from(!onto.link && !same_name));
    }
    if enters(LIVING_STREET) {
        ms += 400_000;
    }
    if enters(TRACK) {
        ms += 300_000;
    }
    if enters(SERVICE) && !onto.internal {
        ms += 75_000;
    }
    if turn.stop_impact == 0 {
        return ms;
    }
    let right = drives_right(n);
    let mut t = if turn.left && turn.right {
        2000
    } else {
        TURN[if right { turn.kind } else { (8 - turn.kind) & 7 } as usize]
    };
    if (onto.kind == RAMP) != (from.kind == RAMP) {
        t += if onto.roundabout { 2000 } else { 1500 };
    }
    let stop = u32::from(turn.stop_impact);
    let is_turn = matches!(turn.kind, 2..=6);
    if is_turn {
        t *= stop;
    }
    let (sharp, outer, near, far) = if right {
        (5, matches!(turn.kind, 5 | 6), turn.right, turn.left)
    } else {
        (3, matches!(turn.kind, 2 | 3), !turn.right, !turn.left)
    };
    if turn.kind == 4 && !same_name {
        t += 10_000;
    } else if turn.kind == 4 || (u_turn_begun && outer) {
        t += 600_000;
    } else if turn.kind == sharp && near && !far && onto.named && same_name {
        t *= 15;
    }
    if !is_turn {
        t *= stop;
    }
    ms + t * DENSITY[usize::from(n.density & 15)] / 10
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_road_for_carpools_only_is_closed() {
<<<<<<< HEAD
        let open = |access: u64| Lane::new(&[90, access, 0, 0, 0, 0], false).open;
        assert!(open(1) && open(CAR));
        assert!(!open(1 << 7) && !open(0));
    }
=======
        let open = |access| lane(access, 0, &[]).open;
        assert!(open(1) && open(CAR));
        assert!(!open(1 << 7) && !open(0));
    }

    /// A road with limits, for `limited` kinds of vehicles.
    fn lane(access: u64, limited: u64, limits: &[(u32, u64)]) -> Lane {
        let d = Dictionary { ways: vec![[90, access, limited << 25, 0, 0, 0]], ..Dictionary::default() };
        let limits = limits.iter().map(|&(kind, value)| Limit { edge: 1, kind, value }).collect();
        // (the limits of the road before it aren't its own)
        let b = Block { edges: vec![Edge::default(); 2], limits, ..Block::default() };
        assert!(Lane::new(&d, &b, 0).fits);
        Lane::new(&d, &b, 1)
    }

    #[test]
    fn a_road_that_a_car_does_not_fit_on() {
        let cars = 1 << 6;
        let (height, width, length, weight, axle) = (cars | 1, cars | 2, cars | 3, cars | 4, cars | 5);
        // the lane in Luxembourg this was found on: 1.20 m wide
        let l = lane(1, 1, &[(width, 120)]);
        assert!(l.open && !l.fits);
        for (what, size) in [(height, 160), (width, 190), (length, 270), (weight, 80)] {
            assert!(lane(1, 1, &[(what, size)]).fits);
            assert!(!lane(1, 1, &[(axle, 1), (what, size - 1)]).fits);
        }
        // for lorries only, or by the hour
        assert!(lane(1, 1 << 3, &[(2 | 1 << 9, 120)]).fits);
        assert!(lane(1, 1, &[(cars | 7, 120)]).fits);
        // whoever has their destination there may
        let l = lane(1, 1, &[(width | 1 << 18, 120)]);
        assert!(l.fits && l.destination_only && !lane(1, 1, &[(width | 1 << 18, 200)]).destination_only);
    }
>>>>>>> t3/search-small-tables
}
