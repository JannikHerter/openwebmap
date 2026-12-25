//! What a cyclist pays, by the rules of Valhalla's `bicycle` costing (`sif/bicyclecost.cc`), for the kinds of bikes
//! the apps offer. In whole numbers, as in [`crate::cost`].

use crate::cost::{ALLEY, FERRY, LIVING_STREET, Lane, RAIL_FERRY, SERVICE, STEPS, TRACK};
use owm_graph::block::{Edge, Node};
use owm_graph::turns::Turn;

const CYCLE_STREET: u32 = 12;
const CYCLEWAY: u32 = 20;
const MOUNTAIN_BIKE: u32 = 21;
const FOOTWAY: u32 = 25;
const PATH: u32 = 27;

/// By [`Turn::kind`], for driving on the right: milliseconds per point of the turn's stop impact.
const TURN: [u32; 8] = [150, 200, 300, 500, 5000, 1500, 1000, 400];
const CROSSING: u32 = 750;
/// Hundredths of stress.
const STRESS: [u32; 8] = [0, 25, 75, 100, 400, 225, 175, 75];
/// By class of the road, in hundredths.
const CLASS: [u32; 8] = [100, 40, 20, 10, 5, 5, 0, 50];
/// By cycle lane, and 4 more with a shoulder: how much is left of the stress of turning into a larger road.
const LANE: [u32; 8] = [100, 50, 25, 10, 40, 50, 25, 10];
/// By weighted grade, from 10 % down to 15 % up: speed and what climbing costs, in hundredths.
const GRADE_SPEED: [u32; 16] = [220, 200, 190, 170, 140, 120, 100, 95, 85, 75, 65, 55, 50, 45, 40, 30];
const GRADE: [u32; 16] = [200, 100, 50, 20, 10, 0, 5, 10, 30, 80, 200, 300, 450, 650, 1000, 1200];
/// From the first surface on that a kind of bike minds, in hundredths.
const SURFACE: [u32; 4] = [100, 250, 450, 700];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    #[default]
    City,
    Road,
    Mountain,
    Electric,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct Bike {
    pub kind: Kind,
}

/// What a kind of bike is like.
struct Traits {
    /// km/h on a flat, smooth road
    speed: u32,
    /// In hundredths: how much its rider likes roads and hills, and minds bad surfaces.
    roads: u32,
    hills: u32,
    surfaces: u32,
    /// The first surface that it minds.
    from: u32,
    /// What is left of the speed, by surface, in hundredths.
    surface: [u32; 8],
}

impl Bike {
    fn traits(&self) -> Traits {
        let city = [100, 100, 100, 80, 60, 40, 25, 0];
        match self.kind {
            Kind::City => Traits { speed: 18, roads: 25, hills: 25, surfaces: 25, from: 4, surface: city },
            Kind::Road => Traits {
                speed: 25,
                roads: 60,
                hills: 25,
                surfaces: 25,
                from: 3,
                surface: [100, 100, 90, 60, 50, 30, 20, 0],
            },
            Kind::Mountain => Traits {
                speed: 16,
                roads: 25,
                hills: 25,
                surfaces: 0,
                from: 6,
                surface: [100, 100, 100, 100, 90, 75, 55, 0],
            },
            Kind::Electric => {
                Traits { speed: 22, roads: 25, hills: 80, surfaces: 25, from: 4, surface: city }
            }
        }
    }

    /// km/h.
    pub fn speed(&self, lane: &Lane, e: &Edge) -> u32 {
        match lane.kind {
            STEPS => 1,
            FERRY => lane.speed,
            _ if lane.dismount => 5,
            _ => {
                let t = self.traits();
                let grade = GRADE_SPEED[usize::from(e.grade & 15)];
                ((t.speed * t.surface[lane.surface as usize & 7] * grade + 5_000) / 10_000).max(1)
            }
        }
    }

    /// How much worse than its time a road is, in four hundredths.
    pub fn factor(&self, lane: &Lane, e: &Edge) -> u32 {
        let t = self.traits();
        // everything in ten thousandths
        let mut stress = 10_000;
        let mut room = 10_000;
        match lane.kind {
            STEPS => return 8 * 400,
            FERRY => return 400,
            CYCLEWAY | FOOTWAY | PATH => {
                room = [2_000 + 100 * t.roads, 2_000 + 100 * t.roads, 1_000 + 90 * t.roads, 80 * t.roads]
                    [lane.cycle_lane as usize & 3];
            }
            MOUNTAIN_BIKE if self.kind == Kind::Mountain => room = 3_000 + 100 * t.roads,
            LIVING_STREET => stress = 2_000 + 80 * t.roads,
            CYCLE_STREET => stress = 2_000 + 50 * t.roads,
            TRACK => stress = 5_000 + 100 * t.roads,
            _ => {
                room = match (lane.cycle_lane, lane.shoulder) {
                    (0, false) => 10_000,
                    (0, true) => 7_000 + 20 * t.roads,
                    (1, _) => 9_000 + 5 * t.roads,
                    (2, _) => 4_000 + 45 * t.roads,
                    _ => 1_500 + 60 * t.roads,
                };
                let road = if t.roads >= 50 { 150 - t.roads } else { 200 - 2 * t.roads };
                stress += lane.lanes.saturating_sub(1) * 5 * road;
                stress += if lane.truck_route { 5_000 } else { 0 };
                stress += road * CLASS[lane.class as usize & 7];
                // fast traffic, in two hundredths
                let fast = match lane.speed {
                    s @ 0..=40 => 5 * s,
                    s @ 41..=65 => 8 * s - 120,
                    s => 4 * s + 140,
                };
                let avoid = 75 * (100 - t.roads) + 2_500;
                stress = stress * ((2_000_000 + fast * avoid - 200 * avoid) / 200) / 10_000;
            }
        }
        if lane.sidepath {
            room += 300 * (100 - t.roads);
        }
        if lane.cycle_route {
            room = room * 95 / 100;
        }
        let mut factor = 10_000 + (100 - t.hills) * GRADE[usize::from(e.grade & 15)];
        factor += (u64::from(room) * u64::from(stress) / 10_000) as u32;
        if let Some(bad) = lane.surface.checked_sub(t.from) {
            factor += t.surfaces * SURFACE[bad as usize & 3];
        }
        (factor + 12) / 25
    }

    /// From one road onto the next, in milliseconds: see [`crate::cost::Car::across`].
    pub fn across(&self, n: &Node, from: &Lane, onto: &Lane, e: &Edge, slot: usize, turn: Turn) -> u32 {
        let t = self.traits();
        let same_name = slot < 8 && e.same_name >> slot & 1 == 1;
        let enters = |kind| onto.kind == kind && from.kind != kind;
        let (gate, bollard) = (n.kind == 1, n.kind == 2);
        let mut ms = 0;
        let mut add = |when: bool, much: u32| ms += if when { much } else { 0 };
        add(n.kind == 10, 600_000);
        add(gate && n.flags >> 4 & 1 == 0, 330_000);
        add((gate || bollard) && n.flags >> 5 & 1 == 1, 480_000);
        add(enters(FERRY), 300_000);
        add(enters(RAIL_FERRY), 21_600_000);
        add(onto.destination_only && !from.destination_only, 600_000);
        add(enters(ALLEY), 60_000);
        add(!onto.link && !same_name, 5_000);
        add(enters(SERVICE) && !onto.internal, 15_000);

        let path = matches!(onto.kind, CYCLEWAY | FOOTWAY | PATH);
        let class = if path { 10 } else { CLASS[onto.class as usize & 7] };
        // in ten thousandths, as the roads' stress
        let usual = class * (100 - t.roads) + 100 * t.roads + 10_000;
        let (wait, stress) = wait(n, turn);
        let mut stress = stress * usual / 100;
        if onto.class < from.class && onto.kind != LIVING_STREET {
            let lane = onto.cycle_lane as usize & 3 | usize::from(onto.shoulder) << 2;
            let room = if path { 5 } else { LANE[lane] };
            ms += (from.class - onto.class) * (room * (100 - t.roads) + 100 * t.roads);
            stress += if n.flags & 1 == 1 { 4_000 } else { 10_000 };
        }
        ms + (u64::from(wait) * u64::from(stress + 10_000) / 10_000) as u32
    }

    /// How long the junction between two roads takes.
    pub fn junction_time(&self, n: &Node, from: &Lane, onto: &Lane, turn: Turn) -> u32 {
        let enters = |kind| onto.kind == kind && from.kind != kind;
        let (gate, bollard) = (n.kind == 1, n.kind == 2);
        let mut ms = wait(n, turn).0;
        let mut add = |when: bool, much: u32| ms += if when { much } else { 0 };
        add(n.kind == 10, 600_000);
        add(gate && n.flags >> 4 & 1 == 0, 30_000);
        add((gate || bollard) && n.flags >> 5 & 1 == 1, 30_000);
        add(enters(FERRY), 300_000);
        ms
    }
}

/// How long a turn takes in milliseconds, and how stressful it is in hundredths.
fn wait(n: &Node, turn: Turn) -> (u32, u32) {
    if turn.stop_impact == 0 {
        return (0, 100);
    }
    let right = n.flags >> 3 & 1 == 1;
    let kind = if right { turn.kind } else { (8 - turn.kind) & 7 } as usize & 7;
    let time = if turn.left && turn.right { TURN[kind].max(CROSSING) } else { TURN[kind] };
    (time * u32::from(turn.stop_impact), 100 + STRESS[kind])
}
