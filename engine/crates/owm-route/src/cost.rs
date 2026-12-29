//! What a car pays, by the rules of Valhalla's `auto` costing (`sif/autocost.cc`, `sif/dynamiccost.h`), with the
//! options the apps offer and live speeds. In whole milliseconds, so that every processor gets the same sum.
//! Taken over from `owm_graph::car`, which knows the defaults only.

use owm_graph::block::{Edge, Node, Way, side};
use owm_graph::turns::{Arm, Turn};

const RAMP: u32 = 1;
const TURN_CHANNEL: u32 = 2;
pub const TRACK: u32 = 3;
pub const ALLEY: u32 = 5;
pub const LIVING_STREET: u32 = 10;
pub const SERVICE: u32 = 11;
pub const STEPS: u32 = 26;
pub const ESCALATOR: u32 = 34;
pub const LADDER: u32 = 36;
pub const FERRY: u32 = 41;
pub const RAIL_FERRY: u32 = 42;
const IMPASSABLE: u32 = 7;
/// Never passable.
pub const CLOSED: u32 = u32::MAX / 4;

/// By [`Turn::kind`], for driving on the right.
const TURN: [u32; 8] = [500, 750, 1000, 1500, 9500, 3500, 2500, 750];
/// Tenths, by how dense the roads are around a junction.
const DENSITY: [u32; 16] = [10, 10, 10, 10, 10, 11, 12, 13, 14, 16, 19, 22, 25, 28, 31, 35];

/// What a bad surface adds to the factor, in fortieths.
const SURFACE: [u32; 8] = [0, 0, 0, 2, 4, 10, 20, 20];

/// What the driver chose.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Car {
    pub avoid_motorways: bool,
    pub avoid_tolls: bool,
    pub avoid_ferries: bool,
    /// km/h
    pub top_speed: u32,
}

/// The top speed of a car that has none.
const FASTEST: u32 = 140;

impl Default for Car {
    fn default() -> Self {
        Car { avoid_motorways: false, avoid_tolls: false, avoid_ferries: false, top_speed: FASTEST }
    }
}

/// What is known about a road right now.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Live {
    #[default]
    Unknown,
    /// In [`PARTS`] of a km/h.
    Speed(u32),
    Closed,
}

/// A jam that fades gets faster bit by bit. In whole km/h, as Valhalla counts, who comes a second later to a long road
/// at 6 km/h could be there three minutes earlier.
pub const PARTS: u32 = 64;

impl Live {
    pub fn kmh(speed: u32) -> Self {
        Live::Speed(speed.saturating_mul(PARTS))
    }
}

/// One direction of a road, as far as anyone here cares.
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
    /// 0 = smooth asphalt … 6 = a path
    pub surface: u32,
    pub lanes: u32,
    /// 0 = none, 1 = shared, 2 = its own, 3 = apart from the road
    pub cycle_lane: u32,
    pub shoulder: bool,
    pub truck_route: bool,
    /// Part of a signed route for bikes.
    pub cycle_route: bool,
    /// Cyclists should use the path next to it.
    pub sidepath: bool,
    pub dismount: bool,
    /// On at least one side.
    pub sidewalk: bool,
    /// Of a hiking path, by its SAC scale: 0 = none, 1 = T1 … 6 = T6
    pub difficulty: u32,
}

impl Lane {
    /// `access`: the bit of who wants to know whether it is open.
    pub fn new(way: &Way, reversed: bool, access: u64) -> Self {
        let s = side(way, reversed);
        let bits = |w: u64, at: u32, n: u32| (w >> at) as u32 & ((1 << n) - 1);
        let surface = bits(s[0], 57, 3);
        Lane {
            open: s[1] & access != 0 && surface != IMPASSABLE,
            destination_only: s[2] & 1 == 1,
            internal: bits(s[1], 48, 1) == 1,
            toll: bits(s[0], 60, 1) == 1,
            link: bits(s[2], 63, 1) == 1,
            named: bits(s[2], 62, 1) == 1,
            roundabout: bits(s[0], 61, 1) == 1,
            kind: bits(s[0], 40, 6),
            class: bits(s[0], 54, 3),
            speed: bits(s[0], 0, 8).max(1),
            surface,
            lanes: bits(s[0], 46, 4),
            cycle_lane: bits(s[1], 37, 2),
            shoulder: bits(s[1], 44, 1) == 1,
            truck_route: bits(s[0], 62, 1) == 1,
            cycle_route: bits(s[1], 39, 1) == 1,
            sidepath: bits(s[1], 40, 1) == 1,
            dismount: bits(s[1], 41, 1) == 1,
            sidewalk: bits(s[1], 42, 2) != 0,
            difficulty: bits(s[1], 34, 3),
        }
    }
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
    /// Whether the weights that a hierarchy is made with are this car's.
    pub fn usual(&self) -> bool {
        !(self.avoid_ferries || self.avoid_motorways || self.avoid_tolls)
    }

    /// Slower to use less, as the apps offer it. (Valhalla can also make roads for more than the top speed cost more,
    /// but only if a question names `speed_penalty_factor`, and the apps' don't.)
    pub fn eco(&self) -> bool {
        self.top_speed < FASTEST
    }

    /// What the length of a road costs.
    pub fn along(&self, lane: &Lane, e: &Edge, live: Live) -> u32 {
        match live {
            Live::Closed => CLOSED,
            Live::Speed(s) => measured_ms(e.length, self.factor(lane, e, live), s, self.top_speed),
            Live::Unknown => ms(e.length, self.factor(lane, e, live), lane.speed.min(self.top_speed)),
        }
    }

    /// How much worse than its time a road is, in four hundredths.
    pub fn factor(&self, lane: &Lane, e: &Edge, live: Live) -> u32 {
        // in fortieths
        let mut factor = match lane.kind {
            FERRY if self.avoid_ferries => 400,
            FERRY => 40,
            RAIL_FERRY => 112,
            _ => 34 + u32::from(e.density),
        } + SURFACE[lane.surface as usize & 7];
        if self.avoid_motorways {
            factor += [320, 160, 0, 0, 0, 0, 0, 0][lane.class as usize];
        }
        if self.avoid_tolls && lane.toll {
            factor += 160;
        }
        factor
            * match lane.kind {
                TRACK => 40,
                LIVING_STREET => 26,
                TURN_CHANNEL if live != Live::Unknown => 6,
                _ => 10,
            }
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

/// Milliseconds a turn takes by its degrees (OSRM's curve, which Valhalla uses): towards the side one drives on,
/// and across the other lane.
const NEAR: [u16; 181] = [
    7, 7, 8, 8, 9, 10, 10, 11, 12, 13, 14, 14, 15, 17, 18, 19, 20, 22, 23, 25, 26, 28, 30, 32, 35, 37, 40,
    42, 45, 48, 52, 55, 59, 63, 67, 72, 77, 82, 88, 94, 100, 107, 115, 122, 131, 140, 149, 159, 170, 182,
    194, 207, 221, 236, 252, 269, 287, 306, 326, 348, 371, 395, 421, 449, 478, 509, 541, 576, 613, 652, 693,
    736, 782, 831, 882, 935, 992, 1051, 1113, 1178, 1246, 1318, 1392, 1470, 1551, 1636, 1723, 1814, 1908,
    2005, 2105, 2208, 2315, 2423, 2535, 2649, 2765, 2883, 3004, 3125, 3248, 3373, 3498, 3623, 3749, 3875,
    4001, 4126, 4250, 4373, 4495, 4615, 4733, 4850, 4964, 5075, 5184, 5290, 5393, 5494, 5591, 5685, 5776,
    5863, 5948, 6029, 6107, 6181, 6253, 6321, 6386, 6448, 6508, 6564, 6618, 6669, 6717, 6763, 6806, 6848,
    6887, 6923, 6958, 6991, 7022, 7051, 7079, 7105, 7129, 7152, 7174, 7194, 7213, 7231, 7248, 7264, 7279,
    7293, 7306, 7318, 7330, 7340, 7351, 7360, 7369, 7377, 7385, 7393, 7400, 7406, 7412, 7418, 7423, 7428,
    7433, 7437, 7441, 7445, 7448, 7452, 7455,
];
const ACROSS: [u16; 181] = [
    18, 19, 21, 22, 24, 26, 28, 30, 33, 36, 38, 41, 45, 48, 52, 56, 61, 66, 71, 77, 83, 90, 97, 104, 113,
    122, 131, 142, 153, 165, 178, 192, 207, 223, 241, 259, 280, 301, 324, 349, 376, 405, 436, 469, 504, 542,
    582, 625, 671, 720, 772, 828, 887, 949, 1016, 1086, 1160, 1238, 1320, 1407, 1498, 1593, 1693, 1796, 1905,
    2017, 2134, 2254, 2378, 2506, 2637, 2772, 2909, 3048, 3189, 3332, 3477, 3622, 3767, 3913, 4058, 4202,
    4345, 4486, 4625, 4761, 4894, 5025, 5152, 5275, 5395, 5510, 5622, 5729, 5832, 5930, 6024, 6114, 6200,
    6281, 6358, 6432, 6501, 6566, 6628, 6686, 6740, 6792, 6840, 6885, 6928, 6967, 7005, 7039, 7072, 7102,
    7130, 7157, 7181, 7204, 7225, 7245, 7264, 7281, 7297, 7312, 7325, 7338, 7350, 7361, 7371, 7381, 7389,
    7398, 7405, 7412, 7419, 7425, 7430, 7435, 7440, 7445, 7449, 7453, 7456, 7459, 7462, 7465, 7468, 7470,
    7472, 7474, 7476, 7478, 7480, 7481, 7483, 7484, 7485, 7486, 7487, 7488, 7489, 7490, 7491, 7491, 7492,
    7493, 7493, 7494, 7494, 7495, 7495, 7495, 7496, 7496, 7496, 7497, 7497, 7497, 7497,
];

/// Metres at a speed, times a factor in four hundredths, in milliseconds.
pub fn ms(length: u32, factor: u32, speed: u32) -> u32 {
    // length / speed in ms is length * 3600 / speed
    let ms = (u64::from(length) * 9).saturating_mul(factor.into()) / u64::from(speed.max(1));
    ms.min(u64::from(CLOSED)) as u32
}

/// [`ms`] at a measured speed, in [`PARTS`] of a km/h, but at most `top` km/h.
pub fn measured_ms(length: u32, factor: u32, speed: u32, top: u32) -> u32 {
    let speed = speed.clamp(PARTS, top.max(1).saturating_mul(PARTS));
    let ms = (u64::from(length) * 9 * u64::from(PARTS)).saturating_mul(factor.into()) / u64::from(speed);
    ms.min(u64::from(CLOSED)) as u32
}

/// How long a road takes, without anything that only makes it less wanted. In milliseconds.
pub fn drive_time(car: &Car, lane: &Lane, length: u32, live: Live) -> u32 {
    match live {
        Live::Speed(s) => measured_ms(length, 400, s, car.top_speed),
        _ => ms(length, 400, lane.speed.min(car.top_speed)),
    }
}

/// How long the junction between two roads takes: the turn, lights, gates, borders, boarding a ferry.
pub fn junction_time(n: &Node, from: &Lane, onto: &Lane, came: &Arm, leaves: &Arm) -> u32 {
    let mut ms = 0;
    if n.kind == 10 {
        ms += 600_000;
    }
    if n.kind == 1 && n.flags >> 4 & 1 == 0 {
        ms += 30_000;
    }
    // a private gate or bollard
    if [1, 2].contains(&n.kind) && n.flags >> 5 & 1 == 1 {
        ms += 30_000;
    }
    if n.kind == 3 || (onto.toll && !from.toll) {
        ms += 15_000;
    }
    if [FERRY, RAIL_FERRY].iter().any(|&k| onto.kind == k && from.kind != k) {
        ms += 300_000;
    }
    if n.flags & 1 == 1 {
        ms += 2_000;
    }
    let degree = (leaves.heading + 360 - (came.heading + 180) % 360) % 360;
    let back = (160..=200).contains(&degree);
    if n.count > 2 || back {
        let clockwise = degree <= 180;
        let table = if clockwise == drives_right(n) { &NEAR } else { &ACROSS };
        ms += u32::from(table[if clockwise { degree } else { 360 - degree } as usize]);
        ms += if back { 20_000 } else { 0 };
    }
    ms
}
