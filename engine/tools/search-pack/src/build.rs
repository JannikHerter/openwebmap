//! Writes a pack from a finished index (`owm_search::pack` has the layout).

<<<<<<< HEAD
use std::collections::{BTreeMap, HashMap};
=======
use std::collections::{BTreeMap, HashMap, HashSet};
>>>>>>> t3/search-small-tables
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use crate::context::Context;
use openwebmap_geocoder::engine::Engine;
<<<<<<< HEAD
use owm_search::model::{self, Doc, House, Info, Meta, Names, tile};
use owm_search::pack::area::{Area, REACH, height, tag_word, write as area_write};
use owm_search::pack::houses::IN_SHEET;
use owm_search::pack::houses::write::{SourceHouse, SourceStreet, sheet};
use owm_search::pack::place::write::{FullAddress, Source, Table, put_places, put_string};
=======
use owm_search::countries::indexed_names;
use owm_search::index::Index;
use owm_search::model::{self, Doc, House, Info, Meta, Names, REV_ZOOM, tile};
use owm_search::pack::area::{Area, REACH, listed, tag_word, write as area_write};
use owm_search::pack::details::{IN_BLOCK, write as details_write};
use owm_search::pack::houses::IN_SHEET;
use owm_search::pack::houses::write::{SourceHouse, SourceStreet, sheet};
use owm_search::pack::place::write::{FullAddress, Source, Table, has_tags, put_places, put_string};
>>>>>>> t3/search-small-tables
use owm_search::pack::place::{KEY, RARE, Shared, postcode_words};
use owm_search::pack::slips::Meant;
use owm_search::pack::slips::write::{Slips, about};
use owm_search::pack::tree;
<<<<<<< HEAD
use owm_search::pack::tree::write::{Builder, Pair, Shape, below, ends, link, pages, top};
use owm_search::pack::tree::{KINDS, Pages, country_word, kind_word, write_entries};
use owm_search::pack::words::{AREAS, Word, write as write_words};
use owm_search::pack::{FEW, ROOT, SHEETS, TEXT, VERSION};
=======
use owm_search::pack::tree::write::{Builder, Pair, Shape, after, below, ends, link, pages, top};
use owm_search::pack::tree::{KINDS, Pages, country_word, kind_word, write_entries};
use owm_search::pack::words::{AREAS, Word, write as write_words};
use owm_search::pack::{FEW, ROOT, SHEETS, TEXT, VERSION};
use owm_search::search::Target;
>>>>>>> t3/search-small-tables
use owm_search::text;
use owm_store::{Codec, Kind, Link, PackWriter, put_varint};

pub struct Options {
    /// west, south, east, north; only the documents in it
    pub bbox: Option<[f64; 4]>,
    pub threads: usize,
    /// places of an area at most
    pub area: usize,
    /// pairs of a block of an area
    pub bucket: usize,
    /// places of an area at most that a word lists (more if nothing else lists them)
    pub common: usize,
    /// best known places of an area for one or two letters
    pub top: usize,
    pub shape: Shape,
    /// share of a country's places in its own part of the tree
    pub country: f64,
    pub page: usize,
    /// places a key=value has at least to stand in the root
    pub kind: usize,
    /// one-letter nodes of the tree that stand in the root
    pub letters: usize,
<<<<<<< HEAD
=======
    /// words for a kind of place on a page
    pub kinds: usize,
>>>>>>> t3/search-small-tables
}

impl Default for Options {
    fn default() -> Self {
        Options {
            bbox: None,
            threads: 2,
            area: 10_500,
            bucket: 150,
            common: 450,
            top: 96,
            shape: Shape { node: 64, flat: 2048, leaf: 128, part: 128, word: 4096 },
            country: 0.08,
            page: 4096,
            kind: 300,
            letters: 640,
<<<<<<< HEAD
=======
            kinds: 240,
>>>>>>> t3/search-small-tables
        }
    }
}

/// The ids of strings, in the order of the first use.
#[derive(Default)]
struct Ids(HashMap<String, u32>);

impl Ids {
    fn get(&mut self, s: &str) -> u32 {
        if let Some(i) = self.0.get(s) {
            return *i;
        }
        let i = self.0.len() as u32;
        self.0.insert(s.to_string(), i);
        i
    }

    /// The strings sorted, and each id's place among them.
    fn sorted(self) -> (Vec<String>, Vec<u32>) {
        let mut list: Vec<(String, u32)> = self.0.into_iter().collect();
        list.sort_unstable();
        let mut place = vec![0; list.len()];
        for (i, (_, id)) in list.iter().enumerate() {
            place[*id as usize] = i as u32;
        }
        (list.into_iter().map(|l| l.0).collect(), place)
    }
}

/// The input: the index's documents in the box, by their number here.
struct Input<'a> {
    e: &'a Engine,
    /// their ids in the index
    docs: Vec<u32>,
    /// the pack's numbers for the index's key=value pairs and countries
    kv: Vec<u32>,
    countries: Vec<u16>,
    /// the pack's id, and the first house's index
    ids: Vec<u32>,
    houses: HashMap<u32, u64>,
    context: Context,
<<<<<<< HEAD
=======
    /// the folded names of each of the index's countries, and its code
    of_country: Vec<HashSet<String>>,
>>>>>>> t3/search-small-tables
}

impl Input<'_> {
    fn doc(&self, i: u32) -> Doc {
        self.e.doc(self.docs[i as usize]).expect("a document").doc
    }

    fn info(&self, i: u32) -> Info {
        self.e.doc(self.docs[i as usize]).and_then(|d| self.e.info(&d)).unwrap_or_default()
    }

    fn address(&self, i: u32, info: &Info, d: &Doc) -> FullAddress {
<<<<<<< HEAD
        FullAddress {
            more: self.context.of(i).to_string(),
            parts: info.a.map(|p| if p == 0 { Names::new() } else { self.e.part(p).unwrap_or_default() }),
=======
        let parts = info.a.map(|p| if p == 0 { Names::new() } else { self.e.part(p).unwrap_or_default() });
        let around = self.around(info, &parts, d);
        let known: HashSet<String> = around.iter().flat_map(|n| text::words_folded(n, true)).collect();
        let more = self.context.of(i).split(' ').filter(|w| !known.contains(*w));
        FullAddress {
            more: more.collect::<Vec<_>>().join(" "),
            around,
            parts,
>>>>>>> t3/search-small-tables
            postcode: info.pc.clone(),
            country: self.countries[d.country as usize],
        }
    }

<<<<<<< HEAD
=======
    /// The towns an address names besides its parts: what its terms have more than the reader makes from the
    /// parts, the postcode and the country. A municipality called like its county is there twice.
    fn around(&self, info: &Info, parts: &[Names; 5], d: &Doc) -> Vec<String> {
        let mut own: HashSet<String> =
            parts.iter().flat_map(|n| n.values()).map(|n| text::norm_phrase(n)).collect();
        own.extend(info.pc.iter().flat_map(|pc| [text::norm_phrase(pc), text::norm_postcode(pc)]));
        let country = &self.of_country[d.country as usize];
        let new = |(i, t): (usize, &String)| {
            let first = !info.r[..i].contains(t);
            (!first || !own.contains(t) && !country.contains(t)).then(|| t.clone())
        };
        info.r.iter().enumerate().filter_map(new).collect()
    }

    /// Where a street is besides its own point: a point of each further way (1e-7°).
    fn further_points(&self, i: u32, info: &Info) -> io::Result<Vec<(i32, i32)>> {
        let enc = |p: &[f32; 2]| (model::enc_coord(p[0] as f64), model::enc_coord(p[1] as f64));
        let own: Vec<(i32, i32)> = info.pts.iter().map(enc).collect();
        // (the index keeps that many with a street, and all of them by where they are)
        let Some([w, n, e, s]) = info.e.filter(|_| info.pts.len() >= 64) else {
            return Ok(own);
        };
        let ((x0, y0), (x1, y1)) = (tile(w, n, REV_ZOOM), tile(e, s, REV_ZOOM));
        let mut all = Vec::new();
        for x in x0..=x1 {
            let mut points = Vec::new();
            self.e.points(x, y0, y1, &mut points).map_err(|_| io::Error::other("points of the index"))?;
            let of_street = points.iter().filter(|p| p.target == Target::Doc(self.docs[i as usize]));
            all.extend(of_street.map(|p| (p.lon, p.lat)));
        }
        // (some may be outside the extent)
        all.extend(own.into_iter().filter(|p| {
            let (x, y) = tile(model::dec_coord(p.0), model::dec_coord(p.1), REV_ZOOM);
            !(x0..=x1).contains(&x) || !(y0..=y1).contains(&y)
        }));
        Ok(all)
    }

>>>>>>> t3/search-small-tables
    /// Everything about a place, as the pack has it.
    fn source(&self, i: u32) -> Source {
        let (mut doc, mut info) = (self.doc(i), self.info(i));
        doc.importance = self.e.importance(&doc) as f32;
        let address = self.address(i, &info, &doc);
        doc.kv = self.kv[doc.kv as usize];
        info.h = info.h.and_then(|h| Some((*self.houses.get(&i)?, h.1)));
        Source { doc, info, address }
    }
}

/// Runs `work` for 0..n on some threads, and hands the results to `done` in order.
fn in_order<T: Send>(
    n: usize,
    threads: usize,
    work: impl Fn(usize) -> T + Sync,
    mut done: impl FnMut(usize, T) -> io::Result<()>,
) -> io::Result<()> {
    let batch = threads * 32;
    for start in (0..n).step_by(batch) {
        let end = (start + batch).min(n);
        let next = AtomicUsize::new(start);
        let mut results: Vec<(usize, T)> = std::thread::scope(|s| {
            let run = || {
                let mut out = Vec::new();
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= end {
                        return out;
                    }
                    out.push((i, work(i)));
                }
            };
            let handles: Vec<_> = (0..threads).map(|_| s.spawn(run)).collect();
            handles.into_iter().flat_map(|h| h.join().expect("a worker")).collect()
        });
        results.sort_by_key(|r| r.0);
        for (i, r) in results {
            done(i, r)?;
        }
    }
    Ok(())
}

/// Bits of x and y in turn: near places get near numbers.
fn morton(x: u32, y: u32) -> u64 {
    let spread = |v: u32| {
        let mut v = v as u64;
        for (s, m) in [
            (16, 0x0000_FFFF_0000_FFFFu64),
            (8, 0x00FF_00FF_00FF_00FF),
            (4, 0x0F0F_0F0F_0F0F_0F0F),
            (2, 0x3333_3333_3333_3333),
            (1, 0x5555_5555_5555_5555),
        ] {
            v = (v | v << s) & m;
        }
        v
    };
    spread(y) << 1 | spread(x)
}

/// The square of the map that says where a place stands in its area.
const DEEPEST: u32 = 18;

/// A box of the map and the documents in it (a range of the sorted list).
struct Cell {
    bounds: [i32; 4],
    range: std::ops::Range<usize>,
    /// the lines drawn since the area before, as the list of areas has them
    lines: Vec<u8>,
}

/// Where a document is: its place among its neighbours, longitude, latitude, its number.
type At = (u64, i32, i32, u32);

/// Cuts a box in two with as many places on each side, again and again, until no box has more
/// than `most`.
fn cut(
    points: &mut [At],
    from: usize,
    bounds: [i32; 4],
    most: usize,
    lines: &mut Vec<u8>,
    out: &mut Vec<Cell>,
) {
    let n = points.len();
    if n > most {
        // across the longer side (a degree of longitude is shorter in the north)
        let lat = (model::dec_coord(bounds[1]) + model::dec_coord(bounds[3])) / 2.0;
        let wide = (bounds[2] as f64 - bounds[0] as f64) * lat.to_radians().cos();
        let first = usize::from(wide < bounds[3] as f64 - bounds[1] as f64);
        for axis in [first, 1 - first] {
            let of = |p: &At| if axis == 0 { p.1 } else { p.2 };
            points.sort_unstable_by_key(|p| (of(p), p.3));
            let line = area_write::line(of(&points[n / 2 - 1]));
            let k = points.partition_point(|p| of(p) <= line);
            if k == n || line >= bounds[axis + 2] {
                continue;
            }
            area_write::put_line(lines, bounds, axis, line);
            let (mut a, mut b) = (bounds, bounds);
            (a[axis + 2], b[axis]) = (line, line);
            let (left, right) = points.split_at_mut(k);
            cut(left, from, a, most, lines, out);
            cut(right, from + k, b, most, lines, out);
            return;
        }
    }
    // (near ones together)
    points.sort_unstable();
    out.push(Cell { bounds, range: from..from + n, lines: std::mem::take(lines) });
}

/// An area before it is written.
struct Plan {
    cell: Cell,
    /// first word, and the pairs' places (primary or not), by the pack's ids
    buckets: Vec<(String, Vec<(u32, bool)>)>,
    /// words whose blocks don't have all of their places
    common: Vec<String>,
    /// all words of names
    vocabulary: Vec<u32>,
    first_id: u32,
}

pub struct Report {
<<<<<<< HEAD
=======
    /// `Built::id`: changes with every byte that a reader sees. A published file is named after it
    pub id: u128,
>>>>>>> t3/search-small-tables
    pub sections: Vec<(&'static str, u64, u64)>,
    /// more lines: what the sizes are made of
    pub notes: Vec<String>,
}

pub fn build(index: &Path, out: &Path, o: &Options) -> io::Result<Report> {
    let started = Instant::now();
    let log = |what: &str| eprintln!("{:6.1} s  {what}", started.elapsed().as_secs_f64());
<<<<<<< HEAD
=======
    if [o.threads, o.area, o.bucket, o.kinds, o.shape.part].contains(&0) {
        return Err(io::Error::other("--threads, --area, --bucket, --kinds and --part are at least 1"));
    }
>>>>>>> t3/search-small-tables
    let e = Engine::open(index)?;
    let inside = |d: &Doc| {
        let (lon, lat) = (model::dec_coord(d.lon), model::dec_coord(d.lat));
        o.bbox.is_none_or(|[w, s, e, n]| lon >= w && lon <= e && lat >= s && lat <= n)
    };
    let docs: Vec<u32> = (0..e.n_docs).filter(|i| e.doc(*i).is_some_and(|d| inside(&d))).collect();
    if docs.is_empty() {
        return Err(io::Error::other("no documents there"));
    }
    log(&format!("{} documents", docs.len()));

    // what is used of the index's tables, the frequent ones first
    let mut kv_count = vec![0u32; e.meta.kv.len()];
    let mut country_count = vec![0u32; e.meta.country_codes.len()];
    for d in &docs {
        let d = e.doc(*d).unwrap();
        kv_count[d.kv as usize] += 1;
        country_count[d.country as usize] += 1;
    }
    let by_count = |counts: &[u32]| -> Vec<usize> {
        let mut list: Vec<usize> = (0..counts.len()).filter(|i| counts[*i] > 0).collect();
        list.sort_by_key(|i| (std::cmp::Reverse(counts[*i]), *i));
        list
    };
    let (kv_list, country_list) = (by_count(&kv_count), by_count(&country_count));
<<<<<<< HEAD
=======
    let of_country = |cc: &String| {
        let names = e.meta.countries.get(cc).map(|n| indexed_names(&e.meta, cc, n)).unwrap_or_default();
        names.values().chain([cc]).map(|n| text::norm_phrase(n)).collect()
    };
>>>>>>> t3/search-small-tables
    let mut input = Input {
        e: &e,
        kv: vec![0; kv_count.len()],
        countries: vec![0; country_count.len()],
        ids: vec![0; docs.len()],
        houses: HashMap::new(),
        context: crate::context::read(&e, &docs)?,
<<<<<<< HEAD
=======
        of_country: e.meta.country_codes.iter().map(of_country).collect(),
>>>>>>> t3/search-small-tables
        docs,
    };
    log(&input.context.note());
    // (the others stand with their places)
    let (kv_list, rare) =
        kv_list.split_at(kv_list.iter().take_while(|i| kv_count[**i] as usize >= o.kind).count());
    log(&format!("{} kinds of places, {} rare ones", kv_list.len(), rare.len()));
    if rare.len() > RARE as usize {
        return Err(io::Error::other("more rare kinds of places than a reader keeps"));
    }
<<<<<<< HEAD
=======
    if let Some(kv) = rare.iter().map(|i| &e.meta.kv[*i]).find(|kv| kv.len() > TEXT) {
        return Err(io::Error::other(format!("the kind {kv:?} is too long for a reader")));
    }
>>>>>>> t3/search-small-tables
    input.kv.fill(kv_list.len() as u32);
    for (new, old) in kv_list.iter().enumerate() {
        input.kv[*old] = new as u32;
    }
    let kinds: Vec<String> = kv_list.iter().map(|i| e.meta.kv[*i].clone()).collect();
    for (new, old) in country_list.iter().enumerate() {
        input.countries[*old] = new as u16;
    }
    let codes: Vec<String> = country_list.iter().map(|i| e.meta.country_codes[*i].clone()).collect();
    let n = input.docs.len();

    // the words of the names
    let mut words = Ids::default();
    let mut pairs: Vec<Pair> = Vec::new();
    let (mut name_keys, mut extra_keys): (BTreeMap<String, u32>, BTreeMap<String, u32>) = Default::default();
    for i in 0..n as u32 {
        let (d, info) = (input.doc(i), input.info(i));
        for k in info.n.keys().chain(info.s.iter().flat_map(|s| s.keys())) {
            *name_keys.entry(k.clone()).or_default() += 1;
        }
        for k in info.x.keys() {
            *extra_keys.entry(k.clone()).or_default() += 1;
        }
        let own: Vec<String> = info.n.values().flat_map(|n| text::words(n)).collect();
        let at = pairs.len();
        pairs.extend(own.iter().map(|w| (words.get(w), i)));
        if let Some(k) = KINDS.iter().position(|kv| *kv == e.meta.kv[d.kv as usize]) {
            pairs.extend(own.iter().map(|w| (words.get(&kind_word(k, w)), i)));
        }
        pairs[at..].sort_unstable();
        let mut last = None;
        let mut keep = at;
        for j in at..pairs.len() {
            if last != Some(pairs[j]) {
                last = Some(pairs[j]);
                pairs[keep] = pairs[j];
                keep += 1;
            }
        }
        pairs.truncate(keep);
    }
    // (address parts have names of the same kinds, houses' own ones too)
    for p in 1..=e.meta.parts as u32 {
        for k in e.part(p).unwrap_or_default().into_keys() {
            name_keys.entry(k).or_default();
        }
    }
    // the best known places of each country, a second time
    let importance: Vec<f32> = (0..n as u32).map(|i| e.importance(&input.doc(i)) as f32).collect();
    let mut by_country: Vec<Vec<u32>> = vec![Vec::new(); codes.len()];
    for i in 0..n as u32 {
        by_country[input.countries[input.doc(i).country as usize] as usize].push(i);
    }
    let mut best = vec![false; n];
    for list in &mut by_country {
        list.sort_by(|a, b| importance[*b as usize].total_cmp(&importance[*a as usize]).then(a.cmp(b)));
        let most = ((list.len() as f64 * o.country) as usize).max(20_000);
        for i in list.iter().take(most) {
            best[*i as usize] = true;
        }
    }
    let plain = pairs.len();
    if codes.len() > 1 {
        let mut names: Vec<String> = vec![String::new(); words.0.len()];
        for (w, i) in &words.0 {
            names[*i as usize] = w.clone();
        }
        for j in 0..plain {
            let (w, i) = pairs[j];
            if best[i as usize]
                && !names[w as usize].starts_with(|c: char| ('\u{E000}'..'\u{F900}').contains(&c))
            {
                let c = input.countries[input.doc(i).country as usize];
                pairs.push((words.get(&country_word(c, &names[w as usize])), i));
            }
        }
    }
    let (words, place) = words.sorted();
    for p in &mut pairs {
        p.0 = place[p.0 as usize];
    }
    pairs.sort_unstable();
    log(&format!(
        "{} words, {} pairs, {} of them of countries",
        words.len(),
        pairs.len(),
        pairs.len() - plain
    ));
    let mut frequency = vec![0u32; words.len()];
    for p in &pairs {
        frequency[p.0 as usize] += 1;
    }

<<<<<<< HEAD
    let shared = Shared {
        name_keys: by_use(name_keys),
        extra_keys: by_use(extra_keys),
=======
    let mut extra_keys = by_use(extra_keys);
    extra_keys.sort_by_key(|k| stands_apart(k));
    let shared = Shared {
        name_keys: by_use(name_keys),
        own_keys: extra_keys.iter().take_while(|k| !stands_apart(k)).count(),
        extra_keys,
>>>>>>> t3/search-small-tables
        kv: kinds.clone(),
        ..Shared::default()
    };
    if let Some(key) = shared.name_keys.iter().chain(&shared.extra_keys).find(|k| k.len() > KEY) {
        return Err(io::Error::other(format!("the key {key:?} is too long for a reader")));
    }
    if let Some(kv) = shared.kv.iter().find(|kv| kv.len() > TEXT) {
        return Err(io::Error::other(format!("the kind {kv:?} is too long for a reader")));
    }

    // the areas
    let mut points: Vec<At> = (0..n as u32)
        .map(|i| {
            let d = input.doc(i);
            let (x, y) = tile(model::dec_coord(d.lon), model::dec_coord(d.lat), DEEPEST);
            (morton(x, y), d.lon, d.lat, i)
        })
        .collect();
    let mut all = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
    for p in &points {
        all = [all[0].min(p.1), all[1].min(p.2), all[2].max(p.1), all[3].max(p.2)];
    }
    let all = [
        area_write::line(all[0]) - 1000,
        area_write::line(all[1]) - 1000,
        area_write::line(all[2]),
        area_write::line(all[3]),
    ];
    let mut list = Vec::new();
    cut(&mut points, 0, all, o.area, &mut Vec::new(), &mut list);
    let mut plans = Vec::new();
    let mut first_id = 0;
    {
        // words by place again
        let mut by_place: Vec<Pair> = pairs.iter().map(|p| (p.1, p.0)).collect();
        by_place.sort_unstable();
        let own = |i: u32| {
            let from = by_place.partition_point(|p| p.0 < i);
            by_place[from..].iter().take_while(move |p| p.0 == i).map(|p| p.1)
        };
        for cell in list {
            plans.push(plan(&input, &words, &frequency, &importance, &points, cell, first_id, &own, o));
            let p: &Plan = plans.last().unwrap();
            for (_, places) in &p.buckets {
                for (i, primary) in places {
                    if *primary {
                        input.ids[*i as usize] = first_id;
                        first_id += 1;
                    }
                }
            }
        }
    }
    assert_eq!(first_id as usize, n);
    log(&format!("{} areas", plans.len()));

    let mut sections = Vec::new();
<<<<<<< HEAD
    let mut w = PackWriter::new(io::BufWriter::new(std::fs::File::create(out)?));
=======
    // Under its name only when it is finished: a reader may have an older file of that name open. And
    // in a file of its own: another build may be writing the same one.
    let partial = out.with_added_extension(format!("{}.partial", std::process::id()));
    let file = std::fs::File::create_new(&partial)?;
    let mut w = PackWriter::new(io::BufWriter::new(file));
>>>>>>> t3/search-small-tables

    // the houses
    w.section("houses", VERSION, Kind::Sheets, Codec::Deflate);
    let new_ids: HashMap<u32, u32> = match o.bbox {
        Some(_) => input.docs.iter().zip(&input.ids).map(|(old, new)| (*old, *new)).collect(),
        None => HashMap::new(),
    };
    let new_id = |old: u32| match o.bbox {
        Some(_) => new_ids.get(&old).copied(),
        None => input.ids.get(old as usize).copied(),
    };
    let (mut raw, mut n_houses) = (0u64, 0u64);
    let mut n_sheets = 0u32;
    let mut area_sheets: Vec<Sheets> = Vec::new();
    let mut firsts: HashMap<u32, u64> = HashMap::new();
    for p in &plans {
        let first_sheet = n_sheets;
        let mut boxes = Vec::new();
        let mut starts = Vec::new();
        // the streets, near ones together (as the points are)
        let streets: Vec<Street> = points[p.cell.range.clone()]
            .iter()
            .filter_map(|(_, _, _, i)| {
                let h = input.info(*i).h?;
                let houses = houses(&e, h, &new_id);
                Some(Street { doc: *i, id: input.ids[*i as usize], place: input.source(*i), houses })
            })
            .filter(|s| !s.houses.is_empty())
            .collect();
        n_houses += streets.iter().map(|s| s.houses.len() as u64).sum::<u64>();
        let mut put = |w: &mut PackWriter<_>, list: &[SourceStreet]| -> io::Result<Option<u32>> {
            let bytes = sheet(list, &shared);
            let number = w.sheet(&bytes)?;
            if number.is_some() {
                raw += bytes.len() as u64;
                n_sheets += 1;
                let mut b = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
                for h in list.iter().flat_map(|s| s.houses) {
                    let (lon, lat) = (h.house.lon, h.house.lat);
                    b = [b[0].min(lon), b[1].min(lat), b[2].max(lon), b[3].max(lat)];
                }
                boxes.push(b);
                starts.push(list.iter().map(beginning).collect());
            }
            Ok(number)
        };
        let mut at = 0;
        let mut guess = 25;
        while at < streets.len() {
            // as many as fit
            let mut take = guess.min(streets.len() - at);
            let mut done = None;
            while take > 0 {
                let list: Vec<SourceStreet> =
                    streets[at..at + take].iter().map(|s| s.part(&s.houses, 0)).collect();
                if let Some(number) = put(&mut w, &list)? {
                    done = Some(number);
                    break;
                }
                take = take * 7 / 8;
            }
            if let Some(number) = done {
                let mut k = 0u64;
                for s in &streets[at..at + take] {
                    firsts.insert(s.doc, (number as u64) << IN_SHEET | k);
                    k += s.houses.len() as u64;
                }
                at += take;
                guess = take + take / 8 + 1;
                continue;
            }
            // one street that needs several
            let s = &streets[at];
            let refused = |why: &str| {
                let name = s.place.info.n.values().next().map_or("", String::as_str);
                io::Error::other(format!("street {name:?} with {} houses: {why}", s.houses.len()))
            };
            if s.houses.len() > 1 << IN_SHEET {
                return Err(refused("more than a reader takes"));
            }
            let mut size = s.houses.len().div_ceil(2);
            'size: loop {
                // (nothing is written before every part fits)
                for (k, part) in s.houses.chunks(size).enumerate() {
                    if w.packed_sheet(&sheet(&[s.part(part, k as u32)], &shared))?.is_none() {
                        if size == 1 {
                            return Err(refused("one of them doesn't fit into a sheet"));
                        }
                        size = size * 7 / 8;
                        continue 'size;
                    }
                }
                break;
            }
            if s.houses.len().div_ceil(size) > SHEETS as usize {
                return Err(refused("more sheets than a reader takes"));
            }
            for (k, part) in s.houses.chunks(size).enumerate() {
                let number = put(&mut w, &[s.part(part, k as u32)])?.expect("it fits");
                if k == 0 {
                    firsts.insert(s.doc, (number as u64) << IN_SHEET);
                }
            }
            at += 1;
        }
        area_sheets.push(Sheets { first: first_sheet, boxes, starts });
    }
    input.houses = firsts;
    sections.push(("houses", raw, n_sheets as u64 * owm_store::SHEET as u64));
    log(&format!("{n_houses} houses in {n_sheets} sheets"));

    // the areas' blocks
    w.section("areas", VERSION, Kind::Linked, Codec::Deflate);
    let packer = Packer;
<<<<<<< HEAD
    let mut area_list = Vec::new();
    area_write::put_all(&mut area_list, all, !plans.is_empty());
    let mut address_words: BTreeMap<String, (u32, Vec<(u32, u32)>)> = BTreeMap::new();
    let (mut raw, mut stored, mut head) = (0u64, 0u64, 0u64);
    let mut parts_of = [0u64; 4];
=======
    let mut area_list: Vec<(&[u8], Area, u64)> = Vec::new();
    let mut address_words: BTreeMap<String, (u32, Vec<(u32, u32)>)> = BTreeMap::new();
    let (mut raw, mut stored, mut head) = (0u64, 0u64, 0u64);
    let (mut parts_of, mut details) = ([0u64; 4], 0u64);
>>>>>>> t3/search-small-tables
    let mut reaches = Vec::new();
    in_order(
        plans.len(),
        o.threads,
        |i| write_area(&input, &words, &plans[i], &area_sheets[i], &points, &importance, &shared, &packer, o),
        |i, a| {
            let link = w.linked_packed(&a.header)?;
<<<<<<< HEAD
            for b in &a.blocks {
=======
            for b in a.blocks.iter().filter(|b| !b.is_empty()) {
>>>>>>> t3/search-small-tables
                w.linked_packed(b)?;
            }
            reaches.extend(a.area.reach);
            let bytes = link.len as u64 + a.blocks.iter().map(|b| b.len() as u64).sum::<u64>();
<<<<<<< HEAD
            area_list.extend(&plans[i].cell.lines);
            area_write::put_area(&mut area_list, &Area { header: link, ..a.area }, bytes);
=======
            area_list.push((&plans[i].cell.lines, Area { header: link, ..a.area }, bytes));
>>>>>>> t3/search-small-tables
            raw += a.raw;
            stored += bytes;
            head += link.len as u64;
            for (k, v) in parts_of.iter_mut().enumerate() {
                *v += a.blocks.get(k).map_or(0, |b| b.len() as u64);
            }
<<<<<<< HEAD
=======
            details += a.details;
>>>>>>> t3/search-small-tables
            for (word, places) in a.words {
                let e = address_words.entry(word).or_default();
                e.0 += places & !STREET;
                e.1.push((i as u32, places));
            }
            Ok(())
        },
    )?;
    sections.push(("areas", raw, stored));
    sections.push(("  headers", 0, head));
    sections.push(("  top", 0, parts_of[0]));
    sections.push(("  points", 0, parts_of[1]));
    sections.push(("  word lists", 0, parts_of[2]));
    sections.push(("  street starts", 0, parts_of[3]));
<<<<<<< HEAD
=======
    sections.push(("  websites and the like", 0, details));
>>>>>>> t3/search-small-tables
    log("areas written");

    // the tree
    let rank = |i: u32| (!importance[i as usize].to_bits() as u64) << 32 | input.ids[i as usize] as u64;
    let mut at = vec![(0, 0); n];
    for (_, lon, lat, i) in &points {
        at[*i as usize] = (*lon, *lat);
    }
    let place_at = |i: u32| at[i as usize];
    let b = Builder::build(&words, o.shape, &rank, &place_at, pairs);
    let (mut entries, blocks) = (b.entries, b.blocks);
    let mut notes = Vec::new();
    reaches.sort_unstable();
    let at =
        |share: f64| reaches.get((reaches.len() as f64 * share) as usize).map_or(0.0, |r| *r as f64 / 1000.0);
    notes.push(format!(
        "streets reach out of a side of their area: middle {}°, 90 % {}, most {}",
        at(0.5),
        at(0.9),
        at(0.9999)
    ));
    let listed: usize = plans.iter().flat_map(|p| &p.buckets).map(|b| b.1.len()).sum();
    notes.push(format!("{n} places, each {:.2} times in the areas", listed as f64 / n as f64));
    log(&format!("{} blocks in the tree", entries.len()));
    w.section("tree", VERSION, Kind::Linked, Codec::Deflate);
    let (mut raw, mut stored) = (0u64, 0u64);
    // from the last one to the first: a node names the blocks below it
    let ends = ends(&entries);
    let is_node: Vec<bool> = entries.iter().map(|e| matches!(e.kind, tree::Kind::Node { .. })).collect();
    let mut left = blocks.len();
    in_order(
        blocks.len().div_ceil(16),
        o.threads,
        |k| {
            let to = blocks.len() - k * 16;
            (to.saturating_sub(16)..to)
                .rev()
                .map(|i| {
<<<<<<< HEAD
                    let mut places = tree_block(&input, &blocks[i], &shared);
                    if !is_node[i] {
                        places.insert(0, 0);
                    }
                    let len = places.len() as u64;
                    (len, if is_node[i] { places } else { packer.pack(&places) })
=======
                    let (mut places, mut borders) = tree_block(&input, &blocks[i], &shared);
                    if !is_node[i] {
                        places.insert(0, 0);
                        borders.iter_mut().for_each(|b| *b += 1);
                    }
                    let len = places.len() as u64;
                    let block = if is_node[i] { places } else { packer.pack_places(&places, &borders) };
                    (len, block, borders)
>>>>>>> t3/search-small-tables
                })
                .collect::<Vec<_>>()
        },
        |_, list| {
<<<<<<< HEAD
            for (len, mut block) in list {
=======
            for (len, mut block, mut borders) in list {
>>>>>>> t3/search-small-tables
                left -= 1;
                raw += len;
                if is_node[left] {
                    let below = below(&entries, &ends, left, stored);
                    let mut all = Vec::with_capacity(below.len() + block.len() + 5);
                    put_varint(&mut all, below.len() as u64);
                    all.extend(below);
                    all.extend(block);
<<<<<<< HEAD
                    raw += all.len() as u64 - len;
                    block = packer.pack(&all);
=======
                    let before = all.len() as u64 - len;
                    raw += before;
                    borders.iter_mut().for_each(|b| *b += before as usize);
                    block = packer.pack_places(&all, &borders);
>>>>>>> t3/search-small-tables
                }
                let l = w.linked_packed(&block)?;
                assert_eq!(l.at, stored);
                stored += block.len() as u64;
                link(&mut entries, &ends, left, l);
            }
            Ok(())
        },
    )?;
    let own = |e: &str| !e.starts_with(|c: char| ('\u{E000}'..'\u{F900}').contains(&c));
    let of_countries: u64 = entries.iter().filter(|e| !own(&e.key)).map(|e| e.link.len as u64).sum();
    sections.push(("tree", raw, stored));
    let first_ids: Vec<u32> = plans.iter().map(|p| p.first_id).collect();
    for (what, countries) in [("words", false), ("words of countries, kinds", true)] {
        for (kind, is) in [
            ("nodes", (|k| matches!(k, tree::Kind::Node { .. })) as fn(&tree::Kind) -> bool),
            ("leaves", |k| matches!(k, tree::Kind::Leaf { .. })),
            ("parts", |k| matches!(k, tree::Kind::Part { .. })),
        ] {
            let (mut count, mut places, mut bytes, mut areas) = (0u64, 0u64, 0u64, 0u64);
            for (e, block) in entries.iter().zip(&blocks) {
                if own(&e.key) == countries || !is(&e.kind) {
                    continue;
                }
                count += 1;
                places += block.len() as u64;
                bytes += e.link.len as u64;
                // (in how many areas they are: what a list of ids would have to load)
                let mut of: Vec<usize> = block
                    .iter()
                    .map(|i| first_ids.partition_point(|f| *f <= input.ids[*i as usize]))
                    .collect();
                of.sort_unstable();
                of.dedup();
                areas += of.len() as u64;
            }
            let per = |a: u64, b: u64| a as f64 / b.max(1) as f64;
            notes.push(format!(
                "tree, {what}: {count} {kind}, {bytes} bytes, {:.2} times each place, {:.1} bytes a place, {:.1} places of {:.1} areas a block",
                per(places, n as u64), per(bytes, places), per(places, count), per(areas, count)
            ));
        }
    }
    sections.push(("  of countries, kinds", 0, of_countries));
    log("tree written");

    // the pages
    w.section("pages", VERSION, Kind::Linked, Codec::Deflate);
    let mut stored = 0;
    let mut raw = 0;
    let mut tree_pages = Pages::default();
    for (key, page) in pages(&entries, o.page) {
        let bytes = page.write();
        raw += bytes.len() as u64;
        let l = w.linked(&bytes)?;
        stored += l.len as u64;
        tree_pages.0.push((key, l));
    }
    sections.push(("pages of the tree", raw, stored));
    let mut word_pages = Pages::default();
<<<<<<< HEAD
=======
    let mut last = String::new();
>>>>>>> t3/search-small-tables
    let (mut stored, mut raw) = (0, 0);
    let mut page: Vec<Word> = Vec::new();
    let mut size = 0;
    let mut put = |w: &mut PackWriter<_>, page: &mut Vec<Word>| -> io::Result<()> {
        if let Some(first) = page.first() {
            let bytes = write_words(page);
            raw += bytes.len() as u64;
            let l = w.linked(&bytes)?;
            stored += l.len as u64;
<<<<<<< HEAD
            word_pages.0.push((first.word.clone(), l));
=======
            word_pages.0.push((after(&last, &first.word), l));
            last = page.pop().expect("a word").word;
>>>>>>> t3/search-small-tables
            page.clear();
        }
        Ok(())
    };
    let mut of_addresses: Vec<String> = Vec::new();
    for (word, (places, areas)) in address_words {
<<<<<<< HEAD
        let mut areas: Vec<(u32, u32)> = areas.into_iter().filter(|a| a.1 & STREET == 0).collect();
=======
        let areas: Vec<(u32, u32)> = areas.into_iter().filter(|a| a.1 & STREET == 0).collect();
>>>>>>> t3/search-small-tables
        // (some word of a street: a reader has to know that there is one, if no name says so)
        let few = areas.is_empty() && places < FEW;
        if few && words.binary_search(&word).is_ok() {
            continue;
        }
<<<<<<< HEAD
        let cut = areas.len() > AREAS || areas.is_empty();
        areas.sort_by_key(|a| (std::cmp::Reverse(a.1), a.0));
        areas.truncate(if cut { 0 } else { AREAS });
        areas.sort_unstable();
=======
        let (areas, cut) = kept(areas);
>>>>>>> t3/search-small-tables
        let areas: Vec<(u32, u8)> = areas.into_iter().map(|(a, n)| (a, n.max(1).ilog2() as u8)).collect();
        // (they come on top: a reader loads a page or two, and the others in it stay the same)
        if !few {
            size += 6 + areas.len() * 2;
            of_addresses.push(word.clone());
        }
        page.push(Word { word, places, areas, cut });
        if !few && size > o.page * 3 / 2 {
            put(&mut w, &mut page)?;
            size = 0;
        }
    }
    put(&mut w, &mut page)?;
    sections.push(("words of addresses", raw, stored));

<<<<<<< HEAD
=======
    // the words for a kind of place: a search asks for one of the pages, whatever is typed
    let words_of_kinds: Vec<(&String, String)> =
        owm_search::kinds::words().iter().map(|(w, tags)| (w, format!("{w}\t{tags}"))).collect();
    let mut kind_pages = Pages::default();
    let mut last = "";
    let (mut stored, mut raw) = (0, 0);
    for page in words_of_kinds.chunks(o.kinds) {
        let lines: Vec<&str> = page.iter().map(|(_, line)| line.as_str()).collect();
        let bytes = area_write::vocabulary(&lines);
        raw += bytes.len() as u64;
        let l = w.linked(&bytes)?;
        stored += l.len as u64;
        kind_pages.0.push((after(last, page[0].0), l));
        last = page[page.len() - 1].0;
    }
    sections.push(("words for a kind", raw, stored));

>>>>>>> t3/search-small-tables
    // the words by what a slip leaves of them
    let named = words.iter().zip(&frequency).filter(|(w, _)| own(w));
    let mut meant: BTreeMap<&str, (u32, bool)> = named.map(|(w, n)| (w.as_str(), (*n, false))).collect();
    for word in &of_addresses {
        meant.entry(word).or_default().1 = true;
    }
    let slips = Slips::new(meant.iter().map(|(w, (n, address))| Meant {
        word: w.to_string(),
        names: about(*n),
        address: *address,
    }));
    w.section("slips", VERSION, Kind::Sheets, Codec::Raw);
    for i in 0..slips.sheets {
        w.sheet(&slips.sheet(i))?.ok_or_else(|| io::Error::other("a sheet of slips is too long"))?;
    }
    notes.push(format!("{} words with {} forms in {} sheets", meant.len(), slips.entries(), slips.sheets));
    sections.push(("slips", slips.entries() as u64 * 16, slips.sheets as u64 * owm_store::SHEET as u64));
    log("slips written");

    // what comes with the root
    w.section("search", VERSION, Kind::Dense, Codec::Raw);
    let names = |cc: &String| e.meta.countries.get(cc).cloned().unwrap_or_default();
    let meta = Meta {
        version: VERSION as u32,
        languages: e.meta.languages.clone(),
        place_languages: e.meta.place_languages.clone(),
        countries: codes.iter().map(|cc| (cc.clone(), names(cc))).collect(),
        country_codes: codes,
        kv: kinds,
        docs: n as u64,
        housenumbers: n_houses,
        data_timestamp: e.meta.data_timestamp.clone(),
        built: e.meta.built.clone(),
        ..Meta::default()
    };
    let mut head = Vec::new();
    let json = serde_json::to_vec(&meta)?;
    put_varint(&mut head, json.len() as u64);
    head.extend(&json);
    for keys in [&shared.name_keys, &shared.extra_keys] {
        put_varint(&mut head, keys.len() as u64);
        for k in keys {
            put_string(&mut head, k);
        }
    }
<<<<<<< HEAD
=======
    put_varint(&mut head, shared.own_keys as u64);
>>>>>>> t3/search-small-tables
    let letters = top(&entries, o.letters);
    let mut nodes = Vec::new();
    let before = letters.first().map_or(0, |e| e.link.at + e.link.len as u64);
    put_varint(&mut nodes, before);
    write_entries(&mut nodes, &letters, before);
<<<<<<< HEAD
    let at = [json.len(), area_list.len()];
    head.extend(&area_list);
    head.extend(&nodes);
    tree_pages.write(&mut head);
    for (what, bytes) in [("countries, kinds", &json), ("areas", &area_list), ("one-letter nodes", &nodes)] {
        let alone = packer.pack_root(bytes).len();
        notes.push(format!("root, {what}: {} bytes, {alone} on their own", bytes.len()));
    }
    word_pages.write(&mut head);
    if head.len() > ROOT {
        return Err(io::Error::other(format!("a root of {} bytes, more than a reader takes", head.len())));
    }
    let packed = packer.pack_root(&head);
=======
    // (each part and column on its own, they have little in common)
    let (areas, columns) = area_write::areas(all, &area_list);
    let at = [json.len(), areas.len()];
    let mut borders = vec![head.len()];
    borders.extend(columns.iter().map(|b| head.len() + b));
    head.extend(&areas);
    borders.push(head.len());
    head.extend(&nodes);
    borders.push(head.len());
    borders.push(tree_pages.write(&mut head));
    borders.push(head.len());
    borders.push(word_pages.write(&mut head));
    borders.push(head.len());
    borders.push(kind_pages.write(&mut head));
    for (what, bytes) in [("countries, kinds", &json), ("areas", &areas), ("one-letter nodes", &nodes)] {
        let alone = packer.pack_root(bytes, &[]).len();
        notes.push(format!("root, {what}: {} bytes, {alone} on their own", bytes.len()));
    }
    if head.len() > ROOT {
        return Err(io::Error::other(format!("a root of {} bytes, more than a reader takes", head.len())));
    }
    let packed = packer.pack_root(&head, &borders);
>>>>>>> t3/search-small-tables
    sections.push(("with the root", head.len() as u64, packed.len() as u64));
    eprintln!("root: json {} areas {} of {} bytes", at[0], at[1], head.len());
    w.meta(packed);
    let built = w.finish()?;
    sections.push(("all", 0, built.len));
    // (whatever a reader refuses of the root is an error here)
<<<<<<< HEAD
    let file = std::sync::Arc::new(std::fs::File::open(out)?);
    let mut reader = crate::measure::Host::open(file, crate::measure::STORE, Default::default())?;
    reader.measured(&["/api?q=a&limit=1".into()])?;
    log(&format!("done, the root is {} bytes", built.len - built.root));
    io::stderr().flush()?;
    Ok(Report { sections, notes })
=======
    let file = std::sync::Arc::new(std::fs::File::open(&partial)?);
    let mut reader = crate::measure::Host::open(file, crate::measure::STORE, Default::default())?;
    reader.measured(&["/api?q=a&limit=1".into()])?;
    std::fs::rename(&partial, out)?;
    log(&format!("done, the root is {} bytes", built.len - built.root));
    io::stderr().flush()?;
    Ok(Report { id: built.id, sections, notes })
>>>>>>> t3/search-small-tables
}

/// A street that has houses.
struct Street {
    doc: u32,
    id: u32,
    /// (without `Info.h`: that is only known afterwards)
    place: Source,
    houses: Vec<SourceHouse>,
}

impl Street {
    fn part<'a>(&'a self, houses: &'a [SourceHouse], before: u32) -> SourceStreet<'a> {
        SourceStreet { id: self.id, place: &self.place, houses, before, all: self.houses.len() as u32 }
    }
}

/// The words of a street and how high its numbers go, for `area::Starts`.
fn beginning(s: &SourceStreet) -> (Vec<String>, u8) {
    let words = s.place.info.n.values().flat_map(|n| text::words(n)).collect();
<<<<<<< HEAD
    (words, s.houses.iter().map(|h| height(&text::norm_housenumber(&h.house.number))).max().unwrap_or(0))
=======
    let highest = |h: &SourceHouse| area_write::highest(&text::norm_housenumber(&h.house.number));
    (words, s.houses.iter().map(highest).max().unwrap_or(0))
>>>>>>> t3/search-small-tables
}

/// The sheets of an area's houses: the number of the first, the box of each, its streets.
struct Sheets {
    first: u32,
    boxes: Vec<[i32; 4]>,
    starts: Vec<Vec<(Vec<String>, u8)>>,
}

<<<<<<< HEAD
/// Set for the count of a word that only is in the names of streets.
const STREET: u32 = 1 << 31;

=======
/// The areas of an address's word that a reader gets to know, ascending, and whether there are more.
fn kept(mut areas: Vec<(u32, u32)>) -> (Vec<(u32, u32)>, bool) {
    let cut = areas.len() > AREAS || areas.is_empty();
    areas.sort_by_key(|a| (std::cmp::Reverse(a.1), a.0));
    // (a big town is there, though some places far away have the word too. "Saint" is anywhere)
    let all: u64 = areas.iter().map(|a| a.1 as u64).sum();
    areas.truncate(AREAS);
    if areas.iter().map(|a| a.1 as u64).sum::<u64>() * 2 < all {
        areas.clear();
    }
    areas.sort_unstable();
    (areas, cut)
}

/// Set for the count of a word that only is in the names of streets.
const STREET: u32 = 1 << 31;

/// Tags that only the place on the screen needs: links, contacts, texts, ids in other collections
/// ("contact:website", "wheelchair:description", "overture:id"). They are a third of what a search
/// would load, so they stand apart (`owm_search::pack::details`). What filters ask for stays with the
/// place. (`overture:id` too: with the places it is 13 % of what a search loads. With `details=0` a place
/// that isn't in OSM has a `pack_id` instead: an app has to ask again before it saves or shares one.)
fn stands_apart(key: &str) -> bool {
    const APART: [&str; 12] = [
        "website",
        "contact",
        "phone",
        "email",
        "url",
        "description",
        "image",
        "wikipedia",
        "wikimedia_commons",
        "panoramax",
        "mapillary",
        "overture",
    ];
    key.split(':').any(|part| APART.contains(&part))
}

>>>>>>> t3/search-small-tables
/// The keys, the most used first.
fn by_use(keys: BTreeMap<String, u32>) -> Vec<String> {
    let mut list: Vec<(String, u32)> = keys.into_iter().collect();
    list.sort_by_key(|k| std::cmp::Reverse(k.1));
    list.into_iter().map(|k| k.0).collect()
}

/// Packs blocks away from the writer, on any thread.
struct Packer;

impl Packer {
    fn pack(&self, data: &[u8]) -> Vec<u8> {
<<<<<<< HEAD
        self.pack_as(Kind::Linked, data)
    }

    /// (a root may be larger than a block)
    fn pack_root(&self, data: &[u8]) -> Vec<u8> {
        self.pack_as(Kind::Dense, data)
    }

    fn pack_as(&self, kind: Kind, data: &[u8]) -> Vec<u8> {
        let mut w = PackWriter::new(io::sink());
        w.section("x", 0, kind, Codec::Deflate);
        w.packed(data).expect("a block that isn't too large").into_owned()
=======
        let mut w = PackWriter::new(io::sink());
        w.section("x", 0, Kind::Linked, Codec::Deflate);
        w.packed(data).expect("a block that isn't too large").into_owned()
    }

    /// A block of places, whose columns begin at these borders.
    fn pack_places(&self, data: &[u8], borders: &[usize]) -> Vec<u8> {
        self.pack_columns(Kind::Linked, data, borders)
    }

    /// (a root may be larger than a block)
    fn pack_root(&self, data: &[u8], borders: &[usize]) -> Vec<u8> {
        self.pack_columns(Kind::Dense, data, borders)
    }

    fn pack_columns(&self, kind: Kind, data: &[u8], borders: &[usize]) -> Vec<u8> {
        let mut w = PackWriter::new(io::sink());
        w.section("x", 0, kind, Codec::Deflate);
        w.packed_columns(data, borders).expect("a block that isn't too large").into_owned()
>>>>>>> t3/search-small-tables
    }
}

fn houses(e: &Engine, (first, count): (u64, u32), new_id: &dyn Fn(u32) -> Option<u32>) -> Vec<SourceHouse> {
    (first..first + count as u64)
        .filter_map(|i| {
            let h = e.hn(i)?;
            let parts = e.hn_parts(i);
            let osm = match model::hn_doc(h.osm) {
                // (one outside of the box is a named place too)
                Some(doc) => new_id(doc).map_or(model::HN_DOC_UNLINKED, |id| model::HN_DOC | id as u64),
                None => h.osm,
            };
            let house = House {
                lon: h.lon,
                lat: h.lat,
                osm,
                number: e.hn_text(&h),
                postcode: e.string(h.postcode).map(str::to_string),
                street: 0,
            };
            Some(SourceHouse { house, parts: [parts.0.unwrap_or_default(), parts.1.unwrap_or_default()] })
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
fn plan<I: Iterator<Item = u32>>(
    input: &Input,
    words: &[String],
    frequency: &[u32],
    importance: &[f32],
    points: &[At],
    cell: Cell,
    first_id: u32,
    own: &dyn Fn(u32) -> I,
    o: &Options,
) -> Plan {
    let own_word = |w: u32| !words[w as usize].starts_with(|c: char| ('\u{E000}'..'\u{F900}').contains(&c));
    // (word, place, primary)
    let mut list: Vec<(&str, u32, bool)> = Vec::new();
<<<<<<< HEAD
    let mut tags: Vec<(String, u32)> = Vec::new();
=======
    let mut tags: Vec<(String, u32, bool)> = Vec::new();
>>>>>>> t3/search-small-tables
    let mut vocabulary: Vec<u32> = Vec::new();
    for (_, _, _, i) in &points[cell.range.clone()] {
        let mine: Vec<u32> = own(*i).filter(|w| own_word(*w)).collect();
        vocabulary.extend(&mine);
<<<<<<< HEAD
        let primary = mine.iter().copied().min_by_key(|w| (frequency[*w as usize], *w));
        match primary {
            None => list.push(("", *i, true)),
            Some(p) => list.extend(mine.iter().map(|w| (words[*w as usize].as_str(), *i, *w == p))),
        }
        let d = input.doc(*i);
        if d.flags & (model::F_STREET | model::F_POSTCODE) == 0 {
            let kv = &input.e.meta.kv[d.kv as usize];
            if TAGS.iter().any(|t| kv.starts_with(t)) {
                tags.push((tag_word(kv), *i));
            }
        }
    }
    list.extend(tags.iter().map(|(w, i)| (w.as_str(), *i, false)));
=======
        let d = input.doc(*i);
        let kv = &input.e.meta.kv[d.kv as usize];
        // (a bus stop is a `highway` too, and to the index therefore a street)
        let is_listed =
            d.flags & model::F_POSTCODE == 0 && kv.split_once('=').is_some_and(|(k, v)| listed(k, Some(v)));
        // one that no word finds stands only with those of its kind
        let only_there = is_listed && mine.is_empty() && d.flags & model::F_CATEGORY_ONLY != 0;
        if is_listed {
            tags.push((tag_word(kv), *i, only_there));
        }
        let primary = mine.iter().copied().min_by_key(|w| (frequency[*w as usize], *w));
        match primary {
            None if only_there => (),
            None => list.push(("", *i, true)),
            Some(p) => list.extend(mine.iter().map(|w| (words[*w as usize].as_str(), *i, *w == p))),
        }
    }
    list.extend(tags.iter().map(|(w, i, primary)| (w.as_str(), *i, *primary)));
>>>>>>> t3/search-small-tables
    // (their numbers are in the order of the words)
    vocabulary.sort_unstable();
    vocabulary.dedup();
    let better = |a: u32, b: u32| importance[b as usize].total_cmp(&importance[a as usize]).then(a.cmp(&b));
    list.sort_unstable_by(|a, b| a.0.cmp(b.0).then(b.2.cmp(&a.2)).then(better(a.1, b.1)));
    let mut buckets: Vec<(String, Vec<(u32, bool)>)> = Vec::new();
    let mut common = Vec::new();
    for group in list.chunk_by(|a, b| a.0 == b.0) {
        let word = group[0].0;
        let mut group: Vec<(u32, bool)> = group.iter().map(|g| (g.1, g.2)).collect();
        if group.len() > o.common && !word.starts_with('\u{1}') {
            let mut others: Vec<(u32, bool)> = group.iter().copied().filter(|g| !g.1).collect();
            others.sort_by(|a, b| better(a.0, b.0));
            if others.len() > o.common {
                common.push(word.to_string());
            }
            others.truncate(o.common);
            group.retain(|g| g.1);
            group.extend(others);
        }
        // (a word with several blocks has them for itself: `Header::with_word`)
        if group.len() > o.bucket {
            let blocks = group.len().div_ceil(o.bucket);
            buckets
                .extend(group.chunks(group.len().div_ceil(blocks)).map(|c| (word.to_string(), c.to_vec())));
            continue;
        }
        match buckets.last_mut() {
            Some((_, b)) if b.len() + group.len() <= o.bucket => b.extend(group),
            _ => buckets.push((word.to_string(), group)),
        }
    }
    // a place once per block, as the primary one if it is that
    for (_, b) in &mut buckets {
        let mut seen: HashMap<u32, bool> = HashMap::new();
        for (i, p) in b.iter() {
            *seen.entry(*i).or_default() |= p;
        }
        b.retain_mut(|(i, p)| match seen.remove(i) {
            Some(primary) => {
                *p = primary;
                true
            }
            None => false,
        });
    }
    Plan { cell, buckets, common, vocabulary, first_id }
}

<<<<<<< HEAD
/// Kinds of places that "around here" asks for.
const TAGS: [&str; 12] = [
    "amenity=",
    "shop=",
    "tourism=",
    "leisure=",
    "historic=",
    "natural=",
    "railway=",
    "highway=",
    "aeroway=",
    "public_transport=",
    "healthcare=",
    "craft=",
];

=======
>>>>>>> t3/search-small-tables
struct Written {
    area: Area,
    header: Vec<u8>,
    blocks: Vec<Vec<u8>>,
<<<<<<< HEAD
=======
    /// bytes of the last of them, the tags that stand apart
    details: u64,
>>>>>>> t3/search-small-tables
    raw: u64,
    words: Vec<(String, u32)>,
}

#[allow(clippy::too_many_arguments)]
fn write_area(
    input: &Input,
    all_words: &[String],
    p: &Plan,
    sheets: &Sheets,
    points: &[At],
    importance: &[f32],
    shared: &Shared,
    packer: &Packer,
    o: &Options,
) -> Written {
    let range = p.cell.range.clone();
    let members: Vec<u32> = points[range].iter().map(|p| p.3).collect();
    let sources: HashMap<u32, Source> = members.iter().map(|i| (*i, input.source(*i))).collect();
    let mut table = Table::default();
    // the most common addresses first
    let mut counts: HashMap<&FullAddress, u32> = HashMap::new();
<<<<<<< HEAD
=======
    let by_words = |i: &u32| sources[i].doc.flags & model::F_CATEGORY_ONLY == 0;
>>>>>>> t3/search-small-tables
    let mut words: BTreeMap<String, u32> = BTreeMap::new();
    let mut streets: BTreeMap<String, u32> = BTreeMap::new();
    let mut countries: BTreeMap<u16, u32> = BTreeMap::new();
    for i in &members {
        let s = &sources[i];
<<<<<<< HEAD
        *counts.entry(&s.address).or_default() += 1;
        *countries.entry(s.address.country).or_default() += 1;
=======
        *counts.entry(&s.address).or_default() += by_words(i) as u32;
        *countries.entry(s.address.country).or_default() += 1;
        if !by_words(i) {
            continue;
        }
>>>>>>> t3/search-small-tables
        let mut own: Vec<String> =
            s.info.s.iter().flat_map(|s| s.values()).flat_map(|n| text::words(n)).collect();
        own.sort_unstable();
        own.dedup();
        for w in own {
            *streets.entry(w).or_default() += 1;
        }
    }
    let mut counts: Vec<(&FullAddress, u32)> = counts.into_iter().collect();
    counts.sort_by(|a, b| {
<<<<<<< HEAD
        let key = |a: &FullAddress| (a.parts.clone(), a.postcode.clone(), a.country, a.more.clone());
=======
        let key = |a: &FullAddress| (a.parts.clone(), a.postcode.clone(), a.country, a.further());
>>>>>>> t3/search-small-tables
        b.1.cmp(&a.1).then_with(|| key(a.0).cmp(&key(b.0)))
    });
    for (a, n) in &counts {
        table.add(a);
<<<<<<< HEAD
        let mut own: Vec<String> =
            a.parts.iter().flat_map(|p| p.values()).flat_map(|n| text::words(n)).collect();
        own.extend(a.postcode.iter().flat_map(|p| postcode_words(p)));
        own.extend(a.more.split_whitespace().map(str::to_string));
=======
        if *n == 0 {
            continue;
        }
        let mut own: Vec<String> =
            a.parts.iter().flat_map(|p| p.values()).flat_map(|n| text::words(n)).collect();
        own.extend(a.postcode.iter().flat_map(|p| postcode_words(p)));
        own.extend(a.further().split_whitespace().map(str::to_string));
>>>>>>> t3/search-small-tables
        own.sort_unstable();
        own.dedup();
        for w in own {
            *words.entry(w).or_default() += n;
        }
    }
    let mut raw = 0u64;
    let mut block = |list: &[(u32, bool)]| -> (Vec<u8>, Link) {
        let mut places: Vec<(u32, bool, &Source)> = list
            .iter()
            .map(|(i, primary)| (input.ids[*i as usize] - p.first_id, *primary, &sources[i]))
            .collect();
        // alike ones next to each other
        places.sort_by(|a, b| a.2.info.n.cmp(&b.2.info.n).then(a.0.cmp(&b.0)));
        let mut out = Vec::new();
<<<<<<< HEAD
        put_places(&mut out, shared, &places, |a| table.id(a));
        raw += out.len() as u64;
        let packed = packer.pack(&out);
        let link = Link { at: 0, len: packed.len() as u32, crc: owm_store::crc32(&packed) };
=======
        let borders = put_places(&mut out, shared, &places, |a| table.id(a));
        raw += out.len() as u64;
        let packed = packer.pack_places(&out, &borders);
        let link = Link { at: 0, len: packed.len() as u32 };
>>>>>>> t3/search-small-tables
        (packed, link)
    };
    let mut best = members.clone();
    best.sort_by(|a, b| importance[*b as usize].total_cmp(&importance[*a as usize]).then(a.cmp(b)));
    let shown = |i: &u32| sources[i].doc.flags & model::F_HIDDEN == 0;
<<<<<<< HEAD
    let best: Vec<(u32, bool)> = best.into_iter().filter(shown).take(o.top).map(|i| (i, false)).collect();
=======
    let found = best.into_iter().filter(|i| shown(i) && by_words(i));
    let best: Vec<(u32, bool)> = found.take(o.top).map(|i| (i, false)).collect();
>>>>>>> t3/search-small-tables
    // (enough to tell on which side of a border the map is)
    let at_border: Vec<(u16, i32, i32)> = match countries.len() {
        0 | 1 => Vec::new(),
        _ => {
            best.iter().map(|(i, _)| &sources[i]).map(|s| (s.address.country, s.doc.lon, s.doc.lat)).collect()
        }
    };
    let country = countries.iter().max_by_key(|c| (*c.1, std::cmp::Reverse(*c.0))).map_or(0, |c| *c.0);
    let (top, top_link) = block(&best);
    let mut area = Area {
        bounds: p.cell.bounds,
        first_id: p.first_id,
        places: members.len() as u32,
        country,
        border: countries.len() > 1,
        reach: [0; 4],
        header: Link::default(),
        top: top_link,
<<<<<<< HEAD
    };
    let corners = sheets.boxes.iter().flat_map(|b| [(b[0], b[1]), (b[2], b[3])]);
    let further = members.iter().flat_map(|i| &sources[i].info.pts);
    let further = further.map(|p| (model::enc_coord(p[0] as f64), model::enc_coord(p[1] as f64)));
    for (lon, lat) in corners.chain(further) {
=======
        end: 0,
    };
    let corners = sheets.boxes.iter().flat_map(|b| [(b[0], b[1]), (b[2], b[3])]);
    let mut further = HashMap::new();
    for i in &members {
        further.insert(*i, input.further_points(*i, &sources[i].info).expect("the index's points"));
    }
    for (lon, lat) in corners.chain(further.values().flatten().copied()) {
>>>>>>> t3/search-small-tables
        let [w, s, e, n] = area.bounds;
        for (reach, out) in area.reach.iter_mut().zip([w - lon, s - lat, lon - e, lat - n]) {
            // (the reader has its points rounded to 1e-5°)
            *reach = (*reach).max(((out + 100).max(0) as u32).div_ceil(REACH as u32));
        }
    }
    let mut buckets = Vec::new();
    let mut blocks = Vec::new();
    for (word, places) in &p.buckets {
        let (packed, link) = block(places);
        buckets.push((word.clone(), link, places.iter().filter(|p| p.1).count() as u32));
        blocks.push(packed);
    }
<<<<<<< HEAD
    let mut at: Vec<(u32, i32, i32)> = members
        .iter()
        .filter(|i| shown(i))
        .flat_map(|i| {
            let (s, id) = (&sources[i], input.ids[*i as usize] - p.first_id);
            let own = (id, s.doc.lon, s.doc.lat);
            let more = s
                .info
                .pts
                .iter()
                .map(move |p| (id, model::enc_coord(p[0] as f64), model::enc_coord(p[1] as f64)));
            std::iter::once(own).chain(more)
        })
        .collect();
    at.sort_unstable();
    let bytes = area_write::points(&at);
    raw += bytes.len() as u64;
    let where_ = packer.pack(&bytes);
    let points_link = Link { at: 0, len: where_.len() as u32, crc: owm_store::crc32(&where_) };
=======
    let mut bytes = Vec::new();
    for named in [true, false] {
        let mut at: Vec<(u32, i32, i32)> = members
            .iter()
            .filter(|i| shown(i) && by_words(i) == named)
            .flat_map(|i| {
                let (s, id) = (&sources[i], input.ids[*i as usize] - p.first_id);
                let own = (id, s.doc.lon, s.doc.lat);
                std::iter::once(own).chain(further[i].iter().map(move |p| (id, p.0, p.1)))
            })
            .collect();
        at.sort_unstable();
        at.dedup();
        area_write::points(&mut bytes, &at);
    }
    raw += bytes.len() as u64;
    let where_ = packer.pack(&bytes);
    let points_link = Link { at: 0, len: where_.len() as u32 };
>>>>>>> t3/search-small-tables
    let list: Vec<&str> = p.vocabulary.iter().map(|w| all_words[*w as usize].as_str()).collect();
    let bytes = area_write::vocabulary(&list);
    raw += bytes.len() as u64;
    let own_words = packer.pack(&bytes);
<<<<<<< HEAD
    let words_link = Link { at: 0, len: own_words.len() as u32, crc: owm_store::crc32(&own_words) };
    let bytes = area_write::starts(&sheets.starts);
    raw += bytes.len() as u64;
    let starts = packer.pack(&bytes);
    let starts_link = Link { at: 0, len: starts.len() as u32, crc: owm_store::crc32(&starts) };
=======
    let words_link = Link { at: 0, len: own_words.len() as u32 };
    let bytes = area_write::starts(&sheets.starts);
    raw += bytes.len() as u64;
    let starts = packer.pack(&bytes);
    let starts_link = Link { at: 0, len: starts.len() as u32 };
    // the tags that stand apart
    let mut apart: Vec<Vec<(u32, &Names)>> = vec![Vec::new(); members.len().div_ceil(IN_BLOCK as usize)];
    for i in members.iter().filter(|i| has_tags(&sources[i], shared, false)) {
        let number = input.ids[*i as usize] - p.first_id;
        apart[(number / IN_BLOCK) as usize].push((number, &sources[i].info.x));
    }
    let mut details = Vec::new();
    for mut places in apart {
        places.sort_unstable_by_key(|p| p.0);
        let bytes = details_write::block(&places, shared);
        raw += bytes.len() as u64;
        details.push(if places.is_empty() { Vec::new() } else { packer.pack(&bytes) });
    }
    let list: Vec<u32> = details.iter().map(|b| b.len() as u32).collect();
    let bytes = details_write::list(&list);
    raw += bytes.len() as u64;
    let list = packer.pack(&bytes);
    let details_link = Link { at: 0, len: list.len() as u32 };
    details.insert(0, list);
>>>>>>> t3/search-small-tables
    let header = area_write::header(
        &area,
        &area_write::Parts {
            points: points_link,
            words: words_link,
            starts: starts_link,
            buckets: &buckets,
<<<<<<< HEAD
=======
            details: details_link,
>>>>>>> t3/search-small-tables
            first_sheet: sheets.first,
            sheets: &sheets.boxes,
            common: &p.common,
            countries: &at_border,
            addresses: &table,
        },
        shared,
    );
    raw += header.len() as u64;
    let header = packer.pack(&header);
    let mut list: Vec<(String, u32)> = words.iter().map(|(w, n)| (w.clone(), *n)).collect();
    list.extend(streets.into_iter().filter(|(w, _)| !words.contains_key(w)).map(|(w, n)| (w, n | STREET)));
    Written {
        area,
        header,
<<<<<<< HEAD
        blocks: [top, where_, own_words, starts].into_iter().chain(blocks).collect(),
=======
        details: details.iter().map(|b| b.len() as u64).sum(),
        blocks: [top, where_, own_words, starts].into_iter().chain(blocks).chain(details).collect(),
>>>>>>> t3/search-small-tables
        raw,
        words: list,
    }
}

<<<<<<< HEAD
/// A block's places, without what is below it.
fn tree_block(input: &Input, places: &[u32], shared: &Shared) -> Vec<u8> {
=======
/// A block's places, without what is below it, and where their columns begin.
fn tree_block(input: &Input, places: &[u32], shared: &Shared) -> (Vec<u8>, Vec<usize>) {
>>>>>>> t3/search-small-tables
    let sources: Vec<(u32, Source)> =
        places.iter().map(|i| (input.ids[*i as usize], input.source(*i))).collect();
    let mut table = Table::default();
    let mut list: Vec<(u32, bool, &Source)> = sources.iter().map(|(id, s)| (*id, false, s)).collect();
    list.sort_by(|a, b| a.2.info.n.cmp(&b.2.info.n).then(a.0.cmp(&b.0)));
    for (_, _, s) in &list {
        table.add(&s.address);
    }
    let mut out = Vec::new();
    table.write(&mut out, shared);
<<<<<<< HEAD
    put_places(&mut out, shared, &list, |a| table.id(a));
    out
=======
    let borders = put_places(&mut out, shared, &list, |a| table.id(a));
    (out, borders)
>>>>>>> t3/search-small-tables
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;
    use std::sync::Arc;

    use super::*;
    use crate::measure::Host;
    use openwebmap_geocoder::{build as index, server};
    use owm_search::index::{Ask, Filter, Index, Need, Part};
    use owm_search::pack::{Limits, Pack, Searcher};
    use owm_store::{Range, Store, TRAILER, Trailer, drive, retry};
    use serde_json::Value;

    const PLACES: &str = include_str!("../../../../apps/geocoder/testdata/fixture.jsonl");

    /// The places of an answer. (Not their order: two streets of the same name are equally good.)
    fn found(answer: &str) -> BTreeSet<u64> {
        let v: Value = serde_json::from_str(answer).unwrap();
        v["features"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f["properties"]["osm_id"].as_u64().unwrap_or(0))
            .collect()
    }

    /// The index of the small fixture and its pack, in a directory of its own.
    fn packed(name: &str) -> std::path::PathBuf {
<<<<<<< HEAD
        let dir = std::env::temp_dir().join(format!("search-pack-{name}-{}", std::process::id()));
=======
        packed_of(name, PLACES, &[])
    }

    fn packed_of(name: &str, places: &str, tags: &[&str]) -> std::path::PathBuf {
        packed_in(8, name, places, tags)
    }

    /// … with so many places in an area.
    fn packed_in(area: usize, name: &str, places: &str, tags: &[&str]) -> std::path::PathBuf {
        packed_with(area, name, places, tags, None)
    }

    /// … and with these facilities, which the dump lacks (one a line).
    fn packed_with(
        area: usize,
        name: &str,
        places: &str,
        tags: &[&str],
        facilities: Option<&str>,
    ) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("search-pack-{name}-{}", std::process::id()));
        let facilities = facilities.map(|lines| {
            std::fs::create_dir_all(&dir).unwrap();
            let file = dir.join("facilities.jsonl");
            std::fs::write(&file, lines).unwrap();
            file
        });
>>>>>>> t3/search-small-tables
        let options = index::Options {
            out: dir.join("index"),
            tmp: dir.join("tmp"),
            mem_mb: 256,
            threads: 2,
            languages: ["de", "nl", "en", "fr"].map(String::from).to_vec(),
            place_languages: Vec::new(),
<<<<<<< HEAD
            extra_tags: Vec::new(),
            max_bad_ratio: 0.001,
            names: None,
        };
        index::build(PLACES.as_bytes(), &options).unwrap();
        let shape = Shape { node: 2, ..Options::default().shape };
        build(&options.out, &dir.join("pack"), &Options { area: 8, shape, ..Options::default() }).unwrap();
        dir
    }

=======
            extra_tags: tags.iter().map(|t| t.to_string()).collect(),
            max_bad_ratio: 0.001,
            names: None,
            facilities,
        };
        index::build(places.as_bytes(), &options).unwrap();
        let shape = Shape { node: 2, ..Options::default().shape };
        // (small pages, so that there are several)
        let o = Options { area, shape, page: 400, ..Options::default() };
        build(&options.out, &dir.join("pack"), &o).unwrap();
        dir
    }

    /// Websites and the like stand apart from the places: an answer has them all the same, a filter can
    /// ask for them, and `details=0` leaves them out.
    #[test]
    fn tags_that_stand_apart_are_in_the_answer() {
        let tags = ["cuisine", "website", "contact:phone", "opening_hours", "wikidata"];
        // most places have some, one of three only tags that stand with it, or none
        let tagged = |(i, line): (usize, &str)| {
            let Some(place) = line.strip_suffix("}]}").filter(|l| l.contains("Place") && i % 5 > 0) else {
                return format!("{line}\n");
            };
            let mut tags = format!(r#""cuisine":"pizza;{i}""#);
            if i % 3 > 0 {
                tags += &format!(r#","website":"https://example.org/{i}","contact:phone":"030-{i}""#);
            }
            let place = match place.split_once(r#""extra":{"#) {
                Some((before, own)) => format!(r#"{before}"extra":{{{tags},{own}}}]}}"#),
                None => format!(r#"{place},"extra":{{{tags}}}}}]}}"#),
            };
            place + "\n"
        };
        let places: String = PLACES.lines().enumerate().map(tagged).collect();
        let dir = packed_of("apart", &places, &tags);
        let e = Engine::open(&dir.join("index")).unwrap();
        let file = || Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
        let mut host = Host::open(file(), 1 << 24, Limits::default()).unwrap();
        let shown = |answer: &str| -> BTreeMap<String, Value> {
            let v: Value = serde_json::from_str(answer).unwrap();
            let list = v["features"].as_array().unwrap().iter().map(|f| &f["properties"]);
            list.map(|p| (format!("{} {}", p["osm_type"], p["osm_id"]), p["extra"].clone())).collect()
        };
        let mut apart = 0;
        for d in (0..e.n_docs).filter_map(|i| e.doc(i)) {
            let (lon, lat) = (model::dec_coord(d.doc.lon), model::dec_coord(d.doc.lat));
            for filter in ["", "&osm_extra=cuisine:pizza", "&osm_extra=contact:phone:030-19|cuisine:24"] {
                let q = format!("lon={lon}&lat={lat}&radius=50&limit=50{filter}");
                let server = shown(&server::handle_reverse(&e, &q).unwrap());
                let (answers, _) = host.round(&[format!("/reverse?{q}")]).unwrap();
                assert_eq!(shown(&answers[0].1), server, "{q}");
                let (answers, _) = host.round(&[format!("/reverse?{q}&details=0")]).unwrap();
                let without = shown(&answers[0].1);
                assert_eq!(without.len(), server.len(), "{q}");
                for (id, mut tags) in server {
                    if let Some(tags) = tags.as_object_mut() {
                        apart += tags.remove("website").is_some() as u32;
                        tags.remove("contact:phone");
                    }
                    assert_eq!(without[&id], tags, "{q}");
                }
            }
        }
        assert!(apart > 50, "{apart}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Two shops at one point that aren't in OSM: `details=0` lacks their ids, but tells them apart.
    #[test]
    fn places_without_an_osm_id_are_told_apart() {
        let place = |i: u32| {
            let what = r#""osm_key":"shop","osm_value":"books","address_type":"other","importance":0.01"#;
            let more = format!(r#""name":{{"name":"Leseeck{i}"}},"extra":{{"overture:id":"abc{i}"}}"#);
            let at = r#""country_code":"de","centroid":[9.8,51.4]"#;
            format!(r#"{{"type":"Place","content":[{{"place_id":{},{what},{more},{at}}}]}}"#, 70_000 + i)
                + "\n"
        };
        let places = PLACES.to_string() + &(0..2).map(place).collect::<String>();
        let dir = packed_of("overture", &places, &["overture:id"]);
        let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
        let mut host = Host::open(file, 1 << 24, Limits::default()).unwrap();
        let mut shown = |more: &str| -> Vec<[Value; 2]> {
            let q = format!("/reverse?lon=9.8&lat=51.4&limit=5&osm_tag=shop:books{more}");
            let v: Value = serde_json::from_str(&host.round(&[q]).unwrap().0[0].1).unwrap();
            let list = v["features"].as_array().unwrap().iter().map(|f| &f["properties"]);
            list.map(|p| [p["pack_id"].clone(), p["extra"]["overture:id"].clone()]).collect()
        };
        let mut with = shown("");
        with.sort_by_key(|p| p[1].to_string());
        assert_eq!(with, [[Value::Null, "abc0".into()], [Value::Null, "abc1".into()]]);
        let without = shown("&details=0");
        assert!(without.len() == 2 && without.iter().all(|p| p[0].is_u64() && p[1].is_null()), "{without:?}");
        assert_ne!(without[0], without[1]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The same in an area of many blocks of such tags, for places found by their names too. Without
    /// the tags less is loaded, not only shown.
    #[test]
    fn tags_that_stand_apart_are_found_in_any_block() {
        let place = |i: u32| {
            let what = r#""osm_key":"amenity","osm_value":"cafe","address_type":"other","importance":0.01"#;
            // (some have none, more of them in a row than a block has)
            let tags = match i {
                40..80 => String::new(),
                _ if i.is_multiple_of(3) => r#","extra":{"cuisine":"cake"}"#.into(),
                _ => format!(r#","extra":{{"cuisine":"cake","website":"https://example.org/{i}"}}"#),
            };
            let id = format!(r#""place_id":{0},"object_type":"N","object_id":{0}"#, 70_000 + i);
            let name = format!(r#""name":{{"name":"Kiosk{i}"}},"country_code":"de""#);
            let at = format!(r#""centroid":[{:.4},51.4]"#, 9.8 + 0.002 * i as f64);
            format!(r#"{{"type":"Place","content":[{{{id},{what},{name},{at}{tags}}}]}}"#) + "\n"
        };
        let places = PLACES.to_string() + &(100..300).map(place).collect::<String>();
        let places = places + &(0..100).map(place).collect::<String>();
        let dir = packed_in(1000, "blocks", &places, &["cuisine", "website"]);
        let e = Engine::open(&dir.join("index")).unwrap();
        let host = || {
            let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
            Host::open(file, 1 << 24, Limits::default()).unwrap()
        };
        let first = |answer: &str| -> (Value, Value) {
            let mut v: Value = serde_json::from_str(answer).unwrap();
            let p = v["features"][0]["properties"].take();
            (p["osm_id"].clone(), p["extra"].clone())
        };
        let (mut warm, mut right) = (host(), 0);
        for i in 0..300 {
            let at = format!("lon={:.4}&lat=51.4", 9.8 + 0.002 * i as f64);
            let name = format!("q=Kiosk{i}&limit=1");
            let server = [server::handle_search(&e, &name), server::handle_reverse(&e, &at)];
            let questions = [format!("/api?{name}"), format!("/reverse?{at}")];
            let (answers, _) = warm.round(&questions).unwrap();
            for ((server, (status, answer)), q) in server.iter().zip(&answers).zip(&questions) {
                let server = first(server.as_ref().unwrap());
                right += u32::from(server.0 == 70_000 + i);
                assert_eq!((first(answer), *status), (server, 200), "{q}");
            }
            if [1, 100, 151, 299].contains(&i) {
                let (all, with) = host().round(&questions[..1]).unwrap();
                let (few, without) = host().round(&[format!("{}&details=0", questions[0])]).unwrap();
                assert_eq!(first(&few[0].1).1["website"], Value::Null);
                assert_eq!(first(&all[0].1).1["website"], *format!("https://example.org/{i}"));
                assert!(without.bytes < with.bytes && without.round_trips < with.round_trips, "{i}");
            }
        }
        assert!(right > 550, "{right}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

>>>>>>> t3/search-small-tables
    /// A street stands with its houses too: it has to be the same one as under its words.
    #[test]
    fn a_street_is_the_same_among_its_houses() {
        let dir = packed("streets");
        let bytes = std::fs::read(dir.join("pack")).unwrap();
        let root = Trailer::parse(&bytes[bytes.len() - TRAILER..]).unwrap().root;
        let store = Store::new(1 << 24);
        let id = store.open(bytes.len() as u64, root);
        let read = |r: Range| Some(bytes[r.offset as usize..r.offset as usize + r.len].to_vec());
        let (pack, _) = drive(&store, &mut retry(|s| Pack::open(s, id)), 0, read).unwrap();
        let mut streets = 0;
        for doc in 0..Searcher::new(&pack, &store).docs() {
            let ask = |first: Option<u64>| {
                let mut job = retry(|s| {
                    let search = Searcher::new(&pack, s);
                    if let Some(house) = first {
                        assert_eq!(search.house(house)?.unwrap().street, doc);
                    }
                    Ok((search.doc(doc)?.unwrap(), search.info(doc)?.unwrap()))
                });
                drive(&store, &mut job, 0, read).unwrap().0
            };
            let own = ask(None);
            if let Some((first, _)) = own.1.h {
                assert_eq!(format!("{own:?}"), format!("{:?}", ask(Some(first))));
                streets += 1;
            }
        }
        assert!(streets > 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

<<<<<<< HEAD
=======
    #[test]
    fn a_word_in_many_areas_keeps_those_with_most_of_its_places() {
        let few: Vec<(u32, u32)> = (0..64).map(|i| (i, 1)).collect();
        assert_eq!(kept(few.clone()), (few, false));
        // London: some places far away have the word too
        let town: Vec<(u32, u32)> = (0..200).map(|i| (i, if i % 4 == 1 { 5000 } else { 2 })).collect();
        let (areas, cut) = kept(town);
        assert!(cut && areas.len() == 64 && areas.is_sorted());
        assert_eq!(areas.iter().filter(|a| a.1 == 5000).count(), 50);
        // "Saint"
        assert_eq!(kept((0..200).map(|i| (i, 100)).collect()), (Vec::new(), true));
        // only streets have it
        assert_eq!(kept(Vec::new()), (Vec::new(), true));
    }

>>>>>>> t3/search-small-tables
    /// A place is found with a word that is in no name: its country's, or that of a street which isn't
    /// a place itself.
    #[test]
    fn a_word_that_is_only_in_an_address_is_known() {
        let dir = packed("known");
        let e = Engine::open(&dir.join("index")).unwrap();
        let bytes = std::fs::read(dir.join("pack")).unwrap();
        let root = Trailer::parse(&bytes[bytes.len() - TRAILER..]).unwrap().root;
        let store = Store::new(1 << 24);
        let id = store.open(bytes.len() as u64, root);
        let read = |r: Range| Some(bytes[r.offset as usize..r.offset as usize + r.len].to_vec());
        let (pack, _) = drive(&store, &mut retry(|s| Pack::open(s, id)), 0, read).unwrap();
        let mut host =
            Host::open(Arc::new(std::fs::File::open(dir.join("pack")).unwrap()), 1 << 24, Limits::default())
                .unwrap();
        for (name, word, there) in [
            ("koln", "allemagne", true),
            ("koln", "allem", true),
            ("koln", "duitsland", false),
            ("dom", "lustgarten", true),
            ("dom", "lustg", true),
            ("dom", "lustgarden", false),
        ] {
            let need = |word| Need { word, part: Part::Anywhere, same: &[] };
            let ask = Ask {
                words: vec![need(name), need(word)],
                one_in_name: false,
                streets: false,
                number: "",
                filter: &Filter::default(),
                country: None,
                cells: None,
            };
            let mut job = retry(|s| Searcher::new(&pack, s).first_k(&ask, 10));
            let first = drive(&store, &mut job, 0, read).unwrap().0;
            assert_eq!(!first.ids.is_empty(), there, "{name} {word}");
            let q = format!("q={name}%20{word}&limit=15");
            let (answers, _) = host.round(&[format!("/api?{q}")]).unwrap();
            assert_eq!(found(&answers[0].1), found(&server::handle_search(&e, &q).unwrap()), "{q}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A named place with a house number is a place and a house. `/reverse` has it once, as the server.
    #[test]
    fn several_places_around_a_point_are_those_of_the_server() {
        let dir = packed("around");
        let e = Engine::open(&dir.join("index")).unwrap();
        let mut host =
            Host::open(Arc::new(std::fs::File::open(dir.join("pack")).unwrap()), 1 << 24, Limits::default())
                .unwrap();
        let places = |answer: &str| -> Vec<String> {
            let v: Value = serde_json::from_str(answer).unwrap();
            let list = v["features"].as_array().unwrap().iter();
            list.map(|f| {
                let p = &f["properties"];
                let of = ["osm_type", "osm_id", "name", "street", "housenumber"].map(|k| p[k].to_string());
                format!("{} {}", of.join(" "), f["geometry"])
            })
            .collect()
        };
        let filters = ["", "&layer=house", "&osm_tag=place:house", "&osm_tag=!amenity", "&osm_tag=!place"];
        let mut most = 0;
        for d in (0..e.n_docs).filter_map(|i| e.doc(i)) {
            // (a bit beside it: no two others are equally far away)
            let (lon, lat) = (model::dec_coord(d.doc.lon) + 0.00013, model::dec_coord(d.doc.lat) + 0.00007);
            for filter in filters {
                for limit in 1..=5 {
                    let q = format!("lon={lon}&lat={lat}&limit={limit}{filter}");
                    let server = places(&server::handle_reverse(&e, &q).unwrap());
                    let (answers, _) = host.round(&[format!("/reverse?{q}")]).unwrap();
                    assert_eq!(places(&answers[0].1), server, "{q}");
                    most = most.max(server.len());
                }
            }
        }
        assert_eq!(most, 5);
        std::fs::remove_dir_all(&dir).unwrap();
    }

<<<<<<< HEAD
=======
    /// Every kind of place that the apps ask for is found around a point, and a kind that no area lists
    /// is an error, not an empty answer.
    #[test]
    fn every_kind_of_the_apps_is_found_nearby() {
        let table: Value =
            serde_json::from_str(include_str!("../../../../packages/shared/src/place-kinds.json")).unwrap();
        let mut tags = BTreeSet::new();
        for kind in table["kinds"].as_array().unwrap() {
            tags.insert(kind["id"].as_str().unwrap().replace('=', ":"));
            tags.extend(
                kind["tags"].as_array().into_iter().flatten().map(|t| t.as_str().unwrap().to_string()),
            );
        }
        assert!(tags.len() > 200);
        let mut places: String = PLACES.lines().take(3).map(|l| format!("{l}\n")).collect();
        for (i, tag) in tags.iter().chain([&"boundary:forest".to_string()]).enumerate() {
            let (k, v) = tag.split_once(':').unwrap();
            let at = [6.9 + (i % 20) as f64 * 0.001, 50.9 + (i / 20) as f64 * 0.001];
            let place = serde_json::json!({
                "place_id": 1000 + i, "object_type": "N", "object_id": 1000 + i, "osm_key": k, "osm_value": v,
                "categories": [format!("osm.{k}.{v}")], "address_type": "house", "importance": 0.1,
                "name": { "name": format!("Nummer {i}") }, "address": { "city": "Köln" }, "postcode": "50667",
                "country_code": "de", "centroid": at,
            });
            // (the type comes first in a dump)
            places += &format!(r#"{{"type":"Place","content":[{place}]}}"#);
            places += "\n";
        }
        let dir = packed_of("kinds", &places, &[]);
        let e = Engine::open(&dir.join("index")).unwrap();
        let mut host =
            Host::open(Arc::new(std::fs::File::open(dir.join("pack")).unwrap()), 1 << 24, Limits::default())
                .unwrap();
        let mut wrong = Vec::new();
        for tag in &tags {
            let q = format!("lon=6.91&lat=50.905&radius=10&limit=5&osm_tag={tag}");
            let server = found(&server::handle_reverse(&e, &q).unwrap());
            let (answers, _) = host.round(&[format!("/reverse?{q}")]).unwrap();
            let pack = (answers[0].0, found(&answers[0].1));
            if server.is_empty() || pack != (200, server.clone()) {
                wrong.push(format!("{tag}: {server:?}, {pack:?}"));
            }
        }
        assert!(wrong.is_empty(), "{wrong:?}");
        for tags in
            ["boundary:forest", "amenity:cafe&osm_tag=boundary:forest", ":forest", "highway:residential"]
        {
            let q = format!("/reverse?lon=6.91&lat=50.905&radius=10&osm_tag={tags}");
            assert_eq!(host.round(&[q]).unwrap().0[0].0, 400, "{tags}");
        }
        let mut files = std::fs::read_dir(&dir).unwrap().map(|f| f.unwrap().path());
        assert!(!files.any(|f| f.extension().is_some_and(|e| e == "partial")));
        std::fs::remove_dir_all(&dir).unwrap();
    }

>>>>>>> t3/search-small-tables
    /// `/reverse` with a layer and no tag has no list of its places: it looks at the nearest ones. With
    /// all of them it answers as the server; with only some it leaves out the furthest.
    #[test]
    fn a_layer_around_a_point_has_the_nearest_places() {
        let dir = packed("layers");
        let e = Engine::open(&dir.join("index")).unwrap();
        let host = |limits| {
            Host::open(Arc::new(std::fs::File::open(dir.join("pack")).unwrap()), 1 << 24, limits).unwrap()
        };
        let few = Limits { nearest: 3, ..Limits::default() };
        let near = Limits { nearest_of: 1, ..Limits::default() };
        let mut hosts = [host(Limits::default()), host(few), host(near)];
        let mut fewer = [0; 3];
        for d in (0..e.n_docs).filter_map(|i| e.doc(i)) {
            let (lon, lat) = (model::dec_coord(d.doc.lon), model::dec_coord(d.doc.lat));
            for what in ["layer=street", "layer=city", "layer=street&osm_tag=!highway:service"] {
                let q = format!("lon={lon}&lat={lat}&radius=50&limit=50&{what}");
                let places = |answer: &str| -> Vec<String> {
                    let v: Value = serde_json::from_str(answer).unwrap();
                    let places = v["features"].as_array().unwrap().iter();
                    // (not which one: two may be at the same point)
                    places.map(|f| f["geometry"].to_string()).collect()
                };
                let server = places(&server::handle_reverse(&e, &q).unwrap());
                for (k, host) in hosts.iter_mut().enumerate() {
                    let (answers, _) = host.round(&[format!("/reverse?{q}")]).unwrap();
                    assert_eq!(answers[0].0, 200);
                    let found = places(&answers[0].1);
                    assert!(server.starts_with(&found), "{k} {q}: {found:?} of {server:?}");
                    fewer[k] += server.len() - found.len();
                }
            }
        }
        assert!(fewer[0] == 0 && fewer[1] > 0 && fewer[2] > 0, "{fewer:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

<<<<<<< HEAD
=======
    /// Places whose words are too common to load all with them: by two of them that a hyphen joins, by the
    /// likeliest town, and by the next one if that has no such place.
    #[test]
    fn places_of_a_big_town_are_found() {
        let ends = ["lan", "mer", "nik", "pol", "rut", "sab"];
        let words: Vec<String> =
            ["Ba", "Ce", "Di", "Fo", "Gu"].iter().flat_map(|w| ends.map(|end| format!("{w}{end}"))).collect();
        let name = |i: usize| (&words[i % 30], &words[i / 30 % 30]);
        let place = |i: usize| {
            let (city, north, at) = match i {
                // (in fewer than the 64 areas that a word keeps)
                0..300 => ("Riesenstadt", 0.0, i),
                300..500 => ("Seedorf", 3.0, i),
                500..560 => ("Kleinstadt", 1.0, i),
                560..580 => ("Haus am See", 0.001, (i - 560) * 25),
                _ => ("Seedorf", 0.001, (i - 560) * 3),
            };
            let (lon, lat) = (13.0 + 0.01 * (at % 30) as f64, 52.0 + north + 0.01 * (at / 30) as f64);
            let (id, (a, b)) = (90_000 + i, name(i));
            let what = r#""osm_key":"tourism","osm_value":"museum","address_type":"other""#;
            let address = format!(r#""address":{{"city":"{city}"}},"country_code":"de""#);
            // (hardly known ones, and many better known ones with the same words)
            let (house, importance) = match i {
                0..270 | 500..560 => ("Haus", 0.0001),
                270..300 => ("Kleinstadt", 0.0001),
                580.. if i.is_multiple_of(2) => ("Kleinstadt", 0.01),
                _ => ("Haus", 0.01),
            };
            let name = format!(r#""importance":{importance},"name":{{"name":"{house} {a}-{b}"}},{address}"#);
            let place = format!(r#""place_id":{id},"object_type":"N","object_id":{id},{what},{name}"#);
            format!(r#"{{"type":"Place","content":[{{{place},"centroid":[{lon:.4},{lat:.4}]}}]}}"#) + "\n"
        };
        let places = PLACES.to_string() + &(0..4180).map(place).collect::<String>();
        let dir = packed_of("town", &places, &[]);
        let e = Engine::open(&dir.join("index")).unwrap();
        let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
        // (nor does the search for typos find them)
        let few = Limits { together: 0, meant_bytes: 0, meant_areas: 0, typo_areas: 0, ..Limits::default() };
        let few = Limits { anywhere: 0, typing_areas: 64, named_areas: 64, ..few };
        let found_with = |limits: Limits, places: std::ops::Range<usize>, q: &dyn Fn(usize) -> String| {
            let mut host = Host::open(file.clone(), 1 << 24, limits).unwrap();
            let (mut by_pack, mut by_server) = (0, 0);
            for i in places.step_by(4) {
                let q: String = q(i).bytes().map(|b| format!("%{b:02X}")).collect();
                let q = format!("q={q}&limit=5");
                let id = 90_000 + i as u64;
                // (not "Haus Balan-Balan")
                if found(&server::handle_search(&e, &q).unwrap()).contains(&id) {
                    let (answers, _) = host.round(&[format!("/api?{q}")]).unwrap();
                    by_pack += u32::from(found(&answers[0].1).contains(&id));
                    by_server += 1;
                }
            }
            (by_pack, by_server)
        };
        let without = |towns: usize| Limits { towns, ..few };
        // (the places of the joined word fit into fewer bytes than those of any other, and no town is needed)
        let apart = |i: usize| format!("Haus {} {}, Riesenstadt", name(i).0, name(i).1);
        let joined = |i: usize| format!("Haus {}-{}, Riesenstadt", name(i).0, name(i).1);
        let bytes = Limits { anywhere: 3 << 10, ..without(0) };
        let (n, all) = found_with(bytes, 0..270, &joined);
        let (less, _) = found_with(bytes, 0..270, &apart);
        assert!(n == all && all > 60 && less * 10 < all * 9, "{n} of {all}, {less} without a hyphen");
        // (the likeliest town is the one with many places in few areas, not the first word)
        let small = |i: usize| format!("Haus {} {} Kleinstadt", name(i).0, name(i).1);
        let by_first = [1, 0].map(|towns| found_with(without(towns), 500..560, &small));
        // (a place in the big town whose name has the small one, which comes first)
        let second = |i: usize| format!("Kleinstadt {} {}, Riesenstadt", name(i).0, name(i).1);
        let by_second = [2, 1].map(|towns| found_with(without(towns), 270..300, &second));
        let is_better = |[(n, all), (less, _)]: [(u32, u32); 2]| n == all && all > 5 && less < all;
        assert!(is_better(by_first) && is_better(by_second), "{by_first:?} {by_second:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Houses of streets that are only in addresses, with a number in their name.
    #[test]
    fn houses_on_numbered_roads_are_found() {
        let house = |i: usize| {
            let (road, number, id) = (1400 + i / 2, i % 2 + 1, 90_000 + i);
            let (lon, lat) = (-6.9 - 0.02 * (i / 2) as f64 - 0.001 * number as f64, 42.8);
            let what =
                r#""osm_key":"building","osm_value":"yes","address_type":"house","importance":0.00001"#;
            let address = format!(r#""address":{{"street":"Carretera Lu-P-{road}","city":"Cervantes"}}"#);
            let place = format!(r#""place_id":{id},"object_type":"N","object_id":{id},{what}"#);
            let number = format!(r#""housenumber":"{number}",{address},"country_code":"es""#);
            format!(r#"{{"type":"Place","content":[{{{place},{number},"centroid":[{lon:.4},{lat:.4}]}}]}}"#)
                + "\n"
        };
        let places = PLACES.to_string() + &(0..200).map(house).collect::<String>();
        let dir = packed_of("roads", &places, &[]);
        let e = Engine::open(&dir.join("index")).unwrap();
        let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
        let mut host = Host::open(file, 1 << 24, Limits::default()).unwrap();
        let (mut lost, mut by_server) = (Vec::new(), 0);
        for i in 0..200 {
            let (road, number) = (1400 + i / 2, i % 2 + 1);
            for q in [
                format!("Carretera Lu-P-{road} {number}, Cervantes"),
                format!("{number} Carretera Lu-P-{road} Cervantes"),
            ] {
                let encoded: String = q.bytes().map(|b| format!("%{b:02X}")).collect();
                let query = format!("q={encoded}&limit=5");
                if found(&server::handle_search(&e, &query).unwrap()).contains(&(90_000 + i as u64)) {
                    by_server += 1;
                    let (answers, _) = host.round(&[format!("/api?{query}")]).unwrap();
                    if !found(&answers[0].1).contains(&(90_000 + i as u64)) {
                        lost.push(q);
                    }
                }
            }
        }
        assert!(lost.is_empty() && by_server > 200, "{} of {by_server}: {lost:?}", lost.len());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A long street is many ways. It is found at each of them, not only at the first 64.
    #[test]
    fn a_long_street_is_found_at_all_its_ways() {
        let at = |i: u32| (9.8 + 0.004 * i as f64, 51.4 + 0.002 * i as f64);
        let way = |i: u32| {
            let ((lon, lat), id) = (at(i), 90_000 + i);
            let what = r#""osm_key":"highway","osm_value":"primary","address_type":"street""#;
            let name = r#""name":{"name":"Lange Straße"},"address":{"city":"Köln"},"country_code":"de""#;
            let name = format!(r#""importance":0.05,{name}"#);
            let place = format!(r#""place_id":{id},"object_type":"W","object_id":{id},{what},{name}"#);
            let at = format!(r#""centroid":[{lon:.4},{lat:.4}]"#);
            format!(r#"{{"type":"Place","content":[{{{place},{at}}}]}}"#) + "\n"
        };
        let places = PLACES.to_string() + &(0..90).map(way).collect::<String>();
        let dir = packed_of("long", &places, &[]);
        let e = Engine::open(&dir.join("index")).unwrap();
        let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
        let mut host = Host::open(file, 1 << 24, Limits::default()).unwrap();
        for i in 0..90 {
            let (lon, lat) = at(i);
            let q = format!("lon={lon:.4}&lat={lat:.4}&radius=0.1");
            let server = found(&server::handle_reverse(&e, &q).unwrap());
            let (answers, _) = host.round(&[format!("/reverse?{q}")]).unwrap();
            assert_eq!((found(&answers[0].1), server.len()), (server, 1), "way {i}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Toilets, fountains, cash machines and playgrounds without a name: around a point they are found by
    /// what they are, nowhere else, and private ones not even there.
    #[test]
    fn facilities_without_a_name_are_only_found_by_their_kind() {
        let kinds = ["amenity:toilets", "amenity:drinking_water", "amenity:atm", "leisure:playground"];
        let mut lines = String::new();
        let mut places = PLACES.to_string();
        // around some places of the fixture, more of them than an area takes
        let around: Vec<[f64; 2]> = PLACES
            .lines()
            .filter_map(|l| {
                let v: Value = serde_json::from_str(l).ok()?;
                let at = &v["content"][0]["centroid"];
                Some([at[0].as_f64()?, at[1].as_f64()?])
            })
            .take(12)
            .collect();
        assert_eq!(around.len(), 12);
        for i in 0..120usize {
            let (key, value) = kinds[i % 4].split_once(':').unwrap();
            let [lon, lat] = around[i % 12];
            let at = [lon + 0.0003 * (1 + i / 12) as f64, lat + 0.0002 * (1 + i % 7) as f64];
            let access = if i % 5 == 0 { "private" } else { "yes" };
            let osm = format!("N{}", 80_000 + i);
            let place = serde_json::json!({
                "osm": osm, "key": key, "value": value, "lon": at[0], "lat": at[1],
                "tags": { "access": access, "fee": "no" },
            });
            lines += &format!("{place}\n");
            // one of three is in the dump too, most of those with a name of their own
            if i % 3 == 0 {
                let mut content = serde_json::json!({ "place_id": 80_000 + i, "object_type": "N",
                    "object_id": 80_000 + i, "osm_key": key, "osm_value": value, "importance": 0.01,
                    "categories": [format!("osm.{key}.{value}")],
                    "address_type": if i % 2 == 0 { "house" } else { "other" },
                    "address": { "city": "Köln" }, "country_code": "de", "centroid": at });
                if i % 2 == 0 {
                    content["name"] = serde_json::json!({ "name": format!("Anlage {i}") });
                }
                places += &format!(r#"{{"type":"Place","content":[{content}]}}"#);
                places += "\n";
            }
        }
        let dir = packed_with(40, "facilities", &places, &["fee"], Some(&lines));
        let e = Engine::open(&dir.join("index")).unwrap();
        let mut host =
            Host::open(Arc::new(std::fs::File::open(dir.join("pack")).unwrap()), 1 << 24, Limits::default())
                .unwrap();
        let with = |flag: u8| (0..e.n_docs).filter(|i| e.doc(*i).unwrap().doc.flags & flag != 0).count();
        assert!(with(model::F_CATEGORY_ONLY) > 60 && with(model::F_NO_NEARBY) > 5);
        let whole = |answer: &str| -> Vec<String> {
            let v: Value = serde_json::from_str(answer).unwrap();
            let mut list: Vec<String> =
                v["features"].as_array().unwrap().iter().map(Value::to_string).collect();
            list.sort();
            list
        };
        let mut asks: Vec<String> = Vec::new();
        for [lon, lat] in &around {
            // (a bit beside them: no two are equally far away)
            let at = format!("lon={}&lat={}", lon + 0.00013, lat + 0.00007);
            for kind in kinds {
                asks.push(format!("/reverse?{at}&radius=30&limit=50&osm_tag={kind}"));
                asks.push(format!("/reverse?{at}&radius=0.2&limit=3&osm_tag={kind}&osm_extra=fee:no"));
            }
            let no_kind =
                ["", "&layer=house", "&osm_tag=!amenity", "&layer=other", "&layer=other&osm_tag=!shop"];
            for more in no_kind {
                asks.push(format!("/reverse?{at}&radius=1&limit=20{more}"));
            }
        }
        for q in ["Anlage", "Anlage 6", "Köln", "Kö", "de", "toilets", "atm", "Anlage 6, Köln"] {
            let q: String = q.bytes().map(|b| format!("%{b:02X}")).collect();
            asks.push(format!("/api?q={q}&limit=50"));
            asks.push(format!("/api?q={q}&limit=50&lon={}&lat={}&zoom=15", around[0][0], around[0][1]));
        }
        let (mut nameless, mut of_a_layer, mut wrong) = (0, 0, Vec::new());
        for ask in &asks {
            let q = ask.split_once('?').unwrap().1;
            let server = match ask.starts_with("/api") {
                true => server::handle_search(&e, q),
                false => server::handle_reverse(&e, q),
            };
            let server = whole(&server.unwrap());
            let without = server.iter().filter(|f| !f.contains(r#""name":"#)).count();
            nameless += without;
            of_a_layer += if ask.contains("layer=other") { without } else { 0 };
            let (answers, _) = host.round(std::slice::from_ref(ask)).unwrap();
            let pack = whole(&answers[0].1);
            if (answers[0].0, &pack) != (200, &server) {
                wrong.push(format!("{ask}\n  server {server:?}\n  pack {pack:?}"));
            }
        }
        assert!(nameless > 100 && of_a_layer > 10, "{nameless} {of_a_layer}");
        let first = wrong.iter().take(3).cloned().collect::<Vec<_>>().join("\n");
        assert!(wrong.is_empty(), "{} of {}: {first}", wrong.len(), asks.len());
        // (of a whole country both show some of the places, not the same ones)
        let (answers, _) = host.round(&["/api?q=Deutschland&limit=50".to_string()]).unwrap();
        let shown = whole(&answers[0].1);
        let is_named = |f: &String| f.contains(r#""name":"#) || f.contains(r#""housenumber":"#);
        assert!(!shown.is_empty() && shown.iter().all(is_named), "{shown:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Areas are cut at a place's own coordinate, which may be where a cell of the map begins.
    #[test]
    fn a_place_on_the_line_between_areas_is_found_from_the_other_side() {
        let is_place = |l: &&str| l.contains(r#""type":"Place""#);
        let mut places: String = PLACES.lines().filter(|l| !is_place(l)).map(|l| format!("{l}\n")).collect();
        for i in 0..16 {
            // (eight of them to 5.625, then eight more)
            let lon = if i < 8 { 5.625 - 0.002 * (7 - i) as f64 } else { 5.625 + 0.004 * (i - 7) as f64 };
            let north = if i < 8 { 7 - i } else { i };
            let lat = 51.0 + 0.0001 * north as f64;
            let id = 90_000 + i;
            places += &format!(
                r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"N","object_id":{id},"osm_key":"amenity","osm_value":"cafe","address_type":"other","importance":0.01,"name":{{"name":"Café {i}"}},"country_code":"be","centroid":[{lon:.7},{lat:.7}]}}]}}"#
            );
            places += "\n";
        }
        let dir = packed_of("line", &places, &[]);
        let e = Engine::open(&dir.join("index")).unwrap();
        let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
        let mut host = Host::open(file, 1 << 24, Limits::default()).unwrap();
        let q = "lon=5.64697365625&lat=51&radius=1.538&limit=50&osm_tag=amenity:cafe";
        let server = found(&server::handle_reverse(&e, q).unwrap());
        assert!(server.contains(&90_007), "{server:?}");
        let (answers, _) = host.round(&[format!("/reverse?{q}")]).unwrap();
        assert_eq!(found(&answers[0].1), server);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A village's municipality counts in the ranking: the pack has it with the address, in the server's order.
    #[test]
    fn the_municipality_of_a_village_counts_as_on_the_server() {
        let mut places = PLACES.to_string();
        let mut add = |id: u32, what: &str, address: &str, lon: f64| {
            let at = format!(r#""country_code":"be","centroid":[{lon},50.6]"#);
            let id = format!(r#""place_id":{id},"object_type":"R","object_id":{id}"#);
            places +=
                &format!(r#"{{"type":"Place","content":[{{{id},{what},"address":{{{address}}},{at}}}]}}"#);
            places += "\n";
        };
        let towns = [
            ("Seraing", "8", ""),
            ("Morlanwelz", "8", ""),
            ("Namur", "8", r#""county":"Namur""#),
            ("Dinant", "8", r#""county":"Namur""#),
            // (an arrondissement)
            ("Dinant", "7", ""),
            ("Spiere-Helkijn - Espierres-Helchin", "8", ""),
            // (folded twice it would be "zondaal")
            ("Zoeendaal", "8", ""),
        ];
        for (i, (name, level, address)) in towns.into_iter().enumerate() {
            let kind = r#""osm_key":"place","osm_value":"town","address_type":"city","importance":0.4"#;
            let what = format!(r#"{kind},"name":{{"name":"{name}"}},"extra":{{"admin_level":"{level}"}}"#);
            add(90_000 + i as u32, &what, address, 4.5 + 0.01 * i as f64);
        }
        for (i, (street, number, importance, address)) in [
            ("Rue de Boncelles", "84", 0.00001, r#""city":"Ougrée","other":["BE-WAL","Seraing"]"#),
            ("Rue de Fraigneux", "84", 0.00001, r#""city":"Seraing","suburb":"Boncelles""#),
            ("Rue Abel", "11", 0.00001, r#""city":"Morlanwelz-Mariemont","other":["Morlanwelz"]"#),
            ("Rue Haute", "1", 0.2, r#""city":"Ougrée","other":["Seraing"]"#),
            ("Rue Haute", "1", 0.00001, r#""city":"Seraing""#),
            ("Rue Neuve", "2", 0.00001, r#""city":"Dinant","other":["Seraing - Morlanwelz"]"#),
            ("Rue Neuve", "2", 0.00001, r#""city":"Spiere","other":["Spiere-Helkijn - Espierres-Helchin"]"#),
            ("Rue Basse", "5", 0.00001, r#""city":"Jambes","county":"Namur","other":["Namur"]"#),
            ("Rue Basse", "5", 0.00001, r#""city":"Namur","county":"Namur""#),
            ("Rue Basse", "5", 0.2, r#""city":"Dinant","county":"Namur""#),
            ("Rue Quokka", "3", 0.00001, r#""city":"Ougrée","other":["Zoeendaal"]"#),
        ]
        .into_iter()
        .enumerate()
        {
            let kind = r#""osm_key":"building","osm_value":"yes","address_type":"house""#;
            let what = format!(r#"{kind},"importance":{importance},"housenumber":"{number}""#);
            let address = format!(r#""street":"{street}",{address},"state":"Wallonie""#);
            add(90_100 + i as u32, &what, &address, 5.0 + 0.01 * i as f64);
            let kind = r#""osm_key":"highway","osm_value":"residential","address_type":"street""#;
            let what = format!(r#"{kind},"importance":{importance},"name":{{"name":"{street}"}}"#);
            let address = address.split_once(',').unwrap().1;
            add(90_200 + i as u32, &what, address, 5.0 + 0.01 * i as f64);
        }
        let dir = packed_of("municipality", &places, &["admin_level"]);
        let e = Engine::open(&dir.join("index")).unwrap();
        let addresses: Vec<Vec<String>> =
            (0..e.n_docs).filter_map(|i| e.info(&e.doc(i)?)).map(|i| i.r).collect();
        let has = |end: &[&str]| {
            let end: Vec<String> = end.iter().map(|t| t.to_string()).collect();
            addresses.iter().any(|r| r.ends_with(&end))
        };
        assert!(has(&["jambes", "namur", "wallonie", "namur"]) && has(&["ougree", "wallonie", "seraing"]));
        let mut host =
            Host::open(Arc::new(std::fs::File::open(dir.join("pack")).unwrap()), 1 << 24, Limits::default())
                .unwrap();
        // the first one, and which others there are
        let list = |answer: &str| -> (Value, BTreeSet<u64>) {
            let v: Value = serde_json::from_str(answer).unwrap();
            (v["features"][0]["properties"]["osm_id"].clone(), found(answer))
        };
        let mut firsts = BTreeSet::new();
        for q in [
            "Rue de Boncelles 84 Seraing",
            "Rue de Boncelles Seraing",
            "Rue de Fraigneux 84 Seraing",
            "Rue Abel 11 Morlanwelz",
            "Rue Abel 11 Morlanwelz-Mariemont",
            "Rue Haute 1 Seraing",
            "Rue Haute Seraing",
            "Rue Haute 1 Ougrée",
            "Rue Haute 1 Ougrée Seraing",
            "Rue Neuve 2 Espierres-Helchin",
            "Rue Neuve 2 Spiere-Helkijn",
            "Rue Basse 5 Namur",
            "Rue Basse 5 Namur Namur",
            "Rue Basse 5, Jambes, Namur",
            "Rue Basse 5 Dinant",
            "Rue Quokka 3 Zoeendaal",
            "Rue Quokka Zoeendaal",
            "Rue Quokka Zoendaal",
            "Rue Quokka Zondaal",
            "Seraing",
            "Dinant",
        ] {
            let q: String = q.bytes().map(|b| format!("%{b:02X}")).collect();
            for more in ["", "&lon=4.5&lat=50.6&zoom=12"] {
                let ask = format!("q={q}&limit=15{more}");
                let server = list(&server::handle_search(&e, &ask).unwrap());
                let (answers, _) = host.round(&[format!("/api?{ask}")]).unwrap();
                assert_eq!((answers[0].0, list(&answers[0].1)), (200, server.clone()), "{ask}");
                firsts.insert(server.0.to_string());
            }
        }
        assert!(firsts.len() >= 8, "{firsts:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A village that no address has: the house is on the street of that name near it, wherever the map is,
    /// also if so many streets have the name that the pack doesn't know them all.
    #[test]
    fn a_house_near_a_village_is_the_servers() {
        let mut places = PLACES.to_string();
        let mut add = |id: u32, what: &str, city: &str, [lon, lat]: [f64; 2]| {
            let id = format!(r#""place_id":{id},"object_type":"W","object_id":{id}"#);
            let at = format!(r#""address":{{{city}}},"country_code":"be","centroid":[{lon:.5},{lat:.5}]"#);
            places += &format!(r#"{{"type":"Place","content":[{{{id},{what},{at}}}]}}"#);
            places += "\n";
        };
        let village = |name: &str| {
            let kind = r#""osm_key":"place","osm_value":"village","address_type":"district""#;
            format!(r#"{kind},"importance":0.3,"name":{{"name":"{name}"}}"#)
        };
        let mut street = |id: u32, name: &str, city: &str, at: [f64; 2], numbers: &[&str]| {
            let kind = r#""osm_key":"highway","osm_value":"residential","address_type":"street""#;
            // (one is less known than all others of its name)
            let importance = if id == 90_070 { 0.04 } else { 0.05 };
            let what = format!(r#"{kind},"importance":{importance},"name":{{"name":"{name}"}}"#);
            add(id, &what, &format!(r#""city":"{city}""#), at);
            for (i, number) in (id + 1..).zip(numbers) {
                let kind = r#""osm_key":"building","osm_value":"yes","address_type":"house""#;
                let what = format!(r#"{kind},"importance":0.00001,"housenumber":"{number}""#);
                add(i, &what, &format!(r#""street":"{name}","city":"{city}""#), at);
            }
        };
        street(90_010, "Hendolfstraat", "Londerzeel", [4.301, 51.001], &["15", "17", "61/63", "1840"]);
        street(90_020, "Hendolfstraat", "Meise", [4.38, 51.0], &["15", "99"]);
        street(90_030, "Hendolfstraat", "Hasselt", [5.3, 51.0], &["15", "77"]);
        street(90_040, "Oude Hendolfstraat", "Londerzeel", [4.3, 51.0], &["15", "33"]);
        street(90_050, "Kerkstraat", "Londerzeel", [4.302, 51.002], &["15", "17"]);
        street(90_060, "Kerkstraat", "Oostende", [2.93, 51.22], &["15"]);
        street(90_070, "Kerkstraat", "Meise", [4.401, 51.001], &["12-20"]);
        // (letters for the towns: no number of theirs is one of a house)
        for i in 0..600u32 {
            let letter = |n: u32| char::from(b'a' + (n % 26) as u8);
            let town = format!("Dorp{}{}", letter(i / 26), letter(i));
            let at = [3.0 + 0.1 * (i % 25) as f64, 50.0 + 0.03 * (i / 25) as f64];
            street(91_000 + 10 * i, "Kerkstraat", &town, at, &["15"]);
        }
        for i in 0..600u32 {
            let kind = r#""osm_key":"amenity","osm_value":"restaurant","address_type":"other""#;
            let what = format!(r#"{kind},"importance":0.01,"name":{{"name":"Eethuis {i}"}}"#);
            let at = [3.0 + 0.1 * (i % 25) as f64, 50.0 + 0.03 * (i / 25) as f64];
            add(99_000 + i, &what, r#""city":"Meise""#, at);
        }
        add(90_001, &village("Steenhuffel"), r#""city":"Londerzeel""#, [4.3, 51.0]);
        add(90_002, &village("Heilige Kruis"), r#""city":"Meise""#, [4.4, 51.0]);
        // (longer than what the beginning of a word is compared with)
        add(90_004, &village("Niederkleinmusterdorf"), r#""city":"Meise""#, [4.39, 50.99]);
        add(90_003, &village("Zandvoorde"), r#""city":"Oostende""#, [2.97, 51.2]);
        let dir = packed_of("near-village", &places, &[]);
        let e = Engine::open(&dir.join("index")).unwrap();
        // (so that the many streets of one name are too many)
        let limits = Limits { alone: 2 << 10, together: 2 << 10, anywhere: 4 << 10, ..Limits::default() };
        let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
        let mut host = Host::open(file, 1 << 24, limits).unwrap();
        for (q, house) in [
            ("Hendolfstraat 15 Steenhuffel", 90_011),
            ("Steenhuffel, Hendolfstraat 15", 90_011),
            ("15 Hendolfstraat Heilige Kruis", 90_021),
            ("Hendolfstraat 15 Niederkleinmusterdorf", 90_021),
            ("Hendolfstraat 61-63 Steenhuffel", 90_013),
            ("Hendolfstraat 1840 Steenhuffel", 90_014),
            ("Kerkstraat 15 Steenhuffel", 90_051),
            ("Kerkstraat 17 Steenhuffel", 90_052),
            ("Steenhuffel, Kerkstraat 15", 90_051),
            ("Kerkstraat 15 Zandvoorde", 90_061),
            // (the highest number is 20, the first one 12, and no other street of that name has 18)
            ("Kerkstraat 18 Heilige Kruis", 90_071),
        ] {
            let q: String = q.bytes().map(|b| format!("%{b:02X}")).collect();
            let near = "lon=4.31&lat=51.01&zoom=13";
            for map in ["", near, "lon=5.3&lat=50.2&zoom=14", "lon=5.3&lat=50.2&zoom=8"] {
                let ask = format!("q={q}&limit=5&{map}");
                let first = |answer: &str| {
                    let v: Value = serde_json::from_str(answer).unwrap();
                    v["features"][0]["properties"]["osm_id"].as_u64()
                };
                assert_eq!(first(&server::handle_search(&e, &ask).unwrap()), Some(house), "server: {ask}");
                let (answers, _) = host.round(&[format!("/api?{ask}")]).unwrap();
                assert_eq!((answers[0].0, first(&answers[0].1)), (200, Some(house)), "{ask}");
            }
        }
        // the same where areas list no street, so that it is found by the sheets of houses near the village
        let limits = Limits { buckets: 0, ..limits };
        let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
        let mut host = Host::open(file, 1 << 24, limits).unwrap();
        for (q, house) in [("18%20Heilige%20Kruis", 90_071), ("17%20Steenhuffel", 90_052)] {
            let ask = format!("/api?q=Kerkstraat%20{q}&limit=5");
            let (answers, _) = host.round(&[ask]).unwrap();
            let v: Value = serde_json::from_str(&answers[0].1).unwrap();
            assert_eq!(v["features"][0]["properties"]["osm_id"], house, "{q}");
        }
        // … and around the map, with nothing but the sheets to find it
        let ask = "q=Kerkstraat%2018&limit=5&lon=4.401&lat=51.001&zoom=14";
        let has = |answer: &str| found(answer).contains(&90_071);
        assert!(has(&server::handle_search(&e, ask).unwrap()));
        for near_sheets in [0, limits.near_sheets] {
            let limits = Limits { near_sheets, parts: 0, alone: 0, ..limits };
            let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
            let mut host = Host::open(file, 1 << 24, limits).unwrap();
            let (answers, _) = host.round(&[format!("/api?{ask}")]).unwrap();
            assert_eq!(has(&answers[0].1), near_sheets > 0, "{near_sheets}: {}", answers[0].1);
        }
        // a search that would take more memory than it may is refused, whatever it asks for: names and
        // places, houses in lists of streets, points, lists of a tag. What the search before it left counts too
        for ask in [
            "/api?q=Steenhuffel",
            "/api?q=Kerkstraat%2015%20Steenhuffel&lon=4.31&lat=51.01&zoom=13",
            "/reverse?lon=4.301&lat=51.001&radius=1",
            "/reverse?lon=4.3&lat=50.6&radius=5&osm_tag=amenity:restaurant",
        ] {
            let ask = [ask.to_string()];
            let open = |memory: usize| {
                let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
                Host::open(file, 1 << 24, Limits { memory, ..Limits::default() }).unwrap()
            };
            let mut host = open(1 << 28);
            let (first, t) = host.round(&ask).unwrap();
            let (again, u) = host.round(&ask).unwrap();
            assert!(first[0].0 == 200 && first == again, "{ask:?}");
            let (cold, warm) = (t.memory, u.memory);
            assert!(cold > 1000 && warm <= cold && warm * 4 > cold * 3, "{ask:?}: {cold} {warm}");
            assert_eq!(open(t.memory).round(&ask).unwrap().0, first);
            // while others begin, and nothing stays for the next search: no addresses are left behind
            let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
            let mut crowded = Host::open(file, 1 << 24, Limits { shelf: 0, ..Limits::default() }).unwrap();
            crowded.crowded = true;
            for others in [&ask[..], &[ask[0].clone(), "/api?q=Kerkstraat".into(), "/api?q=Dorp".into()]] {
                assert_eq!(crowded.round(others).unwrap().0[0], first[0]);
                assert_eq!(crowded.pack.strays(), 0, "{others:?}");
            }
            let e = open(t.memory - 1).round(&ask).unwrap_err();
            assert!(e.to_string().ends_with("the pack is damaged"), "{ask:?}: {e}");
            // (what was too much doesn't stay in memory)
            for eighths in 0..8 {
                let most = t.memory * eighths / 8;
                let mut host = open(most);
                host.round(&ask).unwrap_err();
                assert!(host.pack.kept() <= most, "{ask:?}: {} of {most}", host.pack.kept());
            }
            // another search begins and ends between two steps of this one, which goes on with what it holds:
            // the same one, and some in the same areas that need their headers, but not their places
            let empty = ["4.29&lat=50.595", "4.31&lat=50.595", "4.29&lat=50.605", "4.31&lat=50.605"];
            let empty = empty.map(|at| format!("/reverse?lon={at}&radius=0.01"));
            let others = std::iter::once(&ask[0]).chain(&empty);
            for (other, shelf) in others.flat_map(|other| [(other, 0), (other, t.memory / 2)]) {
                let alone = open(1 << 28).round(std::slice::from_ref(other)).unwrap().0;
                let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
                let mut host = Host::open(file, 0, Limits { shelf, ..Limits::default() }).unwrap();
                let mut steps = 0;
                while let Some([one, two]) = host.overlapped(&ask[0], other, steps).unwrap() {
                    assert_eq!((&one, &two), (&first[0], &alone[0]));
                    steps += 1;
                }
                assert!(steps > 1, "{ask:?} {other}");
            }
        }
        // a block that arrives damaged: the search is refused, or it didn't need the block and answers the
        // same, whichever block arrives first. (With a tag, farther areas are asked for before it is clear
        // that they are needed)
        let near = |q: &str, at: &str| (format!("/api?q={q}&limit=5&{at}&zoom=13"), 1 << 22);
        let village = "Niederkleinmusterdorf";
        let there = "lon=4.39&lat=50.99";
        let mut asks = vec![near(village, there), near(village, &format!("{there}&details=0"))];
        for q in ["Ke", "Ke%20St", "Kerkstraat%2015%20Steenhuffel", "Steenhuffel%20Xqzz"] {
            asks.push(near(q, "lon=4.31&lat=51.01"));
        }
        let ask = "/reverse?lon=4.2&lat=50.4&radius=50&limit=50&osm_tag=amenity:restaurant";
        asks.extend([8, 10].map(|k| (ask.to_string(), 1 << k)));
        for (ask, tagged) in asks {
            let ask = [ask];
            let open = |broken, slow| {
                let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
                let mut host = Host::open(file, 1 << 24, Limits { tagged, ..Limits::default() }).unwrap();
                (host.broken, host.slow) = (broken, slow);
                host
            };
            let mut host = open(None, None);
            let first = host.round(&ask).unwrap().0;
            let mut unneeded = 0;
            // (the first one is the root)
            for block in &host.loaded[1..] {
                let [all, slow, slow_too] =
                    [None, Some(false), Some(true)].map(|slow| match open(Some(*block), slow).round(&ask) {
                        Ok((answers, _)) => Some(answers),
                        Err(e) => {
                            assert!(e.to_string().ends_with("the pack is damaged"), "{ask:?}: {e}");
                            None
                        }
                    });
                assert!(all.as_ref().is_none_or(|a| *a == first), "{ask:?}: {block:?}");
                assert_eq!((&slow, &slow_too), (&all, &all), "{ask:?}: {block:?}");
                unneeded += all.is_some() as u32;
            }
            assert!(unneeded > 0 || !ask[0].contains(village), "{ask:?}");
        }
        // the lists of a tag, those of the nearest areas first, and only so many bytes of them and the headers
        let near = |tagged: usize| {
            let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
            let mut host = Host::open(file, 1 << 24, Limits { tagged, ..Limits::default() }).unwrap();
            let ask = "/reverse?lon=4.2&lat=50.4&radius=50&limit=50&osm_tag=amenity:restaurant";
            let (answers, _) = host.round(&[ask.to_string()]).unwrap();
            let v: Value = serde_json::from_str(&answers[0].1).unwrap();
            let ids = v["features"].as_array().unwrap().iter();
            let loaded = host.by_section.get("areas").map_or(0, |s| s.1);
            (ids.map(|f| f["properties"]["osm_id"].to_string()).collect::<Vec<_>>(), loaded)
        };
        let (all, _) = near(4 << 20);
        assert!(all.len() > 20);
        // (the nearest area always, and it is a small part of all)
        let (nearest, least) = near(0);
        assert!(!nearest.is_empty() && nearest.len() < 10 && nearest[0] == all[0], "{nearest:?} {all:?}");
        let mut sizes = BTreeSet::new();
        for k in 8..16 {
            let (some, loaded) = near(1 << k);
            assert!(loaded <= least + (2 << k), "{loaded} for {}", 1 << k);
            assert!(some.len() >= nearest.len() && some[0] == all[0], "{some:?} {all:?}");
            sizes.insert(some.len());
        }
        assert!(sizes.len() > 3 && sizes.last() <= Some(&all.len()), "{sizes:?} of {}", all.len());
        // a search takes no more memory because one somewhere else left some of the blocks
        let ask = |at: &str| [format!("/reverse?{at}&radius=50&limit=50&osm_tag=amenity:restaurant")];
        let here = ask("lon=4.2&lat=50.4");
        for k in 8..18 {
            // (also when the store has no room for blocks that nobody uses: the shelf knows more than it)
            let open = |budget: usize| {
                let file = Arc::new(std::fs::File::open(dir.join("pack")).unwrap());
                Host::open(file, budget, Limits { tagged: 1 << k, ..Limits::default() }).unwrap()
            };
            let (first, cold) = open(1 << 24).round(&here).unwrap();
            let others = ["lon=3.4&lat=50.1", "lon=3.4&lat=50.6", "lon=5&lat=50.1", "lon=5&lat=50.6"];
            for (other, budget) in others.iter().flat_map(|o| [(o, 1 << 24), (o, 0)]) {
                let mut host = open(budget);
                host.round(&ask(other)).unwrap();
                let (again, warm) = host.round(&here).unwrap();
                assert_eq!(first, again, "{k} {other}");
                assert!(warm.memory <= cold.memory, "{k} {other}: {} {}", cold.memory, warm.memory);
                assert!(warm.bytes <= cold.bytes, "{k} {other} {budget}: {} {}", cold.bytes, warm.bytes);
                assert!(warm.round_trips <= cold.round_trips, "{k} {other} {budget}");
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The pack has the words for a kind of place in blocks of its own: it knows the same ones as the
    /// server, and a search loads one block at most for that.
    #[test]
    fn words_for_a_kind_are_those_of_the_server() {
        let dir = packed("kind-words");
        let e = Engine::open(&dir.join("index")).unwrap();
        let mut host =
            Host::open(Arc::new(std::fs::File::open(dir.join("pack")).unwrap()), 1 << 24, Limits::default())
                .unwrap();
        let kind = |answer: &str| serde_json::from_str::<Value>(answer).unwrap()["kind_word"] == true;
        let all: Vec<String> = owm_search::kinds::words().keys().cloned().collect();
        assert!(all.len() > 7000);
        let some = all.iter().step_by(37).cloned();
        let others =
            some.clone().flat_map(|w| [format!("{w} koln"), format!("{w}x"), w.chars().skip(1).collect()]);
        let more = ["", " ", "!", "zzzz", "Kino", "KINO ", "Çeşme"].map(String::from);
        let mut said = 0;
        for word in some.chain(others).chain(more) {
            let q: String = word.bytes().map(|b| format!("%{b:02X}")).collect();
            let q = format!("q={q}&limit=1");
            let Ok(server) = server::handle_search(&e, &q) else { continue };
            let (answers, _) = host.round(&[format!("/api?{q}")]).unwrap();
            assert_eq!((answers[0].0, kind(&answers[0].1)), (200, kind(&server)), "{word}");
            said += kind(&server) as u32;
        }
        assert!(said > 200, "{said}");

        // the first and the last word of every page, and one between two pages: one block at most,
        // and in the end each was loaded once
        let bytes = std::fs::read(dir.join("pack")).unwrap();
        let root = Trailer::parse(&bytes[bytes.len() - TRAILER..]).unwrap().root;
        let store = Store::new(1 << 24);
        let id = store.open(bytes.len() as u64, root);
        let read = |r: Range| Some(bytes[r.offset as usize..r.offset as usize + r.len].to_vec());
        let (pack, _) = drive(&store, &mut retry(|s| Pack::open(s, id)), 0, read).unwrap();
        let mut loaded = 0;
        for page in all.chunks(Options::default().kinds) {
            let last = &page[page.len() - 1];
            for word in page.iter().chain([&format!("{last}\u{1}")]) {
                let mut job = retry(|s| Searcher::new(&pack, s).kind_of(word));
                let (said, traffic) = drive(&store, &mut job, 0, read).unwrap();
                assert_eq!(said, owm_search::kinds::of(word), "{word}");
                assert!(traffic.round_trips <= 1 && traffic.requests <= 1, "{word}: {traffic:?}");
                loaded += traffic.requests;
            }
        }
        assert_eq!(loaded, all.len().div_ceil(Options::default().kinds));
        std::fs::remove_dir_all(&dir).unwrap();
    }

>>>>>>> t3/search-small-tables
    /// Whoever types a name sees what the server finds, after every letter: in a deep tree of small
    /// blocks, where a place stands in the nodes above its word or in one below.
    #[test]
    fn answers_as_the_server_after_every_letter() {
        let dir = packed("letters");
        let e = Engine::open(&dir.join("index")).unwrap();
        let mut host =
            Host::open(Arc::new(std::fs::File::open(dir.join("pack")).unwrap()), 1 << 24, Limits::default())
                .unwrap();
        let names: Vec<String> =
            (0..e.n_docs).filter_map(|i| e.info(&e.doc(i)?)).flat_map(|i| i.n.into_values()).collect();
        assert!(names.len() > 20);
        for name in names {
            let ends = name.char_indices().skip(1).map(|c| c.0).chain([name.len()]);
            for end in ends {
                let typed = &name[..end];
                let q: String = typed.bytes().map(|b| format!("%{b:02X}")).collect();
                let q = format!("q={q}&limit=15");
                let server = found(&server::handle_search(&e, &q).unwrap());
                let (answers, _) = host.round(&[format!("/api?{q}")]).unwrap();
                assert_eq!(answers[0].0, 200);
                assert_eq!(found(&answers[0].1), server, "{typed}");
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
