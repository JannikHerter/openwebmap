//! An opened index directory: the tantivy index and the mmap'd stores (see store.rs).

use std::cell::RefCell;
use std::fs;
use std::io;
use std::path::Path;
use std::sync::Arc;

use memmap2::Mmap;
use tantivy::directory::error::{DeleteError, LockError, OpenReadError, OpenWriteError};
use tantivy::directory::{
    Directory, DirectoryLock, FileHandle, Lock, MmapDirectory, OwnedBytes, WatchCallback, WatchHandle,
    WritePtr,
};
use tantivy::fastfield::Column;
use tantivy::index::SegmentReader;
use tantivy::postings::TermInfo;
use tantivy::query::{BooleanQuery, EnableScoring, Occur, Query};
use tantivy::{DocSet, Index, IndexReader, ReloadPolicy, Searcher, TERMINATED, Term};

use owm_search::weights::Weights;

use crate::ahead::{self, want, want_all};
use crate::batches::{self, Condition, List};
use crate::build::{Fields, register_tokenizer};
use crate::countries::{Rules, country_words};
use crate::dump::Names;
use crate::store::{self, Doc, DocRec, Hn, HnRec, Info, Meta, Rev, Table};
use crate::words::WordLists;

/// Record sizes of a version 2 index (still read, see Engine::open).
const V2_HN_SIZE: usize = 32;
const V2_REV_SIZE: usize = 16;

/// The magic number that info.bin's zstd frames are stored without.
pub const ZSTD_MAGIC: [u8; 4] = 0xFD2F_B528u32.to_le_bytes();

thread_local! {
    /// a decompression context per thread (its ~100 KB are allocated once, not per lookup)
    static DCTX: RefCell<zstd::zstd_safe::DCtx<'static>> = RefCell::new(zstd::zstd_safe::DCtx::create());
}

/// The first key of every so many records of a sorted table. The binary search starts between two of
/// them: on the table itself every step is a page from the disk, a dozen for the largest.
#[derive(Default)]
struct Fence {
    /// records between two keys
    step: usize,
    keys: Vec<u32>,
    /// records of the table
    n: usize,
}

/// Documents that `first_k_checked` looks at together: their details mostly come from the disk.
const CHECKED_AT_ONCE: usize = 32;

/// Bytes of a table between two keys of its fence.
const FENCE: usize = 32 << 10;

impl Fence {
    /// `size`: a record's bytes, its first four are the key.
    fn new(table: Option<&Mmap>, size: usize, n: usize) -> Fence {
        let table = table.map_or(&[][..], |m| &m[..]);
        let step = FENCE / size;
        let firsts =
            || table.chunks(FENCE).take(n.div_ceil(step)).filter_map(|piece| piece.first_chunk::<4>());
        firsts().for_each(|key| want(key));
        Fence { step, keys: firsts().map(|key| u32::from_le_bytes(*key)).collect(), n }
    }

    /// Where the first record is whose key isn't `before` any more: from, and the last it may be.
    fn around(&self, before: impl Fn(u32) -> bool) -> (usize, usize) {
        let k = self.keys.partition_point(|key| before(*key));
        (k.saturating_sub(1) * self.step, (k * self.step).min(self.n))
    }
}

pub struct Engine {
    pub fields: Fields,
    reader: IndexReader,
    /// The ids of each segment's documents. Kept open: opening the column decodes a header per 512
    /// documents of the index, which was most of the work of a search on a large one (it reads
    /// candidates with 8 to 25 queries).
    ids: Vec<Column<u64>>,
    /// the words of names and addresses, for those with a typo
    pub words: Arc<WordLists>,
    docs: Mmap,
    info: Mmap,
    /// info.bin's dictionary (None: compressed without one, e.g. a tiny index)
    info_dict: Option<zstd::zstd_safe::DDict<'static>>,
    hn: Option<Mmap>,
    /// offset of each block of hn.bin, and its end
    hn_blocks: Option<Mmap>,
    hn_streets: Option<Mmap>,
    hn_streets_fence: Fence,
    rev: Option<Mmap>,
    rev_cells: Option<Mmap>,
    rev_cells_fence: Fence,
    /// a version 2 index (JSON info.bin, 32-byte house numbers with hnparts.ids, 16-byte
    /// reverse points)
    v2: bool,
    hn_parts_ids: Option<Mmap>,
    hn_parts: Table,
    terms: Table,
    pub parts: Table,
    pub strings: Table,
    pub meta: Meta,
    pub n_docs: u32,
    /// how addresses are written in the countries of this index
    pub rules: Rules,
    /// per country code: the importance of its median village (0: few villages)
    villages: Vec<f64>,
    /// per `Meta.kv`: a settlement or a part of one
    settlements: Vec<bool>,
    pub weights: Weights,
    /// venue outlines for /inside (venues.rs); empty unless the server loaded a file
    pub venues: crate::venues::Venues,
}

/// The part of a word's documents (in `field`, those of all words) that every query reads: for each
/// 128 documents the last one and a size (5 bytes), which it goes through to skip the others, and the
/// first documents.
pub fn postings_start<'a>(field: &'a [u8], word: &TermInfo) -> &'a [u8] {
    const FIRST: usize = 16 << 10;
    // (a word of millions of documents: a search rarely gets to the end)
    const MOST: usize = 512 << 10;
    let bytes = field.get(word.postings_range.clone()).unwrap_or(&[]);
    &bytes[..bytes.len().min(word.doc_freq as usize / 128 * 5 + FIRST).min(MOST)]
}

/// The median village's importance in the countries where it is highest without bots' articles
/// (0.37 in Switzerland, 0.34 in the Netherlands).
const VILLAGE: f64 = 0.37;
/// This much above its country's median village a place is a city, whose importance is its own.
const CITY: f64 = 0.12;

fn level_importance(imp: f64, median: f64) -> f64 {
    if imp <= median {
        imp * VILLAGE / median
    } else {
        imp - (median - VILLAGE) * (1.0 - (imp - median) / CITY).max(0.0)
    }
}

/// The importance of each country's median village (documents are in importance order).
fn median_villages(searcher: &Searcher, f: &Fields, meta: &Meta, docs: &[u8]) -> Vec<f64> {
    use tantivy::query::TermQuery;
    use tantivy::{Term, schema::IndexRecordOption};
    let term = |t: &str| -> Box<dyn Query> {
        Box::new(TermQuery::new(Term::from_field_text(f.t, t), IndexRecordOption::Basic))
    };
    let median = |cc: &str| -> Option<f64> {
        let q = BooleanQuery::intersection(vec![term("kv:place=village"), term(&format!("cc:{cc}"))]);
        let weight = q.weight(EnableScoring::disabled_from_searcher(searcher)).ok()?;
        let mut ids: Vec<u64> = Vec::new();
        for seg in searcher.segment_readers() {
            let column = seg.fast_fields().u64("id").ok()?;
            let mut scorer = weight.scorer(seg, 1.0).ok()?;
            while scorer.doc() != TERMINATED {
                ids.extend(column.first(scorer.doc()));
                scorer.advance();
            }
        }
        ids.sort_unstable();
        // (too few to say anything: San Marino, Monaco)
        let id = *ids.get(ids.len() / 2).filter(|_| ids.len() >= 30)? as usize;
        Some(DocRec::read(docs.get(id * store::DOC_SIZE..(id + 1) * store::DOC_SIZE)?).importance as f64)
    };
    meta.country_codes.iter().map(|cc| median(cc).unwrap_or(0.0)).collect()
}

/// Kinds of `place` whose importance follows how many languages have an article of each village.
const SETTLEMENTS: [&str; 13] = [
    "place=city",
    "place=town",
    "place=village",
    "place=hamlet",
    "place=isolated_dwelling",
    "place=farm",
    "place=locality",
    "place=municipality",
    "place=borough",
    "place=suburb",
    "place=quarter",
    "place=neighbourhood",
    "boundary=administrative",
];

/// The ranking's weights, changed by `GEOCODER_WEIGHTS="text=0.2,short=0.4"` (for tuning).
fn weights() -> Weights {
    let Ok(changes) = std::env::var("GEOCODER_WEIGHTS") else { return Weights::default() };
    let w = Weights::with(&changes);
    eprintln!("weights: {w:?}");
    w
}

impl Engine {
    pub fn open(dir: &Path) -> io::Result<Engine> {
        let meta: Meta = serde_json::from_slice(&fs::read(dir.join("meta.json"))?)?;
        // version 2 is still read, so that a new image can be deployed before its index is
        // built (the search phase builds with the served image): drop it once every host has
        // built a version 3 index
        if meta.version != store::VERSION && meta.version != 2 {
            return Err(io::Error::other(format!(
                "index version {} (expected {}): rebuild the index",
                meta.version,
                store::VERSION
            )));
        }
        let v2 = meta.version == 2;
        let mmap = MmapDirectory::open_with_madvice(dir.join("tantivy"), tantivy::directory::Advice::Random)
            .map_err(io::Error::other)?;
        let index = Index::open(ReadOnly(mmap)).map_err(io::Error::other)?;
        register_tokenizer(&index);
        let reader = index
            .reader_builder()
            .reload_policy(ReloadPolicy::Manual)
            .try_into()
            .map_err(io::Error::other)?;
        let fields = Fields::new(&index.schema());
        let words = WordLists::open(&index, &[fields.nf, fields.cf]).map_err(io::Error::other)?;
        let words = Arc::new(words);
        let docs = store::map_file(&dir.join("docs.bin"))?.ok_or_else(|| io::Error::other("empty index"))?;
        let info = store::map_file(&dir.join("info.bin"))?.ok_or_else(|| io::Error::other("empty index"))?;
        let bad = |what: String| io::Error::other(format!("index in {} is damaged: {what}", dir.display()));
        if docs.len() % store::DOC_SIZE != 0 || (docs.len() / store::DOC_SIZE) as u64 != meta.docs {
            return Err(bad(format!("docs.bin has {} bytes for {} documents", docs.len(), meta.docs)));
        }
        let n_docs = u32::try_from(meta.docs).map_err(|_| bad("too many documents".into()))?;
        let len = |m: &Option<Mmap>| m.as_ref().map(|m| m.len()).unwrap_or(0) as u64;
        let optional = |name: &str| if v2 { Ok(None) } else { store::map_file(&dir.join(name)) };
        let hn = store::map_file(&dir.join("hn.bin"))?;
        if v2 && len(&hn) != meta.housenumbers * V2_HN_SIZE as u64 {
            return Err(bad(format!(
                "hn.bin has {} bytes for {} house numbers",
                len(&hn),
                meta.housenumbers
            )));
        }
        let hn_blocks = optional("hnblocks.bin")?;
        let n_blocks = meta.housenumbers.div_ceil(store::HN_BLOCK as u64);
        let blocks_end = hn_blocks
            .as_ref()
            .and_then(|m| m.get(m.len().saturating_sub(8)..))
            .and_then(|b| b.try_into().ok())
            .map(u64::from_le_bytes);
        if !v2 && (len(&hn_blocks) != (n_blocks + 1) * 8 || blocks_end != Some(len(&hn))) {
            return Err(bad(format!(
                "hnblocks.bin has {} bytes and ends at {blocks_end:?} for {} house numbers in {} bytes",
                len(&hn_blocks),
                meta.housenumbers,
                len(&hn)
            )));
        }
        let hn_streets = optional("hnstreets.bin")?;
        if !v2 && len(&hn_streets) != meta.hn_streets * store::HN_STREET_SIZE as u64 {
            return Err(bad(format!(
                "hnstreets.bin has {} bytes for {} streets",
                len(&hn_streets),
                meta.hn_streets
            )));
        }
        let hn_parts_ids = if v2 { store::map_file(&dir.join("hnparts.ids")).ok().flatten() } else { None };
        if v2 && hn_parts_ids.is_some() && len(&hn_parts_ids) != meta.housenumbers * 4 {
            return Err(bad(format!(
                "hnparts.ids has {} bytes for {} house numbers",
                len(&hn_parts_ids),
                meta.housenumbers
            )));
        }
        let rev = store::map_file(&dir.join("rev.bin"))?;
        let rev_size = if v2 { V2_REV_SIZE } else { store::REV_SIZE } as u64;
        if len(&rev) != meta.rev_points * rev_size {
            return Err(bad(format!("rev.bin has {} bytes for {} points", len(&rev), meta.rev_points)));
        }
        let rev_cells = optional("revcells.bin")?;
        if !v2 && len(&rev_cells) != (meta.rev_cells + 1) * store::REV_CELL_SIZE as u64 {
            return Err(bad(format!(
                "revcells.bin has {} bytes for {} cells",
                len(&rev_cells),
                meta.rev_cells
            )));
        }
        let dict = if v2 { Vec::new() } else { fs::read(dir.join("info.dict"))? };
        let info_dict = (!dict.is_empty()).then(|| zstd::zstd_safe::DDict::create(&dict));
        if n_docs > 0 {
            let last = DocRec::read(&docs[docs.len() - store::DOC_SIZE..]);
            if last.info_off + last.info_len as u64 != info.len() as u64 {
                return Err(bad(format!(
                    "info.bin has {} bytes, the last document ends at {}",
                    info.len(),
                    last.info_off + last.info_len as u64
                )));
            }
        }
        let villages = median_villages(&reader.searcher(), &fields, &meta, &docs);
        let indexed: u64 = reader.searcher().segment_readers().iter().map(|s| s.num_docs() as u64).sum();
        if indexed != meta.docs {
            return Err(bad(format!("the text index has {indexed} documents, docs.bin {}", meta.docs)));
        }
        let ids = reader
            .searcher()
            .segment_readers()
            .iter()
            .map(|s| s.fast_fields().u64("id"))
            .collect::<tantivy::Result<_>>()
            .map_err(io::Error::other)?;
        Ok(Engine {
            fields,
            reader,
            ids,
            words,
            hn_streets_fence: Fence::new(
                hn_streets.as_ref(),
                store::HN_STREET_SIZE,
                len(&hn_streets) as usize / store::HN_STREET_SIZE,
            ),
            rev_cells_fence: Fence::new(
                rev_cells.as_ref(),
                store::REV_CELL_SIZE,
                (len(&rev_cells) as usize / store::REV_CELL_SIZE).saturating_sub(1),
            ),
            hn,
            hn_blocks,
            hn_streets,
            rev,
            rev_cells,
            info_dict,
            v2,
            hn_parts_ids,
            hn_parts: if v2 {
                Table::open(dir, "hnparts").unwrap_or_else(|_| Table::empty())
            } else {
                Table::open(dir, "hnparts")?
            },
            terms: if v2 { Table::empty() } else { Table::open(dir, "terms")? },
            parts: Table::open(dir, "parts")?,
            strings: Table::open(dir, "strings")?,
            docs,
            info,
            villages,
            settlements: meta.kv.iter().map(|kv| SETTLEMENTS.contains(&kv.as_str())).collect(),
            rules: Rules::of(&meta.country_codes).with_country_words(country_words(&meta)),
            meta,
            n_docs,
            weights: weights(),
            venues: Default::default(),
        })
    }

    pub fn searcher(&self) -> Searcher {
        self.reader.searcher()
    }

    /// A document's record; None for an id outside the index.
    pub fn doc(&self, id: u32) -> Option<DocRec> {
        let at = id as usize * store::DOC_SIZE;
        self.docs.get(at..at + store::DOC_SIZE).map(DocRec::read)
    }

    /// A document's output fields; None if its record points outside info.bin or isn't valid.
    pub fn info(&self, d: &DocRec) -> Option<Info> {
        self.with_terms(self.info_alone(d)?)
    }

    fn info_bytes(&self, d: &DocRec) -> Option<&[u8]> {
        let at = usize::try_from(d.info_off).ok()?;
        self.info.get(at..at.checked_add(d.info_len as usize)?)
    }

    /// `info` without the rescoring terms.
    fn info_alone(&self, d: &DocRec) -> Option<Info> {
        let bytes = self.info_bytes(d)?;
        if self.v2 {
            return serde_json::from_slice(bytes).ok();
        }
        serde_json::from_slice(&self.inflate(bytes)?).ok()
    }

    fn with_terms(&self, mut info: Info) -> Option<Info> {
        if self.v2 {
            return Some(info);
        }
        let terms = match info.t {
            0 => Vec::new(),
            t => serde_json::from_slice(self.terms.get(t as usize - 1)?).ok()?,
        };
        info.r = store::rescoring_terms(terms, info.pc.as_deref());
        Some(info)
    }

    /// Asks the disk for a document's record.
    pub fn want_doc(&self, id: u32) {
        let at = id as usize * store::DOC_SIZE;
        want(self.docs.get(at..at + store::DOC_SIZE).unwrap_or(&[]));
    }

    /// Asks the disk for documents that are about to be read one after the other.
    fn want_infos(&self, ids: &[u32]) {
        let at = |id: u32| id as usize * store::DOC_SIZE;
        want_all(ids, |id| self.docs.get(at(*id)..at(*id) + store::DOC_SIZE).unwrap_or(&[]));
        want_all(ids, |id| self.doc(*id).and_then(|d| self.info_bytes(&d)).unwrap_or(&[]));
    }

    /// `info` of several documents, read side by side. (Their records are in memory.)
    pub fn infos(&self, ids: &[u32]) -> Vec<(u32, Option<Info>)> {
        let docs: Vec<Option<DocRec>> = ids.iter().map(|id| self.doc(*id)).collect();
        docs.iter().flatten().filter_map(|d| self.info_bytes(d)).for_each(want);
        let infos: Vec<Option<Info>> = docs.iter().map(|d| self.info_alone(d.as_ref()?)).collect();
        // what they refer to: first where it is
        let mut refers: Vec<(&Table, usize)> = Vec::new();
        for info in infos.iter().flatten() {
            refers.extend((!self.v2 && info.t > 0).then(|| (&self.terms, info.t as usize - 1)));
            refers.extend(info.a.iter().filter(|a| **a > 0).map(|a| (&self.parts, *a as usize - 1)));
        }
        refers.iter().for_each(|(table, i)| want(table.place(*i).unwrap_or(&[])));
        refers.iter().for_each(|(table, i)| want(table.get(*i).unwrap_or(&[])));
        ids.iter().copied().zip(infos.into_iter().map(|info| self.with_terms(info?))).collect()
    }

    /// Asks the disk for the house numbers of some streets (first and end).
    pub fn want_houses(&self, streets: &[(u64, u64)]) {
        let (Some(hn), Some(blocks)) = (&self.hn, &self.hn_blocks) else { return };
        let places = streets.iter().filter_map(|&(first, end)| {
            let (from, to) = (first as usize / store::HN_BLOCK, (end as usize).div_ceil(store::HN_BLOCK));
            blocks.get(from * 8..to * 8 + 8)
        });
        places.clone().for_each(want);
        streets.iter().for_each(|street| want(self.hn_streets_near(street.0)));
        for place in places {
            let at = |b: Option<&[u8; 8]>| b.map_or(0, |b| u64::from_le_bytes(*b) as usize);
            want(hn.get(at(place.first_chunk())..at(place.last_chunk())).unwrap_or(&[]));
        }
    }

    /// The part of hnstreets.bin that has a house number's street.
    fn hn_streets_near(&self, i: u64) -> &[u8] {
        let (from, to) = self.hn_streets_fence.around(|first| first as u64 <= i);
        self.hn_streets
            .as_ref()
            .and_then(|m| m.get(from * store::HN_STREET_SIZE..to * store::HN_STREET_SIZE))
            .unwrap_or(&[])
    }

    /// Some of the part of revcells.bin that has the map cell of a point.
    pub fn cells_near(&self, lon: f64, lat: f64) -> &[u8] {
        let (x, y) = store::tile(lon, lat, store::REV_ZOOM);
        let cell = store::rev_cell(x, y);
        let (from, to) = self.rev_cells_fence.around(|c| c < cell);
        self.rev_cells
            .as_ref()
            .and_then(|m| m.get(from * store::REV_CELL_SIZE..to * store::REV_CELL_SIZE))
            // (the fence read the first page of each part)
            .and_then(|near| near.get(near.len() / 2..))
            .unwrap_or(&[])
    }

    /// The documents of all words of a term's field, and where the term's are.
    fn postings_of(&self, segment: &SegmentReader, term: &Term) -> Option<(&OwnedBytes, TermInfo)> {
        let info = segment.inverted_index(term.field()).ok()?.get_term_info(term).ok()??;
        Some((self.words.documents(segment.segment_id(), term.field())?, info))
    }

    /// Asks the disk for the start of a word's documents.
    pub fn want_postings(&self, term: &Term) {
        for segment in self.searcher().segment_readers() {
            if let Some((all, info)) = self.postings_of(segment, term) {
                want(postings_start(all, &info));
            }
        }
    }

    /// A document's names only.
    pub fn names(&self, d: &DocRec) -> Option<Names> {
        #[derive(serde::Deserialize)]
        struct Named {
            #[serde(default)]
            n: Names,
        }
        let bytes = self.info_bytes(d)?;
        let named: Named = if self.v2 {
            serde_json::from_slice(bytes).ok()?
        } else {
            serde_json::from_slice(&self.inflate(bytes)?).ok()?
        };
        Some(named.n)
    }

    /// One info.bin record: a zstd frame without its magic number.
    fn inflate(&self, bytes: &[u8]) -> Option<Vec<u8>> {
        let mut src = Vec::with_capacity(bytes.len() + 4);
        src.extend_from_slice(&ZSTD_MAGIC);
        src.extend_from_slice(bytes);
        let size = zstd::zstd_safe::get_frame_content_size(&src).ok()??;
        let mut out = Vec::with_capacity(usize::try_from(size).ok()?);
        DCTX.with(|c| {
            let mut c = c.borrow_mut();
            match &self.info_dict {
                Some(dict) => c.decompress_using_ddict(&mut out, &src, dict),
                None => c.decompress(&mut out, &src),
            }
        })
        .ok()?;
        Some(out)
    }

    fn hn_rec(&self, i: u64) -> Option<HnRec> {
        let (hn, blocks) = (self.hn.as_ref()?, self.hn_blocks.as_ref()?);
        let i = usize::try_from(i).ok()?;
        let b = i / store::HN_BLOCK;
        let off = |k: usize| {
            blocks.get(k * 8..k * 8 + 8).map(|x| u64::from_le_bytes(x.try_into().unwrap()) as usize)
        };
        store::unpack_hn(hn.get(off(b)?..off(b + 1)?)?, i % store::HN_BLOCK)
    }

    pub fn hn(&self, i: u64) -> Option<Hn> {
        if self.v2 {
            let at = usize::try_from(i).ok()?.checked_mul(V2_HN_SIZE)?;
            let b = self.hn.as_ref()?.get(at..at + V2_HN_SIZE)?;
            let u32_at = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap());
            return Some(Hn {
                lon: u32_at(0) as i32,
                lat: u32_at(4) as i32,
                osm: u64::from_le_bytes(b[8..16].try_into().unwrap()),
                hn: b[16..24].try_into().unwrap(),
                postcode: u32_at(24),
                street: u32_at(28),
                parts: self.hn_parts_id(i),
            });
        }
        let r = self.hn_rec(i)?;
        let mut hn = [0u8; 8];
        if r.hn[0] == 0xFF {
            // a longer house number: inline here too when it fits (as Hn.hn always had it)
            let id = u32::from_le_bytes([r.hn[1], r.hn[2], r.hn[3], 0]);
            match self.strings.get(id as usize) {
                Some(s) if s.len() <= 8 => hn[..s.len()].copy_from_slice(s),
                _ => {
                    hn[0] = 0xFF;
                    hn[1..5].copy_from_slice(&id.to_le_bytes());
                }
            }
        } else {
            hn[..4].copy_from_slice(&r.hn);
        }
        Some(Hn {
            lon: r.lon,
            lat: r.lat,
            osm: r.osm,
            hn,
            postcode: r.postcode,
            street: self.hn_street(i).unwrap_or(u32::MAX),
            parts: r.parts,
        })
    }

    /// The normalized house number of an hn.bin record (for the binary search in a street's
    /// numbers, without looking up the street).
    pub fn hn_norm(&self, i: u64) -> Option<String> {
        if self.v2 {
            return self.hn(i).map(|h| crate::text::norm_housenumber(&self.hn_text(&h)));
        }
        let r = self.hn_rec(i)?;
        let text = if r.hn[0] == 0xFF {
            self.strings.get_str(u32::from_le_bytes([r.hn[1], r.hn[2], r.hn[3], 0]) as usize).unwrap_or("")
        } else {
            let end = r.hn.iter().position(|b| *b == 0).unwrap_or(4);
            std::str::from_utf8(&r.hn[..end]).unwrap_or("")
        };
        Some(crate::text::norm_housenumber(text))
    }

    /// The street document of a house number: hnstreets.bin holds the first house number of
    /// each street, in order.
    fn hn_street(&self, i: u64) -> Option<u32> {
        let m = self.hn_streets.as_ref()?;
        let rec = |k: usize| {
            let b = &m[k * store::HN_STREET_SIZE..(k + 1) * store::HN_STREET_SIZE];
            (
                u32::from_le_bytes(b[0..4].try_into().unwrap()) as u64,
                u32::from_le_bytes(b[4..8].try_into().unwrap()),
            )
        };
        // the last street whose first number is <= i
        let (mut lo, mut hi) = self.hn_streets_fence.around(|first| first as u64 <= i);
        while lo < hi {
            let mid = (lo + hi) / 2;
            if rec(mid).0 <= i { lo = mid + 1 } else { hi = mid }
        }
        (lo > 0).then(|| rec(lo - 1).1)
    }

    /// The reverse points of the cells (x, ya) to (x, yb), in rev.bin's order.
    pub fn rev_column(&self, x: u32, ya: u32, yb: u32) -> Box<dyn Iterator<Item = Rev> + '_> {
        let (start, end) = (store::rev_cell(x, ya), store::rev_cell(x, yb));
        if self.v2 {
            let rev: &[u8] = self.rev.as_deref().unwrap_or(&[]);
            let n = rev.len() / V2_REV_SIZE;
            let rec = move |i: usize| {
                let b = &rev[i * V2_REV_SIZE..(i + 1) * V2_REV_SIZE];
                let u32_at = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap());
                Rev { cell: u32_at(0), lon: u32_at(4) as i32, lat: u32_at(8) as i32, r: u32_at(12) }
            };
            let (mut lo, mut hi) = (0usize, n);
            while lo < hi {
                let mid = (lo + hi) / 2;
                if rec(mid).cell < start { lo = mid + 1 } else { hi = mid }
            }
            return Box::new((lo..n).map(rec).take_while(move |r| r.cell <= end));
        }
        let (rev, cells): (&[u8], &[u8]) = match (&self.rev, &self.rev_cells) {
            (Some(r), Some(c)) => (&r[..], &c[..]),
            _ => (&[], &[]),
        };
        // (the end record makes `cell(k + 1)` valid for every cell)
        let n = (cells.len() / store::REV_CELL_SIZE).saturating_sub(1);
        let cell = move |k: usize| {
            store::read_rev_cell(&cells[k * store::REV_CELL_SIZE..(k + 1) * store::REV_CELL_SIZE])
        };
        let (mut lo, mut hi) = self.rev_cells_fence.around(|c| c < start);
        if ahead::cold() {
            want(&cells[lo * store::REV_CELL_SIZE..hi * store::REV_CELL_SIZE]);
        }
        while lo < hi {
            let mid = (lo + hi) / 2;
            if cell(mid).0 < start { lo = mid + 1 } else { hi = mid }
        }
        Box::new((lo..n).map_while(move |k| (cell(k).0 <= end).then_some(k)).flat_map(move |k| {
            let (c, first, lon0, lat0) = cell(k);
            let next = cell(k + 1).1;
            (first as usize..next as usize).map(move |i| {
                store::read_rev(&rev[i * store::REV_SIZE..(i + 1) * store::REV_SIZE], c, lon0, lat0)
            })
        }))
    }

    /// id + 1 in hnparts of a house number's own [locality, district] (0 = none).
    fn hn_parts_id(&self, i: u64) -> u32 {
        if self.v2 {
            let at = i as usize * 4;
            return self
                .hn_parts_ids
                .as_ref()
                .and_then(|m| m.get(at..at + 4))
                .map(|b| u32::from_le_bytes(b.try_into().unwrap()))
                .unwrap_or(0);
        }
        self.hn_rec(i).map(|r| r.parts).unwrap_or(0)
    }

    /// The house number of an hn.bin record as written in OSM.
    pub fn hn_text(&self, h: &Hn) -> String {
        if h.hn[0] == 0xFF {
            let id = u32::from_le_bytes([h.hn[1], h.hn[2], h.hn[3], h.hn[4]]);
            self.strings.get_str(id as usize).unwrap_or("").to_string()
        } else {
            let end = h.hn.iter().position(|b| *b == 0).unwrap_or(8);
            String::from_utf8_lossy(&h.hn[..end]).into_owned()
        }
    }

    /// The house's own locality and district, if the dump had them.
    pub fn hn_parts(&self, i: u64) -> (Option<Names>, Option<Names>) {
        let id = self.hn_parts_id(i);
        if id == 0 {
            return (None, None);
        }
        self.hn_parts
            .get(id as usize - 1)
            .and_then(|b| serde_json::from_slice(b).ok())
            .unwrap_or((None, None))
    }

    pub fn string(&self, id: u32) -> Option<&str> {
        if id == u32::MAX { None } else { self.strings.get_str(id as usize) }
    }

    pub fn part(&self, id: u32) -> Option<Names> {
        if id == 0 {
            return None;
        }
        self.parts.get(id as usize - 1).and_then(|b| serde_json::from_slice(b).ok())
    }

    pub fn kv(&self, d: &Doc) -> (&str, &str) {
        match self.meta.kv.get(d.kv as usize) {
            Some(kv) => kv.split_once('=').unwrap_or((kv, "")),
            None => ("", ""),
        }
    }

    pub fn country(&self, d: &Doc) -> &str {
        self.meta.country_codes.get(d.country as usize).map(String::as_str).unwrap_or("")
    }

    /// A document's importance, comparable between countries.
    ///
    /// Nominatim's comes from Wikipedia (articles, languages, links), and some countries' villages
    /// have an article in dozens of languages, written by bots: the median village has 0.56 in France,
    /// 0.52 in Spain and 0.49 in Hungary, as much as a town in Germany, whose median village has
    /// 0.23. In a country whose median village is above `VILLAGE`, that one counts as `VILLAGE`,
    /// smaller places less in proportion; from `CITY` above it on nothing changes.
    pub fn importance(&self, d: &Doc) -> f64 {
        let imp = d.importance as f64;
        let median = self.villages.get(d.country as usize).copied().unwrap_or(0.0);
        if median <= VILLAGE || !self.settlements.get(d.kv as usize).is_some_and(|s| *s) {
            return imp;
        }
        level_importance(imp, median)
    }

    /// Ids (= importance ranks) of the first `k` documents matching `query`, most important first.
    pub fn first_k(&self, searcher: &Searcher, query: &dyn Query, k: usize) -> Vec<u32> {
        let mut out = Vec::new();
        let Ok(weight) = query.weight(EnableScoring::disabled_from_searcher(searcher)) else {
            return out;
        };
        let segs = searcher.segment_readers();
        for (seg, ids) in segs.iter().zip(&self.ids) {
            let Ok(mut scorer) = weight.scorer(seg, 1.0) else { continue };
            let mut n = 0;
            let mut doc = scorer.doc();
            while doc != TERMINATED && n < k {
                if let Some(id) = ids.first(doc) {
                    out.push(id as u32);
                }
                n += 1;
                doc = scorer.advance();
            }
        }
        if segs.len() > 1 {
            out.sort_unstable();
            out.truncate(k);
        }
        out
    }

    /// `first_k` by batches.rs, which asks the disk ahead if this search waits for it, and almost never
    /// needs other pages if it doesn't.
    pub fn first_k_batched(&self, searcher: &Searcher, query: &BooleanQuery, k: usize) -> Vec<u32> {
        let scoring = EnableScoring::disabled_from_searcher(searcher);
        let mut out = Vec::new();
        for (seg, ids) in searcher.segment_readers().iter().zip(&self.ids) {
            let condition = |(occur, query): &(Occur, Box<dyn Query>)| -> tantivy::Result<Condition> {
                let mut lists = Vec::new();
                query.query_terms(&mut |term, _| {
                    if !ahead::cold() {
                        return;
                    }
                    let list = self.postings_of(seg, term).and_then(|(all, info)| List::new(all, &info));
                    lists.extend(list);
                });
                let scorer = query.weight(scoring)?.scorer(seg, 1.0)?;
                Ok(Condition { scorer, must: *occur != Occur::MustNot, lists })
            };
            let conditions: tantivy::Result<_> = query.clauses().iter().map(condition).collect();
            let docs = conditions.map(|c| batches::first_k(c, k, ahead::cold())).unwrap_or_default();
            out.extend(docs.into_iter().filter_map(|doc| ids.first(doc)).map(|id| id as u32));
        }
        out.sort_unstable();
        out.truncate(k);
        out
    }

    /// `first_k` of the documents that also match `also` or pass `check`, which is asked for one
    /// document after the other. None once `check` gives none.
    pub fn first_k_checked(
        &self,
        searcher: &Searcher,
        query: &dyn Query,
        also: &dyn Query,
        k: usize,
        check: &mut dyn FnMut(u32) -> Option<bool>,
    ) -> Option<Vec<u32>> {
        let scoring = EnableScoring::disabled_from_searcher(searcher);
        let (weight, also) = (query.weight(scoring).ok()?, also.weight(scoring).ok()?);
        let mut out = Vec::new();
        for (seg, ids) in searcher.segment_readers().iter().zip(&self.ids) {
            let (mut scorer, mut also) = (weight.scorer(seg, 1.0).ok()?, also.scorer(seg, 1.0).ok()?);
            let mut n = 0;
            let mut doc = scorer.doc();
            let (mut next, mut next_ids) = (Vec::new(), Vec::new());
            let mut size = 1;
            while doc != TERMINATED && n < k {
                next.clear();
                next_ids.clear();
                // (the first few are often enough)
                size = (size * 2).min(CHECKED_AT_ONCE);
                while doc != TERMINATED && next.len() < size {
                    if let Some(id) = ids.first(doc) {
                        next.push(doc);
                        next_ids.push(id as u32);
                    }
                    doc = scorer.advance();
                }
                self.want_infos(&next_ids);
                for (&doc, &id) in next.iter().zip(&next_ids) {
                    if also.doc() < doc {
                        also.seek(doc);
                    }
                    if n < k && (also.doc() == doc || check(id)?) {
                        out.push(id);
                        n += 1;
                    }
                }
            }
        }
        out.sort_unstable();
        out.truncate(k);
        Some(out)
    }

    /// Prints where the text index's bytes are: per field its terms, postings (documents per
    /// term, summed) and their bytes, by term length (in characters, 9 = 9 or more), and the
    /// terms with the largest postings.
    pub fn print_stats(&self) -> io::Result<()> {
        let searcher = self.searcher();
        let schema = searcher.schema();
        let mut total = 0u64;
        for (field, entry) in schema.fields() {
            if !entry.is_indexed() || !matches!(entry.field_type(), tantivy::schema::FieldType::Str(_)) {
                continue;
            }
            let mut by_len = [(0u64, 0u64, 0u64); 10];
            let mut top: Vec<(u64, String, u32)> = Vec::new();
            for seg in searcher.segment_readers() {
                let inv = seg.inverted_index(field).map_err(io::Error::other)?;
                let mut terms = inv.terms().stream()?;
                while terms.advance() {
                    let key = String::from_utf8_lossy(terms.key()).into_owned();
                    let ti = terms.value();
                    let bytes = ti.postings_range.len() as u64;
                    let x = &mut by_len[key.chars().count().min(9)];
                    *x = (x.0 + 1, x.1 + ti.doc_freq as u64, x.2 + bytes);
                    top.push((bytes, key, ti.doc_freq));
                    if top.len() > 200 {
                        top.sort_unstable_by(|a, b| b.cmp(a));
                        top.truncate(10);
                    }
                }
            }
            top.sort_unstable_by(|a, b| b.cmp(a));
            top.truncate(10);
            let sum = by_len.iter().fold((0, 0, 0), |a, x| (a.0 + x.0, a.1 + x.1, a.2 + x.2));
            total += sum.2;
            println!("field {}: {} terms, {} postings, {} MB", entry.name(), sum.0, sum.1, sum.2 >> 20);
            for (len, (n, docs, bytes)) in by_len.iter().enumerate().filter(|x| x.1.0 > 0) {
                println!("  length {len}: {n} terms, {docs} postings, {} MB", bytes >> 20);
            }
            let top: Vec<String> =
                top.iter().map(|(b, k, d)| format!("{k} ({d} docs, {} KB)", b >> 10)).collect();
            println!("  largest: {}", top.join(", "));
        }
        println!("all postings: {} MB", total >> 20);
        Ok(())
    }

    /// All ids matching `query`, up to `max`.
    pub fn all(&self, searcher: &Searcher, query: &dyn Query, max: usize) -> Vec<u32> {
        self.first_k(searcher, query, max)
    }
}

/// tantivy's mmap directory without locks and writes, so the index can be mounted read-only
/// (the server never writes; the builder swaps whole directories).
#[derive(Clone, Debug)]
struct ReadOnly(MmapDirectory);

impl Directory for ReadOnly {
    fn get_file_handle(&self, path: &Path) -> Result<std::sync::Arc<dyn FileHandle>, OpenReadError> {
        self.0.get_file_handle(path)
    }
    fn delete(&self, _: &Path) -> Result<(), DeleteError> {
        Ok(())
    }
    fn exists(&self, path: &Path) -> Result<bool, OpenReadError> {
        self.0.exists(path)
    }
    fn open_write(&self, path: &Path) -> Result<WritePtr, OpenWriteError> {
        Err(OpenWriteError::wrap_io_error(io::Error::other("read-only index"), path.to_path_buf()))
    }
    fn atomic_read(&self, path: &Path) -> Result<Vec<u8>, OpenReadError> {
        self.0.atomic_read(path)
    }
    fn atomic_write(&self, _: &Path, _: &[u8]) -> io::Result<()> {
        Err(io::Error::other("read-only index"))
    }
    fn sync_directory(&self) -> io::Result<()> {
        Ok(())
    }
    fn acquire_lock(&self, _: &Lock) -> Result<DirectoryLock, LockError> {
        Ok(DirectoryLock::from(Box::new(())))
    }
    fn watch(&self, cb: WatchCallback) -> tantivy::Result<WatchHandle> {
        self.0.watch(cb)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fence_narrows_the_search() {
        let keys = [2u32, 2, 5, 5, 5, 9, 12, 12, 40, 41];
        let fence = Fence { step: 3, keys: keys.iter().step_by(3).copied().collect(), n: keys.len() };
        for key in 0..45 {
            let first = keys.partition_point(|k| *k < key);
            let (from, to) = fence.around(|k| k < key);
            assert!((from..=to).contains(&first) && to - from <= 3, "{key}: {first} in {from}..={to}");
        }
        assert_eq!(Fence::default().around(|_| true), (0, 0));
    }
}
