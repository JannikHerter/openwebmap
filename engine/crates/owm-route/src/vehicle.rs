//! Who travels. A hierarchy is made for one of them with its usual wishes, and all states of a graph too: what is open
//! depends on the [`Mode`].

use crate::bike::{Bike, Kind};
use crate::cost::{self, Car, ESCALATOR, LADDER, Lane, Live, RAIL_FERRY, STEPS, ms};
use crate::foot::Foot;
use owm_graph::block::{Block, Dictionary, Edge, Node, Rule, Way, side};
use owm_graph::car;
use owm_graph::turns::{Arm, Turn};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Mode {
    #[default]
    Car,
    Bike,
    Foot,
    Wheelchair,
}

impl Mode {
    /// Valhalla's bits for who may use something. Cars, and cars with several people in them: a road only for the
    /// second kind isn't one for us (`is_hov_only`), but many farm tracks have just that bit.
    fn access(self) -> u64 {
        match self {
            Mode::Car => 1 | 1 << 7,
            Mode::Bike => 1 << 2,
            Mode::Foot => 1 << 1,
            Mode::Wheelchair => 1 << 8,
        }
    }

    /// Number `k` of a block's roads.
    pub fn lane(self, d: &Dictionary, b: &Block, k: u32) -> Lane {
        let e = &b.edges[k as usize];
        let way = d.way(b, e.way);
        let mut lane = self.usual(way, e.reversed);
        // (one bit per kind of vehicle says whether there are limits for it)
        if self == Mode::Car && side(way, e.reversed)[2] >> 25 & self.access() != 0 {
            // Not at the ends of a route either, where Valhalla would take such a road: it begins on the next one
            let limited = car::Lane::new(d, b, k);
            lane.open &= limited.fits;
            lane.destination_only = limited.destination_only;
        }
        lane
    }

    /// Whether it depends on the hour if a car may use a road, or which way it may go on from it. It counts as
    /// open and allowed.
    pub fn hours(self, d: &Dictionary, b: &Block, k: u32) -> bool {
        let limited = |kind: u32| matches!(kind & 63, 6..=8) && u64::from(kind >> 6) & self.access() != 0;
        let timed = |r: &Rule| r[0] >> 46 & 1 == 1 && self.restricted(r[2] >> 4 & 0xfff);
        self == Mode::Car
            && (b.limits_of(k).iter().any(|x| limited(x.kind))
                || b.longer
                    .iter()
                    .any(|x| x.edge == k && !x.backwards && d.rules.get(x.rule as usize).is_some_and(timed)))
    }

    /// A way without the limits that single roads have.
    pub fn usual(self, way: &Way, reversed: bool) -> Lane {
        let own = if self == Mode::Car { 1 } else { self.access() };
        let mut lane = Lane::new(way, reversed, own);
        lane.open &= match self {
            Mode::Car | Mode::Bike => true,
            Mode::Foot => lane.difficulty <= 1,
            // no worse than fine gravel. Valhalla takes stairs and escalators too if the way round is long: then the
            // app asks again without them
            Mode::Wheelchair => {
                lane.difficulty == 0 && lane.surface <= 3 && !matches!(lane.kind, STEPS | ESCALATOR | LADDER)
            }
        };
        lane
    }

    /// Whether a way can begin or end on a road. Cyclists carry their bike over stairs, but don't start there, and
    /// walkers board a car train, but don't start on its rails.
    pub fn begins_on(self, lane: &Lane) -> bool {
        lane.open
            && match self {
                Mode::Car => true,
                Mode::Bike => lane.kind != STEPS,
                Mode::Foot | Mode::Wheelchair => lane.kind < RAIL_FERRY,
            }
    }

    /// The parts that [`crate::files::time`] counts a shortcut's time in, of its cost. On a footway the time is up
    /// to 4/3 of the cost, and a byte has to hold that.
    pub fn shares(self) -> u32 {
        match self {
            Mode::Car | Mode::Bike => 200,
            Mode::Foot | Mode::Wheelchair => 150,
        }
    }

    pub fn passable(self, n: &Node) -> bool {
        u64::from(n.access) & self.access() != 0
    }

    /// Whether a turn restriction for some kinds of vehicles is one for this.
    pub fn restricted(self, kinds: u64) -> bool {
        kinds & self.access() != 0
    }

    /// Whether no-turn signs are for this one too.
    pub fn heeds_signs(self) -> bool {
        matches!(self, Mode::Car | Mode::Bike)
    }

    /// Whether streets that lead nowhere are only for the start and the end of a way. The server has that rule in its
    /// search from both ends. For cars the apps ask with a time of departure: that search begins at the start only,
    /// and there these streets are like any other. Neither closes roads for residents: they cost more.
    pub fn keeps_out(self) -> bool {
        self != Mode::Car
    }

    /// See [`cost::begins_u_turn`]: the others may.
    pub fn begins_u_turn(self, n: &Node, onto: &Lane, e: &Edge, turn: Turn) -> bool {
        self == Mode::Car && cost::begins_u_turn(n, onto, e, turn)
    }
}

/// With its wishes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Vehicle {
    Car(Car),
    Bike(Bike),
    Foot(Foot),
}

impl Default for Vehicle {
    fn default() -> Self {
        Vehicle::Car(Car::default())
    }
}

impl Vehicle {
    pub const NAMES: [&str; 8] = [
        "car",
        "car-eco",
        "bike-city",
        "bike-road",
        "bike-mountain",
        "bike-electric",
        "foot",
        "foot-wheelchair",
    ];

    /// Its name: also that of its files, `hierarchy.<name>`.
    pub fn name(&self) -> &'static str {
        match self {
            Vehicle::Car(c) => Self::NAMES[usize::from(c.eco())],
            Vehicle::Bike(b) => Self::NAMES[2 + b.kind as usize],
            Vehicle::Foot(f) => Self::NAMES[6 + usize::from(f.wheelchair)],
        }
    }

    /// With the usual wishes.
    pub fn named(name: &str) -> Option<Self> {
        let bike = |kind| Vehicle::Bike(Bike { kind });
        let foot = |wheelchair| Vehicle::Foot(Foot { wheelchair });
        let bikes = [Kind::City, Kind::Road, Kind::Mountain, Kind::Electric].map(bike);
        // (the apps' "eco" is a top speed of 100)
        let eco = Vehicle::Car(Car { top_speed: 100, ..Car::default() });
        let all = [Vehicle::default(), eco, foot(false), foot(true)].into_iter().chain(bikes);
        all.into_iter().find(|v| v.name() == name)
    }

    pub fn mode(&self) -> Mode {
        match self {
            Vehicle::Car(_) => Mode::Car,
            Vehicle::Bike(_) => Mode::Bike,
            Vehicle::Foot(f) if f.wheelchair => Mode::Wheelchair,
            Vehicle::Foot(_) => Mode::Foot,
        }
    }

    /// Whether the weights that a hierarchy is made with are this one's.
    pub fn usual(&self) -> bool {
        match self {
            Vehicle::Car(c) => c.usual(),
            Vehicle::Bike(_) | Vehicle::Foot(_) => true,
        }
    }

    /// km/h. What a road's speed says is less for bikes already.
    pub fn top_speed(&self) -> u32 {
        match self {
            Vehicle::Car(c) => c.top_speed,
            Vehicle::Bike(_) | Vehicle::Foot(_) => u32::MAX,
        }
    }

    /// How long a road takes at a [`Self::speed`], times a factor in four hundredths. In milliseconds.
    pub fn takes(&self, length: u32, factor: u32, speed: u32) -> u32 {
        ms(if let Vehicle::Foot(_) = self { length.saturating_mul(1000) } else { length }, factor, speed)
    }

    /// km/h, without the top speed. For walkers thousandths of it.
    pub fn speed(&self, lane: &Lane, e: &Edge) -> u32 {
        match self {
            Vehicle::Car(_) => lane.speed,
            Vehicle::Bike(b) => b.speed(lane, e),
            Vehicle::Foot(f) => f.speed(lane, e),
        }
    }

    /// How much worse than its time a road is, in four hundredths.
    pub fn factor(&self, lane: &Lane, e: &Edge, live: Live) -> u32 {
        match self {
            Vehicle::Car(c) => c.factor(lane, e, live),
            Vehicle::Bike(b) => b.factor(lane, e),
            Vehicle::Foot(f) => f.factor(lane, e),
        }
    }

    /// What the length of a road costs, in milliseconds. Jams and closures are the cars'.
    pub fn along(&self, lane: &Lane, e: &Edge, live: Live) -> u32 {
        match self {
            Vehicle::Car(c) => c.along(lane, e, live),
            _ => self.takes(e.length, self.factor(lane, e, live), self.speed(lane, e)),
        }
    }

    /// What a junction costs, from one road onto the next: see [`Car::across`].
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
        match self {
            Vehicle::Car(c) => c.across(n, from, before, onto, e, slot, turn, u_turn_begun),
            Vehicle::Bike(b) => b.across(n, from, onto, e, slot, turn),
            Vehicle::Foot(f) => f.across(n, from, onto, e, slot, turn),
        }
    }

    /// How long a road takes, without anything that only makes it less wanted. In milliseconds.
    pub fn drive_time(&self, lane: &Lane, e: &Edge, live: Live) -> u32 {
        match self {
            Vehicle::Car(c) => cost::drive_time(c, lane, e.length, live),
            _ => self.takes(e.length, 400, self.speed(lane, e)),
        }
    }

    /// How long the junction between two roads takes.
    pub fn junction_time(
        &self,
        n: &Node,
        from: &Lane,
        onto: &Lane,
        came: &Arm,
        leaves: &Arm,
        turn: Turn,
    ) -> u32 {
        match self {
            Vehicle::Car(_) => cost::junction_time(n, from, onto, came, leaves),
            Vehicle::Bike(b) => b.junction_time(n, from, onto, turn),
            Vehicle::Foot(f) => f.junction_time(n, from, onto, turn),
        }
    }
}
