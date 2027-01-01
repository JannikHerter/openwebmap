//! Asks a pack as an app would, and counts what it loads.

use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::unix::fs::FileExt;
use std::path::Path;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Instant;

use owm_search::pack::Limits;
use owm_search::pack::request::{Request, SearchPack};
use owm_store::{Job, PackId, Range, Step, Store, TRAILER, Trailer, merge};
use serde_json::{Value, json};

/// Ranges at most so far apart are loaded with one request.
const GAP: u64 = 2 << 10;

/// Unpacked blocks that are kept, as in the web app.
pub const STORE: usize = 24 << 20;

#[derive(Clone, Copy, Debug, Default)]
pub struct Traffic {
    pub round_trips: usize,
    pub requests: usize,
    pub bytes: usize,
    /// passes over the ranking, and their time (without checking and unpacking what is loaded)
    pub steps: usize,
    pub ms: f64,
    /// places and points looked at (`Limits::work`), the most of one request
    pub work: u64,
<<<<<<< HEAD
=======
    /// bytes of memory that the blocks of one request take (`Limits::memory`), the most of one
    pub memory: usize,
>>>>>>> t3/search-small-tables
}

impl std::ops::AddAssign for Traffic {
    fn add_assign(&mut self, t: Traffic) {
        self.round_trips += t.round_trips;
        self.requests += t.requests;
        self.bytes += t.bytes;
        self.steps += t.steps;
        self.ms += t.ms;
        self.work = self.work.max(t.work);
<<<<<<< HEAD
=======
        self.memory = self.memory.max(t.memory);
>>>>>>> t3/search-small-tables
    }
}

/// A pack's file and what is loaded of it.
pub struct Host {
    file: Arc<File>,
    len: u64,
    root: u64,
    pub store: Rc<Store>,
    id: PackId,
<<<<<<< HEAD
    pack: SearchPack,
=======
    pub pack: SearchPack,
    /// another request begins before each step, as when somebody types on
    pub crowded: bool,
>>>>>>> t3/search-small-tables
    /// bytes by section
    pub by_section: BTreeMap<String, (usize, usize)>,
    /// prints each round trip
    trace: bool,
    /// what each round trip of the last requests was for: sections and their kB
    trips: Vec<BTreeMap<String, usize>>,
<<<<<<< HEAD
    /// what the last requests loaded, before ranges are joined
    loaded: Vec<Range>,
=======
    /// arrives with a wrong byte
    pub broken: Option<Range>,
    /// one block arrives at a time: the first or the last one of the file that is missing
    pub slow: Option<bool>,
    /// what the last requests loaded, before ranges are joined
    pub loaded: Vec<Range>,
>>>>>>> t3/search-small-tables
}

impl Host {
    pub fn open(file: Arc<File>, budget: usize, limits: Limits) -> io::Result<Host> {
        let len = file.metadata()?.len();
        let mut tail = vec![0; TRAILER];
        file.read_exact_at(&mut tail, len - TRAILER as u64)?;
        let root = Trailer::parse(&tail).ok_or_else(|| io::Error::other("no pack"))?.root;
        let store = Rc::new(Store::new(budget));
        let id = store.open(len, root);
        Ok(Host {
            file,
            len,
            root,
            store,
            id,
            pack: SearchPack::new(id, limits),
<<<<<<< HEAD
            by_section: BTreeMap::new(),
            trace: false,
            trips: Vec::new(),
=======
            crowded: false,
            by_section: BTreeMap::new(),
            trace: false,
            trips: Vec::new(),
            broken: None,
            slow: None,
>>>>>>> t3/search-small-tables
            loaded: Vec::new(),
        })
    }

    fn read(&self, r: Range) -> io::Result<Vec<u8>> {
        assert!(r.offset + r.len as u64 <= self.len && self.root > 0);
        let mut b = vec![0; r.len];
        self.file.read_exact_at(&mut b, r.offset)?;
        Ok(b)
    }

    /// `round` for measuring: a pack that doesn't answer has no numbers.
    pub fn measured(&mut self, requests: &[String]) -> io::Result<(Vec<(u16, String)>, Traffic)> {
        let (answers, t) = self.round(requests)?;
        match answers.iter().zip(requests).find(|(a, _)| a.0 != 200) {
            Some((a, r)) => Err(io::Error::other(format!("{r}: {} {}", a.0, a.1))),
            None => Ok((answers, t)),
        }
    }

    /// Requests sent at the same moment: they load together. A path with its query, each.
    pub fn round(&mut self, requests: &[String]) -> io::Result<(Vec<(u16, String)>, Traffic)> {
        let mut t = Traffic::default();
        self.trips.clear();
        self.loaded.clear();
        let store = self.store.clone();
        let mut jobs: Vec<Request> = requests
            .iter()
            .map(|r| {
                let (path, query) = r.split_once('?').unwrap_or((r, ""));
                self.pack.request(path, query)
            })
            .collect();
        let mut out: Vec<Option<(u16, String)>> = vec![None; jobs.len()];
        let id = store.begin();
        let result = 'load: loop {
            let started = Instant::now();
            for (job, out) in jobs.iter_mut().zip(&mut out).filter(|j| j.1.is_none()) {
<<<<<<< HEAD
=======
                if self.crowded {
                    self.pack.request("", "");
                }
>>>>>>> t3/search-small-tables
                match job.step(&store) {
                    Step::Done(a) => *out = Some(a),
                    Step::Load => {}
                    Step::Failed => {
                        break 'load Err(io::Error::other(format!("{requests:?}: the pack is damaged")));
                    }
                }
                t.steps += 1;
            }
            t.ms += started.elapsed().as_secs_f64() * 1000.0;
            if out.iter().all(Option::is_some) {
                break Ok(());
            }
            match self.load(&store, &mut t) {
                Ok(true) => {}
                Ok(false) => break Err(io::Error::other(format!("{requests:?} waits for nothing"))),
                Err(e) => break Err(e),
            }
        };
        store.end(id);
        result?;
        t.work = jobs.iter().map(Request::work).max().unwrap_or(0);
<<<<<<< HEAD
        Ok((out.into_iter().flatten().collect(), t))
    }

    fn load(&mut self, store: &Store, t: &mut Traffic) -> io::Result<bool> {
        let wants = store.take_wants();
        if wants.is_empty() {
            return Ok(false);
        }
=======
        t.memory = jobs.iter().map(Request::memory).max().unwrap_or(0);
        Ok((out.into_iter().flatten().collect(), t))
    }

    /// For tests: the answers to a request and to another one, which begins after some steps of the first
    /// and is answered before that goes on. `None` if the first one has its answer before.
    #[cfg(test)]
    pub fn overlapped(
        &mut self,
        request: &str,
        other: &str,
        steps: usize,
    ) -> io::Result<Option<[(u16, String); 2]>> {
        let (path, query) = request.split_once('?').unwrap_or((request, ""));
        let store = self.store.clone();
        let mut t = Traffic::default();
        let mut one = self.pack.request(path, query);
        let mut second = None;
        let id = store.begin();
        for step in 0.. {
            if step == steps {
                let (path, query) = other.split_once('?').unwrap_or((other, ""));
                let mut two = self.pack.request(path, query);
                while second.is_none() {
                    match two.step(&store) {
                        Step::Done(answer) => second = Some(answer),
                        Step::Load => assert!(self.load(&store, &mut t)?, "{other} waits for nothing"),
                        Step::Failed => panic!("{other} failed after {steps} of {request}"),
                    }
                }
                assert_eq!(self.pack.strays(), 0, "{other} after {steps} of {request}");
            }
            let state = one.step(&store);
            assert_eq!(self.pack.strays(), 0, "{request}: {step} of {steps}");
            match state {
                Step::Done(answer) => {
                    store.end(id);
                    return Ok(second.map(|other| [answer, other]));
                }
                Step::Load => assert!(self.load(&store, &mut t)?, "{request} waits for nothing"),
                Step::Failed => panic!("{request} failed"),
            }
        }
        unreachable!()
    }

    fn load(&mut self, store: &Store, t: &mut Traffic) -> io::Result<bool> {
        let mut wants = store.take_wants();
        if wants.is_empty() {
            return Ok(false);
        }
        if let Some(last) = self.slow {
            wants = vec![wants[if last { wants.len() - 1 } else { 0 }]];
        }
>>>>>>> t3/search-small-tables
        t.round_trips += 1;
        self.loaded.extend(&wants);
        // (who asks for the root before it is there loads it a second time)
        let root = match wants.iter().any(|r| r.offset == self.root) {
            true => None,
            false => store.root(self.id).ok(),
        };
        let mut now: BTreeMap<&str, (usize, usize)> = BTreeMap::new();
        for r in &wants {
            let name = root.as_ref().map_or("root", |root| {
                root.sections.iter().rfind(|s| s.start() <= r.offset).map_or("?", |s| &s.name)
            });
            let e = self.by_section.entry(name.to_string()).or_default();
            *e = (e.0 + 1, e.1 + r.len);
            let e = now.entry(name).or_default();
            *e = (e.0 + 1, e.1 + r.len);
        }
        self.trips.push(now.iter().map(|(k, v)| (k.to_string(), v.1)).collect());
        if self.trace {
            println!("  load {}: {now:?}", t.round_trips);
        }
        for r in merge(&wants, GAP, 4 << 20) {
<<<<<<< HEAD
            let bytes = self.read(r)?;
=======
            let mut bytes = self.read(r)?;
            if let Some(at) = self.broken.and_then(|b| b.offset.checked_sub(r.offset)) {
                bytes.get_mut(at as usize).into_iter().for_each(|b| *b ^= 1);
            }
>>>>>>> t3/search-small-tables
            t.requests += 1;
            t.bytes += bytes.len();
            store.provide(r.pack, r.offset, &bytes);
        }
        Ok(true)
    }
}

fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// A line of the evaluation's query sets.
pub struct Query {
    pub id: String,
    pub category: String,
    params: BTreeMap<String, Vec<String>>,
}

impl Query {
    fn parse(line: &str) -> Option<Query> {
        let v: Value = serde_json::from_str(line).ok()?;
        let text = |v: &Value| v.as_str().map(str::to_string);
        let params = v["params"].as_object()?.iter().map(|(k, v)| {
            let list = v.as_array().map(|a| a.iter().filter_map(text).collect());
            (k.clone(), list.unwrap_or_else(|| text(v).into_iter().collect()))
        });
        Some(Query { id: text(&v["id"])?, category: text(&v["category"])?, params: params.collect() })
    }

    fn get(&self, k: &str) -> &str {
        self.params.get(k).and_then(|v| v.first()).map_or("", String::as_str)
    }

    /// What the web app sends after a key (`searchRequests` in apps/web/src/search/photon.ts).
    fn typed(&self, text: &str) -> Vec<String> {
        let q = encode(text.trim());
        let n = text.trim().chars().count();
        if n == 0 {
            return Vec::new();
        }
        let lang = self.get("lang");
        let near = format!(
            "lon={}&lat={}&zoom={}&location_bias_scale=0.3",
            self.get("lon"),
            self.get("lat"),
            self.get("zoom")
        );
        // (the space at the end says that a word is complete)
        let q = if text.ends_with(' ') { format!("{q}%20") } else { q };
        let mut out = vec![format!("/api?q={q}&limit=8&lang={lang}&{near}")];
        if n >= 3 {
            let round = |k: &str| self.get(k).parse::<f64>().unwrap_or(0.0);
            out.push(format!(
                "/api?q={q}&limit=5&lang={lang}&lon={:.1}&lat={:.1}&zoom=4",
                round("lon"),
                round("lat")
            ));
            out.push(format!("/api?q={q}&limit=8&lang=default&{near}"));
        }
        if n >= 5 {
            out.push(format!("/api?q={q}&limit=1&lang={lang}&osm_tag=aeroway:aerodrome"));
        }
        out
    }
}

pub fn queries(path: &Path, every: usize) -> io::Result<Vec<Query>> {
    let lines = BufReader::new(File::open(path)?).lines();
    let all: Vec<Query> = lines.map_while(Result::ok).filter_map(|l| Query::parse(&l)).collect();
    Ok(all.into_iter().enumerate().filter(|(i, _)| i % every == 0).map(|(_, q)| q).collect())
}

fn percentiles(mut v: Vec<f64>) -> String {
    v.sort_by(f64::total_cmp);
    let at = |p: f64| {
        v.get(((v.len() as f64 * p) as usize).min(v.len().saturating_sub(1))).copied().unwrap_or(0.0)
    };
    let mean = v.iter().sum::<f64>() / v.len().max(1) as f64;
    format!("p50 {:>7.1}  p95 {:>7.1}  max {:>7.1}  mean {:>7.1}", at(0.5), at(0.95), at(1.0), mean)
}

fn table(name: &str, list: &[Traffic]) {
    println!("{name} ({} rounds)", list.len());
    let col = |f: &dyn Fn(&Traffic) -> f64| percentiles(list.iter().map(f).collect());
    println!("  round trips  {}", col(&|t| t.round_trips as f64));
    println!("  requests     {}", col(&|t| t.requests as f64));
    println!("  kB           {}", col(&|t| t.bytes as f64 / 1000.0));
    println!("  CPU ms       {}", col(&|t| t.ms));
    println!("  work         {}", col(&|t| t.work as f64));
<<<<<<< HEAD
=======
    println!("  memory, MB   {}", col(&|t| t.memory as f64 / 1e6));
>>>>>>> t3/search-small-tables
}

const TYPED: [&str; 7] =
    ["full_name", "popular_far", "name_city", "address", "multilingual", "typo", "postcode"];

/// Types every query letter by letter: cold, and if wanted (`ahead`) with
/// the area loaded by another search before.
pub fn typing(
    file: &Arc<File>,
    queries: &[Query],
    limits: Limits,
    worst: usize,
    ahead: bool,
) -> io::Result<()> {
    let mut keys: [Vec<Traffic>; 2] = Default::default();
    let (mut first, mut pasted, mut sessions) = (Vec::new(), Vec::new(), Vec::new());
    let mut by_category: BTreeMap<&str, Vec<Traffic>> = BTreeMap::new();
    let mut held = Vec::new();
    let mut sections: BTreeMap<String, (usize, usize)> = BTreeMap::new();
    let mut slow: Vec<(usize, usize, String)> = Vec::new();
    let mut opened = Vec::new();
    // what the round trips of a letter load, one after the other: how often, and their bytes
    let mut chains: BTreeMap<String, (usize, usize)> = BTreeMap::new();
    // the answers must not depend on what was loaded before
    let mut changed: Vec<&str> = Vec::new();
    for q in queries.iter().filter(|q| TYPED.contains(&q.category.as_str())) {
        let text: Vec<char> = q.get("q").chars().collect();
        // all at once, with nothing loaded
        let mut host = Host::open(file.clone(), STORE, limits)?;
        let whole: String = text.iter().collect();
        let (cold, t) = host.measured(&q.typed(&whole))?;
        pasted.push(t);
        // letter by letter
        let mut host = Host::open(file.clone(), STORE, limits)?;
        let mut total = Traffic::default();
        let mut typed_last = Vec::new();
        for n in 1..=text.len() {
            let typed: String = text[..n].iter().collect();
            let requests = q.typed(&typed);
            if requests.is_empty() {
                continue;
            }
            let (answers, t) = host.measured(&requests)?;
            typed_last = answers;
            total += t;
            if n == 1 {
                first.push(t);
            } else {
                keys[0].push(t);
                let trips: Vec<String> = host
                    .trips
                    .iter()
                    .map(|t| t.keys().map(String::as_str).collect::<Vec<_>>().join("+"))
                    .collect();
                let e = chains.entry(trips.join(" > ")).or_default();
                *e = (e.0 + 1, e.1 + t.bytes);
                by_category.entry(&q.category).or_default().push(t);
                slow.push((t.round_trips, t.bytes, format!("{} {typed:?}", q.id)));
            }
        }
        if typed_last != cold {
            changed.push(&q.id);
        }
        sessions.push(total);
        held.push(host.store.held() as f64 / 1e6);
        for (k, v) in &host.by_section {
            let e = sections.entry(k.clone()).or_default();
            *e = (e.0 + v.0, e.1 + v.1);
        }
        // the same with the area there: what a tap into the search field can load ahead
        if !ahead {
            continue;
        }
        let mut host = Host::open(file.clone(), STORE, limits)?;
        opened.push(host.measured(&q.typed("a"))?.1);
        for n in 1..=text.len() {
            let requests = q.typed(&text[..n].iter().collect::<String>());
            if !requests.is_empty() {
                keys[1].push(host.measured(&requests)?.1);
            }
        }
    }
    table("pasted, nothing loaded", &pasted);
    table("first letter, nothing loaded", &first);
    table("each further letter", &keys[0]);
    if ahead {
        table("each letter, the area loaded before", &keys[1]);
        table("(loading the area before)", &opened);
    }
    table("a whole search, all letters", &sessions);
    println!("unpacked MB at the end: {}", percentiles(held));
    println!("answers that depend on what was loaded: {} of {} {changed:?}", changed.len(), sessions.len());
    println!("each further letter, by category");
    for (c, list) in by_category {
        let over = |f: &dyn Fn(&Traffic) -> bool| {
            100.0 * list.iter().filter(|t| f(t)).count() as f64 / list.len() as f64
        };
        println!(
            "  {c:<14} kB {}   >1 round trip {:.1} %  >50 kB {:.1} %",
            percentiles(list.iter().map(|t| t.bytes as f64 / 1000.0).collect()),
            over(&|t| t.round_trips > 1),
            over(&|t| t.bytes > 50_000)
        );
    }
    println!("what the round trips of a further letter load (letters, kB each)");
    let mut chains: Vec<_> = chains.into_iter().collect();
    chains.sort_by_key(|c| std::cmp::Reverse(c.1.0));
    for (chain, (n, bytes)) in chains.iter().take(20) {
        println!("  {n:>5} {:>7.1}  {chain}", *bytes as f64 / 1000.0 / *n as f64);
    }
    println!("a whole search, by section (blocks, kB)");
    for (k, (n, bytes)) in sections {
        let per = |v: usize| v as f64 / sessions.len().max(1) as f64;
        println!("  {k:<10} {:>8.1} {:>8.1}", per(n), per(bytes) / 1000.0);
    }
    slow.sort_by_key(|s| std::cmp::Reverse((s.0, s.1)));
    for s in slow.iter().take(worst) {
        println!("  {} round trips, {} kB: {}", s.0, s.1 / 1000, s.2);
    }
    Ok(())
}

/// What whole queries load with nothing loaded: the pasted ones of `typing` without the rest.
pub fn pasted(file: &Arc<File>, queries: &[Query], limits: Limits, worst: usize) -> io::Result<()> {
    let mut all = Vec::new();
    for q in queries.iter().filter(|q| TYPED.contains(&q.category.as_str())) {
        let mut host = Host::open(file.clone(), STORE, limits)?;
        all.push((host.measured(&q.typed(q.get("q")))?.1, q));
    }
    table("pasted, nothing loaded", &all.iter().map(|a| a.0).collect::<Vec<_>>());
    all.sort_by_key(|(t, _)| std::cmp::Reverse(t.bytes));
    for (t, q) in all.iter().take(worst) {
        println!("  {} round trips, {} kB: {} {:?}", t.round_trips, t.bytes / 1000, q.id, q.get("q"));
    }
    Ok(())
}

/// Searches typed one after the other in the same town, with what was loaded kept: every `every`th
/// query and the four nearest others, all at the map of the first.
pub fn town(
    file: &Arc<File>,
    queries: &[Query],
    limits: Limits,
    every: usize,
    store: usize,
) -> io::Result<()> {
    const SEARCHES: usize = 5;
    let at =
        |q: &Query| (q.get("lon").parse::<f64>().unwrap_or(0.0), q.get("lat").parse::<f64>().unwrap_or(0.0));
    let typed: Vec<&Query> = queries.iter().filter(|q| TYPED.contains(&q.category.as_str())).collect();
    type Each = [Vec<Traffic>; SEARCHES];
    let [mut first, mut further, mut whole, mut pasted]: [Each; 4] = Default::default();
    // what the first letter of a first search loads: in how many of them, and its bytes
    let mut ranges: BTreeMap<u64, (usize, usize)> = BTreeMap::new();
    let (mut towns, mut furthest) = (0, 0.0_f64);
    for q in typed.iter().step_by(every) {
        let (lon, lat) = at(q);
        let mut near: Vec<(f64, &Query)> = typed
            .iter()
            .filter(|o| o.get("q") != q.get("q"))
            .map(|o| (owm_search::search::dist_km(lon, lat, at(o).0, at(o).1), *o))
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.id.cmp(&b.1.id)));
        let mut texts = HashSet::new();
        near.retain(|n| texts.insert(n.1.get("q")));
        near.truncate(SEARCHES - 1);
        // (further away nobody would call it the same town)
        if near.len() < SEARCHES - 1 || near.iter().any(|n| n.0 > 15.0) {
            continue;
        }
        towns += 1;
        furthest = near.iter().map(|n| n.0).fold(furthest, f64::max);
        let mut typing = Host::open(file.clone(), store, limits)?;
        let mut whole_queries = Host::open(file.clone(), store, limits)?;
        for (i, text) in std::iter::once(q.get("q")).chain(near.iter().map(|n| n.1.get("q"))).enumerate() {
            pasted[i].push(whole_queries.measured(&q.typed(text))?.1);
            let letters: Vec<char> = text.chars().collect();
            let mut total = Traffic::default();
            for n in 1..=letters.len() {
                let requests = q.typed(&letters[..n].iter().collect::<String>());
                if requests.is_empty() {
                    continue;
                }
                let t = typing.measured(&requests)?.1;
                total += t;
                if n == 1 {
                    first[i].push(t)
                } else {
                    further[i].push(t)
                }
                if i == 0 && n == 1 {
                    for r in &typing.loaded {
                        let e = ranges.entry(r.offset).or_default();
                        *e = (e.0 + 1, r.len);
                    }
                }
            }
            whole[i].push(total);
        }
    }
    println!("{towns} towns, the furthest of their five searches was meant for a map {furthest:.0} km away");
    for i in [0, 1, SEARCHES - 1] {
        println!("== search {}", i + 1);
        table("first letter", &first[i]);
        table("each further letter", &further[i]);
        table("the whole search, all letters", &whole[i]);
        table("pasted (its own cache, all pasted)", &pasted[i]);
    }
    println!("the first letter of the first search, kB that so many of {towns} towns load:");
    for share in [100, 90, 50] {
        let most = |n: usize| n * 100 >= towns * share;
        let bytes: usize = ranges.values().filter(|r| most(r.0)).map(|r| r.1).sum();
        println!("  {share:>3} % or more: {:.1}", bytes as f64 / 1000.0);
    }
    Ok(())
}

/// Answers questions, a JSON object per line: `q`, and if wanted `lat`, `lon`, `zoom` (14),
/// `location_bias_scale`, `lang`, `limit` (5), `id`. A line each: `id`, `q` and the results in order.
pub fn answers(file: &Arc<File>, limits: Limits, from: impl BufRead, mut to: impl Write) -> io::Result<()> {
    let mut host = Host::open(file.clone(), 256 << 20, limits)?;
    for line in from.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let question: Value = serde_json::from_str(&line)?;
        let text = |k: &str| match &question[k] {
            Value::String(s) => Some(s.clone()),
            Value::Null => None,
            v => Some(v.to_string()),
        };
        let mut url = format!("/api?limit={}&q=", text("limit").unwrap_or("5".into()));
        url += &encode(&text("q").unwrap_or_default());
        if let (Some(lon), Some(lat)) = (text("lon"), text("lat")) {
            url += &format!("&lon={lon}&lat={lat}&zoom={}", text("zoom").unwrap_or("14".into()));
        }
        for k in ["lang", "location_bias_scale"] {
            url += &text(k).map(|v| format!("&{k}={}", encode(&v))).unwrap_or_default();
        }
        let (status, body) = host.round(&[url])?.0.remove(0);
        let body: Value = serde_json::from_str(&body)?;
        let mut out = json!({ "id": question["id"], "q": question["q"] });
        if status == 200 {
            let results = body["features"].as_array().into_iter().flatten().map(|f| {
                let (p, at) = (&f["properties"], &f["geometry"]["coordinates"]);
                let mut r = json!({ "name": p["name"], "lon": at[0], "lat": at[1] });
                if let (Some(t), Some(id)) = (p["osm_type"].as_str(), p["osm_id"].as_u64()) {
                    r["osm"] = format!("{t}{id}").into();
                }
                for k in ["street", "housenumber", "postcode", "city", "district", "locality", "countrycode"]
                    .into_iter()
                    .chain(["osm_key", "osm_value", "type", "extent"])
                {
                    if !p[k].is_null() {
                        r[k] = p[k].clone();
                    }
                }
                r
            });
            out["results"] = results.collect();
        } else {
            out["error"] = body["message"].clone();
        }
        writeln!(to, "{out}")?;
    }
    to.flush()
}

/// Answers one request, and says what it took.
pub fn ask(file: &Arc<File>, url: &str, limits: Limits) -> io::Result<()> {
    let mut host = Host::open(file.clone(), STORE, limits)?;
    host.trace = true;
    let (answers, t) = host.round(&[url.to_string()])?;
    let v: Value = serde_json::from_str(&answers[0].1).unwrap_or(Value::Null);
    for f in v["features"].as_array().into_iter().flatten() {
        println!("{} {}", f["geometry"]["coordinates"], f["properties"]);
    }
    println!("{} {t:?} {:?}", answers[0].0, host.by_section);
    match answers[0].0 {
        200 => Ok(()),
        _ => Err(io::Error::other(answers[0].1.clone())),
    }
}

/// A server with Photon's API for the evaluation (apps/geocoder/eval/run.ts). Each worker keeps
/// what it has loaded.
pub fn serve(file: Arc<File>, listen: &str, workers: usize, store: usize, limits: Limits) -> io::Result<()> {
    let listener = Arc::new(TcpListener::bind(listen)?);
    eprintln!("listening on {listen}");
    let threads: Vec<_> = (0..workers)
        .map(|_| {
            let (listener, file) = (listener.clone(), file.clone());
            std::thread::spawn(move || -> io::Result<()> {
                let mut host = Host::open(file, store, limits)?;
                loop {
                    let (stream, _) = listener.accept()?;
                    if let Err(e) = answer(stream, &mut host) {
                        eprintln!("{e}");
                    }
                }
            })
        })
        .collect();
    for t in threads {
        t.join().expect("a worker")?;
    }
    Ok(())
}

fn answer(mut stream: TcpStream, host: &mut Host) -> io::Result<()> {
    let mut head = Vec::new();
    let mut byte = [0; 1024];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        match stream.read(&mut byte)? {
            0 => break,
            n => head.extend_from_slice(&byte[..n]),
        }
        if head.len() > 64 << 10 {
            return Err(io::Error::other("a long request"));
        }
    }
    let line = String::from_utf8_lossy(&head);
    let url = line.split(' ').nth(1).unwrap_or("/").to_string();
    let (status, body) = match url.as_str() {
        "/status" => (200, json!({ "status": "Ok" }).to_string()),
        _ => host.round(std::slice::from_ref(&url)).map(|(mut a, _)| a.remove(0)).unwrap_or_else(|e| {
            eprintln!("{url}: {e}");
            (500, json!({ "message": e.to_string() }).to_string())
        }),
    };
    write!(
        stream,
        "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    )
}
