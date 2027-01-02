//! What Valhalla stores for every pair of roads at a junction and what can be computed instead: the kind of
//! turn, whether there are roads to the left and right of it, and how much it holds a car up ("stop impact").
//! The rules are those of Valhalla 3.9's `mjolnir/util.cc` (`ProcessEdgeTransitions`, `GetStopImpact`); where a
//! graph differs from them, the block stores the difference.

/// One road at a junction, seen from there.
#[derive(Clone, Copy, Default, Debug)]
pub struct Arm {
    /// Rounded degrees, 0 to 359.
    pub heading: u32,
    pub length: u32,
    pub class: u8,
    pub kind: u8,
    /// Cars may drive away from the junction / towards it.
    pub out: bool,
    pub into: bool,
    pub roundabout: bool,
    pub link: bool,
    pub internal: bool,
    pub signal: bool,
    pub stop: bool,
    /// Valhalla goes through a junction's roads in order and changes them on the way (a country's access
    /// rules, internal roads). So a turn onto road i sees the roads after i as they were before.
    pub out_before: bool,
    pub into_before: bool,
    /// Bit i: has a name in common with road i.
    pub same_name: u8,
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Turn {
    /// 0 straight, then clockwise: slight right, right, sharp right, reverse, sharp left, left, slight left
    pub kind: u8,
    pub left: bool,
    pub right: bool,
    pub stop_impact: u8,
}

const RAMP: u8 = 1;
const TURN_CHANNEL: u8 = 2;
const PARKING_AISLE: u8 = 6;
const CYCLEWAY: u8 = 20;
const CONSTRUCTION: u8 = 43;
const UNCLASSIFIED: i32 = 5;

/// Headings are stored in 256 steps.
pub fn heading_degrees(stored: u8) -> u32 {
    (f32::from(stored) * (359.0f32 / 255.0)).round() as u32
}

fn turn_degree(from: u32, to: u32) -> u32 {
    (to + 360 - from) % 360
}

fn turn_kind(degree: u32) -> u8 {
    match degree {
        0..=10 | 350..=359 => 0,
        11..=44 => 1,
        45..=135 => 2,
        136..=159 => 3,
        160..=200 => 4,
        201..=224 => 5,
        225..=315 => 6,
        _ => 7,
    }
}

impl Arm {
    /// Road `i` as Valhalla saw it when it worked on road `to`.
    fn seen(self, i: usize, to: usize) -> Arm {
        Arm {
            out: if i <= to { self.out } else { self.out_before },
            into: if i <= to { self.into } else { self.into_before },
            internal: self.internal && i < to,
            ..self
        }
    }
}

/// From road `from` onto road `to`.
pub fn turn(arms: &[Arm], from: usize, to: usize, drive_right: bool, node_signal: bool) -> Turn {
    let (f, t) = (&arms[from], &arms[to]);
    let incoming = (f.heading + 180) % 360;
    let degree = turn_degree(incoming, t.heading);
    let (mut left, mut right) = (false, false);
    if arms.len() > 2 {
        for (j, a) in arms.iter().enumerate() {
            if j == from || j == to || a.kind == CONSTRUCTION {
                continue;
            }
            let d = turn_degree(incoming, a.heading);
            if degree > 180 {
                if d > degree || d < 180 {
                    right = true;
                } else if d < degree && d > 180 {
                    left = true;
                }
            } else if d > degree && d < 180 {
                right = true;
            } else if d < degree || d > 180 {
                left = true;
            }
        }
    }
    let kind = turn_kind(degree);
    Turn {
        kind,
        left,
        right,
        stop_impact: stop_impact(arms, from, to, degree, kind, left, right, drive_right, node_signal),
    }
}

#[allow(clippy::too_many_arguments)]
fn stop_impact(
    arms: &[Arm],
    from: usize,
    to: usize,
    degree: u32,
    kind: u8,
    left: bool,
    right: bool,
    drive_right: bool,
    node_signal: bool,
) -> u8 {
    let (f, t) = (arms[from].seen(from, to), arms[to].seen(to, to));
    if f.roundabout && t.roundabout {
        return 0;
    }
    let short = f.length < 50 || t.length < 50;
    let back = if drive_right {
        (degree > 179 && degree < 211) || (short && degree > 179 && degree < 226)
    } else {
        (degree > 149 && degree < 181) || (short && degree > 134 && degree < 181)
    };
    let (near, far) = if drive_right { (right, left) } else { (left, right) };
    let pencil = back && !f.out && f.into && t.out && !t.into && near && !far && t.same_name >> from & 1 == 1;
    let cycleway = back && f.kind == CYCLEWAY && t.kind == CYCLEWAY && left && right;
    if pencil || cycleway {
        return 7;
    }
    let (mut all_ramps, mut other, mut best) = (true, false, UNCLASSIFIED);
    for (i, a) in arms.iter().enumerate() {
        let a = a.seen(i, to);
        if i != to && i != from {
            if a.into {
                best = best.min(i32::from(a.class) + if a.roundabout { 2 } else { 0 });
            }
            other |= a.into || a.out;
        }
        all_ramps &= a.link;
    }
    if !other && from != to {
        return 0;
    }
    let from_class = i32::from(f.class).min(UNCLASSIFIED);
    let to_class = i32::from(t.class);
    if f.kind == TURN_CHANNEL && t.kind == TURN_CHANNEL && best < UNCLASSIFIED {
        return 7;
    }
    let mut stop = (from_class - best + 3).max(0);
    let sharp = matches!(kind, 3..=5);
    let slight = matches!(kind, 0 | 1 | 7);
    let held_up = node_signal || f.signal || f.stop;
    let across = if drive_right { matches!(kind, 5 | 6) } else { matches!(kind, 2 | 3) };
    if all_ramps {
        stop = if sharp {
            stop + 2
        } else if slight {
            stop / 2
        } else {
            (stop - 1).max(0)
        };
    } else if f.kind == RAMP && t.kind == RAMP && best < UNCLASSIFIED {
        if held_up {
            stop = 4;
        } else if arms.len() > 3 {
            stop += 2;
        }
    } else if f.kind == RAMP && t.kind != RAMP && !f.internal && !t.internal {
        stop += if sharp {
            3
        } else if slight {
            1
        } else {
            2
        };
    } else if f.kind == TURN_CHANNEL {
        stop = if sharp {
            stop + 2
        } else if t.kind == RAMP {
            stop + 1
        } else if slight {
            stop / 2
        } else {
            (stop - 1).max(0)
        };
    } else if f.kind == PARKING_AISLE && t.kind == PARKING_AISLE {
        stop = (stop - 1).max(0);
    } else if across && from_class != to_class && t.kind != RAMP && t.kind != TURN_CHANNEL {
        if held_up {
            stop += 2;
        } else if (from_class - to_class).abs() > 1 {
            stop += 1;
        }
    }
    stop.min(7) as u8
}
