//! The roads of a block that long ways use, for the middle of a route: of some 1,200 roads a few dozen.
//!
//! The hierarchy's shortcuts between its upper nodes are made of these only. What a turn costs is worked out
//! already, because that takes all roads of a junction, and most aren't here.

use crate::cost::{CLOSED, Live, measured_ms};
use crate::files::{Input, get_keys, put, put_keys, put_near};
use crate::states::{BlockKey, Carry, Phase};
use crate::vehicle::Vehicle;
use owm_graph::shapes::Point;
use std::collections::BTreeSet;

/// A road with what a driver there remembers, as in [`crate::states::State`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FastState {
    /// The road's number in the full block.
    pub edge: u32,
    pub phase: Phase,
    pub begun: bool,
    pub carry: Carry,
    pub length: u32,
    /// As [`Vehicle::speed`] says.
    pub speed: u32,
    /// How much worse than its time the road is, as [`crate::cost::Car::factor`] says.
    pub factor: u32,
    /// The factor once a speed was measured, if it is another one.
    pub measured: Option<u32>,
    /// [`crate::cost::Lane::hours`]
    pub hours: bool,
}

impl FastState {
    /// What the length of the road costs, in milliseconds.
    pub fn along(&self, vehicle: &Vehicle, live: Live) -> u32 {
        let factor = match live {
            Live::Closed => return CLOSED,
            Live::Unknown => self.factor,
            Live::Speed(_) => self.measured.unwrap_or(self.factor),
        };
        self.takes(vehicle, factor, live)
    }

    /// How long the length of the road takes, in milliseconds.
    pub fn time(&self, vehicle: &Vehicle, live: Live) -> u32 {
        self.takes(vehicle, 400, live)
    }

    fn takes(&self, vehicle: &Vehicle, factor: u32, live: Live) -> u32 {
        match live {
            // (only cars' speeds are measured)
            Live::Speed(s) => measured_ms(self.length, factor, s, vehicle.top_speed()),
            _ => vehicle.takes(self.length, factor, self.speed.min(vehicle.top_speed())),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FastTurn {
    /// The block of the next road, a place in [`Fast::others`]; `None` = this one.
    pub block: Option<u32>,
    /// Which state there.
    pub state: u32,
    /// What the turn costs and how long it takes, in milliseconds.
    pub cost: u32,
    pub wait: u32,
    /// So much less it costs if the speed of the road before it was measured: that has the waiting in it.
    pub less: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Fast {
    /// The blocks that roads from here lead into.
    pub others: Vec<BlockKey>,
    /// Along the roads: most lead to the next one in the list.
    pub states: Vec<FastState>,
    /// The turns of state i: `first[i]..first[i + 1]`.
    pub first: Vec<u32>,
    pub turns: Vec<FastTurn>,
}

const COLUMNS: usize = 8;

impl Fast {
    pub fn turns_of(&self, state: u32) -> &[FastTurn] {
        &self.turns[self.first[state as usize] as usize..self.first[state as usize + 1] as usize]
    }

    /// The roads of the states, each once, ascending.
    pub fn edges(&self) -> Vec<u32> {
        let all: BTreeSet<u32> = self.states.iter().map(|s| s.edge).collect();
        all.into_iter().collect()
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut o: [Vec<u8>; COLUMNS] = Default::default();
        let mut last = FastState::default();
        for (i, s) in (0..).zip(&self.states) {
            put_near(&mut o[0], s.edge, last.edge);
            let plain = s.phase == Phase::Out && !s.begun && s.carry.is_empty() && !s.hours;
            let turns = self.turns_of(i);
            let other = s.measured.is_some();
            put(&mut o[1], (turns.len() as u32) << 2 | u32::from(other) << 1 | u32::from(!plain));
            if !plain {
                put(
                    &mut o[7],
                    u32::from(s.phase == Phase::In) | u32::from(s.begun) << 1 | u32::from(s.hours) << 2,
                );
                put(&mut o[7], s.carry.len() as u32);
                for &(b, n, done) in &s.carry {
                    o[7].extend(b.to_le_bytes());
                    put(&mut o[7], n);
                    o[7].push(done);
                }
            }
            put(&mut o[2], s.length);
            put_near(&mut o[3], s.speed, last.speed);
            put_near(&mut o[3], s.factor, last.factor);
            s.measured.iter().for_each(|&m| put(&mut o[3], m));
            for t in turns {
                match t.block {
                    None if t.state == i + 1 => put(&mut o[4], 0),
                    None => {
                        put(&mut o[4], 1);
                        put(&mut o[4], t.state);
                    }
                    Some(b) => {
                        put(&mut o[4], b + 2);
                        put(&mut o[4], t.state);
                    }
                }
                put(&mut o[5], t.cost << 1 | u32::from(t.less > 0));
                if t.less > 0 {
                    put(&mut o[5], t.less);
                }
                put(&mut o[6], t.wait);
            }
            last = s.clone();
        }
        let mut out = Vec::new();
        put_keys(&mut out, &self.others);
        put(&mut out, self.states.len() as u32);
        o[..COLUMNS - 1].iter().for_each(|c| put(&mut out, c.len() as u32));
        out.extend(o.concat());
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let mut b = Input(bytes);
        let others = get_keys(&mut b)?;
        let count = b.count()? as u32;
        let sizes = (0..COLUMNS - 1).map(|_| b.get()).collect::<Option<Vec<_>>>()?;
        let columns = sizes.iter().map(|&s| b.bytes(s as usize).map(Input)).collect::<Option<Vec<_>>>()?;
        let [mut edges, mut counts, mut lengths, mut kinds, mut to, mut costs, mut waits] =
            <[Input; COLUMNS - 1]>::try_from(columns).ok()?;
        let mut f = Fast { others, first: vec![0], ..Fast::default() };
        let mut last = FastState::default();
        for i in 0..count {
            let n = counts.get()?;
            let mut s = FastState {
                edge: edges.near(last.edge)?,
                length: lengths.get()?,
                speed: kinds.near(last.speed)?.max(1),
                factor: kinds.near(last.factor)?,
                ..FastState::default()
            };
            if n & 2 == 2 {
                s.measured = Some(kinds.get()?);
            }
            if n & 1 == 1 {
                let flags = b.get()?;
                s.phase = if flags & 1 == 1 { Phase::In } else { Phase::Out };
                s.begun = flags & 2 == 2;
                s.hours = flags & 4 == 4;
                for _ in 0..b.count()? {
                    let key = u64::from_le_bytes(b.bytes(8)?.try_into().ok()?);
                    s.carry.push((key, b.get()?, b.bytes(1)?[0]));
                }
            }
            for _ in 0..n >> 2 {
                let (block, state) = match to.get()? {
                    0 => (None, i + 1),
                    1 => (None, to.get()?),
                    k => (Some(k - 2), to.get()?),
                };
                let known = block.map_or(state < count, |b| (b as usize) < f.others.len());
                known.then_some(())?;
                let cost = costs.get()?;
                let less = if cost & 1 == 1 { costs.get()? } else { 0 };
                f.turns.push(FastTurn { block, state, cost: cost >> 1, wait: waits.get()?, less });
            }
            f.first.push(f.turns.len() as u32);
            last = s.clone();
            f.states.push(s);
        }
        Some(f)
    }
}

/// A block of the section `fast`: the roads, then their lines. A route needs both.
pub fn join(roads: &[u8], lines: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    put(&mut out, roads.len() as u32);
    [&out[..], roads, lines].concat()
}

/// The roads and the lines of such a block.
pub fn both(bytes: &[u8]) -> Option<(&[u8], &[u8])> {
    let mut b = Input(bytes);
    let n = b.get()?;
    Some((b.bytes(n as usize)?, b.0))
}

/// The lines of a block's fast roads, each from its first junction to the point before its last one. A road whose
/// other direction comes before it says which one that is, and its own first point.
pub fn put_lines(lines: &[(Vec<Point>, Option<u32>)]) -> Vec<u8> {
    let (mut counts, mut points) = (Vec::new(), Vec::new());
    let mut last = (0, 0);
    for (i, (l, other)) in (0..).zip(lines) {
        let own = if other.is_some() { &l[..1] } else { l };
        put(&mut counts, other.map_or((l.len() as u32) << 1, |o| (i - o) << 1 | 1));
        for &p in own {
            put_near(&mut points, p.0 as u32, last.0 as u32);
            put_near(&mut points, p.1 as u32, last.1 as u32);
            last = p;
        }
    }
    let mut out = Vec::new();
    put(&mut out, lines.len() as u32);
    out.extend(counts);
    out.extend(points);
    out
}

pub fn lines(bytes: &[u8]) -> Option<Vec<Vec<Point>>> {
    let mut b = Input(bytes);
    let counts = (0..b.count()?).map(|_| b.get()).collect::<Option<Vec<_>>>()?;
    let mut last = (0u32, 0u32);
    let mut out: Vec<Vec<Point>> = Vec::with_capacity(counts.len());
    // a point has two bytes or more, and at most one other road has it too
    let mut room = bytes.len();
    for n in counts {
        let own = if n & 1 == 1 { 1 } else { n >> 1 };
        let mut line = Vec::new();
        for _ in 0..own {
            last = (b.near(last.0)?, b.near(last.1)?);
            line.push((last.0 as i32, last.1 as i32));
        }
        if n & 1 == 1 {
            let other = out.get(out.len().checked_sub((n >> 1) as usize)?)?;
            line.extend(other.iter().skip(1).rev());
        }
        room = room.checked_sub(line.len())?;
        out.push(line);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_block_comes_back() {
        let s = |edge, length| FastState { edge, length, speed: 100, factor: 340, ..FastState::default() };
        let turn = |block, state, cost| FastTurn { block, state, cost, wait: cost / 2, less: cost / 3 };
        let f = Fast {
            others: vec![1 << 40, 3 << 40],
            states: vec![
                s(7, 300),
                FastState { measured: Some(204), ..s(5, 1) },
                FastState { phase: Phase::In, begun: true, carry: vec![(3 << 40, 9, 2)], ..s(900, 70_000) },
            ],
            first: vec![0, 2, 3, 4],
            turns: vec![turn(None, 1, 500), turn(None, 2, 0), turn(Some(1), 88, 7), turn(None, 0, 3_600_000)],
        };
        let bytes = f.to_bytes();
        assert_eq!(Fast::from_bytes(&bytes).unwrap(), f);
        // cut off anywhere: nothing, or at least no panic
        (0..bytes.len()).for_each(|n| assert!(Fast::from_bytes(&bytes[..n]).is_none()));
        let all = [
            (vec![(6_000_000, 49_000_000), (6_000_100, 48_999_000), (7, 8)], None),
            (vec![(-5, -9)], None),
            (vec![(1, 2), (7, 8), (6_000_100, 48_999_000)], Some(0)),
        ];
        let bytes = put_lines(&all);
        assert_eq!(lines(&bytes).unwrap(), all.map(|l| l.0));
        (0..bytes.len()).for_each(|n| assert!(lines(&bytes[..n]).is_none()));
        // the same line again and again: more than a file of this size can hold
        let long: Vec<Point> = (0..100).map(|i| (i, i)).collect();
        let copies = (1..100).map(|i| (long.clone(), Some(i - 1)));
        assert!(
            lines(&put_lines(&[(long.clone(), None)].into_iter().chain(copies).collect::<Vec<_>>()))
                .is_none()
        );
    }
}
