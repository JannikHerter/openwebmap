//! Who travels. A hierarchy is made for one of them with its usual wishes, and all states of a graph too: what is open
//! depends on the [`Mode`].

use crate::bike::{Bike, Kind};
use crate::cost::{self, Car, Lane, Live, STEPS, ms};
use owm_graph::block::{Edge, Node, Way};
use owm_graph::turns::{Arm, Turn};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Mode {
    #[default]
    Car,
    Bike,
}

impl Mode {
    /// Valhalla's bits for who may use something. Cars, and cars with several people in them: a road only for the
    /// second kind isn't one for us (`is_hov_only`), but many farm tracks have just that bit.
    fn access(self) -> u64 {
        match self {
            Mode::Car => 1 | 1 << 7,
            Mode::Bike => 1 << 2,
        }
    }

    pub fn lane(self, way: &Way, reversed: bool) -> Lane {
        let own = match self {
            Mode::Car => 1,
            Mode::Bike => 1 << 2,
        };
        Lane::new(way, reversed, own)
    }

    /// Whether a way can begin or end on a road. Cyclists carry their bike over stairs, but don't start there.
    pub fn begins_on(self, lane: &Lane) -> bool {
        lane.open && !(self == Mode::Bike && lane.kind == STEPS)
    }

    pub fn passable(self, n: &Node) -> bool {
        u64::from(n.access) & self.access() != 0
    }

    /// Whether a turn restriction for some kinds of vehicles is one for this.
    pub fn restricted(self, kinds: u64) -> bool {
        kinds & self.access() != 0
    }

    /// Whether roads for residents are only for the start and the end of a way. (Otherwise they just cost more.)
    pub fn keeps_out(self) -> bool {
        self == Mode::Car
    }

    /// See [`cost::begins_u_turn`]: cyclists may.
    pub fn begins_u_turn(self, n: &Node, onto: &Lane, e: &Edge, turn: Turn) -> bool {
        self == Mode::Car && cost::begins_u_turn(n, onto, e, turn)
    }
}

/// With its wishes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Vehicle {
    Car(Car),
    Bike(Bike),
}

impl Default for Vehicle {
    fn default() -> Self {
        Vehicle::Car(Car::default())
    }
}

impl Vehicle {
    pub const NAMES: [&str; 5] = ["car", "bike-city", "bike-road", "bike-mountain", "bike-electric"];

    /// Its name: also that of its files, `hierarchy.<name>`.
    pub fn name(&self) -> &'static str {
        match self {
            Vehicle::Car(_) => Self::NAMES[0],
            Vehicle::Bike(b) => Self::NAMES[1 + b.kind as usize],
        }
    }

    /// With the usual wishes.
    pub fn named(name: &str) -> Option<Self> {
        let bike = |kind| Vehicle::Bike(Bike { kind });
        [Vehicle::default(), bike(Kind::City), bike(Kind::Road), bike(Kind::Mountain), bike(Kind::Electric)]
            .into_iter()
            .find(|v| v.name() == name)
    }

    pub fn mode(&self) -> Mode {
        match self {
            Vehicle::Car(_) => Mode::Car,
            Vehicle::Bike(_) => Mode::Bike,
        }
    }

    /// Whether the weights that a hierarchy is made with are this one's, but for its top speed.
    pub fn usual(&self) -> bool {
        match self {
            Vehicle::Car(c) => c.usual(),
            Vehicle::Bike(_) => true,
        }
    }

    /// km/h. What a road's speed says is less for bikes already.
    pub fn top_speed(&self) -> u32 {
        match self {
            Vehicle::Car(c) => c.top_speed,
            Vehicle::Bike(_) => u32::MAX,
        }
    }

    /// km/h, without the top speed.
    pub fn speed(&self, lane: &Lane, e: &Edge) -> u32 {
        match self {
            Vehicle::Car(_) => lane.speed,
            Vehicle::Bike(b) => b.speed(lane, e),
        }
    }

    /// How much worse than its time a road is, in four hundredths.
    pub fn factor(&self, lane: &Lane, e: &Edge, live: Live) -> u32 {
        match self {
            Vehicle::Car(c) => c.factor(lane, e, live),
            Vehicle::Bike(b) => b.factor(lane, e),
        }
    }

    /// What the length of a road costs, in milliseconds. Jams and closures are the cars'.
    pub fn along(&self, lane: &Lane, e: &Edge, live: Live) -> u32 {
        match self {
            Vehicle::Car(c) => c.along(lane, e, live),
            Vehicle::Bike(b) => ms(e.length, b.factor(lane, e), b.speed(lane, e)),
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
        }
    }

    /// How long a road takes, without anything that only makes it less wanted. In milliseconds.
    pub fn drive_time(&self, lane: &Lane, e: &Edge, live: Live) -> u32 {
        match self {
            Vehicle::Car(c) => cost::drive_time(c, lane, e.length, live),
            Vehicle::Bike(b) => ms(e.length, 400, b.speed(lane, e)),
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
        }
    }
}
