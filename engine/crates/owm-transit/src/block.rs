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
    /// latest start of the trips up to this one: they are nearly in the order they start, but not quite
    latest: i32,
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
    /// how much sooner than an earlier one a trip starts at most
    slack: i32,
    /// most minutes from the first column to the last
    longest: i32,
}

impl Line {
    pub fn new(
        number: u32,
        route: u32,
        class: u8,
        zone: u8,
        columns: Vec<Column>,
        profiles: Profiles,
    ) -> Line {
        let lasts = profiles.0.iter().skip(columns.len().saturating_sub(1)).step_by(columns.len().max(1));
        let longest = lasts.map(|t| t.0 as i32).max().unwrap_or(0);
        Line { number, route, class, zone, columns, profiles, trips: Vec::new(), slack: 0, longest }
    }

    pub fn push(&mut self, number: u32, start: i32, profile: u32, days: u32, able: u8) {
        let latest = self.trips.last().map_or(start, |t| t.latest.max(start));
        self.slack = self.slack.max(latest.saturating_sub(start));
        self.trips.push(Trip { number, start, profile, days, able, latest });
    }

    /// Before this place no trip is at the last column at `from` or later.
    pub fn first_at(&self, from: i32) -> usize {
        self.trips.partition_point(|t| t.latest.saturating_add(self.longest) < from)
    }

    /// From this place on no trip is at the first column by `to`.
    pub fn end_at(&self, to: i32) -> usize {
        self.trips.partition_point(|t| t.latest.saturating_sub(self.slack) <= to)
    }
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

const COLUMNS: usize = 8;

/// Trips begin within a few days of their service day's midnight (minutes): a damaged time must not overflow later.
const LATEST: i64 = 10 * 1440;

impl CellBlock {
    pub fn empty() -> CellBlock {
        CellBlock { walk_first: vec![0], ..Default::default() }
    }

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
        let [stops, lines, profiles, starts, numbers, days, able, gaps] = &mut parts;
        // only blocks of the next days leave trips out
        let whole = gaps.0.is_empty();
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
        for i in 0..few(lines.count()?, lines)? {
            let step = lines.signed()?;
            // a line that is there twice would be taken for two parts of one
            if i > 0 && step <= 0 {
                return None;
            }
            number = number.checked_add(step)?;
            route = route.checked_add(lines.signed()?)?;
            let (number, route) = (number.try_into().ok()?, route.try_into().ok()?);
            let (class, zone) = (lines.u8()?, lines.u8()?);
            let mut columns = Vec::new();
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
                columns.push(Column { stop: stop as u32, pos, flags: lines.u8()? ^ 3 });
                pos = pos.checked_add(1)?;
            }
            let width = columns.len();
            let rows = few(profiles.count()?, profiles)?;
            let mut table: Vec<(i16, i16)> = Vec::with_capacity(few(rows.checked_mul(width)?, profiles)?);
            for row in 0..rows {
                let mut now = 0i64;
                for i in 0..width {
                    let usual = match (row, i) {
                        (_, 0) => 0,
                        (0, _) => 1,
                        _ => table[i].0 as i64 - table[i - 1].1 as i64,
                    };
                    let v = profiles.varint()?;
                    let arrival: i16 =
                        (now + usual).checked_add(owm_store::unzigzag(v >> 1))?.try_into().ok()?;
                    let wait: u16 = if v & 1 == 1 { profiles.varint()?.try_into().ok()? } else { 0 };
                    now = arrival as i64 + wait as i64;
                    table.push((arrival, now.try_into().ok()?));
                }
            }
            let mut line = Line::new(number, route, class, zone, columns, Profiles(table));
            let trips = few(starts.count()?, starts)?;
            let (mut start, mut next) = (0i64, 0u32);
            for _ in 0..trips {
                let gap = if whole { 0 } else { gaps.varint()?.try_into().ok()? };
                let number = next.checked_add(gap)?;
                next = number.checked_add(1)?;
                start = start.checked_add(starts.signed()?).filter(|s| (-LATEST..LATEST).contains(s))?;
                let (profile, days, able) = (numbers.varint()?, days.varint()? as u32, able.u8()?);
                if profile >= rows as u64 {
                    return None;
                }
                if wanted(days) {
                    line.push(number, start.try_into().ok()?, profile as u32, days, able);
                }
            }
            out.lines.push(line);
        }
        Some(out)
    }

    /// The part with the trips whose set of days is `wanted`. `all_stops`: with stops none of them comes to (extra trains may).
    #[cfg(feature = "write")]
    pub fn only(&self, wanted: impl Fn(u32) -> bool, all_stops: bool) -> CellBlock {
        let mut keep = vec![all_stops; self.stops.len()];
        let mut lines = self.lines.clone();
        for l in &mut lines {
            l.trips.retain(|t| wanted(t.days));
            let (width, rows) = (l.columns.len(), std::mem::take(&mut l.profiles.0));
            let mut place = vec![None; rows.len() / width.max(1)];
            for t in &mut l.trips {
                let row = t.profile as usize;
                t.profile = *place[row].get_or_insert_with(|| {
                    l.profiles.0.extend(&rows[row * width..(row + 1) * width]);
                    (l.profiles.0.len() / width) as u32 - 1
                });
            }
        }
        lines.retain(|l| !l.trips.is_empty());
        lines.iter().flat_map(|l| &l.columns).for_each(|c| keep[c.stop as usize] = true);
        let mut out = CellBlock::empty();
        let mut place = vec![0; keep.len()];
        for i in (0..keep.len()).filter(|i| keep[*i]) {
            place[i] = out.stops.len() as u32;
            out.stops.push(self.stops[i]);
            out.change.push(self.change[i]);
            out.walks.extend(self.walks_from(i));
            out.walk_first.push(out.walks.len() as u32);
        }
        lines.iter_mut().flat_map(|l| &mut l.columns).for_each(|c| c.stop = place[c.stop as usize]);
        out.lines = lines;
        out
    }

    #[cfg(feature = "write")]
    pub fn write(&self) -> Vec<u8> {
        use owm_store::{put_varint, zigzag};
        let mut parts: [Vec<u8>; COLUMNS] = Default::default();
        let [stops, lines, profiles, starts, numbers, days, able, gaps] = &mut parts;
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
            let (mut start, mut next) = (0, 0);
            for t in &l.trips {
                put_varint(gaps, (t.number - next) as u64);
                next = t.number + 1;
                put_varint(starts, zigzag(t.start as i64 - start));
                start = t.start as i64;
                put_varint(numbers, t.profile as u64);
                put_varint(days, t.days as u64);
                able.push(t.able);
            }
        }
        if gaps.iter().all(|g| *g == 0) {
            gaps.clear();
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
pub(crate) fn few(n: usize, r: &Reader) -> Option<usize> {
    (n <= r.0.len()).then_some(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block() -> CellBlock {
        let column = |stop, pos, flags| Column { stop, pos, flags };
        let columns = vec![column(2, 4, 1), column(0, 5, 3), column(1, 17, 2)];
        let profiles = Profiles(vec![(0, 2), (5, 5), (30, 31), (0, 0), (3, 4), (29, 29)]);
        let mut line = Line::new(12, 3, 4, 1, columns, profiles);
        line.push(0, 400, 1, 300, 1);
        line.push(1, 395, 0, 0, 3);
        CellBlock {
            stops: vec![7, 9, 400],
            change: vec![2, 0, 5],
            walks: vec![
                Walk { to: 9, minutes: 3 },
                Walk { to: 7, minutes: 3 },
                Walk { to: 5000, minutes: 1 },
            ],
            walk_first: vec![0, 1, 3, 3],
            lines: vec![line],
        }
    }

    #[test]
    fn a_block_comes_back_as_it_was_written() {
        assert_eq!(CellBlock::read(&block().write(), |_| true), Some(block()));
        let some = CellBlock::read(&block().write(), |days| days == 0).unwrap();
        assert_eq!(some.lines[0].trips.iter().map(|t| (t.number, t.start)).collect::<Vec<_>>(), [(1, 395)]);
        assert_eq!(
            CellBlock::read(&CellBlock { walk_first: vec![0], ..Default::default() }.write(), |_| true)
                .unwrap()
                .stops,
            []
        );
    }

    #[test]
    fn trips_of_a_time_are_found_though_not_quite_in_order() {
        let line = &block().lines[0];
        // the second one starts at 395 and is at the end at 425, the first one at 429
        assert_eq!([395, 429, 430, 431].map(|t| line.first_at(t)), [0, 0, 0, 2]);
        assert_eq!([394, 395, 400].map(|t| line.end_at(t)), [0, 2, 2]);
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
    fn what_would_break_the_search_is_damage() {
        let mut twice = block();
        twice.lines.push(twice.lines[0].clone());
        assert_eq!(CellBlock::read(&twice.write(), |_| true), None);
        let mut far = block();
        far.lines[0].trips[0].start = i32::MAX - 5;
        assert_eq!(CellBlock::read(&far.write(), |_| true), None);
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
