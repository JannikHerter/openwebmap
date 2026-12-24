//! What people need of one cell on one level: stops with their walks, lines with some of their stops,
//! and all trips of those lines for all days.
//!
//! Columns, each with its length before it, so that like stands next to like for deflate: stops and
//! walks, lines, time profiles, starts, profile numbers, day sets, what a trip is able to take.

use owm_store::Reader;

/// Key of the block that a question needs of `cell` (a cell of level `level - 1`) when only
/// passing through on level `level` matters; level 0: everything in the leaf cell.
pub fn key(level: u32, cell: u32) -> u64 {
    (level as u64) << 32 | cell as u64
}

/// The blocks for a question whose ends lie in these leaf cells.
pub fn keys(depth: u32, ends: &[u32]) -> Vec<u64> {
    let mut out: Vec<u64> = Vec::new();
    for leaf in ends {
        out.push(key(0, *leaf));
        for level in 1..=depth {
            let cell = leaf >> (level - 1) ^ 1;
            // if another end lies in there, it asks for its parts more closely
            if ends.iter().all(|e| e >> (level - 1) != cell) {
                out.push(key(level, cell));
            }
        }
    }
    out.sort_unstable();
    out.dedup();
    out
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Walk {
    pub to: u32,
    pub minutes: u16,
}

/// A stop of a line inside the block.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Column {
    /// place in `CellBlock::stops`
    pub stop: u32,
    /// place in the line's full list of stops
    pub pos: u16,
    /// bit 0: people get on here, bit 1: they get off
    pub flags: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Trip {
    /// Place among all trips of the line. The same in every block of a pack.
    pub number: u32,
    /// arrival at the first column, minutes of the service day in the line's time zone
    pub start: i32,
    pub profile: u32,
    /// number of the set of days
    pub days: u32,
    /// bit 0: wheelchairs, bit 1: bicycles
    pub able: u8,
}

/// Arrival and departure at each column in minutes after `Trip::start`, one row per profile.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Profiles(pub Vec<(i16, i16)>);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    pub number: u32,
    pub route: u32,
    pub class: u8,
    pub zone: u8,
    pub columns: Vec<Column>,
    pub profiles: Profiles,
    /// ascending by number
    pub trips: Vec<Trip>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CellBlock {
    /// ascending numbers of the stops
    pub stops: Vec<u32>,
    /// minutes to change at the stop itself
    pub change: Vec<u16>,
    /// `walks[walk_first[i]..walk_first[i + 1]]` start at stop `i`
    pub walks: Vec<Walk>,
    pub walk_first: Vec<u32>,
    pub lines: Vec<Line>,
}

const COLUMNS: usize = 7;

impl CellBlock {
    pub fn walks_from(&self, i: usize) -> &[Walk] {
        &self.walks[self.walk_first[i] as usize..self.walk_first[i + 1] as usize]
    }

    /// Reads the trips whose set of days is `wanted`: most trips run on other days. `None`: damaged.
    pub fn read(bytes: &[u8], wanted: impl Fn(u32) -> bool) -> Option<CellBlock> {
        let mut r = Reader(bytes);
        let mut parts: [Reader; COLUMNS] = std::array::from_fn(|_| Reader(&[]));
        for p in &mut parts {
            let n = r.count()?;
            *p = Reader(r.take(n)?);
        }
        let [stops, lines, profiles, starts, numbers, days, able] = &mut parts;
        let mut out = CellBlock { walk_first: vec![0], ..Default::default() };
        let mut last = 0u32;
        for _ in 0..few(stops.count()?, stops)? {
            last = last.checked_add(stops.varint()?.try_into().ok()?)?;
            out.stops.push(last);
            out.change.push(stops.varint()?.try_into().ok()?);
            for _ in 0..few(stops.count()?, stops)? {
                let to = (last as i64).checked_add(stops.signed()?)?;
                out.walks.push(Walk { to: to.try_into().ok()?, minutes: stops.varint()?.try_into().ok()? });
            }
            out.walk_first.push(out.walks.len() as u32);
        }
        let (mut number, mut route) = (0i64, 0i64);
        for _ in 0..few(lines.count()?, lines)? {
            number = number.checked_add(lines.signed()?)?;
            route = route.checked_add(lines.signed()?)?;
            let mut line = Line {
                number: number.try_into().ok()?,
                route: route.try_into().ok()?,
                class: lines.u8()?,
                zone: lines.u8()?,
                columns: Vec::new(),
                profiles: Profiles::default(),
                trips: Vec::new(),
            };
            let (mut stop, mut pos) = (0i64, 0u16);
            for _ in 0..few(lines.count()?, lines)? {
                let step = lines.varint()?;
                stop = stop.checked_add(owm_store::unzigzag(step >> 1))?;
                if step & 1 == 1 {
                    pos = pos.checked_add(lines.varint()?.try_into().ok()?)?;
                }
                if stop < 0 || stop as usize >= out.stops.len() {
                    return None;
                }
                line.columns.push(Column { stop: stop as u32, pos, flags: lines.u8()? ^ 3 });
                pos = pos.checked_add(1)?;
            }
            let width = line.columns.len();
            let rows = few(profiles.count()?, profiles)?;
            line.profiles.0.reserve(few(rows.checked_mul(width)?, profiles)?);
            for row in 0..rows {
                let mut now = 0i64;
                for i in 0..width {
                    let usual = match (row, i) {
                        (_, 0) => 0,
                        (0, _) => 1,
                        _ => line.profiles.0[i].0 as i64 - line.profiles.0[i - 1].1 as i64,
                    };
                    let v = profiles.varint()?;
                    let arrival: i16 = (now + usual).checked_add(owm_store::unzigzag(v >> 1))?.try_into().ok()?;
                    let wait: u16 = if v & 1 == 1 { profiles.varint()?.try_into().ok()? } else { 0 };
                    now = arrival as i64 + wait as i64;
                    line.profiles.0.push((arrival, now.try_into().ok()?));
                }
            }
            let trips = few(starts.count()?, starts)?;
            let mut start = 0i64;
            for number in 0..trips as u32 {
                start = start.checked_add(starts.signed()?)?;
                let (profile, days, able) = (numbers.varint()?, days.varint()? as u32, able.u8()?);
                if profile >= rows as u64 {
                    return None;
                }
                if wanted(days) {
                    line.trips.push(Trip { number, start: start.try_into().ok()?, profile: profile as u32, days, able });
                }
            }
            out.lines.push(line);
        }
        Some(out)
    }

    #[cfg(feature = "write")]
    pub fn write(&self) -> Vec<u8> {
        use owm_store::{put_varint, zigzag};
        let mut parts: [Vec<u8>; COLUMNS] = Default::default();
        let [stops, lines, profiles, starts, numbers, days, able] = &mut parts;
        put_varint(stops, self.stops.len() as u64);
        let mut last = 0;
        for (i, s) in self.stops.iter().enumerate() {
            put_varint(stops, (s - last) as u64);
            last = *s;
            put_varint(stops, self.change[i] as u64);
            put_varint(stops, self.walks_from(i).len() as u64);
            for w in self.walks_from(i) {
                put_varint(stops, zigzag(w.to as i64 - *s as i64));
                put_varint(stops, w.minutes as u64);
            }
        }
        put_varint(lines, self.lines.len() as u64);
        let (mut number, mut route) = (0, 0);
        for l in &self.lines {
            put_varint(lines, zigzag(l.number as i64 - number));
            put_varint(lines, zigzag(l.route as i64 - route));
            (number, route) = (l.number as i64, l.route as i64);
            lines.extend([l.class, l.zone]);
            put_varint(lines, l.columns.len() as u64);
            let (mut stop, mut pos) = (0, 0);
            for c in &l.columns {
                put_varint(lines, zigzag(c.stop as i64 - stop) << 1 | (c.pos != pos) as u64);
                if c.pos != pos {
                    put_varint(lines, (c.pos - pos) as u64);
                }
                lines.push(c.flags ^ 3);
                (stop, pos) = (c.stop as i64, c.pos + 1);
            }
            let width = l.columns.len();
            let rows = &l.profiles.0;
            put_varint(profiles, (rows.len() / width) as u64);
            for (row, times) in rows.chunks(width).enumerate() {
                let mut now = 0i64;
                for (i, (a, d)) in times.iter().enumerate() {
                    let usual = match (row, i) {
                        (_, 0) => 0,
                        (0, _) => 1,
                        _ => rows[i].0 as i64 - rows[i - 1].1 as i64,
                    };
                    put_varint(profiles, zigzag(*a as i64 - now - usual) << 1 | (d > a) as u64);
                    if d > a {
                        put_varint(profiles, (d - a) as u64);
                    }
                    now = *d as i64;
                }
            }
            put_varint(starts, l.trips.len() as u64);
            let mut start = 0;
            for t in &l.trips {
                put_varint(starts, zigzag(t.start as i64 - start));
                start = t.start as i64;
                put_varint(numbers, t.profile as u64);
                put_varint(days, t.days as u64);
                able.push(t.able);
            }
        }
        let mut out = Vec::new();
        for p in &parts {
            put_varint(&mut out, p.len() as u64);
            out.extend_from_slice(p);
        }
        out
    }
}

/// A count that can't be more than the bytes left: a damaged file must not ask for gigabytes.
fn few(n: usize, r: &Reader) -> Option<usize> {
    (n <= r.0.len()).then_some(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block() -> CellBlock {
        let column = |stop, pos, flags| Column { stop, pos, flags };
        CellBlock {
            stops: vec![7, 9, 400],
            change: vec![2, 0, 5],
            walks: vec![Walk { to: 9, minutes: 3 }, Walk { to: 7, minutes: 3 }, Walk { to: 5000, minutes: 1 }],
            walk_first: vec![0, 1, 3, 3],
            lines: vec![Line {
                number: 12,
                route: 3,
                class: 4,
                zone: 1,
                columns: vec![column(2, 4, 1), column(0, 5, 3), column(1, 17, 2)],
                profiles: Profiles(vec![(0, 2), (5, 5), (30, 31), (0, 0), (3, 4), (29, 29)]),
                trips: vec![
                    Trip { number: 0, start: 400, profile: 1, days: 300, able: 1 },
                    Trip { number: 1, start: 395, profile: 0, days: 0, able: 3 },
                ],
            }],
        }
    }

    #[test]
    fn a_block_comes_back_as_it_was_written() {
        assert_eq!(CellBlock::read(&block().write(), |_| true), Some(block()));
        let some = CellBlock::read(&block().write(), |days| days == 0).unwrap();
        assert_eq!(some.lines[0].trips, block().lines[0].trips[1..]);
        assert_eq!(CellBlock::read(&CellBlock { walk_first: vec![0], ..Default::default() }.write(), |_| true).unwrap().stops, []);
    }

    #[test]
    fn damaged_bytes_never_panic() {
        let good = block().write();
        for i in 0..good.len() {
            let _ = CellBlock::read(&good[..i], |_| true);
            for v in [0, 1, 0x7f, 0x80, 0xff] {
                let mut bad = good.clone();
                bad[i] = v;
                let _ = CellBlock::read(&bad, |_| true);
            }
        }
    }

    #[test]
    fn a_question_reads_each_part_of_the_map_once() {
        for ends in [vec![5], vec![5, 6], vec![5, 5, 4], vec![0, 7]] {
            let mut seen = [0; 8];
            for k in keys(3, &ends) {
                let (level, cell) = ((k >> 32) as u32, k as u32);
                let size = 1 << level.saturating_sub(1);
                (0..size).for_each(|i| seen[(cell * size + i) as usize] += 1);
            }
            assert_eq!(seen, [1; 8], "{ends:?}");
        }
    }
}
