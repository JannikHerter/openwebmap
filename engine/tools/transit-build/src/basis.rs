//! What a build hands on to the next day's: numbers, cells and needs. With them a stop, a line or a set of days that stays keeps
//! its number, so a block differs only where the timetable does, and clients load only those again.

use std::collections::HashMap;
use std::path::Path;

use crate::cache::{R, W};
use crate::model::{NONE, Timetable};
use crate::partition::Cells;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Basis {
    pub first_day: i64,
    pub depth: u32,
    pub stops: Vec<(String, u32, u32)>,
    pub routes: Vec<(String, u32)>,
    pub lines: Vec<Line>,
    /// by number
    pub sets: Vec<u64>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Line {
    pub number: u32,
    pub kind: Kind,
    /// per stop: level up to which getting on and off is needed
    pub need: Vec<(u8, u8)>,
}

/// Route, stops (all as numbers) and where people get on and off.
pub type Kind = (u32, Vec<u32>, Vec<u8>);

/// Hands out the old number of what is known and new ones after the last for the rest.
pub struct Numbering<K> {
    old: HashMap<K, u32>,
    next: u32,
}

impl<K: std::hash::Hash + Eq> Numbering<K> {
    pub fn new(old: impl IntoIterator<Item = (K, u32)>) -> Self {
        let old: HashMap<K, u32> = old.into_iter().collect();
        let next = old.values().max().map_or(0, |m| m + 1);
        Numbering { old, next }
    }

    pub fn of(&mut self, key: &K) -> u32 {
        // taken once: two of the same kind are two
        self.old.remove(key).unwrap_or_else(|| {
            self.next += 1;
            self.next - 1
        })
    }
}

impl Basis {
    /// The old cells; a new stop lies where the next one along the curve over the map does (`numbers` of all stops).
    pub fn cells(&self, tt: &Timetable, curve: &[u32]) -> Cells {
        let old: HashMap<&str, u32> = self.stops.iter().map(|s| (&s.0[..], s.2)).collect();
        let mut along: Vec<u32> = (0..tt.stops.len() as u32).collect();
        along.sort_unstable_by_key(|s| curve[*s as usize]);
        let mut leaf = vec![0; along.len()];
        let mut last = 0;
        for s in along {
            last = old.get(&tt.stops[s as usize].id[..]).copied().unwrap_or(last);
            leaf[s as usize] = last;
        }
        Cells { leaf, depth: self.depth }
    }

    /// Numbers for today's sets of days (with how many trips have them): that of the old set that says the same about the days both
    /// timetables know. (Letting a set go on with most of its trips instead renames all the others that share it: 1.6 times more to
    /// load after two days of the Dutch timetable.)
    pub fn sets(&self, first_day: i64, days: u32, use_of: &[(u64, u32)]) -> HashMap<u64, u32> {
        let later = (first_day - self.first_day).clamp(0, 63) as u32;
        let all = u64::MAX >> (64 - days.clamp(1, 64));
        let common = all & all >> later;
        let mut old: HashMap<u64, Vec<u32>> = HashMap::new();
        for (number, set) in self.sets.iter().enumerate().rev() {
            old.entry(set >> later & common).or_default().push(number as u32);
        }
        let mut next = self.sets.len() as u32;
        let mut use_of = use_of.to_vec();
        use_of.sort_unstable_by_key(|(set, n)| (std::cmp::Reverse(*n), *set));
        let mut out = HashMap::new();
        for (set, _) in use_of {
            // the smallest number was the most used one
            let number = old.get_mut(&(set & common)).and_then(Vec::pop).unwrap_or_else(|| {
                next += 1;
                next - 1
            });
            out.insert(set, number);
        }
        out
    }

    pub fn read(file: &Path) -> std::io::Result<Basis> {
        let bytes = std::fs::read(file)?;
        let r = &mut R(&bytes);
        let mut out = Basis { first_day: r.n() as i64, depth: r.n() as u32, ..Default::default() };
        for _ in 0..r.n() {
            out.stops.push((r.s(), r.n() as u32, r.n() as u32));
        }
        for _ in 0..r.n() {
            out.routes.push((r.s(), r.n() as u32));
        }
        for _ in 0..r.n() {
            let mut line = Line { number: r.n() as u32, ..Default::default() };
            line.kind.0 = r.n() as u32;
            for _ in 0..r.n() {
                let v = r.n();
                line.kind.1.push((v >> 32) as u32);
                line.kind.2.push(v as u8);
                line.need.push(((v >> 16) as u8, (v >> 8) as u8));
            }
            out.lines.push(line);
        }
        out.sets = (0..r.n()).map(|_| r.n()).collect();
        Ok(out)
    }

    pub fn write(&self, file: &Path) -> std::io::Result<()> {
        let mut w = W::default();
        w.n(self.first_day as u64);
        w.n(self.depth as u64);
        w.n(self.stops.len() as u64);
        for (id, number, leaf) in &self.stops {
            w.s(id);
            w.n(*number as u64);
            w.n(*leaf as u64);
        }
        w.n(self.routes.len() as u64);
        for (id, number) in &self.routes {
            w.s(id);
            w.n(*number as u64);
        }
        w.n(self.lines.len() as u64);
        for l in &self.lines {
            w.n(l.number as u64);
            w.n(l.kind.0 as u64);
            w.n(l.kind.1.len() as u64);
            for ((stop, flags), need) in l.kind.1.iter().zip(&l.kind.2).zip(&l.need) {
                w.n((*stop as u64) << 32 | (need.0 as u64) << 16 | (need.1 as u64) << 8 | *flags as u64);
            }
        }
        w.n(self.sets.len() as u64);
        self.sets.iter().for_each(|s| w.n(*s));
        std::fs::write(file, w.0)
    }
}

/// Place of each number in a list.
pub fn places(numbers: &[u32]) -> Vec<u32> {
    let mut out = vec![NONE; numbers.iter().max().map_or(0, |m| *m as usize + 1)];
    numbers.iter().enumerate().for_each(|(i, n)| out[*n as usize] = i as u32);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_stays_keeps_its_number() {
        let mut n = Numbering::new([("a", 0), ("b", 1), ("c", 5)]);
        assert_eq!(["b", "x", "c", "b", "a"].map(|k| n.of(&k)), [1, 6, 5, 7, 0]);
    }

    #[test]
    fn sets_of_days_move_with_the_first_day() {
        // yesterday: every day, all but the third day, only the first day
        let old = Basis { first_day: 100, sets: vec![0b1111, 0b1011, 0b0001], ..Default::default() };
        // today, a day later: every day, all but the second, never seen
        let now = old.sets(101, 4, &[(0b0110, 1), (0b1111, 9), (0b1101, 5)]);
        assert_eq!([0b1111, 0b1101, 0b0110].map(|s| now[&s]), [0, 1, 3]);
    }
}
