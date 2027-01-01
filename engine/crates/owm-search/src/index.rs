//! What the ranking asks an index.
//!
//! Documents are numbered by importance, the most important first: "the first k documents" are
//! the k best known ones.

pub use owm_store::Stop;

use crate::countries::Rules;
use crate::model::{Doc, House, Info, Names, tile};
use crate::search::{TagFilter, Target};
use crate::weights::Weights;

/// An answer, or why there is none (yet).
pub type Answer<T> = Result<T, Stop>;

/// A block of map cells at one zoom level, ends included.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Cells {
    pub z: u32,
    pub x: (u32, u32),
    pub y: (u32, u32),
}

impl Cells {
    /// The (2r+1)² cells around a point.
    pub fn around(lon: f64, lat: f64, z: u32, r: u32) -> Cells {
        let (x, y) = tile(lon, lat, z);
        let max = (1u32 << z) - 1;
        let span = |v: u32| (v.saturating_sub(r), (v + r).min(max));
        Cells { z, x: span(x), y: span(y) }
    }

    /// Every cell (x, y).
    pub fn iter(self) -> impl Iterator<Item = (u32, u32)> {
        (self.x.0..=self.x.1).flat_map(move |x| (self.y.0..=self.y.1).map(move |y| (x, y)))
    }
}

/// Where a word has to be in a document.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Part {
    /// a word of a name starts with it (its first `text::MAX_PREFIX` letters)
    NamePrefix,
    /// it is a word of a name
    NameWord,
    /// a word of a name or of the address starts with it
    Anywhere,
}

/// A word of the query. `same`: other ways to write it, each as a whole word, one of which is
/// as good.
#[derive(Clone, Copy, Debug)]
pub struct Need<'a> {
    pub word: &'a str,
    pub part: Part,
    pub same: &'a [String],
}

/// What a request limits its answers to. All of it has to fit a document.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct Filter {
    /// one of the filters that aren't `Exclude` has to fit (as far as the index knows: the
    /// ranking checks the documents again)
    pub tags: Vec<TagFilter>,
    /// one of these country codes (none: all)
    pub countries: Vec<String>,
    /// one of these kinds (`model::KINDS`; none: all)
    pub layers: Vec<String>,
    /// this country, which the query names
    pub country: Option<String>,
}

/// A question for documents: those that have every word.
#[derive(Clone, Debug)]
pub struct Ask<'a> {
    pub words: Vec<Need<'a>>,
    /// a name has one of the words (`Part::NamePrefix`)
    pub one_in_name: bool,
    /// only streets with house numbers, and the hidden ones too. Else no hidden ones.
    pub streets: bool,
    /// the house number typed with them ("": none). Only a hint where to look first.
    pub number: &'a str,
    pub filter: &'a Filter,
    pub country: Option<&'a str>,
    pub cells: Option<Cells>,
}

/// A word that may have a typo.
#[derive(Clone, Copy, Debug)]
pub struct Typo<'a> {
    pub word: &'a str,
    /// edits allowed, a swap of neighbours is one
    pub max: u8,
    /// it is still being typed: a word that starts within one edit of it fits too
    pub typing: bool,
}

/// Where the typo search looks, one after the other.
#[derive(Clone, Copy, Debug)]
pub struct Pool<'a> {
    pub country: Option<&'a str>,
    pub cells: Option<Cells>,
    pub k: usize,
}

/// A question for documents that have the query's words with typos.
#[derive(Clone, Debug)]
pub struct Typos<'a> {
    /// words too short for a typo, all needed
    pub exact: Vec<Need<'a>>,
    pub words: Vec<Typo<'a>>,
    /// so many of `words` are needed
    pub required: usize,
    /// only streets with house numbers (hidden ones too). A word may then also be in the address
    /// with its typo ("Violierstraat 80 Bruggge").
    pub streets: bool,
    pub filter: &'a Filter,
    /// the first one has no limits: if it finds less than its `k`, the others can't add any
    pub pools: Vec<Pool<'a>>,
}

/// What a word's frequency is counted in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Field {
    NameWord,
    NamePrefix,
    AddressWord,
    AddressPrefix,
}

/// The most important documents that fit a question.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct First {
    /// the most important first
    pub ids: Vec<u32>,
    /// no other document fits
    pub all: bool,
}

/// A place or a house on the map.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Point {
    pub lon: i32,
    pub lat: i32,
    pub target: Target,
}

/// An index of places. `None` stands for something the index doesn't have or can't read; the
/// ranking leaves it out.
pub trait Index {
    /// number of documents
    fn docs(&self) -> u32;
    /// how addresses are written in the index's countries
    fn rules(&self) -> &Rules;
    /// a country's names by its code ("de")
    fn country_names(&self, code: &str) -> Option<&Names>;
    /// the languages it has names in
    fn has_language(&self, lang: &str) -> bool;
    /// a document's country code
    fn country(&self, d: &Doc) -> &str;
    /// a document's OSM key and value
    fn kv(&self, d: &Doc) -> (&str, &str);
    /// a document's importance, comparable between countries
    fn importance(&self, d: &Doc) -> f64;

    fn doc(&self, id: u32) -> Answer<Option<Doc>>;
    /// everything about a document, but for the tags that `details` has
    fn info(&self, id: u32) -> Answer<Option<Info>>;
    /// whether `info` lacks the extra tags with this key, and `details` has them
    fn is_apart(&self, _key: &str) -> bool {
        false
    }
    /// the extra tags that stand apart from a document: only answers and filters need them
    fn details(&self, _id: u32) -> Answer<Names> {
        Ok(Names::new())
    }
    /// whether the answer shall have those too
    fn shows_details(&self) -> bool {
        true
    }
    /// the names of a part of an address (`Info.a`)
    fn part(&self, id: u32) -> Answer<Option<Names>>;

    /// a house number by its index (`Info.h`)
    fn house(&self, i: u64) -> Answer<Option<House>>;
    /// a house's own locality and district
    fn house_parts(&self, i: u64) -> Answer<(Option<Names>, Option<Names>)>;
    /// a house's number as `text::norm_housenumber` writes it
    fn house_number(&self, i: u64) -> Answer<Option<String>>;

    /// whether it can say which documents of an area have a tag, without words to look for
    fn lists(&self, _: &TagFilter) -> bool {
        true
    }
    /// the first `k` documents that fit. An index that only knows the best known ones of a word
    /// may leave out others, and says so (`First::all`).
    fn first_k(&self, ask: &Ask, k: usize) -> Answer<First>;
    /// the first `k` documents of a postcode, written in one word or in these
    fn postcodes(&self, words: &[String], country: Option<&str>, k: usize) -> Answer<Vec<u32>>;
    /// the documents of all pools
    fn typos(&self, ask: &Typos) -> Answer<Vec<u32>>;
    /// the tags of the kind of place that this phrase (`text::norm_phrase`) is the word for, if it is
    /// one (`kinds::of`)
    fn kind_of(&self, norm: &str) -> Answer<Option<String>>;
    /// in how many documents a word (or prefix) is
    fn frequency(&self, field: Field, word: &str) -> Answer<f64>;

    /// adds the points of the cells (x, y0) to (x, y1) at `model::REV_ZOOM`
    fn points(&self, x: u32, y0: u32, y1: u32, out: &mut Vec<Point>) -> Answer<()>;
    /// the code of the country at a point
    fn country_at(&self, lon: f64, lat: f64) -> Answer<Option<String>>;

    fn weights(&self) -> &Weights;
    /// of how many streets with the typed name the houses are looked at, the best ones first
    fn street_quota(&self) -> usize {
        usize::MAX
    }
    /// … but these don't count: their houses came with them
    fn is_at_hand(&self, _street: u32) -> bool {
        false
    }
    /// time is up: leave out what is optional and answer with what there is. On a device a count
    /// of work and no clock, so that an answer doesn't depend on how fast it is.
    fn out_of_time(&self) -> bool {
        false
    }
}
