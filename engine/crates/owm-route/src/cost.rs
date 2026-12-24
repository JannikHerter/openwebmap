//! What a car pays, by the rules of Valhalla's `auto` costing (`sif/autocost.cc`, `sif/dynamiccost.h`), with the
//! options the apps offer and live speeds. In whole milliseconds, so that every processor gets the same sum.
//! Taken over from `owm_graph::car`, which knows the defaults only.

use owm_graph::block::{Edge, Node, Way, side};
use owm_graph::turns::Turn;

/// Cars, and cars with several people in them.
const CAR: u64 = 1 | 1 << 7;
const RAMP: u32 = 1;
const TURN_CHANNEL: u32 = 2;
const TRACK: u32 = 3;
const ALLEY: u32 = 5;
const LIVING_STREET: u32 = 10;
const SERVICE: u32 = 11;
const FERRY: u32 = 41;
const RAIL_FERRY: u32 = 42;
const IMPASSABLE: u32 = 7;
/// Never passable.
pub const CLOSED: u32 = u32::MAX / 4;

/// By [`Turn::kind`], for driving on the right.
const TURN: [u32; 8] = [500, 750, 1000, 1500, 9500, 3500, 2500, 750];
/// Tenths, by how dense the roads are around a junction.
const DENSITY: [u32; 16] = [10, 10, 10, 10, 10, 11, 12, 13, 14, 16, 19, 22, 25, 28, 31, 35];

/// What the driver chose.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Car {
    pub avoid_motorways: bool,
    pub avoid_tolls: bool,
    pub avoid_ferries: bool,
    /// km/h
    pub top_speed: u32,
}

impl Default for Car {
    fn default() -> Self {
        Car { avoid_motorways: false, avoid_tolls: false, avoid_ferries: false, top_speed: 140 }
    }
}

/// What is known about a road right now.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Live {
    #[default]
    Unknown,
    /// km/h
    Speed(u32),
    Closed,
}

/// One direction of a road, as far as a car cares.
#[derive(Clone, Copy, Debug, Default)]
pub struct Lane {
    pub open: bool,
    pub destination_only: bool,
    pub internal: bool,
    pub toll: bool,
    pub link: bool,
    pub named: bool,
    pub roundabout: bool,
    pub kind: u32,
    /// 0 = motorway … 7 = service road
    pub class: u32,
    /// km/h
    pub speed: u32,
    /// What a bad surface adds to the factor, in fortieths.
    surface: u32,
}

impl Lane {
    pub fn new(way: &Way, reversed: bool) -> Self {
        let s = side(way, reversed);
        let bits = |w: u64, at: u32, n: u32| (w >> at) as u32 & ((1 << n) - 1);
        let surface = bits(s[0], 57, 3);
        Lane {
            open: s[1] & CAR != 0 && surface != IMPASSABLE,
            destination_only: s[2] & 1 == 1,
            internal: bits(s[1], 48, 1) == 1,
            toll: bits(s[0], 60, 1) == 1,
            link: bits(s[2], 63, 1) == 1,
            named: bits(s[2], 62, 1) == 1,
            roundabout: bits(s[0], 61, 1) == 1,
            kind: bits(s[0], 40, 6),
            class: bits(s[0], 54, 3),
            speed: bits(s[0], 0, 8).max(1),
            surface: [0, 0, 0, 2, 4, 10, 20, 20][surface as usize],
        }
    }
}

pub fn passable(n: &Node) -> bool {
    u64::from(n.access) & CAR != 0
}

/// A left turn onto a very short road inside a junction: another left turn after it is a U-turn.
pub fn begins_u_turn(n: &Node, onto: &Lane, e: &Edge, turn: Turn) -> bool {
    let across = if drives_right(n) { matches!(turn.kind, 5 | 6) } else { matches!(turn.kind, 2 | 3) };
    onto.internal && e.length <= 8 && across
}

fn drives_right(n: &Node) -> bool {
    n.flags >> 3 & 1 == 1
}

impl Car {
    /// What the length of a road costs.
    pub fn along(&self, lane: &Lane, e: &Edge, live: Live) -> u32 {
        let speed = match live {
            Live::Closed => return CLOSED,
            Live::Speed(s) => s.max(1),
            Live::Unknown => lane.speed,
        };
        // in fortieths
        let mut factor = match lane.kind {
            FERRY if self.avoid_ferries => 400,
            FERRY => 40,
            RAIL_FERRY => 112,
            _ => 34 + u32::from(e.density),
        } + lane.surface;
        if self.avoid_motorways {
            factor += [320, 160, 0, 0, 0, 0, 0, 0][lane.class as usize];
        }
        if self.avoid_tolls && lane.toll {
            factor += 160;
        }
        factor *= match lane.kind {
            TRACK => 40,
            LIVING_STREET => 26,
            TURN_CHANNEL if live != Live::Unknown => 6,
            _ => 10,
        };
        // length / speed in ms is length * 3600 / speed
        let ms = u64::from(e.length) * 9 * u64::from(factor) / u64::from(speed.min(self.top_speed));
        ms.min(u64::from(CLOSED)) as u32
    }

    /// From one road onto the next. `e`: the road it goes onto, `slot`: which of the junction's roads we come by,
    /// `before`: what is known live about that one.
    #[allow(clippy::too_many_arguments)]
    pub fn across(
        &self,
        n: &Node,
        from: &Lane,
        before: Live,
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
            ms += if self.avoid_ferries { 300_000 + 21_600_000 } else { 300_000 };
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
        // a measured speed has most of the waiting at the junction in it
        if before == Live::Unknown {
            if !is_turn {
                t *= stop;
            }
            t = t * DENSITY[usize::from(n.density & 15)] / 10;
        }
        ms + t
    }
}
