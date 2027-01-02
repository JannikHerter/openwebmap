//! What folding needs of Unicode: characters taken apart (NFKD) and combining marks. The usual
//! crate's tables are 80 kB of a search module of 240 (Brotli). These leave out what
//! `text::fold` never asks for (CJK and Hangul stay as they are), and are stored as differences.
//!
//! `unicode.bin` is written from that crate by the test below, which also compares every
//! character there is: `OWM_WRITE_TABLE=1 cargo test -p owm-search unicode`

use std::sync::OnceLock;

use owm_store::Reader;

#[derive(Default)]
struct Table {
    /// first and last character of each range of marks
    marks: Vec<(u32, u32)>,
    /// characters that are taken apart, and where the parts of each end in `parts`
    codes: Vec<u32>,
    ends: Vec<u32>,
    parts: Vec<char>,
}

fn signed(r: &mut Reader) -> Option<i64> {
    let v = r.varint()?;
    Some((v >> 1) as i64 ^ -((v & 1) as i64))
}

impl Table {
    fn parse(bytes: &[u8]) -> Option<Table> {
        let mut r = Reader(bytes);
        let mut t = Table::default();
        let mut at = 0u32;
        for _ in 0..r.count()? {
            let from = at.checked_add(r.varint()?.try_into().ok()?)?;
            at = from.checked_add(r.varint()?.try_into().ok()?)?;
            t.marks.push((from, at));
        }
        let n = r.count()?;
        let mut code = 0u32;
        for _ in 0..n {
            code = code.checked_add(r.varint()?.try_into().ok()?)?;
            t.codes.push(code);
        }
        let mut end = 0u32;
        for _ in 0..n {
            end = end.checked_add(r.varint()?.try_into().ok()?)?;
            t.ends.push(end);
        }
        // each part as the difference to the same part of the character before
        let mut last: Vec<i64> = Vec::new();
        let mut from = 0;
        for end in &t.ends {
            for k in 0..(end - from) as usize {
                if last.len() <= k {
                    last.push(0);
                }
                last[k] = last[k].checked_add(signed(&mut r)?)?;
                t.parts.push(char::from_u32(last[k].try_into().ok()?)?);
            }
            from = *end;
        }
        Some(t)
    }

    fn get() -> &'static Table {
        static TABLE: OnceLock<Table> = OnceLock::new();
        TABLE.get_or_init(|| Table::parse(include_bytes!("unicode.bin")).unwrap_or_default())
    }
}

/// The parts of a character that isn't CJK or Hangul, None if it has none.
pub fn parts(c: char) -> Option<&'static [char]> {
    let t = Table::get();
    let i = t.codes.binary_search(&(c as u32)).ok()?;
    let from = i.checked_sub(1).map_or(0, |before| t.ends[before]);
    t.parts.get(from as usize..t.ends[i] as usize)
}

/// Accents, vowel signs and other marks that belong to the letter before.
pub fn is_combining_mark(c: char) -> bool {
    let c = c as u32;
    // (most characters)
    if c < 0x300 {
        return false;
    }
    let marks = &Table::get().marks;
    let after = marks.partition_point(|m| m.0 <= c);
    after > 0 && c <= marks[after - 1].1
}

#[cfg(test)]
mod tests {
    use unicode_normalization::UnicodeNormalization;
    use unicode_normalization::char::is_combining_mark as is_mark;

    use super::*;

    fn write() -> Vec<u8> {
        let put = |out: &mut Vec<u8>, mut v: u64| {
            while v > 127 {
                out.push(v as u8 | 128);
                v >>= 7;
            }
            out.push(v as u8);
        };
        let mut marks: Vec<(u32, u32)> = Vec::new();
        let mut apart: Vec<(u32, Vec<char>)> = Vec::new();
        for c in '\0'..=char::MAX {
            let code = c as u32;
            if is_mark(c) {
                match marks.last_mut() {
                    Some(m) if m.1 + 1 == code => m.1 = code,
                    _ => marks.push((code, code)),
                }
            }
            let parts: Vec<char> = std::iter::once(c).nfkd().collect();
            if !crate::text::is_cjk(c) && parts != [c] {
                apart.push((code, parts));
            }
        }
        let mut out = Vec::new();
        put(&mut out, marks.len() as u64);
        let mut at = 0;
        for (from, to) in marks {
            put(&mut out, (from - at) as u64);
            put(&mut out, (to - from) as u64);
            at = to;
        }
        put(&mut out, apart.len() as u64);
        let mut last = 0;
        for (code, _) in &apart {
            put(&mut out, (code - last) as u64);
            last = *code;
        }
        apart.iter().for_each(|a| put(&mut out, a.1.len() as u64));
        let mut last = [0i64; 32];
        for (_, parts) in &apart {
            for (last, c) in last.iter_mut().zip(parts) {
                let d = *c as i64 - *last;
                put(&mut out, ((d << 1) ^ (d >> 63)) as u64);
                *last = *c as i64;
            }
        }
        out
    }

    #[test]
    fn the_table_has_what_the_crate_has() {
        let table = write();
        if std::env::var_os("OWM_WRITE_TABLE").is_some() {
            std::fs::write(concat!(env!("CARGO_MANIFEST_DIR"), "/src/unicode.bin"), &table).unwrap();
        }
        let t = Table::parse(&table).expect("it can be read");
        assert!(t.marks.len() > 200 && t.codes.len() > 3000);
        assert!(table == include_bytes!("unicode.bin"), "unicode.bin is old, see the top of unicode.rs");
    }

    #[test]
    fn every_character_is_taken_apart_like_the_crate_does() {
        for c in '\0'..=char::MAX {
            assert_eq!(is_combining_mark(c), is_mark(c), "{c:?}");
            if !crate::text::is_cjk(c) {
                let own = [c];
                let got = parts(c).unwrap_or(&own);
                assert!(std::iter::once(c).nfkd().eq(got.iter().copied()), "{c:?} {got:?}");
            }
        }
    }
}
