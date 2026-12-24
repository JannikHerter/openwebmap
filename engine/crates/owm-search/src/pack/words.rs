//! The words of addresses: how many places have each, and in which areas they are. So "neustadt"
//! after a street that thousands of towns have leads to the areas to look in.
//!
//! Pages of words in alphabetical order; [`Pages`](super::tree::Pages) has the first word of each.

use owm_store::Reader;

use super::place::string;

/// Areas kept of a word at most, those with the most places.
pub const AREAS: usize = 64;

#[derive(Clone, Debug, PartialEq)]
pub struct Word {
    pub word: String,
    /// places whose address has it
    pub places: u32,
    /// number of an area, and about how many of the places are there (a power of 2), ascending
    pub areas: Vec<(u32, u8)>,
    /// it has more areas than these (a country, a state)
    pub cut: bool,
}

pub fn parse(bytes: &[u8]) -> Option<Vec<Word>> {
    let mut r = Reader(bytes);
    let mut out: Vec<Word> = Vec::new();
    for _ in 0..r.count()? {
        let shared = r.count()?;
        let word = format!("{}{}", out.last().map_or("", |w| &w.word).get(..shared)?, string(&mut r)?);
        let places = r.varint()?.try_into().ok()?;
        let n = r.count()?;
        let (cut, n) = (n & 1 != 0, n >> 1);
        let mut areas = Vec::new();
        let mut last = 0u32;
        for _ in 0..n {
            let v = r.varint()?;
            last = last.checked_add((v >> 4).try_into().ok()?)?;
            areas.push((last, (v & 15) as u8));
        }
        out.push(Word { word, places, areas, cut });
    }
    Some(out)
}

#[cfg(feature = "write")]
pub fn write(words: &[Word]) -> Vec<u8> {
    use owm_store::put_varint;
    let mut out = Vec::new();
    put_varint(&mut out, words.len() as u64);
    let mut last = "";
    for w in words {
        let mut shared = 0;
        for (a, b) in w.word.chars().zip(last.chars()) {
            if a != b {
                break;
            }
            shared += a.len_utf8();
        }
        put_varint(&mut out, shared as u64);
        super::place::write::put_string(&mut out, &w.word[shared..]);
        put_varint(&mut out, w.places as u64);
        put_varint(&mut out, (w.areas.len() as u64) << 1 | w.cut as u64);
        let mut area = 0;
        for (a, n) in &w.areas {
            put_varint(&mut out, ((a - area) as u64) << 4 | (*n).min(15) as u64);
            area = *a;
        }
        last = &w.word;
    }
    out
}
