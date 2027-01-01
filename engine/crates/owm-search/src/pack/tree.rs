//! Places by the words of their names, for the whole index: a tree over the words' letters.
//!
//! Every pair of a word and a place is stored once. A node of the tree (a prefix) holds its
//! most important pairs (`Shape::node`) that no node above it has; what is left goes down to the
//! next letter. So the best known places of "haupt" are in the nodes "h", "ha", "hau" …, and
//! someone typing the word has loaded all but the last one already.
//!
//! Below a node with few pairs left (`Shape::flat`) there are no more nodes: the rest stands in
//! leaves, each with the words of one range. A word with more places than a leaf takes has them
//! in parts ([`Kind::Part`]): one with the best known ones, the others cut by where they are,
//! because of the five hundred streets called "Feuerbachstraße" the ones near the map are meant.
//!
<<<<<<< HEAD
//! A node's block begins with the entries (key, place, length, CRC) of the blocks right below it,
=======
//! A node's block begins with the entries (key, place, length) of the blocks right below it,
>>>>>>> t3/search-small-tables
//! and of all blocks below a child that has few ([`LISTED`]). So whoever has loaded "hau" knows
//! everything about "haup": one more letter is one round trip. The best known one-letter nodes
//! come with the root. For a word that is pasted there are pages: they list all blocks in the
//! order of their keys, each page with the nodes above its first key, so one page is enough to
//! load a word's nodes at once. Both ways lead to the same blocks ([`Branch`]).
//!
//! The blocks stand in the file from the last key to the first: what is below a node has to be
//! written before the node can name it.
//!
//! Names of a country's own places, or of one kind of place, are words with one more letter in
//! front ([`country_word`], [`kind_word`]).

use std::rc::Rc;

use owm_store::{Link, Reader};

use super::place::{room, string_after};

/// After a word's last letter: before every letter.
pub const END: char = '\0';

/// A word among those of a country's best known places.
pub fn country_word(country: u16, word: &str) -> String {
    let c = char::from_u32(0xE000 + country as u32).unwrap_or(char::REPLACEMENT_CHARACTER);
    format!("{c}{word}")
}

/// A word among those of one kind of place (`KINDS`).
pub fn kind_word(kind: usize, word: &str) -> String {
    let c = char::from_u32(0xF000 + kind as u32).unwrap_or(char::REPLACEMENT_CHARACTER);
    format!("{c}{word}")
}

/// The letters of [`country_word`] and [`kind_word`].
pub fn is_group(c: char) -> bool {
    ('\u{E000}'..'\u{F900}').contains(&c)
}

/// Kinds of places that are searched by their names alone (the apps' airport lookup).
pub const KINDS: [&str; 1] = ["aeroway=aerodrome"];

/// A node with at most so many blocks below it has them all listed in the node above.
pub const LISTED: usize = 12;

/// West, south, east, north in steps of 1/20 degree, rounded outwards.
pub type Around = [i16; 4];
const AROUND: i32 = 500_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Kind {
    /// pairs of the words that start with the key and of the key as a whole word (also those in
    /// the nodes above), the bytes of this branch, and whether it is small ([`LISTED`])
    Node { pairs: u32, exact: u32, bytes: u64, small: bool },
    /// all pairs of the words from the key's one to this one, without those in nodes above
    Leaf { to: String, pairs: u32 },
    /// some of the places of one word. `pairs`: how many the word has; `cut`: the least
    /// important ones aren't in any part; `at`: where these are, or none for the best known ones.
    Part { pairs: u32, cut: bool, at: Option<Around> },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    /// a node: the letters; a leaf: its first word and `END`; a part: the word, `END`, a number
    pub key: String,
    pub kind: Kind,
    pub link: Link,
}

impl Entry {
    /// `before`: where the block of the entry before begins (this one ends there, or further up).
    fn read(r: &mut Reader, last: &str, before: u64, room: &mut usize) -> Option<Entry> {
        let key = string_after(r, last, room)?;
        let kind = r.u8()?;
        let gap = r.varint()?;
        let len: u32 = r.varint()?.try_into().ok()?;
        let at = before.checked_sub(gap)?.checked_sub(len as u64)?;
<<<<<<< HEAD
        let link = Link { at, len, crc: r.u32()? };
=======
        let link = Link { at, len };
>>>>>>> t3/search-small-tables
        let kind = match kind {
            0 | 1 => Kind::Node {
                pairs: r.varint()?.try_into().ok()?,
                exact: r.varint()?.try_into().ok()?,
                bytes: r.varint()?,
                small: kind == 1,
            },
            2 => Kind::Leaf { to: string_after(r, &key, room)?, pairs: r.varint()?.try_into().ok()? },
            4..8 => {
                let pairs = r.varint()?.try_into().ok()?;
                let mut at = [0i16; 4];
                if kind & 2 != 0 {
                    for i in 0..4 {
                        let from = if i < 2 { 0 } else { at[i - 2] as i64 };
                        at[i] = r.signed()?.checked_add(from)?.try_into().ok()?;
                    }
                }
                Kind::Part { pairs, cut: kind & 1 != 0, at: (kind & 2 != 0).then_some(at) }
            }
            _ => return None,
        };
        Some(Entry { key, kind, link })
    }

    #[cfg(feature = "write")]
    fn write(&self, out: &mut Vec<u8>, last: &str, before: u64) {
        use super::place::write::put_after;
        use owm_store::{put_varint, zigzag};
        put_after(out, last, &self.key);
        out.push(match self.kind {
            Kind::Node { small, .. } => small as u8,
            Kind::Leaf { .. } => 2,
            Kind::Part { cut, at, .. } => 4 | cut as u8 | (at.is_some() as u8) << 1,
        });
        put_varint(out, before - self.link.at - self.link.len as u64);
        put_varint(out, self.link.len as u64);
<<<<<<< HEAD
        out.extend_from_slice(&self.link.crc.to_le_bytes());
=======
>>>>>>> t3/search-small-tables
        match &self.kind {
            Kind::Node { pairs, exact, bytes, .. } => {
                put_varint(out, *pairs as u64);
                put_varint(out, *exact as u64);
                put_varint(out, *bytes);
            }
            Kind::Leaf { to, pairs } => {
                put_after(out, &self.key, to);
                put_varint(out, *pairs as u64);
            }
            Kind::Part { pairs, at, .. } => {
                put_varint(out, *pairs as u64);
                for (i, v) in at.iter().flatten().enumerate() {
                    let from = if i < 2 { 0 } else { at.map_or(0, |a| a[i - 2]) };
                    put_varint(out, zigzag(*v as i64 - from as i64));
                }
            }
        }
    }

    /// The word of a part.
    pub fn word(&self) -> &str {
        self.key.split(END).next().unwrap_or("")
    }

    /// Distance from a point to where a part's places are, in km.
    pub fn distance(&self, lon: f64, lat: f64) -> Option<f64> {
        let Kind::Part { at: Some(at), .. } = &self.kind else { return None };
        let [w, s, e, n] = at.map(|v| v as f64 * AROUND as f64 / crate::model::COORD_SCALE);
        // (a damaged box may be the wrong way round)
        (w <= e && s <= n).then(|| crate::search::dist_km(lon, lat, lon.max(w).min(e), lat.max(s).min(n)))
    }

    /// Whether it is the node of the word or of a prefix of it.
    fn is_above(&self, word: &str) -> bool {
        matches!(self.kind, Kind::Node { .. }) && word.starts_with(self.key.as_str())
    }

    /// Whether it may have places of the word, or with `prefix` of words that start with it.
    fn has(&self, word: &str, prefix: bool) -> bool {
        match &self.kind {
            Kind::Node { .. } => prefix && self.key.len() > word.len() && self.key.starts_with(word),
            Kind::Part { .. } => self.word() == word || prefix && self.word().starts_with(word),
            Kind::Leaf { to, .. } => {
                let from = self.word();
                to.as_str() >= word && (from <= word || prefix && from.starts_with(word))
            }
        }
    }
}

/// Reads entries in the order of their keys. `before`: where the first one's block ends, or
/// further up.
pub fn read_entries(r: &mut Reader, mut before: u64) -> Option<Vec<Entry>> {
    let mut out: Vec<Entry> = Vec::new();
    let mut room = room(r.0.len());
    for _ in 0..r.count()? {
        let e = Entry::read(r, out.last().map_or("", |e| &e.key), before, &mut room)?;
        before = e.link.at;
        out.push(e);
    }
    Some(out)
}

<<<<<<< HEAD
=======
/// Bytes that they take in memory, about.
pub fn memory(list: &[Entry]) -> usize {
    let texts = |e: &Entry| match &e.kind {
        Kind::Leaf { to, .. } => e.key.len() + to.len(),
        _ => e.key.len(),
    };
    list.iter().map(|e| size_of::<Entry>() + texts(e)).sum()
}

>>>>>>> t3/search-small-tables
#[cfg(feature = "write")]
pub fn write_entries(out: &mut Vec<u8>, list: &[Entry], mut before: u64) {
    owm_store::put_varint(out, list.len() as u64);
    let mut last = "";
    for e in list {
        e.write(out, last, before);
        (last, before) = (&e.key, e.link.at);
    }
}

/// What a node's block says is below it, and the block's places.
pub fn split(block: &[u8]) -> Option<(&[u8], &[u8])> {
    let mut r = Reader(block);
    let n = r.count()?;
    Some((r.take(n)?, r.0))
}

/// The entries below a node, from the first part of its block.
pub fn below(node: &Entry, bytes: &[u8]) -> Option<Vec<Entry>> {
    if bytes.is_empty() {
        return Some(Vec::new());
    }
    let mut list = read_entries(&mut Reader(bytes), node.link.at)?;
    if node.key.len().saturating_mul(list.len()) > room(bytes.len()) {
        return None;
    }
    // (nodes that are below themselves: whoever follows a word down would never arrive. Each has a block
    // of its own, and it ends before that of the node above.)
    if list.iter().any(|e| e.key.is_empty() || e.link.len == 0) {
        return None;
    }
    for e in &mut list {
        e.key.insert_str(0, &node.key);
        if let Kind::Leaf { to, .. } = &mut e.kind {
            to.insert_str(0, &node.key);
        }
    }
    Some(list)
}

/// A page: the nodes above its first entry, then its entries.
#[derive(Clone, Debug, Default)]
pub struct Page {
    pub above: Vec<Entry>,
    pub entries: Vec<Entry>,
}

impl Page {
    pub fn parse(bytes: &[u8]) -> Option<Page> {
        let mut r = Reader(bytes);
        let mut list = || {
            let before = r.varint()?;
            read_entries(&mut r, before)
        };
        Some(Page { above: list()?, entries: list()? })
    }

<<<<<<< HEAD
=======
    /// Bytes it takes in memory, about.
    pub fn memory(&self) -> usize {
        memory(&self.above) + memory(&self.entries)
    }

>>>>>>> t3/search-small-tables
    #[cfg(feature = "write")]
    pub fn write(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for list in [&self.above, &self.entries] {
            let before = list.first().map_or(0, |e| e.link.at + e.link.len as u64);
            owm_store::put_varint(&mut out, before);
            write_entries(&mut out, list, before);
        }
        out
    }
}

<<<<<<< HEAD
/// The first key of every page, and where it is.
=======
/// The key every page begins with, cut to what tells it from the page before, and where it is: first
/// all keys, then the lengths.
>>>>>>> t3/search-small-tables
#[derive(Clone, Debug, Default)]
pub struct Pages(pub Vec<(String, Link)>);

impl Pages {
    pub fn parse(r: &mut Reader) -> Option<Pages> {
        let mut out: Vec<(String, Link)> = Vec::new();
<<<<<<< HEAD
        let mut at = 0u64;
        let mut room = room(r.0.len());
        for _ in 0..r.count()? {
            let key = string_after(r, out.last().map_or("", |p| &p.0), &mut room)?;
            let len = r.varint()?.try_into().ok()?;
            out.push((key, Link { at, len, crc: r.u32()? }));
            at = at.checked_add(len as u64)?;
=======
        let mut room = room(r.0.len());
        for _ in 0..r.count()? {
            let key = string_after(r, out.last().map_or("", |p| &p.0), &mut room)?;
            out.push((key, Link::default()));
        }
        let mut at = 0u64;
        for (_, link) in &mut out {
            *link = Link { at, len: r.varint()?.try_into().ok()? };
            at = at.checked_add(link.len as u64)?;
>>>>>>> t3/search-small-tables
        }
        Some(Pages(out))
    }

<<<<<<< HEAD
    #[cfg(feature = "write")]
    pub fn write(&self, out: &mut Vec<u8>) {
        owm_store::put_varint(out, self.0.len() as u64);
        let mut last = "";
        for (key, link) in &self.0 {
            super::place::write::put_after(out, last, key);
            owm_store::put_varint(out, link.len as u64);
            out.extend_from_slice(&link.crc.to_le_bytes());
            last = key;
        }
=======
    /// Returns where the lengths begin.
    #[cfg(feature = "write")]
    pub fn write(&self, out: &mut Vec<u8>) -> usize {
        owm_store::put_varint(out, self.0.len() as u64);
        let mut last = "";
        for (key, _) in &self.0 {
            super::place::write::put_after(out, last, key);
            last = key;
        }
        let lengths = out.len();
        self.0.iter().for_each(|(_, link)| owm_store::put_varint(out, link.len as u64));
        lengths
    }

    /// Where the last page ends.
    pub fn end(&self) -> u64 {
        self.0.last().map_or(0, |(_, l)| l.at + l.len as u64)
>>>>>>> t3/search-small-tables
    }

    /// The page a key is on, if there is one that may have it.
    pub fn page_of(&self, key: &str) -> Option<usize> {
        self.0.partition_point(|p| p.0.as_str() <= key).checked_sub(1)
    }

    /// The page of the tree with a word's first entry, and how many after it go on with words
    /// that start with it.
    pub fn of_word(&self, word: &str) -> Option<(usize, usize)> {
        // (a page may begin with the word's leaf or first part)
        let i = self.page_of(&format!("{word}{END}\u{1}"))?;
        Some((i, self.0[i + 1..].iter().take_while(|p| p.0.starts_with(word)).count()))
    }
}

/// Where a word's places are.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Branch {
    /// the nodes of the word and of its prefixes: its most important places
    pub chain: Vec<Entry>,
    /// what stands below. Of a prefix whose node isn't small only the word's own parts, and none
    /// if it is one letter: a node above doesn't list more.
    pub below: Vec<Entry>,
    /// `chain` and `below` have all places of the word
    pub complete: bool,
    /// pairs of the word (with `prefix`: of the words), if a node or part says so
    pub pairs: Option<u32>,
    /// bytes of `below`, also of what it leaves out
    pub bytes: u64,
}

impl Branch {
    /// The same as from the pages, if the root's nodes (`list`) and loaded ones lead to the word.
    /// `below`: what stands below a node, if its block is loaded.
    pub fn from_nodes<E>(
        mut list: Rc<Vec<Entry>>,
        word: &str,
        prefix: bool,
        below: impl Fn(&Entry) -> Result<Option<Rc<Vec<Entry>>>, E>,
    ) -> Result<Option<Branch>, E> {
        let mut chain = Vec::new();
        let mut in_root = true;
        loop {
            // (nodes on the way that stand in one list follow each other downwards)
            let on_the_way = |e: &&Entry| e.is_above(word);
            let Some(node) = list.iter().rfind(on_the_way) else {
                if in_root {
                    return Ok(None);
                }
                break;
            };
            let there = node.key == word;
            let small = matches!(node.kind, Kind::Node { small: true, .. });
            // whether the list has what is below the node (the root's never does)
            if !in_root && (there || small) || there && prefix && !small {
                break;
            }
            chain.extend(list.iter().filter(on_the_way).cloned());
            let Some(below) = below(node)? else { return Ok(None) };
            (list, in_root) = (below, false);
            if there {
                break;
            }
        }
        Ok(Some(Branch::of(chain, &list, word, prefix)))
    }

    /// `chain`: the nodes above `entries` that are on the way to the word.
    fn of(chain: Vec<Entry>, entries: &[Entry], word: &str, prefix: bool) -> Branch {
        let mut b = Branch { chain, complete: true, ..Branch::default() };
        b.chain.extend(entries.iter().filter(|e| e.is_above(word)).cloned());
        let own = b.chain.last().filter(|e| e.key == word);
        if let Some(Entry { kind: Kind::Node { pairs, exact, .. }, .. }) = own {
            b.pairs = Some(if prefix { *pairs } else { *exact });
        }
        b.below = entries.iter().filter(|e| e.has(word, prefix)).cloned().collect();
        b.bytes = b.below.iter().map(|e| e.link.len as u64).sum();
        for e in &b.below {
            if let Kind::Part { pairs, cut, .. } = e.kind {
                b.complete &= !cut;
                if !prefix {
                    b.pairs = Some(pairs);
                }
            }
        }
        if prefix && b.is_large(word) {
            let letters = word.chars().filter(|c| !is_group(*c)).count();
            b.below.retain(|e| letters > 1 && matches!(e.kind, Kind::Part { .. }) && e.word() == word);
            b.complete = false;
            if let Some(Entry { kind: Kind::Node { bytes, .. }, .. }) = b.chain.last() {
                b.bytes = *bytes;
            }
        }
        b
    }

    /// Adds what the next page says.
    pub fn go_on(&mut self, next: Branch) {
        self.complete &= next.complete;
        self.bytes = self.bytes.saturating_add(next.bytes);
        self.below.extend(next.below);
    }

    /// About how many pairs the words have.
    pub fn about(&self) -> u32 {
        let count = |e: &Entry| match e.kind {
            Kind::Leaf { pairs, .. } => pairs,
            // (a word's first part speaks for all)
            Kind::Part { pairs, at: None, .. } => pairs,
            _ => 0,
        };
        self.pairs.unwrap_or_else(|| self.below.iter().map(count).fold(0, u32::saturating_add))
    }

    /// Whether the word's node has more below it than is listed.
    pub fn is_large(&self, word: &str) -> bool {
        self.chain.last().is_some_and(|e| e.key == word && matches!(e.kind, Kind::Node { small: false, .. }))
    }
}

impl Page {
    /// The places of a word, or with `prefix` of the words that start with it, as far as this
    /// page knows them.
    pub fn branch(&self, word: &str, prefix: bool) -> Branch {
        let above = self.above.iter().filter(|e| e.is_above(word)).cloned().collect();
        Branch::of(above, &self.entries, word, prefix)
    }
}

#[cfg(feature = "write")]
pub mod write {
    use super::*;

    /// How the tree is cut into blocks.
    #[derive(Clone, Copy, Debug)]
    pub struct Shape {
        /// pairs in a node
        pub node: usize,
        /// pairs below a node that has no nodes below it, at most
        pub flat: usize,
        /// pairs in a leaf at most
        pub leaf: usize,
        /// pairs in a `Kind::Part`
        pub part: usize,
        /// pairs kept of one word below its node
        pub word: usize,
    }

    /// A pair: the word's number in the sorted list, the place's.
    pub type Pair = (u32, u32);

    /// Builds the tree: entries in the order of their keys, and the places of each one's block.
    /// Their links come later ([`link`]).
    pub struct Builder<'a> {
        words: &'a [String],
        shape: Shape,
        /// a rank per place, the most important first
        rank: &'a dyn Fn(u32) -> u64,
        /// where a place is
        at: &'a dyn Fn(u32) -> (i32, i32),
        /// pairs of the words before each one, and of all at the end
        before: Vec<u32>,
        pub entries: Vec<Entry>,
        pub blocks: Vec<Vec<u32>>,
    }

    /// The entry after each one's branch.
    pub fn ends(entries: &[Entry]) -> Vec<usize> {
        let mut out: Vec<usize> = (1..=entries.len()).collect();
        let mut above: Vec<usize> = Vec::new();
        for i in 0..=entries.len() {
            while let Some(a) = above.pop() {
                if entries.get(i).is_some_and(|e| e.key.starts_with(entries[a].key.as_str())) {
                    above.push(a);
                    break;
                }
                out[a] = i;
            }
            if entries.get(i).is_some_and(|e| matches!(e.kind, Kind::Node { .. })) {
                above.push(i);
            }
        }
        out
    }

    /// The numbers of the entries right below one.
    fn children<'e>(ends: &'e [usize], i: usize) -> impl Iterator<Item = usize> + 'e {
        let next = move |j: usize| (j < ends[i]).then_some(j);
        std::iter::successors(next(i + 1), move |j| next(ends[*j]))
    }

    /// Gives an entry its block's link, and a node what it says about its branch: the last entry
    /// first.
    pub fn link(entries: &mut [Entry], ends: &[usize], i: usize, link: Link) {
        let below: u64 = children(ends, i)
            .map(|j| match entries[j].kind {
                Kind::Node { bytes, .. } => bytes,
                _ => entries[j].link.len as u64,
            })
            .sum();
        entries[i].link = link;
        if let Kind::Node { bytes, small, .. } = &mut entries[i].kind {
            *bytes = below + link.len as u64;
            *small = ends[i] - i - 1 <= LISTED;
        }
    }

    /// The first part of a block: what is below a node, whose entries have their links.
    /// `at`: where the block will stand.
    pub fn below(entries: &[Entry], ends: &[usize], i: usize, at: u64) -> Vec<u8> {
        let mut list: Vec<Entry> = Vec::new();
        let depth = entries[i].key.len();
        for j in children(ends, i) {
            // (what belongs to a child's own word comes first)
            let word = |k: &usize| entries[*k].word() == entries[j].key;
            let to = match entries[j].kind {
                Kind::Node { small: true, .. } => ends[j],
                Kind::Node { .. } => (j + 1..ends[j]).find(|k| !word(k)).unwrap_or(ends[j]),
                _ => j + 1,
            };
            for e in &entries[j..to] {
                let kind = match &e.kind {
                    Kind::Leaf { to, pairs } => Kind::Leaf { to: to[depth..].into(), pairs: *pairs },
                    k => k.clone(),
                };
                list.push(Entry { key: e.key[depth..].into(), kind, link: e.link });
            }
        }
        let mut out = Vec::new();
        if !list.is_empty() {
            write_entries(&mut out, &list, at);
        }
        out
    }

    /// The one-letter nodes with the most places, for the root.
    pub fn top(entries: &[Entry], most: usize) -> Vec<Entry> {
        let one =
            |key: &str| key.chars().count() == 1 || key.chars().count() == 2 && key.starts_with(is_group);
        let mut list: Vec<(u32, &Entry)> = entries
            .iter()
            .filter(|e| one(&e.key))
            .filter_map(|e| match e.kind {
                Kind::Node { pairs, .. } => Some((pairs, e)),
                _ => None,
            })
            .collect();
        list.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.key.cmp(&b.1.key)));
        list.truncate(most);
        let mut list: Vec<Entry> = list.into_iter().map(|e| e.1.clone()).collect();
        list.sort_by(|a, b| a.key.cmp(&b.key));
        list
    }

    impl<'a> Builder<'a> {
        /// `pairs`: sorted, each once.
        pub fn build(
            words: &'a [String],
            shape: Shape,
            rank: &'a dyn Fn(u32) -> u64,
            at: &'a dyn Fn(u32) -> (i32, i32),
            pairs: Vec<Pair>,
        ) -> Self {
            let mut before = vec![0; words.len() + 1];
            for p in &pairs {
                before[p.0 as usize + 1] += 1;
            }
            for i in 0..words.len() {
                before[i + 1] += before[i];
            }
            let mut b = Builder { words, shape, rank, at, before, entries: Vec::new(), blocks: Vec::new() };
            b.branch("", pairs);
            b
        }

        /// How many pairs the words have that are `key`, or start with it.
        fn count(&self, key: &str, prefix: bool) -> u32 {
            let from = self.words.partition_point(|w| w.as_str() < key);
            let fits = |w: &String| if prefix { w.starts_with(key) } else { w == key };
            let to = from + self.words[from..].partition_point(fits);
            self.before[to] - self.before[from]
        }

        /// `pairs`: those of words that start with `key`, without what the nodes above have.
        fn branch(&mut self, key: &str, pairs: Vec<Pair>) {
            let words = self.words;
            let depth = key.len();
            let rest = if key.is_empty() {
                pairs
            } else {
                let rank = self.rank;
                let mut own = pairs.clone();
                own.sort_unstable_by_key(|p| (rank(p.1), p.0));
                own.truncate(self.shape.node);
                let (pairs_, exact) = (self.count(key, true), self.count(key, false));
                self.store(key.into(), Kind::Node { pairs: pairs_, exact, bytes: 0, small: false }, &own);
                own.sort_unstable();
                pairs.into_iter().filter(|p| own.binary_search(p).is_err()).collect()
            };
            // by word where few are left, else by the next letter
            let flat = !key.is_empty() && rest.len() <= self.shape.flat;
            let next = |p: &Pair| words[p.0 as usize][depth..].chars().next().unwrap_or(END);
            let together = |a: &Pair, b: &Pair| if flat { a.0 == b.0 } else { next(a) == next(b) };
            let mut leaf: Vec<Pair> = Vec::new();
            for g in rest.chunk_by(together) {
                let small = g.len() <= self.shape.leaf && !key.is_empty();
                if !small || leaf.len() + g.len() > self.shape.leaf {
                    self.leaf(&std::mem::take(&mut leaf));
                }
                if small {
                    leaf.extend(g);
                } else if flat || next(&g[0]) == END {
                    self.parts(&words[g[0].0 as usize], g.to_vec());
                } else {
                    self.branch(&format!("{key}{}", next(&g[0])), g.to_vec());
                }
            }
            self.leaf(&leaf);
        }

        fn store(&mut self, key: String, kind: Kind, pairs: &[Pair]) {
            let mut places: Vec<u32> = pairs.iter().map(|p| p.1).collect();
            places.sort_unstable();
            places.dedup();
            self.blocks.push(places);
            self.entries.push(Entry { key, kind, link: Link::default() });
        }

        fn leaf(&mut self, pairs: &[Pair]) {
            let words = self.words;
            if let (Some(a), Some(b)) = (pairs.first(), pairs.last()) {
                let key = format!("{}{END}", words[a.0 as usize]);
                let kind = Kind::Leaf { to: words[b.0 as usize].clone(), pairs: pairs.len() as u32 };
                self.store(key, kind, pairs);
            }
        }

        /// The places of one word, too many for a leaf.
        fn parts(&mut self, word: &str, mut pairs: Vec<Pair>) {
            let all = self.count(word, false);
            let rank = self.rank;
            pairs.sort_unstable_by_key(|p| rank(p.1));
            let cut = pairs.len() > self.shape.word;
            pairs.truncate(self.shape.word);
            let rest = pairs.split_off(self.shape.part.min(pairs.len()));
            let mut list = vec![(pairs, None)];
            self.cells(rest, &mut list);
            for (i, (pairs, at)) in list.iter().enumerate() {
                let c = char::from_u32(i as u32 + 1).expect("few parts");
                self.store(format!("{word}{END}{c}"), Kind::Part { pairs: all, cut, at: *at }, pairs);
            }
        }

        /// Cuts places in two across the longer side until a part has them.
        fn cells(&self, mut pairs: Vec<Pair>, out: &mut Vec<(Vec<Pair>, Option<Around>)>) {
            let mut b = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
            for p in &pairs {
                let (lon, lat) = (self.at)(p.1);
                b = [b[0].min(lon), b[1].min(lat), b[2].max(lon), b[3].max(lat)];
            }
            let size = self.shape.part;
            if pairs.len() > size {
<<<<<<< HEAD
                let middle = crate::model::dec_coord(b[1] / 2 + b[3] / 2).to_radians().cos();
                let wide = (b[2] as f64 - b[0] as f64) * middle > b[3] as f64 - b[1] as f64;
=======
                let middle = crate::model::dec_coord(b[1] / 2 + b[3] / 2);
                let across = (b[2] as f64 - b[0] as f64) * crate::angle::cos(middle.to_radians());
                let wide = across > b[3] as f64 - b[1] as f64;
>>>>>>> t3/search-small-tables
                pairs.sort_unstable_by_key(|p| {
                    let (lon, lat) = (self.at)(p.1);
                    (if wide { lon } else { lat }, *p)
                });
                let half = pairs.len().div_ceil(size).div_ceil(2) * size;
                let right = pairs.split_off(half);
                self.cells(pairs, out);
                self.cells(right, out);
            } else if !pairs.is_empty() {
                let up = |v: i32| (v as f64 / AROUND as f64).ceil() as i16;
                let at = [b[0].div_euclid(AROUND) as i16, b[1].div_euclid(AROUND) as i16, up(b[2]), up(b[3])];
                out.push((pairs, Some(at)));
            }
        }
    }

<<<<<<< HEAD
=======
    /// The shortest beginning of `first` that comes after `last`: enough to find the page that begins
    /// with it. Nothing for the first page: whatever comes before its first word is looked for there.
    pub fn after(last: &str, first: &str) -> String {
        let mut cuts = first.char_indices().map(|(i, _)| &first[..i]);
        cuts.find(|k| last.is_empty() || *k > last).unwrap_or(first).to_string()
    }

>>>>>>> t3/search-small-tables
    /// Cuts the entries into pages of about `size` bytes.
    pub fn pages(entries: &[Entry], size: usize) -> Vec<(String, Page)> {
        let mut out: Vec<(String, Page)> = Vec::new();
        let mut above: Vec<Entry> = Vec::new();
        let mut bytes = usize::MAX;
        for e in entries {
            while above.last().is_some_and(|a| !e.key.starts_with(a.key.as_str())) {
                above.pop();
            }
            // (the blocks of one word stay together, and with its node)
            let last = out.last().and_then(|p| p.1.entries.last());
            let same = !matches!(e.kind, Kind::Node { .. }) && last.is_some_and(|l| l.word() == e.word());
            if bytes >= size && !same || out.is_empty() {
<<<<<<< HEAD
                out.push((e.key.clone(), Page { above: above.clone(), entries: Vec::new() }));
=======
                // (whoever looks for a word looks for its first leaf or part)
                let last = last.map_or(String::new(), |l| match &l.kind {
                    Kind::Leaf { to, .. } => format!("{to}{END}\u{1}"),
                    _ => l.key.clone(),
                });
                out.push((after(&last, &e.key), Page { above: above.clone(), entries: Vec::new() }));
>>>>>>> t3/search-small-tables
                bytes = above.len() * 14;
            }
            bytes += 14;
            out.last_mut().expect("a page").1.entries.push(e.clone());
            if matches!(e.kind, Kind::Node { .. }) {
                above.push(e.clone());
            }
        }
        out
    }
}
