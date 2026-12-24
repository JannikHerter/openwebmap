//! Delays, cancellations, skipped stops and extra trips: one small file, the same for everybody.

use owm_store::Reader;

use crate::block::few;
use crate::lines::LineBlock;

/// From the stop `pos` on a trip is `departure` minutes late (at `pos` itself it arrives
/// `arrival` minutes late) until the next `Step` says otherwise.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Step {
    pub pos: u16,
    pub arrival: i16,
    pub departure: i16,
    /// doesn't stop here
    pub skipped: bool,
}

impl Change {
    /// How late it comes to a stop and leaves it, and whether it skips it.
    pub fn at(&self, pos: u16) -> (i16, i16, bool) {
        let i = self.steps.partition_point(|s| s.pos < pos);
        match self.steps.get(i) {
            Some(s) if s.pos == pos => (s.arrival, s.departure, s.skipped),
            _ => i.checked_sub(1).map_or((0, 0, false), |i| {
                let late = self.steps[i].departure;
                (late, late, false)
            }),
        }
    }
}

/// News of one trip on one day.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Change {
    pub line: u32,
    /// `Trip::number`
    pub trip: u32,
    /// day of the timetable the trip belongs to
    pub day: u8,
    /// empty: cancelled
    pub steps: Vec<Step>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Live {
    pub release: u64,
    pub made: u64,
    /// ascending by line, trip, day
    changes: Vec<Change>,
    /// Trips that aren't in the timetable, as lines with whole trips. Their numbers start at `EXTRA`.
    pub extra: LineBlock,
    platforms: Vec<Platform>,
}

fn newer_has(changes: &[Change], line: u32, trip: u32, day: u8) -> bool {
    changes.binary_search_by_key(&(line, trip, day), |c| (c.line, c.trip, c.day)).is_ok()
}

/// Another platform than planned: line, trip, day, place in the line's stops, its name.
pub type Platform = (u32, u32, u8, u16, String);

/// Older news aren't used (ms).
pub const MAX_AGE: u64 = 5 * 60_000;
const MAGIC: &[u8; 4] = b"OWT1";

impl Live {
    /// `release`: `Days::release` of the timetable whose numbers it uses, `made`: when the news are from (ms since 1970).
    pub fn new(
        release: u64,
        made: u64,
        mut changes: Vec<Change>,
        extra: LineBlock,
        mut platforms: Vec<Platform>,
    ) -> Live {
        changes.sort_by_key(|c| (c.line, c.trip, c.day));
        changes.dedup_by_key(|c| (c.line, c.trip, c.day));
        platforms.sort();
        platforms.dedup_by(|b, a| (a.0, a.1, a.2, a.3) == (b.0, b.1, b.2, b.3));
        Live { release, made, changes, extra, platforms }
    }

    /// Whether to use it at `now` for this release: other numbers would be other trips, and old news are worse than none.
    pub fn fits(&self, release: u64, now: u64) -> bool {
        self.release == release && now.abs_diff(self.made) <= MAX_AGE
    }

    /// These news with newer ones of some trips. A trip that is on time again has a step that says so.
    pub fn with(&self, newer: Live) -> Live {
        let (mut changes, mut platforms) = (newer.changes, newer.platforms);
        let known = |line, trip, day| newer_has(&changes[..], line, trip, day);
        let old: Vec<Change> =
            self.changes.iter().filter(|c| !known(c.line, c.trip, c.day)).cloned().collect();
        let old_platforms: Vec<Platform> =
            self.platforms.iter().filter(|p| !known(p.0, p.1, p.2)).cloned().collect();
        changes.extend(old);
        platforms.extend(old_platforms);
        Live::new(self.release, newer.made, changes, newer.extra, platforms)
    }

    pub fn is_empty(&self) -> bool {
        self.changes.is_empty() && self.extra.lines.lines.is_empty() && self.platforms.is_empty()
    }

    /// The news of a line, ascending by trip and day.
    pub fn of_line(&self, line: u32) -> &[Change] {
        let from = self.changes.partition_point(|c| c.line < line);
        let len = self.changes[from..].partition_point(|c| c.line == line);
        &self.changes[from..from + len]
    }

    pub fn of_trip(&self, line: u32, trip: u32, day: u8) -> Option<&Change> {
        let news = self.of_line(line);
        news.binary_search_by_key(&(trip, day), |c| (c.trip, c.day)).ok().map(|i| &news[i])
    }

    pub fn platform(&self, line: u32, trip: u32, day: u8, pos: u16) -> Option<&str> {
        let key = (line, trip, day, pos);
        let i = self.platforms.binary_search_by_key(&key, |p| (p.0, p.1, p.2, p.3)).ok()?;
        Some(&self.platforms[i].4)
    }

    /// `None`: damaged.
    pub fn read(bytes: &[u8]) -> Option<Live> {
        let mut r = Reader(bytes);
        if r.take(4)? != MAGIC {
            return None;
        }
        let (release, made) = (r.u64()?, r.u64()?);
        let n = r.count()?;
        let mut changes: Vec<Change> = Vec::new();
        let (mut line, mut trip) = (0u32, 0u32);
        for _ in 0..n {
            let step: u32 = r.varint()?.try_into().ok()?;
            if step > 0 {
                trip = 0;
            }
            line = line.checked_add(step)?;
            trip = trip.checked_add(r.varint()?.try_into().ok()?)?;
            let day = r.u8()?;
            let mut steps = Vec::new();
            let (mut pos, mut late) = (0u16, 0i16);
            for _ in 0..r.count()? {
                // bit 0: skipped, bit 1: leaves with another delay than it comes with
                let head = r.varint()?;
                pos = pos.checked_add((head >> 2).try_into().ok()?)?;
                let arrival = late.checked_add(r.signed()?.try_into().ok()?)?;
                let more = if head & 2 != 0 { r.signed()?.try_into().ok()? } else { 0 };
                late = arrival.checked_add(more)?;
                steps.push(Step { pos, arrival, departure: late, skipped: head & 1 != 0 });
            }
            changes.push(Change { line, trip, day, steps });
        }
        let mut platforms = Vec::new();
        let mut line = 0u32;
        for _ in 0..few(r.count()?, &r)? {
            line = line.checked_add(r.varint()?.try_into().ok()?)?;
            let (trip, day) = (r.varint()?.try_into().ok()?, r.u8()?);
            let pos = r.varint()?.try_into().ok()?;
            let n = r.count()?;
            platforms.push((line, trip, day, pos, std::str::from_utf8(r.take(n)?).ok()?.into()));
        }
        Some(Live::new(release, made, changes, LineBlock::read(r.0)?, platforms))
    }

    #[cfg(feature = "write")]
    pub fn write(&self) -> Vec<u8> {
        use owm_store::{put_varint, zigzag};
        let mut out = MAGIC.to_vec();
        out.extend(self.release.to_le_bytes());
        out.extend(self.made.to_le_bytes());
        put_varint(&mut out, self.changes.len() as u64);
        let (mut line, mut trip) = (0, 0);
        for c in &self.changes {
            put_varint(&mut out, (c.line - line) as u64);
            if c.line != line {
                trip = 0;
            }
            put_varint(&mut out, (c.trip - trip) as u64);
            (line, trip) = (c.line, c.trip);
            out.push(c.day);
            put_varint(&mut out, c.steps.len() as u64);
            let (mut pos, mut late) = (0, 0i64);
            for s in &c.steps {
                let more = s.departure as i64 - s.arrival as i64;
                put_varint(
                    &mut out,
                    ((s.pos - pos) as u64) << 2 | ((more != 0) as u64) << 1 | s.skipped as u64,
                );
                put_varint(&mut out, zigzag(s.arrival as i64 - late));
                if more != 0 {
                    put_varint(&mut out, zigzag(more));
                }
                (pos, late) = (s.pos, s.departure as i64);
            }
        }
        put_varint(&mut out, self.platforms.len() as u64);
        let mut line = 0;
        for p in &self.platforms {
            put_varint(&mut out, (p.0 - line) as u64);
            line = p.0;
            put_varint(&mut out, p.1 as u64);
            out.push(p.2);
            put_varint(&mut out, p.3 as u64);
            put_varint(&mut out, p.4.len() as u64);
            out.extend_from_slice(p.4.as_bytes());
        }
        out.extend(self.extra.write());
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn news_come_back_as_they_were_written() {
        let step = |pos, arrival, departure, skipped| Step { pos, arrival, departure, skipped };
        let change = |line, trip, day, steps| Change { line, trip, day, steps };
        let live = Live::new(
            5,
            1000,
            vec![
                change(9, 2, 1, vec![step(3, 5, 4, false), step(8, 4, 4, true)]),
                change(9, 2, 0, vec![]),
                change(4, 70, 2, vec![step(0, -3, 0, false)]),
            ],
            crate::lines::tests::block(crate::EXTRA),
            vec![(9, 2, 1, 8, "12a".into()), (4, 70, 2, 3, "1".into())],
        );
        let bytes = live.write();
        assert_eq!(Live::read(&bytes), Some(live.clone()));
        assert_eq!(live.of_line(9).iter().map(|c| c.day).collect::<Vec<_>>(), [0, 1]);
        assert!(live.of_line(5).is_empty());
        assert!(live.fits(5, 1000 + MAX_AGE) && !live.fits(5, 1001 + MAX_AGE) && !live.fits(6, 1000));
        // news of one trip replace all that was said about it, the others stay
        let none = |changes| Live::new(5, 2000, changes, LineBlock::empty(), Vec::new());
        let on_time = change(9, 2, 1, vec![step(0, 0, 0, false)]);
        let now = live.with(none(vec![on_time.clone()]));
        assert_eq!((now.made, now.of_trip(9, 2, 1), now.platform(9, 2, 1, 8)), (2000, Some(&on_time), None));
        assert_eq!((now.of_line(4), now.platform(4, 70, 2, 3)), (live.of_line(4), Some("1")));
        assert_eq!(live.platform(9, 2, 1, 8), Some("12a"));
        assert_eq!(live.platform(9, 2, 0, 8), None);
        (0..bytes.len()).for_each(|i| assert_eq!(Live::read(&bytes[..i]), None));
    }
}
