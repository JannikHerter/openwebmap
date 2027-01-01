//! Places in a block: everything the ranking and an answer need of them, field by field (so that
//! deflate sees alike bytes together).
//!
//! ```text
//! addresses        only in blocks that don't use an area's table: see `Addresses`
//! places           count, then a column per field
//! ```

use std::cell::{Cell, OnceCell, RefCell};
use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::{Arc, OnceLock};

use owm_store::Reader;

<<<<<<< HEAD
use super::houses::IN_SHEET;
use crate::model::{self, Doc, Info, Names};
=======
use super::TEXT;
use super::houses::IN_SHEET;
use crate::model::{self, Doc, Info, Names};
use crate::sort::sort;
>>>>>>> t3/search-small-tables
use crate::text;

/// Coordinates are stored in steps of 1e-6° (11 cm), the ranking counts in 1e-7°.
pub(crate) const STEP: i32 = 10;
/// Importance is stored in steps of 1/50,000.
pub(crate) const IMPORTANCE: f32 = 50_000.0;

/// Which optional fields a place has.
pub(crate) const HAS_STREET: u8 = 1;
pub(crate) const HAS_NUMBER: u8 = 2;
pub(crate) const HAS_EXTRA: u8 = 4;
pub(crate) const HAS_EXTENT: u8 = 8;
pub(crate) const HAS_POINTS: u8 = 16;
pub(crate) const HAS_HOUSES: u8 = 32;
/// Stands in an area under its rarest word: the copy that is found by its id.
pub(crate) const PRIMARY: u8 = 64;
<<<<<<< HEAD
=======
/// Has more tags than stand here: in its area's `details`.
pub(crate) const HAS_DETAILS: u8 = 128;
>>>>>>> t3/search-small-tables

/// The addresses that the places of a block or an area share. A search loads thousands and shows
/// ten, so words and lists of names are made when somebody asks.
#[derive(Debug, Default)]
pub struct Addresses {
    parts: Vec<PartOf>,
    list: Vec<Address>,
    country_words: Arc<Vec<Vec<String>>>,
    /// words asked for (also as the start of one), and which addresses have them: thousands of places
    /// share an address
    asked: RefCell<Vec<(String, bool, Vec<bool>)>>,
    /// addresses looked at one by one since `asked` is full
    looked: Cell<usize>,
}

/// Words that `Addresses` knows the answer for at most.
const ASKED: usize = 16;

#[derive(Debug, Default)]
struct PartOf {
    names: Keyed,
<<<<<<< HEAD
=======
    /// further words of addresses, folded by the writer (a second time could change them: "Zoeendaal",
    /// "zoendaal", "zondaal")
    folded: bool,
>>>>>>> t3/search-small-tables
    /// as `text::words` makes them
    words: OnceCell<Vec<String>>,
}

impl PartOf {
    fn words(&self) -> &[String] {
<<<<<<< HEAD
        self.words.get_or_init(|| words_of(&self.names))
=======
        self.words.get_or_init(|| match self.folded {
            true => self.names.iter().flat_map(|(_, n)| text::words_folded(n, true)).collect(),
            false => words_of(&self.names),
        })
>>>>>>> t3/search-small-tables
    }
}

#[derive(Debug, Default)]
struct Address {
    /// locality, district, city, county, state, and further words that it is found by: their
    /// place in `parts` + 1 (0: none)
    parts: [u32; 6],
    /// ("": none)
    postcode: String,
    postcode_words: OnceCell<Vec<String>>,
    country: u16,
}

/// Names by the number of their key in `Shared`.
<<<<<<< HEAD
type Keyed = Vec<(u32, String)>;

impl Addresses {
=======
pub(crate) type Keyed = Vec<(u32, String)>;

/// Bytes that names take in memory, about, with their words when somebody asks for those: each has a
/// string, and most are longer than the space that is left for one letter here.
pub(crate) fn names_memory(names: &Keyed) -> usize {
    names.iter().map(|(_, n)| size_of::<(u32, String)>() + 8 * n.len()).sum()
}

/// The same of a list of words, or other texts.
pub fn texts_memory(list: &[String]) -> usize {
    list.iter().map(|t| size_of::<String>() + t.len()).sum()
}

/// … of the places of a block, with their two lists and the table by id, without their addresses.
pub fn places_memory(places: &[Rc<Place>]) -> usize {
    places.iter().map(|p| 64 + p.memory()).sum()
}

/// … and their addresses, if no other block has these.
pub fn addresses_memory(places: &[Rc<Place>]) -> usize {
    places.first().map_or(0, |p| p.table.memory())
}

impl Addresses {
    /// Bytes it takes in memory, about, also for the words asked for.
    pub fn memory(&self) -> usize {
        let parts = self.parts.iter().map(|p| size_of::<PartOf>() + names_memory(&p.names));
        parts.chain(self.list.iter().map(|a| size_of::<Address>() + ASKED + 8 * a.postcode.len())).sum()
    }

>>>>>>> t3/search-small-tables
    fn part(&self, i: u32) -> Option<&PartOf> {
        self.parts.get((i as usize).checked_sub(1)?)
    }

    /// Whether an address has a word (or with `prefix` one that starts with it).
    pub fn has_word(&self, word: &str, prefix: bool) -> bool {
        (0..self.list.len() as u32).any(|i| self.is_in(i, word, prefix))
    }

    /// The same of one address.
    fn is_in(&self, address: u32, word: &str, prefix: bool) -> bool {
        let fits = |w: &String| w == word || prefix && w.starts_with(word);
        let mut asked = self.asked.borrow_mut();
        let known = asked.iter().position(|a| a.1 == prefix && a.0 == word);
        let known = known.unwrap_or_else(|| {
            if asked.len() == ASKED {
                // (the words of earlier letters, or a query with more words than that: to begin anew for
                // each place would cost more than to look)
                self.looked.set(self.looked.get() + 1);
                if self.looked.get() <= ASKED * self.list.len() {
                    return ASKED;
                }
                self.looked.set(0);
                asked.clear();
            }
            // (many addresses share a part)
            let parts: Vec<bool> = self.parts.iter().map(|p| p.words().iter().any(fits)).collect();
            let part = |p: &u32| *p > 0 && parts.get(*p as usize - 1) == Some(&true);
            let has = |a: &Address| a.parts.iter().any(part) || self.has_else(a, &fits);
            let all = self.list.iter().map(has).collect();
            asked.push((word.to_string(), prefix, all));
            asked.len() - 1
        });
        match asked.get(known) {
            Some(a) => a.2.get(address as usize).is_some_and(|has| *has),
            None => self.has(address, &fits),
        }
    }

    fn has(&self, address: u32, fits: &impl Fn(&String) -> bool) -> bool {
        let Some(a) = self.list.get(address as usize) else { return false };
        let mut parts = a.parts.iter().filter_map(|p| self.part(*p));
        parts.any(|p| p.words().iter().any(fits)) || self.has_else(a, fits)
    }

    /// … in its country or postcode.
    fn has_else(&self, a: &Address, fits: &impl Fn(&String) -> bool) -> bool {
        self.country_words.get(a.country as usize).is_some_and(|w| w.iter().any(fits))
            || !a.postcode.is_empty()
                && a.postcode_words.get_or_init(|| postcode_words(&a.postcode)).iter().any(fits)
    }
}

/// How many edits a word is away from another one: `max` at most, or with `typing` one from the
/// start of it.
pub(crate) fn about(typed: &str, word: &str, max: u8, typing: bool) -> Option<usize> {
    // an edit explains one letter that the other word doesn't have (nearly all words fail here)
    let letters = |w: &str| w.chars().fold(0u64, |all, c| all | 1 << (c as u32 % 64));
    let (a, b) = (letters(typed), letters(word));
    if (a & !b).count_ones() > max.max(1) as u32 {
        return None;
    }
    let near = (b & !a).count_ones() <= max as u32;
    let whole = if near { text::edit_distance(typed, word, max as usize, false) } else { None };
    let start = if typing { text::edit_distance(typed, word, 1, true) } else { None };
    whole.into_iter().chain(start).min()
}

fn words_of(names: &Keyed) -> Vec<String> {
    names.iter().flat_map(|(_, n)| text::words(n)).collect()
}

/// The words of a postcode: as written, and in one.
pub fn postcode_words(pc: &str) -> Vec<String> {
    let mut w = text::words(pc);
    w.push(text::norm_postcode(pc));
    w
}

/// A place as it was in a block.
#[derive(Debug)]
pub struct Place {
    pub id: u32,
    pub primary: bool,
    pub doc: Doc,
    /// `Info.h`: its first house and how many
    pub houses: Option<(u64, u32)>,
<<<<<<< HEAD
=======
    /// it has tags that don't stand here (`details.rs`)
    pub has_details: bool,
>>>>>>> t3/search-small-tables
    names: Keyed,
    street: Option<Keyed>,
    number: Option<String>,
    osm: u64,
    extra: Keyed,
    extent: Option<[f64; 4]>,
    points: Vec<[f32; 2]>,
    address: u32,
    table: Rc<Addresses>,
    words: OnceCell<Words>,
}

#[derive(Debug, Default)]
struct Words {
    name: Vec<String>,
    street: Vec<String>,
}

impl Place {
<<<<<<< HEAD
=======
    /// Bytes it takes in memory, about, without its addresses.
    pub fn memory(&self) -> usize {
        size_of::<Place>()
            + names_memory(&self.names)
            + self.number.as_ref().map_or(0, String::len)
            + self.street.as_ref().map_or(0, names_memory)
            // (nobody asks for the words of these)
            + self.extra.iter().map(|(_, v)| size_of::<(u32, String)>() + v.len()).sum::<usize>()
            + self.points.len() * size_of::<[f32; 2]>()
    }

    /// Its address is in this table.
    #[cfg(feature = "write")]
    pub(super) fn is_with(&self, table: &Rc<Addresses>) -> bool {
        Rc::ptr_eq(&self.table, table)
    }

>>>>>>> t3/search-small-tables
    fn words(&self) -> &Words {
        self.words.get_or_init(|| Words {
            name: words_of(&self.names),
            street: self.street.as_ref().map(words_of).unwrap_or_default(),
        })
    }

    /// A word of its names is this one, or starts with it.
    pub fn named(&self, word: &str, prefix: bool) -> bool {
        self.words().name.iter().any(|w| w == word || prefix && w.starts_with(word))
    }

    /// The word is in its names or its address as typed, or within `max` edits a word of its names
    /// (with `typing`: within one edit the start of one).
    pub fn named_about(&self, word: &str, max: u8, typing: bool) -> bool {
        let start = text::prefix_term(word);
        self.named(start, true)
            || self.addressed(start, true)
            || self.words().name.iter().any(|w| about(word, w, max, typing).is_some())
    }

    /// The word is within `max` edits a word of its address.
    pub fn addressed_about(&self, word: &str, max: u8) -> bool {
<<<<<<< HEAD
=======
        if self.doc.flags & model::F_CATEGORY_ONLY != 0 {
            return false;
        }
>>>>>>> t3/search-small-tables
        let fits = |w: &String| about(word, w, max, false).is_some();
        self.words().street.iter().any(fits) || self.table.has(self.address, &fits)
    }

<<<<<<< HEAD
    /// A word of its address is this one, or starts with it.
    pub fn addressed(&self, word: &str, prefix: bool) -> bool {
=======
    /// A word of its address is this one, or starts with it. (One without a name and a number is shown
    /// with its address, but no word finds it.)
    pub fn addressed(&self, word: &str, prefix: bool) -> bool {
        if self.doc.flags & model::F_CATEGORY_ONLY != 0 {
            return false;
        }
>>>>>>> t3/search-small-tables
        let fits = |w: &String| w == word || prefix && w.starts_with(word);
        self.words().street.iter().any(fits) || self.table.is_in(self.address, word, prefix)
    }

<<<<<<< HEAD
    /// Everything about it, as the server's index has it. `None` if the pack is damaged.
    pub fn info(&self, shared: &Shared, parts: &mut Parts) -> Option<Info> {
        let (k, v) = shared.kv(self.doc.kv)?;
        let names = |list: &Keyed, keys: &[String]| -> Option<Names> {
            list.iter().map(|(k, n)| Some((keys.get(*k as usize)?.clone(), n.clone()))).collect()
        };
=======
    /// Everything about it, as the server's index has it, but for the tags that stand elsewhere
    /// (`has_details`). `None` if the pack is damaged.
    pub fn info(&self, shared: &Shared, parts: &mut Parts) -> Option<Info> {
        let (k, v) = shared.kv(self.doc.kv)?;
>>>>>>> t3/search-small-tables
        let address = self.table.list.get(self.address as usize)?;
        let mut a = [0; 5];
        let mut terms = shared.country_terms.get(address.country as usize)?.clone();
        for (to, i) in a.iter_mut().zip(address.parts) {
            if let Some(p) = self.table.part(i) {
                *to = parts.number(names(&p.names, &shared.name_keys)?);
                terms.extend(p.names.iter().map(|(_, n)| text::norm_phrase(n)));
            }
        }
<<<<<<< HEAD
=======
        // (as in the server's `terms.bin`)
        sort(&mut terms);
        terms.dedup();
        let further = self.table.part(address.parts[5]).and_then(|p| p.names.first());
        terms.extend(further.iter().flat_map(|(_, n)| n.split('\n').skip(1)).map(str::to_string));
>>>>>>> t3/search-small-tables
        let postcode = Some(address.postcode.clone()).filter(|p| !p.is_empty());
        Some(Info {
            n: names(&self.names, &shared.name_keys)?,
            s: match &self.street {
                Some(s) => Some(names(s, &shared.name_keys)?),
                None => None,
            },
            hn: self.number.clone(),
            o: match self.osm {
                0 => String::new(),
                v => format!("{}{}", ["N", "W", "R"].get((v & 3) as usize)?, v >> 2),
            },
            k: k.into(),
            v: v.into(),
            a,
            cc: shared.countries.get(address.country as usize)?.to_ascii_uppercase(),
            r: model::rescoring_terms(terms, postcode.as_deref()),
            pc: postcode,
            x: names(&self.extra, &shared.extra_keys)?,
            e: self.extent,
            pts: self.points.clone(),
            h: self.houses,
            ..Info::default()
        })
    }
}

/// The names of address parts by number, for one search. 0 stands for none.
#[derive(Default)]
pub struct Parts {
    names: Vec<Names>,
    numbers: BTreeMap<Names, u32>,
}

impl Parts {
    pub fn number(&mut self, names: Names) -> u32 {
        if names.is_empty() {
            return 0;
        }
        if let Some(n) = self.numbers.get(&names) {
            return *n;
        }
        self.names.push(names.clone());
        let n = self.names.len() as u32;
        self.numbers.insert(names, n);
        n
    }

    pub fn get(&self, number: u32) -> Option<&Names> {
        self.names.get((number as usize).checked_sub(1)?)
    }
}

/// Letters of a kind of name or of a key at most (`Shared`): each place has copies of them.
pub const KEY: usize = 64;

/// What all blocks of an index share.
#[derive(Clone, Debug, Default)]
pub struct Shared {
    /// the kinds of names ("default", "de", "alt", …), each of [`KEY`] bytes at most
    pub name_keys: Vec<String>,
    /// the keys of `Info.x`, as short
    pub extra_keys: Vec<String>,
<<<<<<< HEAD
=======
    /// so many of them, the first ones, stand with the place, the others in `details.rs`
    pub own_keys: usize,
>>>>>>> t3/search-small-tables
    /// "key=value", those that many places have
    pub kv: Vec<String>,
    pub rare: Rare,
    /// country codes, and the folded names by which a place's country is found
    pub countries: Vec<String>,
    pub country_terms: Vec<Vec<String>>,
    pub country_words: Arc<Vec<Vec<String>>>,
}

impl Shared {
    /// A place's key and value by `Doc.kv`.
    pub fn kv(&self, number: u32) -> Option<(&str, &str)> {
        let i = number as usize;
        let kv = self.kv.get(i).map(String::as_str);
        kv.or_else(|| self.rare.get(i.checked_sub(self.kv.len())?))?.split_once('=')
    }
}

/// The other "key=value", as they turn up in blocks: thousands that only a few places have each.
/// Their numbers follow those of `Shared::kv`, and no answer depends on which one gets which.
#[derive(Clone, Debug, Default)]
pub struct Rare {
    // (locks, because the writer's threads share the tables)
    slots: [OnceLock<String>; 16],
    more: OnceLock<Box<Rare>>,
}

/// So many of them are kept: the writer refuses an index with more.
pub const RARE: u32 = 1 << 16;

impl Rare {
    fn get(&self, i: usize) -> Option<&str> {
        match self.slots.get(i) {
            Some(s) => s.get().map(String::as_str),
            None => self.more.get()?.get(i - self.slots.len()),
        }
    }

    /// `None` after [`RARE`] of them: only a damaged pack has so many.
    fn number(&self, kv: &str) -> Option<u32> {
        let there = |s: &OnceLock<String>| s.get_or_init(|| kv.to_string()) == kv;
        let (mut list, mut before) = (self, 0);
        while before < RARE {
            if let Some(i) = list.slots.iter().position(there) {
                return Some(before + i as u32);
            }
            before += list.slots.len() as u32;
            list = list.more.get_or_init(Box::default);
        }
        None
    }
}

pub(crate) fn string(r: &mut Reader) -> Option<String> {
    let n = r.count()?;
    Some(std::str::from_utf8(r.take(n)?).ok()?.to_string())
}

/// Memory that the strings of one block may take which repeat another one or its beginning: a
/// damaged block could do that with a long one for a byte or two each time. (A good one's take about
<<<<<<< HEAD
/// ten times its bytes. The shelf counts bytes, so all that it keeps has a limit too.)
=======
/// ten times its bytes. What it takes in the end is counted: `memory`.)
>>>>>>> t3/search-small-tables
pub(crate) fn room(bytes: usize) -> usize {
    bytes.saturating_mul(64).min(16 << 20)
}

/// Takes the memory of a string from `room`.
pub(crate) fn fits(s: &str, room: &mut usize) -> Option<()> {
    *room = room.checked_sub(s.len() + size_of::<String>())?;
    Some(())
}

/// A string without what it begins with like `last`; takes its memory from `room`.
pub(crate) fn string_after(r: &mut Reader, last: &str, room: &mut usize) -> Option<String> {
    let shared = r.count()?;
    let s = format!("{}{}", last.get(..shared)?, string(r)?);
    fits(&s, room)?;
    Some(s)
}

<<<<<<< HEAD
pub(crate) fn names(r: &mut Reader, keys: &[String]) -> Option<Names> {
    let mut out = Names::new();
    for _ in 0..r.count()? {
        let k = keys.get(r.count()?)?.clone();
        out.insert(k, string(r)?);
=======
pub(crate) fn names(list: &Keyed, keys: &[String]) -> Option<Names> {
    let mut out = Names::new();
    for (k, n) in list {
        out.insert(keys.get(*k as usize)?.clone(), n.clone());
>>>>>>> t3/search-small-tables
    }
    Some(out)
}

/// Names with their keys' numbers; `keys`: how many there are.
<<<<<<< HEAD
fn keyed(r: &mut Reader, keys: usize) -> Option<Keyed> {
=======
pub(crate) fn keyed(r: &mut Reader, keys: usize) -> Option<Keyed> {
>>>>>>> t3/search-small-tables
    let mut out = Vec::new();
    for _ in 0..r.count()? {
        let k = r.count()?;
        if k >= keys {
            return None;
        }
        out.push((k as u32, string(r)?));
    }
    Some(out)
}

/// A table of addresses: the parts' names, then the addresses with their numbers.
pub fn addresses(r: &mut Reader, shared: &Shared) -> Option<Rc<Addresses>> {
    let mut out = Addresses { country_words: shared.country_words.clone(), ..Addresses::default() };
    for _ in 0..r.count()? {
<<<<<<< HEAD
        out.parts.push(PartOf { names: keyed(r, shared.name_keys.len())?, words: OnceCell::new() });
=======
        out.parts.push(PartOf { names: keyed(r, shared.name_keys.len())?, ..PartOf::default() });
>>>>>>> t3/search-small-tables
    }
    for _ in 0..r.count()? {
        let country = r.count()?.try_into().ok()?;
        let mut parts = [0; 6];
        for p in &mut parts {
            *p = r.count()?.try_into().ok()?;
            if *p as usize > out.parts.len() {
                return None;
            }
        }
<<<<<<< HEAD
=======
        if let Some(further) = (parts[5] as usize).checked_sub(1) {
            out.parts[further].folded = true;
        }
>>>>>>> t3/search-small-tables
        out.list.push(Address { parts, postcode: string(r)?, country, ..Address::default() });
    }
    Some(Rc::new(out))
}

/// A coordinate that many steps after `from`.
fn axis_at(from: i64, steps: u64) -> Option<i32> {
    from.checked_add(steps.try_into().ok()?)?.checked_mul(STEP as i64)?.try_into().ok()
}

/// A coordinate stored as the steps from a place's own.
fn beside(at: i32, r: &mut Reader) -> Option<f64> {
    let v = r.signed()?.checked_mul(STEP as i64)?.checked_add(at as i64)?;
    Some(v as f64 / model::COORD_SCALE)
}

/// Places that several searches may hold.
pub(crate) fn counted(places: Vec<Place>) -> Vec<Rc<Place>> {
    places.into_iter().map(Rc::new).collect()
}

/// The places of a block. `first_id`, `table`: the id of the area's first place, its addresses.
pub fn places(r: &mut Reader, shared: &Shared, first_id: u32, table: &Rc<Addresses>) -> Option<Vec<Place>> {
    let n = r.count()?;
    // (a place takes several bytes: a damaged count can't fill the memory)
    if n > r.0.len() {
        return None;
    }
    let has = r.take(n)?;
    let kinds = r.take(n)?;
<<<<<<< HEAD
=======
    let marks = r.take(n)?;
>>>>>>> t3/search-small-tables
    let mut columns = |n: usize| -> Option<Vec<u32>> {
        (0..n).map(|_| r.varint().and_then(|v| v.try_into().ok())).collect()
    };
    let ids = columns(n)?;
    let kv = columns(n)?;
    if kv.iter().any(|kv| *kv as usize > shared.kv.len()) {
        return None;
    }
    let importance = columns(n)?;
    let address = columns(n)?;
    let (lon0, lat0) = (r.signed()?, r.signed()?);
    let mut axis = |from: i64| -> Option<Vec<i32>> { (0..n).map(|_| axis_at(from, r.varint()?)).collect() };
    let (lon, lat) = (axis(lon0)?, axis(lat0)?);
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let country = table.list.get(address[i] as usize)?.country;
        let doc = Doc {
            lon: lon[i],
            lat: lat[i],
            importance: importance[i] as f32 / IMPORTANCE,
            kv: kv[i],
            country,
            kind: kinds[i] & 15,
<<<<<<< HEAD
            flags: kinds[i] >> 4,
=======
            flags: kinds[i] >> 4 | marks[i] << 4,
>>>>>>> t3/search-small-tables
        };
        let id = first_id.checked_add(ids[i])?;
        let primary = has[i] & PRIMARY != 0;
        out.push(Place {
            id,
            primary,
            doc,
            houses: None,
<<<<<<< HEAD
=======
            has_details: has[i] & HAS_DETAILS != 0,
>>>>>>> t3/search-small-tables
            names: Vec::new(),
            street: None,
            number: None,
            osm: 0,
            extra: Vec::new(),
            extent: None,
            points: Vec::new(),
            address: address[i],
            table: table.clone(),
            words: OnceCell::new(),
        });
    }
    // (the number after the last one says that it stands here)
    for p in out.iter_mut().filter(|p| p.doc.kv as usize == shared.kv.len()) {
<<<<<<< HEAD
        p.doc.kv += shared.rare.number(&string(r)?)?;
=======
        // (they stay as long as the pack is open: a search that ends doesn't free them)
        let kv = string(r).filter(|kv| kv.len() <= TEXT)?;
        p.doc.kv += shared.rare.number(&kv)?;
>>>>>>> t3/search-small-tables
    }
    for p in &mut out {
        p.names = keyed(r, shared.name_keys.len())?;
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_STREET != 0) {
        p.street = Some(keyed(r, shared.name_keys.len())?);
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_NUMBER != 0) {
        p.number = Some(string(r)?);
    }
    for p in &mut out {
        p.osm = r.varint()?;
        if p.osm & 3 == 3 {
            return None;
        }
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_EXTRA != 0) {
<<<<<<< HEAD
        p.extra = keyed(r, shared.extra_keys.len())?;
=======
        p.extra = keyed(r, shared.own_keys)?;
>>>>>>> t3/search-small-tables
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_EXTENT != 0) {
        let mut e = [0.0; 4];
        for (i, e) in e.iter_mut().enumerate() {
            *e = beside(if i % 2 == 0 { p.doc.lon } else { p.doc.lat }, r)?;
        }
        p.extent = Some(e);
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_POINTS != 0) {
        for _ in 0..r.count()? {
            let mut at = [0.0; 2];
            for (i, a) in at.iter_mut().enumerate() {
                *a = beside(if i == 0 { p.doc.lon } else { p.doc.lat }, r)? as f32;
            }
            p.points.push(at);
        }
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_HOUSES != 0) {
        let first = r.varint().filter(|h| h >> IN_SHEET <= u32::MAX as u64)?;
        p.houses = Some((first, r.count()?.try_into().ok().filter(|n| *n <= 1 << IN_SHEET)?));
    }
    Some(out)
}

#[cfg(feature = "write")]
pub mod write {
    use std::collections::HashMap;

    use owm_store::{put_varint, zigzag};

    use super::*;

    /// A place for the writer: its address with the parts' names.
    #[derive(Clone, Debug, Default)]
    pub struct Source {
        pub doc: Doc,
        pub info: Info,
        pub address: FullAddress,
    }

    #[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
    pub struct FullAddress {
        pub parts: [Names; 5],
        pub postcode: Option<String>,
        pub country: u16,
        /// further words that the place is found by and that no answer shows, with spaces
        /// between them
        pub more: String,
<<<<<<< HEAD
=======
        /// the towns it names besides its parts (a village's municipality): folded, in the order in which
        /// the ranking takes them out of the query. No answer shows them either.
        pub around: Vec<String>,
    }

    impl FullAddress {
        /// `more` and `around` as they stand in the table of parts: a line each.
        pub fn further(&self) -> String {
            let mut out = self.more.clone();
            for town in &self.around {
                out.push('\n');
                out.push_str(town);
            }
            out
        }
>>>>>>> t3/search-small-tables
    }

    /// A string without what it begins with like `last`.
    pub fn put_after(out: &mut Vec<u8>, last: &str, s: &str) {
        let same = s.chars().zip(last.chars()).take_while(|(a, b)| a == b);
        let shared = same.map(|(a, _)| a.len_utf8()).sum();
        put_varint(out, shared as u64);
        put_string(out, &s[shared..]);
    }

    pub fn put_string(out: &mut Vec<u8>, s: &str) {
        put_varint(out, s.len() as u64);
        out.extend_from_slice(s.as_bytes());
    }

    /// Names by the numbers of their keys.
    pub fn put_names(out: &mut Vec<u8>, names: &Names, keys: &[String]) {
        put_varint(out, names.len() as u64);
        for (k, v) in names {
            let i = keys.iter().position(|x| x == k).expect("a key of the shared table");
            put_varint(out, i as u64);
            put_string(out, v);
        }
    }

<<<<<<< HEAD
=======
    /// Those of a place's tags whose keys have one of these numbers in `Shared::extra_keys`.
    pub fn put_tags(out: &mut Vec<u8>, tags: &Names, shared: &Shared, own: bool) {
        let numbered = |(k, v)| Some((shared.extra_keys.iter().position(|x| x == k)?, v));
        let some = || tags.iter().filter_map(numbered).filter(|(i, _)| (*i < shared.own_keys) == own);
        put_varint(out, some().count() as u64);
        for (i, v) in some() {
            put_varint(out, i as u64);
            put_string(out, v);
        }
    }

    /// Whether a place has tags that stand with it, or (`own`: false) in its area's details.
    pub fn has_tags(p: &Source, shared: &Shared, own: bool) -> bool {
        let (first, others) = shared.extra_keys.split_at(shared.own_keys);
        (if own { first } else { others }).iter().any(|k| p.info.x.contains_key(k))
    }

>>>>>>> t3/search-small-tables
    /// Collects the addresses of a block or an area.
    #[derive(Default)]
    pub struct Table {
        parts: Vec<Names>,
        part_ids: HashMap<Names, usize>,
        list: Vec<([usize; 6], FullAddress)>,
        ids: HashMap<FullAddress, usize>,
    }

    impl Table {
        pub fn add(&mut self, a: &FullAddress) -> usize {
            if let Some(i) = self.ids.get(a) {
                return *i;
            }
            let mut parts = [0; 6];
            // (any key does: `info` leaves these out)
<<<<<<< HEAD
            let more = Names::from_iter((!a.more.is_empty()).then(|| ("default".into(), a.more.clone())));
=======
            let more = Some(a.further()).filter(|s| !s.is_empty());
            let more = Names::from_iter(more.map(|s| ("default".into(), s)));
>>>>>>> t3/search-small-tables
            for (i, p) in a.parts.iter().chain([&more]).enumerate().filter(|(_, p)| !p.is_empty()) {
                parts[i] = *self.part_ids.entry(p.clone()).or_insert_with(|| {
                    self.parts.push(p.clone());
                    self.parts.len()
                });
            }
            self.list.push((parts, a.clone()));
            self.ids.insert(a.clone(), self.list.len() - 1);
            self.list.len() - 1
        }

        /// The number of an address that was added.
        pub fn id(&self, a: &FullAddress) -> usize {
            self.ids[a]
        }

        pub fn write(&self, out: &mut Vec<u8>, shared: &Shared) {
            put_varint(out, self.parts.len() as u64);
            for p in &self.parts {
                put_names(out, p, &shared.name_keys);
            }
            put_varint(out, self.list.len() as u64);
            for (parts, a) in &self.list {
                put_varint(out, a.country as u64);
                for p in parts {
                    put_varint(out, *p as u64);
                }
                put_string(out, a.postcode.as_deref().unwrap_or(""));
            }
        }
    }

    /// Writes places: (id after `first_id`, primary, the place). `address` gives the number of
<<<<<<< HEAD
    /// an address in the table the reader will have.
=======
    /// an address in the table the reader will have. Says where columns of another kind begin, for
    /// `PackWriter::packed_columns`.
>>>>>>> t3/search-small-tables
    pub fn put_places(
        out: &mut Vec<u8>,
        shared: &Shared,
        places: &[(u32, bool, &Source)],
        mut address: impl FnMut(&FullAddress) -> usize,
<<<<<<< HEAD
    ) {
=======
    ) -> Vec<usize> {
        let mut borders = Vec::new();
>>>>>>> t3/search-small-tables
        let all = || places.iter().map(|p| p.2);
        put_varint(out, places.len() as u64);
        for (_, primary, p) in places {
            let mut has = if *primary { PRIMARY } else { 0 };
            for (bit, there) in [
                (HAS_STREET, p.info.s.is_some()),
                (HAS_NUMBER, p.info.hn.is_some()),
<<<<<<< HEAD
                (HAS_EXTRA, !p.info.x.is_empty()),
=======
                (HAS_EXTRA, has_tags(p, shared, true)),
                (HAS_DETAILS, has_tags(p, shared, false)),
>>>>>>> t3/search-small-tables
                (HAS_EXTENT, p.info.e.is_some()),
                (HAS_POINTS, !p.info.pts.is_empty()),
                (HAS_HOUSES, p.info.h.is_some()),
            ] {
                if there {
                    has |= bit;
                }
            }
            out.push(has);
        }
<<<<<<< HEAD
        out.extend(all().map(|p| p.doc.kind | p.doc.flags << 4));
=======
        // (four of the flags stand with the kind, the rarer ones apart: that column packs to nothing)
        out.extend(all().map(|p| p.doc.kind | p.doc.flags << 4));
        out.extend(all().map(|p| p.doc.flags >> 4));
        borders.push(out.len());
>>>>>>> t3/search-small-tables
        for (id, ..) in places {
            put_varint(out, *id as u64);
        }
        for p in all() {
            put_varint(out, p.doc.kv as u64);
        }
        for p in all() {
            put_varint(out, (p.doc.importance.max(0.0) * IMPORTANCE).round() as u64);
        }
        for p in all() {
            put_varint(out, address(&p.address) as u64);
        }
        let step = |v: i32| (v as f64 / STEP as f64).round() as i64;
        let lon0 = all().map(|p| step(p.doc.lon)).min().unwrap_or(0);
        let lat0 = all().map(|p| step(p.doc.lat)).min().unwrap_or(0);
<<<<<<< HEAD
=======
        borders.push(out.len());
>>>>>>> t3/search-small-tables
        put_varint(out, zigzag(lon0));
        put_varint(out, zigzag(lat0));
        for p in all() {
            put_varint(out, (step(p.doc.lon) - lon0) as u64);
        }
        for p in all() {
            put_varint(out, (step(p.doc.lat) - lat0) as u64);
        }
<<<<<<< HEAD
=======
        borders.push(out.len());
>>>>>>> t3/search-small-tables
        for p in all().filter(|p| p.doc.kv as usize == shared.kv.len()) {
            put_string(out, &format!("{}={}", p.info.k, p.info.v));
        }
        for p in all() {
            put_names(out, &p.info.n, &shared.name_keys);
        }
        for s in all().filter_map(|p| p.info.s.as_ref()) {
            put_names(out, s, &shared.name_keys);
        }
        for n in all().filter_map(|p| p.info.hn.as_ref()) {
            put_string(out, n);
        }
<<<<<<< HEAD
=======
        borders.push(out.len());
>>>>>>> t3/search-small-tables
        for p in all() {
            let o = &p.info.o;
            let kind = o.get(..1).and_then(|t| ["N", "W", "R"].iter().position(|x| *x == t));
            let id = o.get(1..).and_then(|n| n.parse::<u64>().ok());
            put_varint(out, kind.zip(id).map_or(0, |(k, n)| n << 2 | k as u64));
        }
<<<<<<< HEAD
        for p in all().filter(|p| !p.info.x.is_empty()) {
            put_names(out, &p.info.x, &shared.extra_keys);
        }
=======
        borders.push(out.len());
        for p in all().filter(|p| has_tags(p, shared, true)) {
            put_tags(out, &p.info.x, shared, true);
        }
        borders.push(out.len());
>>>>>>> t3/search-small-tables
        // from the place's own point as the reader has it
        let own = |p: &Source, i: usize| step(if i.is_multiple_of(2) { p.doc.lon } else { p.doc.lat });
        for (p, e) in all().filter_map(|p| Some((p, p.info.e?))) {
            for (i, v) in e.iter().enumerate() {
                put_varint(out, zigzag(step(model::enc_coord(*v)) - own(p, i)));
            }
        }
        for p in all().filter(|p| !p.info.pts.is_empty()) {
            put_varint(out, p.info.pts.len() as u64);
            for (i, v) in p.info.pts.iter().flat_map(|at| at.iter().enumerate()) {
                put_varint(out, zigzag(step(model::enc_coord(*v as f64)) - own(p, i)));
            }
        }
        for (first, count) in all().filter_map(|p| p.info.h) {
            put_varint(out, first);
            put_varint(out, count as u64);
        }
<<<<<<< HEAD
=======
        borders
>>>>>>> t3/search-small-tables
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_know_their_words_however_many_are_asked_for() {
<<<<<<< HEAD
        let part = |n: String| PartOf { names: vec![(0, n)], words: OnceCell::new() };
=======
        let part = |n: String| PartOf { names: vec![(0, n)], ..PartOf::default() };
>>>>>>> t3/search-small-tables
        let address =
            |i: u32| Address { parts: [i, 0, 0, 0, 0, 0], postcode: format!("10{i}"), ..Address::default() };
        let table = Addresses {
            parts: (1..=40).map(|i| part(format!("Ort{i} am See"))).collect(),
            list: (1..=40).map(address).collect(),
            ..Addresses::default()
        };
        // all words of one address after the other, then the next address: more than are kept
        for i in 0..40 {
            for word in 1..=40 {
                assert_eq!(table.is_in(i, &format!("ort{word}"), false), word == i + 1);
                assert_eq!(table.is_in(i, &format!("10{word}"), false), word == i + 1);
            }
            assert!(table.is_in(i, "se", true) && !table.is_in(i, "se", false));
            assert!(table.asked.borrow().len() <= ASKED);
        }
        assert!(table.has_word("ort4", true) && table.has_word("ort40", false));
        assert!(!table.has_word("ort41", true));
        assert!(!table.is_in(40, "see", false));
    }
}
