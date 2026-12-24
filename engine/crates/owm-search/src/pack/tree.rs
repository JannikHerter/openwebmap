//! Places by the words of their names, for the whole index: a tree over the words' letters.
//!
//! Every pair of a word and a place is stored once. A node of the tree (a prefix) holds its
//! most important pairs (`Shape::node`) that no node above it has; what is left goes down to the next
//! letter. So the best known places of "haupt" are in the nodes "h", "ha", "hau", "haup" and
//! "haupt", and someone typing the word has loaded all but the last one already. Where few
//! pairs are left they stand together in one leaf, which may cover several letters.
//!
//! The blocks follow each other in the order of their keys, a node before what is below it.
//! Pages list them (key, length, CRC), each with the nodes above its first key: one page is
//! enough to load a word's nodes at once.
//!
//! Names of a country's own places, or of one kind of place, are words with one more letter in
//! front ([`country_word`], [`kind_word`]).

use owm_store::{Link, Reader};

use super::place::string;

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

/// Kinds of places that are searched by their names alone (the apps' airport lookup).
pub const KINDS: [&str; 1] = ["aeroway=aerodrome"];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Kind {
    /// pairs of the words that start with the key and of the key as a whole word (also those in
    /// the nodes above), and the bytes of this branch
    Node { pairs: u32, exact: u32, bytes: u64 },
    /// all pairs whose next letter is between the key's last one and this one
    Leaf(char),
    /// some of the places of one word, the most important first. `pairs`: how many the word has;
    /// `cut`: the least important ones aren't in any part.
    Part { pairs: u32, cut: bool },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub key: String,
    pub kind: Kind,
    pub link: Link,
}

impl Entry {
    fn read(r: &mut Reader, last: &str, at: Option<u64>) -> Option<Entry> {
        let shared = r.count()?;
        let key = format!("{}{}", last.get(..shared)?, string(r)?);
        let kind = r.u8()?;
        let at = match at {
            Some(at) => at,
            None => r.varint()?,
        };
        let link = Link { at, len: r.varint()?.try_into().ok()?, crc: r.u32()? };
        let kind = match kind {
            0 => Kind::Node {
                pairs: r.varint()?.try_into().ok()?,
                exact: r.varint()?.try_into().ok()?,
                bytes: r.varint()?,
            },
            1 => Kind::Leaf(char::from_u32(r.varint()?.try_into().ok()?)?),
            2 | 3 => Kind::Part { pairs: r.varint()?.try_into().ok()?, cut: kind == 3 },
            _ => return None,
        };
        Some(Entry { key, kind, link })
    }

    #[cfg(feature = "write")]
    pub(crate) fn write(&self, out: &mut Vec<u8>, last: &str, with_at: bool) {
        use owm_store::put_varint;
        let mut shared = 0;
        for (a, b) in self.key.chars().zip(last.chars()) {
            if a != b {
                break;
            }
            shared += a.len_utf8();
        }
        put_varint(out, shared as u64);
        super::place::write::put_string(out, &self.key[shared..]);
        out.push(match self.kind {
            Kind::Node { .. } => 0,
            Kind::Leaf(_) => 1,
            Kind::Part { cut, .. } => 2 + cut as u8,
        });
        if with_at {
            put_varint(out, self.link.at);
        }
        put_varint(out, self.link.len as u64);
        out.extend_from_slice(&self.link.crc.to_le_bytes());
        match self.kind {
            Kind::Node { pairs, exact, bytes } => {
                put_varint(out, pairs as u64);
                put_varint(out, exact as u64);
                put_varint(out, bytes);
            }
            Kind::Leaf(to) => put_varint(out, to as u64),
            Kind::Part { pairs, .. } => put_varint(out, pairs as u64),
        }
    }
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
        let mut page = Page::default();
        for _ in 0..r.count()? {
            let last = page.above.last().map_or("", |e: &Entry| &e.key);
            page.above.push(Entry::read(&mut r, last, None)?);
        }
        let mut at = r.varint()?;
        let n = r.count()?;
        for _ in 0..n {
            let last = page.entries.last().map_or("", |e: &Entry| &e.key);
            let e = Entry::read(&mut r, last, Some(at))?;
            at = at.checked_add(e.link.len as u64)?;
            page.entries.push(e);
        }
        Some(page)
    }

    #[cfg(feature = "write")]
    pub fn write(&self) -> Vec<u8> {
        use owm_store::put_varint;
        let mut out = Vec::new();
        for (list, with_at) in [(&self.above, true), (&self.entries, false)] {
            if !with_at {
                put_varint(&mut out, list.first().map_or(0, |e| e.link.at));
            }
            put_varint(&mut out, list.len() as u64);
            let mut last = "";
            for e in list {
                e.write(&mut out, last, with_at);
                last = &e.key;
            }
        }
        out
    }
}

/// The first key of every page, and where it is.
#[derive(Clone, Debug, Default)]
pub struct Pages(pub Vec<(String, Link)>);

impl Pages {
    pub fn parse(r: &mut Reader) -> Option<Pages> {
        let mut out: Vec<(String, Link)> = Vec::new();
        let mut at = 0u64;
        for _ in 0..r.count()? {
            let shared = r.count()?;
            let key = format!("{}{}", out.last().map_or("", |p| &p.0).get(..shared)?, string(r)?);
            let len = r.varint()?.try_into().ok()?;
            out.push((key, Link { at, len, crc: r.u32()? }));
            at += len as u64;
        }
        Some(Pages(out))
    }

    #[cfg(feature = "write")]
    pub fn write(&self, out: &mut Vec<u8>) {
        use owm_store::put_varint;
        put_varint(out, self.0.len() as u64);
        let mut last = "";
        for (key, link) in &self.0 {
            let mut shared = 0;
            for (a, b) in key.chars().zip(last.chars()) {
                if a != b {
                    break;
                }
                shared += a.len_utf8();
            }
            put_varint(out, shared as u64);
            super::place::write::put_string(out, &key[shared..]);
            put_varint(out, link.len as u64);
            out.extend_from_slice(&link.crc.to_le_bytes());
            last = key;
        }
    }

    /// The page a key is on, if it is in the tree at all.
    pub fn page_of(&self, key: &str) -> Option<usize> {
        self.0.partition_point(|p| p.0.as_str() <= key).checked_sub(1)
    }
}

/// Where a word's places are.
#[derive(Clone, Debug, Default)]
pub struct Branch {
    /// the nodes of the word and of its prefixes: its most important places
    pub chain: Vec<Entry>,
    /// what stands below, as far as it is on this page
    pub below: Vec<Entry>,
    /// (`below` goes on on the next page)
    pub open: bool,
    /// `chain` and `below` (with the next pages) are everything
    pub complete: bool,
    /// pairs of the word (with `prefix`: of the words), if a node or part says so
    pub pairs: Option<u32>,
    /// bytes of `below`, the part on further pages too
    pub bytes: u64,
}

impl Page {
    /// The places of a word, or with `prefix` of the words that start with it.
    pub fn branch(&self, word: &str, prefix: bool, last_page: bool) -> Branch {
        let mut b = Branch { complete: true, ..Branch::default() };
        let mut own = None;
        for e in self.above.iter().chain(&self.entries) {
            if matches!(e.kind, Kind::Node { .. }) && word.starts_with(e.key.as_str()) {
                if e.key == word {
                    own = Some(e);
                }
                b.chain.push(e.clone());
            }
        }
        if let Some(Entry { kind: Kind::Node { pairs, exact, bytes }, link, .. }) = own {
            b.pairs = Some(if prefix { *pairs } else { *exact });
            b.bytes = bytes.saturating_sub(link.len as u64);
        }
        let in_reach = |e: &Entry| -> bool {
            match &e.kind {
                Kind::Node { .. } => prefix && e.key.len() > word.len() && e.key.starts_with(word),
                Kind::Part { .. } => {
                    e.key.starts_with(word) && (prefix || e.key[word.len()..].starts_with(END))
                }
                Kind::Leaf(to) => {
                    let Some(from) = e.key.chars().next_back() else { return false };
                    let parent = &e.key[..e.key.len() - from.len_utf8()];
                    if let Some(rest) = word.strip_prefix(parent) {
                        // the letter that comes next; at the word's end: any, or none
                        match rest.chars().next() {
                            Some(c) => (from..=*to).contains(&c),
                            None => prefix || from == END,
                        }
                    } else {
                        prefix && parent.starts_with(word)
                    }
                }
            }
        };
        for e in self.entries.iter().filter(|e| in_reach(e)) {
            if let Kind::Part { pairs, cut } = e.kind {
                b.complete &= !cut;
                if !prefix {
                    b.pairs = Some(pairs);
                }
            }
            b.below.push(e.clone());
        }
        if own.is_none() || !prefix {
            b.bytes = b.below.iter().map(|e| e.link.len as u64).sum();
        }
        let last = self.entries.last();
        b.open = !last_page && last.is_some_and(|e| e.key.starts_with(word)) && (prefix || own.is_some());
        b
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
        /// pairs of the words before each one, and of all at the end
        before: Vec<u32>,
        pub entries: Vec<Entry>,
        pub blocks: Vec<Vec<u32>>,
    }

    /// Gives the entries their blocks' links, and the nodes the bytes of their branch.
    pub fn link(entries: &mut [Entry], links: &[Link]) {
        let mut above: Vec<usize> = Vec::new();
        for (i, link) in links.iter().enumerate() {
            while above.last().is_some_and(|a| !entries[i].key.starts_with(entries[*a].key.as_str())) {
                above.pop();
            }
            entries[i].link = *link;
            if matches!(entries[i].kind, Kind::Node { .. }) {
                above.push(i);
            }
            for a in &above {
                if let Kind::Node { bytes, .. } = &mut entries[*a].kind {
                    *bytes += link.len as u64;
                }
            }
        }
    }

    impl<'a> Builder<'a> {
        /// `pairs`: sorted, each once.
        pub fn build(words: &'a [String], shape: Shape, rank: &'a dyn Fn(u32) -> u64, pairs: Vec<Pair>) -> Self {
            let mut before = vec![0; words.len() + 1];
            for p in &pairs {
                before[p.0 as usize + 1] += 1;
            }
            for i in 0..words.len() {
                before[i + 1] += before[i];
            }
            let mut b = Builder { words, shape, rank, before, entries: Vec::new(), blocks: Vec::new() };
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
            // the next letter of a pair's word
            let next = |p: &Pair| words[p.0 as usize][depth..].chars().next().unwrap_or(END);
            let mut groups: Vec<(char, Vec<Pair>)> = Vec::new();
            let rest = if key.is_empty() {
                pairs
            } else {
                let rank = self.rank;
                let mut own = pairs.clone();
                own.sort_unstable_by_key(|p| (rank(p.1), p.0));
                own.truncate(self.shape.node);
                let (all, exact) = (self.count(key, true), self.count(key, false));
                self.store(key.into(), Kind::Node { pairs: all, exact, bytes: 0 }, &own);
                own.sort_unstable();
                pairs.into_iter().filter(|p| own.binary_search(p).is_err()).collect()
            };
            for p in rest {
                match groups.last_mut() {
                    Some((c, g)) if *c == next(&p) => g.push(p),
                    _ => groups.push((next(&p), vec![p])),
                }
            }
            let mut leaf: Option<(char, char, Vec<Pair>)> = None;
            for (c, g) in groups {
                let small = g.len() <= self.shape.leaf && !key.is_empty();
                let joins = leaf.as_ref().is_some_and(|l| small && l.2.len() + g.len() <= self.shape.leaf);
                if !joins {
                    if let Some(l) = leaf.take() {
                        self.leaf(key, l);
                    }
                }
                match (&mut leaf, small) {
                    (Some(l), true) => {
                        l.1 = c;
                        l.2.extend(g);
                    }
                    (_, true) => leaf = Some((c, c, g)),
                    (_, false) if c == END => self.parts(key, g),
                    (_, false) => self.branch(&format!("{key}{c}"), g),
                }
            }
            if let Some(l) = leaf {
                self.leaf(key, l);
            }
        }

        fn store(&mut self, key: String, kind: Kind, pairs: &[Pair]) {
            let mut places: Vec<u32> = pairs.iter().map(|p| p.1).collect();
            places.sort_unstable();
            places.dedup();
            self.blocks.push(places);
            self.entries.push(Entry { key, kind, link: Link::default() });
        }

        fn leaf(&mut self, key: &str, (from, to, pairs): (char, char, Vec<Pair>)) {
            self.store(format!("{key}{from}"), Kind::Leaf(to), &pairs);
        }

        /// The places of one word, too many for a leaf.
        fn parts(&mut self, key: &str, mut pairs: Vec<Pair>) {
            let all = self.count(key, false);
            let rank = self.rank;
            pairs.sort_unstable_by_key(|p| rank(p.1));
            let cut = pairs.len() > self.shape.word;
            pairs.truncate(self.shape.word);
            for (i, part) in pairs.chunks(self.shape.part).enumerate() {
                let c = char::from_u32(i as u32 + 1).expect("few parts");
                self.store(format!("{key}{END}{c}"), Kind::Part { pairs: all, cut }, part);
            }
        }
    }

    /// Cuts the entries into pages of about `size` bytes.
    pub fn pages(entries: &[Entry], size: usize) -> Vec<(String, Page)> {
        let mut out: Vec<(String, Page)> = Vec::new();
        let mut above: Vec<Entry> = Vec::new();
        let mut bytes = usize::MAX;
        for e in entries {
            while above.last().is_some_and(|a| !e.key.starts_with(a.key.as_str())) {
                above.pop();
            }
            if bytes >= size {
                out.push((e.key.clone(), Page { above: above.clone(), entries: Vec::new() }));
                bytes = above.len() * 14;
            }
            bytes += 12;
            out.last_mut().expect("a page").1.entries.push(e.clone());
            if matches!(e.kind, Kind::Node { .. }) {
                above.push(e.clone());
            }
        }
        out
    }
}
