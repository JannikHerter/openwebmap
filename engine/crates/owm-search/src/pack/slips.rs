//! Words by what is left of them without one letter. A typed word with a slip in it, and the word
//! that was meant, are the same without one letter of each, wherever the slip is:
//!
//! - a letter too much ("buunnik"): the typed word without it is the word
//! - a letter too few ("lndstuhl"): the word without it is the typed one
//! - another letter, or two swapped ("bahnhfo"): both without one letter are the same
//!
//! Two letters count as one where the words don't keep them apart: "ß" is "ss", and "oe" is "o"
//! (`text::words`). Without its "l" Molenweide is "monweide".
//!
//! So a word is listed under itself and under each of these forms, and the typed word is looked
//! up in the same way. A form's hash says in which sheet it is, so all of them are loaded at once.
//! An entry doesn't have the word: it says which letter to put where in the form.
//!
//! ```text
//! sheet: count u16, then bits, the lowest first. For each entry, ascending by check:
//!   check − the one before   Rice code: ones, a zero, `rice(count)` bits
//!   letter's place + 1       5 bits, 0: the form is the word
//!   letter                   5 bits, a to z. 26: "ss", 27: an "e" too, after the letter that
//!                            follows in 5 bits. 31: the character follows in 21 bits
//!   names with the word      3 bits: 0, 1 to 3, 4 to 15, …
//!   an address has it        1 bit
//! ```

/// Letters that a word has. The places of a shorter one are too many, and nobody types longer ones.
const LETTERS: std::ops::RangeInclusive<usize> = 3..=24;
const CHECK: u32 = 18;
const SS: u32 = 26;
const AND_E: u32 = 27;
const OTHER: u32 = 31;

/// A word that may be meant.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Meant {
    pub word: String,
    /// names that have it, about: 4^(n - 1) at least
    pub names: u8,
    pub address: bool,
}

/// What a word is without some letters: where they were + 1 (0: nothing is left out), and they.
type Form = (String, u8, Vec<char>);

fn letters(word: &str) -> Option<Vec<char>> {
    let letters: Vec<char> = word.chars().collect();
    (LETTERS.contains(&letters.len()) && letters.iter().all(|c| c.is_alphabetic())).then_some(letters)
}

/// The word, and what is left of it without each of its letters and those `pairs` of them.
fn without(letters: &[char], pairs: impl Fn(usize) -> bool) -> Vec<Form> {
    let mut out = vec![(letters.iter().collect(), 0, Vec::new())];
    for i in 0..letters.len() {
        let mut leave_out = |n: usize| {
            let rest = letters[..i].iter().chain(&letters[i + n..]).collect();
            out.push((rest, i as u8 + 1, letters[i..i + n].to_vec()));
        };
        // (without either letter of "nn" it is the same)
        if i == 0 || letters[i - 1] != letters[i] {
            leave_out(1);
        }
        if i + 1 < letters.len() && pairs(i) {
            leave_out(2);
        }
    }
    out
}

fn is_ss(l: &[char], i: usize) -> bool {
    l[i] == 's' && l[i + 1] == 's' && (i == 0 || l[i - 1] != 's')
}

/// The forms under which a typed word is looked up.
pub fn typed(word: &str) -> Vec<String> {
    let Some(l) = letters(word) else { return Vec::new() };
    // ("Straje" for Straue, which is "strau")
    without(&l, |i| l[i + 1] == 'e' || is_ss(&l, i)).into_iter().map(|f| f.0).collect()
}

/// FNV-1a, its bits mixed: which sheet, and the check in it.
fn hash(form: &str) -> u64 {
    let h =
        form.bytes().fold(0xcbf2_9ce4_8422_2325, |h: u64, b| (h ^ b as u64).wrapping_mul(0x0100_0000_01b3));
    let h = (h ^ h >> 32).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    h ^ h >> 29
}

fn sheet_of(hash: u64, sheets: u32) -> u32 {
    (((hash >> 32) * sheets as u64) >> 32) as u32
}

/// The sheet that has a form.
pub fn sheet(form: &str, sheets: u32) -> u32 {
    sheet_of(hash(form), sheets)
}

/// Bits of a step between two checks that are written as they are.
fn rice(count: usize) -> u32 {
    CHECK - (count.max(1).ilog2() + 1).min(CHECK)
}

struct Bits<'a>(&'a [u8], usize);

impl Bits<'_> {
    fn take(&mut self, n: u32) -> Option<u32> {
        let mut out = 0;
        for i in 0..n {
            out |= (*self.0.get(self.1 / 8)? as u32 >> (self.1 % 8) & 1) << i;
            self.1 += 1;
        }
        Some(out)
    }
}

/// The words that have a form, from the form's sheet. (Rarely one that is none.)
pub fn find(sheet: &[u8], form: &str) -> Option<Vec<Meant>> {
    let count = u16::from_le_bytes(sheet.get(..2)?.try_into().ok()?) as usize;
    let (mut bits, step) = (Bits(sheet.get(2..)?, 0), rice(count));
    let place_of = |p: usize| p.checked_sub(1).filter(|p| *p <= form.chars().count());
    let wanted = hash(form) as u32 & ((1 << CHECK) - 1);
    let mut check = 0u32;
    let mut out = Vec::new();
    for _ in 0..count {
        let mut high = 0u32;
        while bits.take(1)? == 1 {
            high += 1;
        }
        check = check.checked_add(high.checked_mul(1 << step)?)?.checked_add(bits.take(step)?)?;
        if check > wanted {
            break;
        }
        let place = bits.take(5)? as usize;
        let mut some = |n: u32| Some(char::from(b'a' + bits.take(n)? as u8));
        let left_out: &[char] = &match some(5)? as u32 - 97 {
            SS => vec!['s', 's'],
            AND_E => vec![some(5)?, 'e'],
            OTHER => vec![char::from_u32(bits.take(21)?)?],
            l => vec![char::from(b'a' + l as u8)],
        };
        let (names, address) = (bits.take(3)? as u8, bits.take(1)? == 1);
        if check == wanted {
            let mut word: Vec<char> = form.chars().collect();
            if let Some(at) = place_of(place) {
                word.splice(at..at, left_out.iter().copied());
            }
            out.push(Meant { word: word.into_iter().collect(), names, address });
        }
    }
    Some(out)
}

#[cfg(feature = "write")]
pub mod write {
    use super::{AND_E, CHECK, Meant, OTHER, SS, hash, is_ss, letters, rice, sheet_of, without};

    /// Two letters, among the characters: "ss" as "s", one and an "e" as the capital.
    const PAIR: u32 = 1 << 21;

    /// Bytes of a sheet.
    const SIZE: usize = owm_store::SHEET - 4;

    /// `Meant::names` for so many names.
    pub fn about(names: u32) -> u8 {
        names.checked_ilog2().map_or(0, |n| (n / 2 + 1).min(7) as u8)
    }

    #[derive(Default)]
    struct Bits(Vec<u8>, usize);

    impl Bits {
        fn put(&mut self, v: u32, n: u32) {
            for i in 0..n {
                if self.1.is_multiple_of(8) {
                    self.0.push(0);
                }
                *self.0.last_mut().expect("a byte") |= ((v >> i & 1) as u8) << (self.1 % 8);
                self.1 += 1;
            }
        }
    }

    /// The entries of all sheets, by hash: the form's, then letter, place, names, address.
    pub struct Slips {
        list: Vec<(u64, u32)>,
        pub sheets: u32,
    }

    impl Slips {
        /// `words`: each one once.
        pub fn new(words: impl Iterator<Item = Meant>) -> Slips {
            let mut list = Vec::new();
            for m in words {
                let Some(l) = letters(&m.word) else { continue };
                let folded = |i: usize| {
                    i > 0
                        && matches!(l[i - 1], 'a' | 'o' | 'u')
                        && l[i + 1] == 'e'
                        && l[i].is_ascii_lowercase()
                };
                for (form, place, left_out) in without(&l, |i| folded(i) || is_ss(&l, i)) {
                    let more = (place as u32) << 4 | (m.names as u32) << 1 | m.address as u32;
                    // (the codes of pairs are no characters: they stand above them)
                    let letters = match left_out[..] {
                        [] => 'a' as u32,
                        [c] => c as u32,
                        ['s', 's'] => PAIR | 's' as u32,
                        [c, ..] => PAIR | (c as u32 - 32),
                    };
                    list.push((hash(&form), letters << 9 | more));
                }
            }
            list.sort_unstable();
            // (about 3 bytes an entry; more sheets until the fullest one fits)
            let mut s = Slips { sheets: (list.len() * 3 / SIZE) as u32 + 1, list };
            while (0..s.sheets).any(|i| s.sheet(i).len() > SIZE) {
                s.sheets += s.sheets / 64 + 1;
<<<<<<< HEAD
=======
                // (more sheets don't tell words apart that have the same letters without one)
                assert!(s.sheets as usize <= s.list.len() + 64, "too many words that a slip makes the same");
>>>>>>> t3/search-small-tables
            }
            s
        }

        pub fn entries(&self) -> usize {
            self.list.len()
        }

        pub fn sheet(&self, i: u32) -> Vec<u8> {
            let from = self.list.partition_point(|e| sheet_of(e.0, self.sheets) < i);
            let own = self.list[from..].iter().take_while(|e| sheet_of(e.0, self.sheets) == i);
            let mut own: Vec<(u32, u32)> = own.map(|e| (e.0 as u32 & ((1 << CHECK) - 1), e.1)).collect();
            own.sort_unstable();
            let step = rice(own.len());
            let mut bits = Bits::default();
            let mut last = 0;
            for (check, e) in &own {
                let d = check - last;
                last = *check;
                (0..d >> step).for_each(|_| bits.put(1, 1));
                bits.put(0, 1);
                bits.put(d, step);
                bits.put(e >> 4, 5);
                match e >> 9 {
                    c @ 97..=122 => bits.put(c - 97, 5),
                    c if c == PAIR | 's' as u32 => bits.put(SS, 5),
                    c if c >= PAIR => {
                        bits.put(AND_E, 5);
                        bits.put(c - PAIR - 'A' as u32, 5);
                    }
                    c => {
                        bits.put(OTHER, 5);
                        bits.put(c, 21);
                    }
                }
                bits.put(*e >> 1, 3);
                bits.put(*e, 1);
            }
            let mut out = (own.len() as u16).to_le_bytes().to_vec();
            out.extend(bits.0);
            out
        }
    }
}

#[cfg(all(test, feature = "write"))]
mod tests {
    use super::write::{Slips, about};
    use super::*;

    fn meant(slips: &Slips, typed: &str) -> Vec<String> {
        let mut out: Vec<String> = super::typed(typed)
            .iter()
            .flat_map(|f| find(&slips.sheet(sheet(f, slips.sheets)), f).unwrap())
            .map(|m| m.word)
            .collect();
        out.sort();
        out.dedup();
        out
    }

    #[test]
    fn a_slip_anywhere_leads_to_the_word() {
        let words = [
            "bunnik",
            "landstuhl",
            "eichberg",
            "bahnhof",
            "zürich",
            "москва",
            "a1",
            "maison",
            "molenweide",
            "wankbahnstrasse",
        ];
        let of = |w: &&str| Meant { word: w.to_string(), names: about(5), address: *w == "bunnik" };
        let s = Slips::new(words.iter().map(of));
        for (typed, word) in [
            ("bunnik", "bunnik"),
            ("buunnik", "bunnik"),
            ("lndstuhl", "landstuhl"),
            ("eicbherg", "eichberg"),
            ("wichberg", "eichberg"),
            ("bahnhfo", "bahnhof"),
            ("abhnhof", "bahnhof"),
            ("bahnhog", "bahnhof"),
            ("bahnho", "bahnhof"),
            ("zrich", "zürich"),
            ("мосвка", "москва"),
            // Moenweide, Wankbahnstrßae
            ("monweide", "molenweide"),
            ("wankbahnstrssae", "wankbahnstrasse"),
        ] {
            assert_eq!(meant(&s, typed), [word], "{typed}");
        }
        assert_eq!(meant(&s, "bielefeld"), [""; 0]);
        let found = find(&s.sheet(sheet("bunnik", s.sheets)), "bunnik").unwrap();
        assert_eq!(found, [Meant { word: "bunnik".into(), names: 2, address: true }]);
    }

    #[test]
    fn many_words_and_damaged_sheets() {
        let word = |i: u32| {
            (0..8).map(|k| char::from(b'a' + (i >> (k * 2) & 3) as u8 + k as u8)).collect::<String>()
        };
        let s = Slips::new((0..20_000).map(|i| Meant { word: word(i), names: 1, address: false }));
        assert!(s.sheets > 50);
        for i in (0..20_000).step_by(997) {
            assert!(meant(&s, &word(i)[1..]).contains(&word(i)));
        }
        let sheet = s.sheet(3);
        for i in 0..sheet.len() {
            let mut bad = sheet.clone();
            bad[i] ^= 0x55;
            let _ = find(&bad, "abcdefg");
            let _ = find(&sheet[..i], "abcdefg");
        }
    }
}
