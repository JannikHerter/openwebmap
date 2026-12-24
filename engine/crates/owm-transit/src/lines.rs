//! What an app shows of a ride: names, colours, destination, and all stops with their times. Lines in blocks of [`LINES`].

use owm_store::Reader;

use crate::block::{CellBlock, Line, few};

/// Lines per block.
pub const LINES: u32 = 16;

/// Numbers of trips that aren't in the timetable start here ([`crate::Live::extra`]).
pub const EXTRA: u32 = 1 << 31;

/// A trip, or a part of one that goes on under another name with the passengers in their seats. Texts by their place in
/// `LineBlock::texts`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Part {
    /// from this stop of the line on
    pub pos: u16,
    pub class: u8,
    /// `RE 1`
    pub name: u32,
    pub agency: u32,
    /// like `FF8800`, or empty
    pub color: u32,
    pub text_color: u32,
    pub sign: u32,
    /// number of the train, if it has one
    pub short: u32,
}

/// Some lines with all of their stops.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LineBlock {
    pub lines: CellBlock,
    pub texts: Vec<String>,
    /// what trips are called; at least one part each
    pub labels: Vec<Vec<Part>>,
    /// the label of each trip, per line
    pub of_trip: Vec<Vec<u32>>,
}

impl LineBlock {
    pub fn empty() -> LineBlock {
        LineBlock { lines: CellBlock::empty(), ..Default::default() }
    }

    pub fn line(&self, number: u32) -> Option<(&Line, &[u32])> {
        let i = self.lines.lines.binary_search_by_key(&number, |l| l.number).ok()?;
        Some((&self.lines.lines[i], self.of_trip.get(i)?))
    }

    pub fn text(&self, i: u32) -> &str {
        self.texts.get(i as usize).map_or("", |t| t)
    }

    /// `None`: damaged.
    pub fn read(bytes: &[u8]) -> Option<LineBlock> {
        let mut r = Reader(bytes);
        let n = r.count()?;
        let mut out = LineBlock { lines: CellBlock::read(r.take(n)?, |_| true)?, ..Default::default() };
        for _ in 0..few(r.count()?, &r)? {
            let n = r.count()?;
            out.texts.push(std::str::from_utf8(r.take(n)?).ok()?.into());
        }
        for _ in 0..few(r.count()?, &r)? {
            let mut parts: Vec<Part> = Vec::new();
            for _ in 0..few(r.count()?, &r)? {
                let (pos, class) = (r.varint()?.try_into().ok()?, r.u8()?);
                let mut text = || r.varint()?.try_into().ok();
                let (name, agency, color) = (text()?, text()?, text()?);
                let (text_color, sign, short) = (text()?, text()?, text()?);
                parts.push(Part { pos, class, name, agency, color, text_color, sign, short });
            }
            if parts.is_empty() {
                return None;
            }
            out.labels.push(parts);
        }
        for l in &out.lines.lines {
            let mut last = 0i64;
            let mut one = || {
                last = last.checked_add(r.signed()?)?;
                (0..out.labels.len() as i64).contains(&last).then_some(last as u32)
            };
            out.of_trip.push(l.trips.iter().map(|_| one()).collect::<Option<_>>()?);
        }
        Some(out)
    }

    #[cfg(feature = "write")]
    pub fn write(&self) -> Vec<u8> {
        use owm_store::{put_varint, zigzag};
        let mut out = Vec::new();
        let lines = self.lines.write();
        put_varint(&mut out, lines.len() as u64);
        out.extend(lines);
        put_varint(&mut out, self.texts.len() as u64);
        for t in &self.texts {
            put_varint(&mut out, t.len() as u64);
            out.extend_from_slice(t.as_bytes());
        }
        put_varint(&mut out, self.labels.len() as u64);
        for parts in &self.labels {
            put_varint(&mut out, parts.len() as u64);
            for p in parts {
                put_varint(&mut out, p.pos as u64);
                out.push(p.class);
                for t in [p.name, p.agency, p.color, p.text_color, p.sign, p.short] {
                    put_varint(&mut out, t as u64);
                }
            }
        }
        for of in &self.of_trip {
            let mut last = 0;
            for l in of {
                put_varint(&mut out, zigzag(*l as i64 - last));
                last = *l as i64;
            }
        }
        out
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::block::{Column, Profiles};

    pub(crate) fn block(number: u32) -> LineBlock {
        let column = |stop, pos, flags| Column { stop, pos, flags };
        let columns = vec![column(0, 0, 1), column(1, 1, 3), column(2, 2, 2)];
        let profiles = Profiles(vec![(0, 0), (5, 6), (12, 12)]);
        let mut line = Line::new(number, 3, 4, 0, columns, profiles);
        line.push(0, 400, 0, 0, 1);
        line.push(1, 430, 0, 0, 1);
        let part = |pos, sign| Part { pos, class: 4, name: 1, sign, ..Default::default() };
        LineBlock {
            lines: CellBlock {
                stops: vec![7, 9, 400],
                change: vec![2; 3],
                walk_first: vec![0; 4],
                lines: vec![line],
                ..Default::default()
            },
            texts: ["", "RE 1", "Aachen", "Köln"].map(String::from).to_vec(),
            labels: vec![vec![part(0, 2)], vec![part(0, 2), part(1, 3)]],
            of_trip: vec![vec![1, 0]],
        }
    }

    #[test]
    fn a_block_comes_back_and_damage_never_panics() {
        let good = block(12).write();
        assert_eq!(LineBlock::read(&good), Some(block(12)));
        for i in 0..good.len() {
            assert_eq!(LineBlock::read(&good[..i]), None);
            for v in [0, 1, 0x7f, 0x80, 0xff] {
                let mut bad = good.clone();
                bad[i] = v;
                let _ = LineBlock::read(&bad);
            }
        }
    }
}
