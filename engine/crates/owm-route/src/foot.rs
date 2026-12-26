//! What a walker pays, by the rules of Valhalla's `pedestrian` costing (`sif/pedestriancost.cc`) with the options the
//! apps use, on foot and in a wheelchair. In whole numbers, as in [`crate::cost`].

use crate::cost::{ALLEY, FERRY, LIVING_STREET, Lane, RAIL_FERRY, SERVICE, STEPS, TRACK};
use owm_graph::block::{Edge, Node};
use owm_graph::turns::Turn;

const DRIVEWAY: u32 = 4;
const SIDEWALK: u32 = 24;
const FOOTWAY: u32 = 25;
const ELEVATOR: u32 = 33;
const LADDER: u32 = 36;

/// By weighted grade, from 10 % down to 15 % up, in hundredths: how much longer it takes …
const GRADE_TIME: [u32; 16] = [133, 122, 108, 97, 88, 92, 100, 110, 120, 133, 143, 157, 183, 203, 223, 250];
/// … and what climbing costs on top.
const GRADE: [u32; 16] = [100, 50, 25, 10, 5, 0, 0, 0, 5, 15, 20, 25, 35, 50, 150, 250];
/// The same two by the difficulty of a hiking path.
const HIKE_TIME: [u32; 8] = [100, 111, 125, 154, 250, 400, 667, 667];
const HIKE: [u32; 8] = [0, 25, 75, 125, 200, 250, 300, 300];
/// Seconds for crossing a road, by the turn's stop impact.
const CROSSING: [u32; 8] = [0, 0, 1, 1, 2, 3, 5, 15];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct Foot {
    pub wheelchair: bool,
}

impl Foot {
    /// Thousandths of km/h: a walker's differences are too small for whole ones.
    pub fn speed(&self, lane: &Lane, e: &Edge) -> u32 {
        if lane.kind == FERRY {
            return 1000 * lane.speed;
        }
        let flat = if self.wheelchair { 4_000 } else { 5_100 };
        flat * 10_000 / (GRADE_TIME[usize::from(e.grade & 15)] * HIKE_TIME[lane.difficulty as usize & 7])
    }

    /// How much worse than its time a road is, in four hundredths.
    pub fn factor(&self, lane: &Lane, e: &Edge) -> u32 {
        if lane.kind == FERRY {
            return 400;
        }
        // in hundredths
        let [footway, sidewalk, track] = if self.wheelchair { [100; 3] } else { [75, 85, 88] };
        let kind = match lane.kind {
            FOOTWAY => footway,
            SIDEWALK => sidewalk,
            TRACK => track,
            ALLEY => 200,
            DRIVEWAY => 500,
            LIVING_STREET => 96,
            SERVICE => 100,
            _ if lane.sidewalk => sidewalk,
            _ if lane.roundabout => 200,
            _ => 100,
        };
        (100 + HIKE[lane.difficulty as usize & 7] + GRADE[usize::from(e.grade & 15)]) * kind / 25
    }

    /// From one road onto the next, in milliseconds: see [`crate::cost::Car::across`].
    pub fn across(&self, n: &Node, from: &Lane, onto: &Lane, e: &Edge, slot: usize, turn: Turn) -> u32 {
        match onto.kind {
            STEPS | LADDER => return if self.wheelchair { 600_000 } else { 30_000 },
            // (Valhalla counts an elevator's floors where it is a junction, which the graph doesn't have)
            ELEVATOR => return 5_000,
            _ if n.kind == 14 => return 5_000,
            _ => {}
        }
        let same_name = slot < 8 && e.same_name >> slot & 1 == 1;
        let enters = |kind| onto.kind == kind && from.kind != kind;
        let mut ms = self.junction_time(n, from, onto, turn);
        let mut add = |when: bool, much: u32| ms += if when { much } else { 0 };
        add(n.kind == 1 && n.flags >> 4 & 1 == 0, 10_000);
        add(n.kind == 1 && n.flags >> 5 & 1 == 1, 600_000);
        add(enters(RAIL_FERRY), 21_600_000);
        add(onto.destination_only && !from.destination_only, 600_000);
        add(enters(ALLEY), 5_000);
        add(!onto.link && !same_name, 5_000);
        ms
    }

    /// How long the junction between two roads takes.
    pub fn junction_time(&self, n: &Node, from: &Lane, onto: &Lane, turn: Turn) -> u32 {
        if matches!(onto.kind, STEPS | LADDER | ELEVATOR) || n.kind == 14 {
            return 0;
        }
        let mut s = if turn.left && turn.right { CROSSING[turn.stop_impact as usize & 7] } else { 0 };
        let mut add = |when: bool, much: u32| s += if when { much } else { 0 };
        add(n.kind == 10, 600);
        add(n.kind == 1 && n.flags >> 4 & 1 == 0, 30);
        add(n.kind == 1 && n.flags >> 5 & 1 == 1, 30);
        add(onto.kind == FERRY && from.kind != FERRY, 300);
        1000 * s
    }
}
