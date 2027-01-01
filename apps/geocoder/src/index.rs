//! The server's index as the ranking asks it (`owm_search::Index`): its questions as tantivy
//! queries. It has everything at hand, so it never answers `Stop::Miss`.

use std::collections::HashMap;

use tantivy::query::{BooleanQuery, Occur, Query, TermQuery};
use tantivy::schema::{Field as TextField, IndexRecordOption};
use tantivy::{Searcher, Term};

use owm_search::index::{Answer, Ask, Cells, Field, Filter, First, Index, Need, Part, Point, Pool, Typo, Typos};
use owm_search::model::{Doc, House, Info, Names, REV_HN};
use owm_search::search::{TagFilter, TagKind, Target, nearest_country};
use owm_search::weights::Weights;

use crate::ahead;
use crate::at_least::AtLeast;
use crate::countries::Rules;
use crate::deadline;
use crate::engine::Engine;
use crate::query::Any;
use crate::store;
use crate::text;
use crate::words::Fuzzy;

fn term(f: TextField, s: &str) -> Box<dyn Query> {
    Box::new(TermQuery::new(Term::from_field_text(f, s), IndexRecordOption::Basic))
}

fn any(qs: Vec<Box<dyn Query>>) -> Box<dyn Query> {
    Box::new(Any(qs))
}

fn all(qs: Vec<Box<dyn Query>>) -> Box<dyn Query> {
    Box::new(BooleanQuery::new(qs.into_iter().map(|q| (Occur::Must, q)).collect()))
}

fn clone_all(v: &[Box<dyn Query>]) -> Vec<Box<dyn Query>> {
    v.iter().map(|q| q.box_clone()).collect()
}

/// The map cells' terms.
pub fn cell_terms(cells: Cells) -> Vec<String> {
    cells.iter().map(|(x, y)| store::cell_term(cells.z, x, y)).collect()
}

impl Engine {
    pub fn cells(&self, cells: Cells) -> Box<dyn Query> {
        any(cell_terms(cells).iter().map(|c| term(self.fields.g, c)).collect())
    }

    fn country_is(&self, cc: &str) -> Box<dyn Query> {
        term(self.fields.t, &format!("cc:{cc}"))
    }

    /// The word (or prefix) itself, or another way to write it as a whole word.
    fn need(&self, need: &Need) -> Box<dyn Query> {
        let f = &self.fields;
        let prefix = text::prefix_term(need.word);
        let mut qs = match need.part {
            Part::NamePrefix => vec![term(f.n, prefix)],
            Part::NameWord => vec![term(f.nf, need.word)],
            Part::Anywhere => vec![term(f.n, prefix), term(f.c, prefix)],
        };
        for o in need.same {
            qs.push(term(f.nf, o));
            if need.part == Part::Anywhere {
                qs.push(term(f.cf, o));
            }
        }
        if qs.len() == 1 { qs.remove(0) } else { any(qs) }
    }

    /// What a request limits its answers to.
    fn filter(&self, filter: &Filter) -> Vec<Box<dyn Query>> {
        let t = self.fields.t;
        let mut must = Vec::new();
        let includes: Vec<&TagFilter> = filter.tags.iter().filter(|t| t.kind != TagKind::Exclude).collect();
        if !includes.is_empty() {
            must.push(any(includes
                .iter()
                .map(|f| match (&f.key, &f.value, f.kind) {
                    (Some(k), Some(v), TagKind::Include) => term(t, &format!("kv:{k}={v}")),
                    (Some(k), _, _) => term(t, &format!("k:{k}")),
                    (None, Some(v), _) => term(t, &format!("v:{v}")),
                    (None, None, _) => term(t, "-"),
                })
                .collect()));
        }
        if !filter.countries.is_empty() {
            must.push(any(filter.countries.iter().map(|c| self.country_is(c)).collect()));
        }
        if !filter.layers.is_empty() {
            must.push(any(filter.layers.iter().map(|l| term(t, &format!("type:{l}"))).collect()));
        }
        must.extend(filter.country.iter().map(|c| self.country_is(c)));
        must
    }

    /// All of `must`, and no document that is never shown.
    fn shown(&self, must: Vec<Box<dyn Query>>) -> BooleanQuery {
        let hidden = (Occur::MustNot, term(self.fields.t, "hidden"));
        BooleanQuery::new(must.into_iter().map(|q| (Occur::Must, q)).chain([hidden]).collect())
    }

    /// Streets that have house numbers, hidden ones too.
    fn with_houses(&self, mut must: Vec<Box<dyn Query>>) -> BooleanQuery {
        must.push(term(self.fields.t, "hn"));
        BooleanQuery::new(must.into_iter().map(|q| (Occur::Must, q)).collect())
    }

    /// A word with a typo: Photon's "AUTO" edit distance on whole name words (or a prefix
    /// within one edit while it is still being typed), or the word as a prefix.
    /// With `address`, a word of the address within the edit distance too.
    fn fuzzy(&self, typo: &Typo, address: bool) -> Box<dyn Query> {
        let f = &self.fields;
        let near = |field, max, start| -> Box<dyn Query> {
            Box::new(Fuzzy::new(self.words.clone(), field, typo.word, max, start))
        };
        let mut qs = vec![self.need(&as_typed(typo.word)), near(f.nf, typo.max, false)];
        if address {
            qs.push(near(f.cf, typo.max, false));
        }
        if typo.typing {
            qs.push(near(f.nf, 1, true));
        }
        any(qs)
    }

    /// The query of a question for documents.
    pub fn ask(&self, ask: &Ask) -> BooleanQuery {
        let mut must: Vec<Box<dyn Query>> = ask.words.iter().map(|w| self.need(w)).collect();
        must.extend(ask.country.map(|cc| self.country_is(cc)));
        must.extend(ask.cells.map(|c| self.cells(c)));
        if ask.one_in_name {
            let in_name = |w: &Need| self.need(&Need { part: Part::NamePrefix, ..*w });
            must.push(any(ask.words.iter().map(in_name).collect()));
        }
        must.extend(self.filter(ask.filter));
        if ask.streets { self.with_houses(must) } else { self.shown(must) }
    }

    /// The query of a postcode, in one word or in these.
    pub fn postcode(&self, words: &[String], country: Option<&str>) -> BooleanQuery {
        let f = &self.fields;
        // (written in one or not, whatever the dump has)
        let one = term(f.nf, &words.concat());
        let apart = all(words.iter().map(|w| term(f.nf, w)).collect());
        let mut must = vec![term(f.t, "postcode"), any(vec![one, apart])];
        must.extend(country.map(|cc| self.country_is(cc)));
        BooleanQuery::intersection(must)
    }

    /// The query of one pool of a typo search.
    fn pool(&self, must: &[Box<dyn Query>], streets: bool, filter: &Filter, pool: &Pool) -> BooleanQuery {
        let mut must = clone_all(must);
        must.extend(pool.cells.map(|c| self.cells(c)));
        must.extend(pool.country.map(|cc| self.country_is(cc)));
        must.extend(self.filter(filter));
        if streets { self.with_houses(must) } else { self.shown(must) }
    }
}

/// A word in a name or an address, as it is.
fn as_typed(word: &str) -> Need<'_> {
    Need { word, part: Part::Anywhere, same: &[] }
}

/// The typo search's last word while it is being typed, compared with the names of the documents
/// the other words found (`Engine::fuzzy` finds the same ones in the word list).
struct TypedWord<'a> {
    word: &'a str,
    /// the other words, as many as are needed besides this one
    with: Vec<Box<dyn Query>>,
    /// the other words, enough of them without this one (None: it can't be missing)
    without: Option<Vec<Box<dyn Query>>>,
    /// the word as it is, in a name or an address
    found: Box<dyn Query>,
    /// documents compared so far
    checked: HashMap<u32, bool>,
}

/// Names compared at most for `TypedWord`: from here on the word list is cheaper.
const MAX_CHECKED: usize = 4000;

impl TypedWord<'_> {
    /// The most important documents of a pool, None after too many comparisons.
    fn first_k(&mut self, e: &Engine, searcher: &Searcher, filter: &Filter, pool: &Pool) -> Option<Vec<u32>> {
        let without = self
            .without
            .as_ref()
            .map(|v| e.first_k_batched(searcher, &e.pool(v, false, filter, pool), pool.k))
            .unwrap_or_default();
        let (word, checked) = (self.word, &mut self.checked);
        let mut check = |id: u32| {
            if without.binary_search(&id).is_ok() {
                return Some(true);
            }
            if let Some(fits) = checked.get(&id) {
                return Some(*fits);
            }
            if checked.len() == MAX_CHECKED {
                return None;
            }
            let names = e.doc(id).and_then(|d| e.names(&d)).unwrap_or_default();
            let fits = names.values().flat_map(|n| text::words(n)).any(|n| {
                text::edit_distance(word, &n, 1, false)
                    .or_else(|| text::edit_distance(word, &n, 1, true))
                    .is_some()
            });
            checked.insert(id, fits);
            Some(fits)
        };
        let query = e.pool(&self.with, false, filter, pool);
        e.first_k_checked(searcher, &query, self.found.as_ref(), pool.k, &mut check)
    }
}

impl Index for Engine {
    fn docs(&self) -> u32 {
        self.n_docs
    }

    fn rules(&self) -> &Rules {
        &self.rules
    }

    fn country_names(&self, code: &str) -> Option<&Names> {
        self.meta.countries.get(code)
    }

    fn has_language(&self, lang: &str) -> bool {
        self.meta.languages.iter().chain(&self.meta.place_languages).any(|l| l == lang)
    }

    fn country(&self, d: &Doc) -> &str {
        self.country(d)
    }

    fn kv(&self, d: &Doc) -> (&str, &str) {
        self.kv(d)
    }

    fn importance(&self, d: &Doc) -> f64 {
        self.importance(d)
    }

    fn doc(&self, id: u32) -> Answer<Option<Doc>> {
        Ok(self.doc(id).map(|r| r.doc))
    }

    fn info(&self, id: u32) -> Answer<Option<Info>> {
        Ok(self.doc(id).and_then(|r| self.info(&r)))
    }

    fn part(&self, id: u32) -> Answer<Option<Names>> {
        Ok(self.part(id))
    }

    fn house(&self, i: u64) -> Answer<Option<House>> {
        Ok(self.hn(i).map(|h| House {
            lon: h.lon,
            lat: h.lat,
            osm: h.osm,
            number: self.hn_text(&h),
            postcode: self.string(h.postcode).map(str::to_string),
            street: h.street,
        }))
    }

    fn house_parts(&self, i: u64) -> Answer<(Option<Names>, Option<Names>)> {
        Ok(self.hn_parts(i))
    }

    fn house_number(&self, i: u64) -> Answer<Option<String>> {
        Ok(self.hn_norm(i))
    }

    fn first_k(&self, ask: &Ask, k: usize) -> Answer<First> {
        let ids = self.first_k_batched(&self.searcher(), &self.ask(ask), k);
        Ok(First { all: ids.len() < k, ids })
    }

    fn postcodes(&self, words: &[String], country: Option<&str>, k: usize) -> Answer<Vec<u32>> {
        Ok(self.first_k_batched(&self.searcher(), &self.postcode(words, country), k))
    }

    fn typos(&self, ask: &Typos) -> Answer<Vec<u32>> {
        let searcher = self.searcher();
        let mut must: Vec<Box<dyn Query>> = ask.exact.iter().map(|w| self.need(w)).collect();
        let fuzzy: Vec<Box<dyn Query>> = ask.words.iter().map(|w| self.fuzzy(w, ask.streets)).collect();
        let n = fuzzy.len();
        // A short word still being typed fits hundreds of thousands of words ("tor": every one with
        // "to…", "tr…", "t?r…", "or…"), and reading their postings was most of the search's work.
        // The other words leave few documents, so it is compared with the names of those instead.
        let short = |w: &&Typo| !ask.streets && w.typing && n > 1 && (3..=4).contains(&w.word.chars().count());
        let mut by_name = ask.words.last().filter(short).map(|w| {
            let at_least = |k: usize| -> Vec<Box<dyn Query>> {
                let some: Box<dyn Query> = Box::new(AtLeast { min: k, parts: clone_all(&fuzzy[..n - 1]) });
                clone_all(&must).into_iter().chain([some]).collect()
            };
            // with the last word, or enough of them without it
            TypedWord {
                word: w.word,
                with: at_least(ask.required - 1),
                without: (ask.required < n).then(|| at_least(ask.required)),
                found: self.need(&as_typed(w.word)),
                checked: HashMap::new(),
            }
        });
        must.push(Box::new(AtLeast { min: ask.required, parts: fuzzy }));
        let find = |pool: &Pool| {
            self.first_k_batched(&searcher, &self.pool(&must, ask.streets, ask.filter, pool), pool.k)
        };
        let mut cold = None;
        let mut out = Vec::new();
        for (i, pool) in ask.pools.iter().enumerate() {
            let quick = by_name.as_mut().and_then(|t| t.first_k(self, &searcher, ask.filter, pool));
            let ids = quick.unwrap_or_else(|| {
                by_name = None;
                if !ahead::cold() {
                    return find(pool);
                }
                // from the disk all that are left at once, also those that turn out not to be needed
                let rest = cold.get_or_insert_with(|| ahead::side_by_side(&ask.pools[i..], find).into_iter());
                rest.next().unwrap_or_default()
            });
            // The others only narrow the first one. If it found fewer than its limit, we have
            // every match already.
            let complete = i == 0 && ids.len() < pool.k;
            out.extend(ids);
            if complete {
                break;
            }
        }
        Ok(out)
    }

    fn kind_of(&self, norm: &str) -> Answer<Option<String>> {
        Ok(owm_search::kinds::of(norm))
    }

    fn frequency(&self, field: Field, word: &str) -> Answer<f64> {
        let f = &self.fields;
        let (field, word) = match field {
            Field::NameWord => (f.nf, word),
            Field::NamePrefix => (f.n, text::prefix_term(word)),
            Field::AddressWord => (f.cf, word),
            Field::AddressPrefix => (f.c, text::prefix_term(word)),
        };
        Ok(self.searcher().doc_freq(&Term::from_field_text(field, word)).unwrap_or(0) as f64)
    }

    fn points(&self, x: u32, y0: u32, y1: u32, out: &mut Vec<Point>) -> Answer<()> {
        out.extend(self.rev_column(x, y0, y1).map(|p| Point {
            lon: p.lon,
            lat: p.lat,
            target: match p.r & REV_HN {
                0 => Target::Doc(p.r),
                _ => Target::Hn((p.r & !REV_HN) as u64),
            },
        }));
        Ok(())
    }

    fn country_at(&self, lon: f64, lat: f64) -> Answer<Option<String>> {
        nearest_country(self, lon, lat)
    }

    fn weights(&self) -> &Weights {
        &self.weights
    }

    fn out_of_time(&self) -> bool {
        deadline::past()
    }
}
