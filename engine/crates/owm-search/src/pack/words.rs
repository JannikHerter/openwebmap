//! The words of addresses: how many places have each, and in which areas they are. So "neustadt"
//! after a street that thousands of towns have leads to the areas to look in.
//!
<<<<<<< HEAD
//! Pages of words in alphabetical order; [`Pages`](super::tree::Pages) has the first word of each.
=======
//! Pages of words in alphabetical order; [`Pages`](super::tree::Pages) has what each begins with.
>>>>>>> t3/search-small-tables

use owm_store::Reader;

use super::place::{room, string_after};

/// Areas kept of a word at most, those with the most places.
pub const AREAS: usize = 64;

#[derive(Clone, Debug, PartialEq)]
pub struct Word {
    pub word: String,
    /// places whose address has it
    pub places: u32,
    /// number of an area, and about how many of the places are there (a power of 2), ascending
    pub areas: Vec<(u32, u8)>,
<<<<<<< HEAD
    /// it has more areas than these (a country, a state)
    pub cut: bool,
}

=======
    /// it has more areas than these: the ones with the most places if at least half are there (London),
    /// and else none (a state, or a word of streets only)
    pub cut: bool,
}

impl Word {
    /// Bytes it takes in memory, about, with what counts who holds it.
    pub fn memory(&self) -> usize {
        let areas = self.areas.len() * size_of::<(u32, u8)>();
        size_of::<Word>() + 3 * size_of::<usize>() + self.word.len() + areas
    }
}

>>>>>>> t3/search-small-tables
pub fn parse(bytes: &[u8]) -> Option<Vec<Word>> {
    let mut r = Reader(bytes);
    let mut out: Vec<Word> = Vec::new();
    let mut room = room(bytes.len());
    for _ in 0..r.count()? {
        let word = string_after(&mut r, out.last().map_or("", |w| &w.word), &mut room)?;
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
        super::place::write::put_after(&mut out, last, &w.word);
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
