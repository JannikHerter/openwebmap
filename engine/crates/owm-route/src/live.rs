//! What is different right now: closed roads, measured speeds, and what they do to the hierarchy. One small file
//! for everybody, made anew all the time and loaded whole, so a request for it says nothing about a trip.
//!
//! **PROVISIONAL** like the other files (version 0). Pack `live.<vehicle>`, each section with one block:
//! - `live`: when it was made ([`Frame::at`]), and for which hierarchy ([`Data::tree_crc`])
//! - `roads`: by block of the graph the roads about which something is known
//! - `cut`: the open roads that closed ones cut off from the mainland: 1 = one can't get away, 2 = can't get there, 3 = both,
//!   times 4 where they are many ([`LARGE`])
//! - `up`, `down`: by search block its [`Changes`] by closed roads alone
//! - `up-now`, `down-now`: and the [`Changes`] from there to closed roads and speeds
//!
//! It counts only together with the hierarchy it was made for. With another one a route would lead through closed
//! roads, or be missing where the last search has no blocks for a way round.
//!
//! A measured speed says little about later: it counts less the later one gets there, and nothing after an hour, as
//! with Valhalla. The hierarchy can't know when one gets where. So a route looks along two ways, the best one if all
//! speeds were as every day and the best one if they stayed as they are now, both around closed roads, and the last
//! search decides between all roads of both.

use crate::cost::{Live, PARTS};
use crate::data::{Data, gather};
use crate::files::{Input, Part, VERSION, get_keys, lists, put, put_keys, put_near, time};
use crate::states::{BlockKey, NONE, Roads};
use owm_store::{Dataset, Range, Stop, Store, Trailer, drive, retry};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

/// Milliseconds after which a measured speed says nothing any more.
pub const FADED: u32 = 3_600_000;
/// Older files aren't used, in milliseconds.
pub const OLD: u64 = 600_000;

/// A speed in one byte: the share of the speed on a free road, in steps of about 3 %. 0 = closed.
///
/// (A byte for everybody's speeds, whatever a road allows; which bits say who measured it isn't settled.)
pub fn to_byte(live: Live, free: u32) -> Option<u8> {
    match live {
        Live::Unknown => None,
        Live::Closed => Some(0),
        Live::Speed(s) => {
            let share = |b: &u8| (from_share(*b, free).saturating_mul(PARTS).abs_diff(s), *b);
            (1..=SHARES).map(|b| share(&b)).min().map(|x| x.1)
        }
    }
}

pub fn from_byte(b: u8, free: u32) -> Live {
    match b {
        0 => Live::Closed,
        b => Live::kmh(from_share(b.min(SHARES), free)),
    }
}

/// 1 = a fiftieth, 50 = as fast as every day, 100 = twice as fast.
const SHARES: u8 = 100;

fn from_share(b: u8, free: u32) -> u32 {
    u32::try_from((u64::from(free) * u64::from(b) + 25) / 50).unwrap_or(u32::MAX)
}

/// What is known about a road when one gets there after so many milliseconds. `free`: its usual speed.
pub fn later(now: Live, free: u32, ms: u32) -> Live {
    match now {
        Live::Speed(_) if ms >= FADED => Live::Unknown,
        Live::Speed(s) => {
            let (ms, all) = (u64::from(ms), u64::from(FADED));
            Live::Speed(((u64::from(s) * (all - ms) + u64::from(free) * u64::from(PARTS) * ms) / all) as u32)
        }
        x => x,
    }
}

/// How an arc is different from every day.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Change {
    /// No search needs it: another way is as good.
    Gone,
    /// The same way for another cost. What it costs more is delay.
    Cost(u32),
    /// The same blocks for another cost, and how long it takes: as in `times-up`.
    Other(u32, u8),
    /// Another way: its number in [`Changes::lists`], and how long it takes.
    Way(u32, u32, u8),
}

/// What is different in one block of `up` or `down`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Changes {
    /// By number of the arc.
    pub old: Vec<(u32, Change)>,
    /// Arcs that aren't there every day: the node they begin at, the depth of the node they lead to, cost, list, and
    /// how long they take.
    pub new: Vec<(u32, u32, u32, u32, u8)>,
    /// The blocks a way passes through, as in `ways-up`.
    pub lists: Vec<(Vec<BlockKey>, bool)>,
}

/// Where the way of an arc is described.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Way {
    /// In the hierarchy's file, by the arc's number there.
    Usual(u32),
    /// In [`Changes::lists`], and the arc of every day it is there instead of ([`NONE`]: of none).
    New(u32, u32),
}

impl Changes {
    pub fn is_empty(&self) -> bool {
        self.old.is_empty() && self.new.is_empty()
    }

    /// `usual`: the block as it is every day. `lists`: [`Changes::lists`] as [`crate::files::put_lists`] writes them.
    pub fn to_bytes(&self, usual: &Part, lists: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        put(&mut out, self.old.len() as u32);
        put(&mut out, self.new.len() as u32);
        let mut last = 0;
        for (arc, _) in &self.old {
            put(&mut out, arc - last);
            last = *arc;
        }
        for (arc, c) in &self.old {
            let before = usual.arcs[*arc as usize].1;
            match *c {
                Change::Gone => out.push(0),
                Change::Cost(x) => {
                    out.push(1);
                    put_near(&mut out, x, before);
                }
                Change::Way(x, ..) => {
                    out.push(2);
                    put_near(&mut out, x, before);
                }
                Change::Other(x, _) => {
                    out.push(3);
                    put_near(&mut out, x, before);
                }
            }
        }
        let mut last = 0;
        for &(node, depth, cost, ..) in &self.new {
            put(&mut out, node - last);
            put(&mut out, usual.depth[node as usize] - depth - 1);
            put(&mut out, cost);
            last = node;
        }
        out.extend(self.old.iter().filter_map(|x| match x.1 {
            Change::Other(_, time) | Change::Way(_, _, time) => Some(time),
            _ => None,
        }));
        out.extend(self.new.iter().map(|x| x.4));
        if !self.lists.is_empty() {
            out.extend(lists);
        }
        out
    }

    /// A block with these changes in it. `whole`: [`crate::vehicle::Mode::shares`].
    pub fn apply(bytes: &[u8], before: &Changed, whole: u32) -> Option<Changed> {
        let usual = &before.part;
        let mut b = Input(bytes);
        let (old, new) = (b.count()?, b.count()?);
        let mut arc = 0u32;
        let ways = &before.ways;
        let old: Vec<u32> = (0..old)
            .map(|_| {
                arc = arc.checked_add(b.get()?)?;
                Some(arc)
            })
            .collect::<Option<_>>()?;
        let known = before.lists.len() as u32;
        // which times are given, by their place among these
        let mut times = 0..;
        let mut lists = known;
        let mut changed: HashMap<u32, Option<(u32, Way, Option<usize>)>> = HashMap::new();
        for arc in old {
            let cost = usual.arcs.get(arc as usize)?.1;
            let kind = b.bytes(1)?[0];
            changed.insert(
                arc,
                match kind {
                    0 => None,
                    1 => Some((b.near(cost)?, ways[arc as usize], None)),
                    3 => Some((b.near(cost)?, ways[arc as usize], times.next())),
                    2 => {
                        lists += 1;
                        let usual = match ways[arc as usize] {
                            Way::Usual(arc) | Way::New(_, arc) => arc,
                        };
                        Some((b.near(cost)?, Way::New(lists - 1, usual), times.next()))
                    }
                    _ => return None,
                },
            );
        }
        let mut more: BTreeMap<u32, Vec<_>> = BTreeMap::new();
        let mut node = 0u32;
        for _ in 0..new {
            node = node.checked_add(b.get()?)?;
            let depth = usual.depth.get(node as usize)?.checked_sub(b.get()?.checked_add(1)?)?;
            more.entry(node).or_default().push((depth, b.get()?, Way::New(lists, NONE), times.next()));
            lists += 1;
        }
        let times = b.bytes(times.next()?)?;
        let mut all = before.lists.clone();
        if lists > known {
            all.extend(self::lists(b.0, (lists - known) as usize)?);
        }
        let mut part = Part { arcs: Vec::new(), first: vec![0], ..usual.clone() };
        let (mut new, mut takes) = (Vec::new(), Vec::new());
        for node in 0..usual.parent.len() {
            let arcs = usual.first[node]..usual.first[node + 1];
            let here = arcs.filter_map(|a| {
                let ((depth, cost), i) = (usual.arcs[a as usize], a as usize);
                let (cost, way, t) = changed.get(&a).copied().unwrap_or(Some((cost, ways[i], None)))?;
                let takes = t.map(|t| (cost, time(cost, times[t], whole)));
                Some((depth, cost, way, takes.or(before.takes[i])))
            });
            let mut here: Vec<_> = here.collect();
            if let Some(more) = more.get(&(node as u32)) {
                let takes = |cost, t: Option<usize>| t.map(|t| (cost, time(cost, times[t], whole)));
                here.extend(more.iter().map(|&(depth, cost, way, t)| (depth, cost, way, takes(cost, t))));
                // from far to near the top
                here.sort_by_key(|x| std::cmp::Reverse(x.0));
            }
            for (depth, cost, way, t) in here {
                part.arcs.push((depth, cost));
                new.push(way);
                takes.push(t);
            }
            part.first.push(part.arcs.len() as u32);
        }
        Some(Changed { part, ways: new, lists: all, takes })
    }
}

/// A search block with what is different in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Changed {
    pub part: Part,
    /// By arc.
    pub ways: Vec<Way>,
    /// By arc how many milliseconds it takes, and at which cost: what it costs more by now is delay. None if that is in
    /// the hierarchy's file, with the everyday cost.
    pub takes: Vec<Option<(u32, u32)>>,
    pub lists: Vec<(Vec<BlockKey>, bool)>,
}

impl Changed {
    /// Nothing is different yet.
    pub fn usual(part: &Part) -> Self {
        Changed {
            part: part.clone(),
            ways: (0..part.arcs.len() as u32).map(Way::Usual).collect(),
            lists: Vec::new(),
            takes: vec![None; part.arcs.len()],
        }
    }
}

/// Bytes by the block they are about.
pub type Entries = BTreeMap<u64, Vec<u8>>;

/// Some entries in one block: the keys, how many bytes each has, and these.
pub fn put_entries(entries: &Entries) -> Vec<u8> {
    let mut out = Vec::new();
    put_keys(&mut out, &entries.keys().copied().collect::<Vec<_>>());
    entries.values().for_each(|e| put(&mut out, e.len() as u32));
    entries.values().for_each(|e| out.extend(e));
    out
}

fn get_entries(bytes: &[u8]) -> Option<Entries> {
    let mut b = Input(bytes);
    let keys = get_keys(&mut b)?;
    let sizes: Vec<u32> = keys.iter().map(|_| b.get()).collect::<Option<_>>()?;
    keys.into_iter().zip(sizes).map(|(k, n)| Some((k, b.bytes(n as usize)?.to_vec()))).collect()
}

/// The roads of a block about which something is known, ascending, each with [`to_byte`].
pub fn put_roads(roads: &[(u32, u8)]) -> Vec<u8> {
    let mut out = Vec::new();
    put(&mut out, roads.len() as u32);
    let mut last = 0;
    for &(r, _) in roads {
        put(&mut out, r - last);
        last = r;
    }
    out.extend(roads.iter().map(|r| r.1));
    out
}

fn get_roads(bytes: &[u8]) -> Option<Vec<(u32, u8)>> {
    let mut b = Input(bytes);
    let n = b.count()?;
    let mut last = 0u32;
    let mut next = || {
        last = last.checked_add(b.get()?)?;
        Some(last)
    };
    let roads: Vec<u32> = (0..n).map(|_| next()).collect::<Option<_>>()?;
    Some(roads.into_iter().zip(b.bytes(n)?.iter().copied()).collect())
}

/// The sections with an entry for each block of the graph or of the hierarchy.
pub const SECTIONS: [&str; 6] = ["roads", "up", "down", "up-now", "down-now", "cut"];
pub const CUT: usize = 5;
/// Times 1 or 2 in `cut`: many roads are cut off together, and people still drive around among them.
pub const LARGE: u8 = 4;

/// Which one has a search block's changes: by closed roads, or from there on by speeds too.
pub fn section(up: bool, speeds: bool) -> usize {
    1 + usize::from(!up) + 2 * usize::from(speeds)
}

/// The file, read.
#[derive(Default)]
pub struct Frame {
    /// When it was made, UTC in milliseconds.
    pub at: u64,
    /// The hierarchy it was made for.
    tree: u32,
    /// In the order of [`SECTIONS`].
    entries: [Entries; 6],
    /// The search blocks that were looked at, by section and number.
    read: RefCell<BTreeMap<(usize, u32), Rc<Changed>>>,
}

impl Frame {
    /// `None` if it is damaged or of another version.
    pub fn new(file: &[u8]) -> Option<Self> {
        let store = Store::new(usize::MAX);
        let pack = store.open(file.len() as u64, Trailer::parse(file)?.root);
        let data = Dataset(vec![pack]);
        let mut all = retry(|s: &Store| {
            let root = s.root(pack)?;
            gather(["live"].into_iter().chain(SECTIONS).map(|name| {
                root.section(name).filter(|x| x.version == VERSION).ok_or(Stop::Damaged)?;
                s.block(&data, name, 0)?.ok_or(Stop::Damaged)
            }))
        });
        let load = |r: Range| {
            let from = usize::try_from(r.offset).ok()?;
            Some(file.get(from..from.checked_add(r.len)?)?.to_vec())
        };
        let (blocks, _) = drive(&store, &mut all, 0, load)?;
        let (at, tree) = blocks[0].split_first_chunk::<8>()?;
        let (at, tree) = (u64::from_le_bytes(*at), u32::from_le_bytes(tree.try_into().ok()?));
        let mut entries = blocks[1..].iter().map(|b| get_entries(b));
        let mut next = || entries.next()?;
        let entries = [next()?, next()?, next()?, next()?, next()?, next()?];
        Some(Frame { at, tree, entries, read: RefCell::default() })
    }

    /// Whether it says something about now (UTC in milliseconds).
    pub fn fresh(&self, now: u64) -> bool {
        // clocks aren't exact: a minute ahead is fine
        now.saturating_sub(self.at) <= OLD && self.at.saturating_sub(now) <= 60_000
    }

    /// Whether it was made for this hierarchy. Nothing else in it may be asked for if not.
    pub fn fits(&self, s: &Store, data: &Data) -> Result<bool, Stop> {
        Ok(data.tree_crc(s)? == self.tree)
    }

    /// The first block of the file.
    pub fn head(at: u64, tree: u32) -> Vec<u8> {
        [&at.to_le_bytes()[..], &tree.to_le_bytes()].concat()
    }

    /// Whether speeds change something in a search block.
    pub fn faster(&self, up: bool, block: u32) -> bool {
        self.entries[section(up, true)].contains_key(&block.into())
    }

    /// What is known about some roads.
    pub fn news(&self, roads: &Roads) -> Result<News, Stop> {
        let mut news = News::default();
        for (i, &key) in roads.keys.iter().enumerate() {
            let Some(bytes) = self.entries[0].get(&key) else { continue };
            let (first, end) = (roads.edges[i], roads.edges[i + 1]);
            for (r, b) in get_roads(bytes).ok_or(Stop::Damaged)? {
                if r >= end - first {
                    return Err(Stop::Damaged);
                }
                let free = roads.lane(first + r).speed;
                news.0.insert(first + r, (from_byte(b, free), free));
            }
        }
        Ok(news)
    }

    /// What is known about the roads of one block, as [`from_byte`] reads it.
    pub fn roads(&self, key: BlockKey) -> Result<HashMap<u32, u8>, Stop> {
        let Some(bytes) = self.entries[0].get(&key) else { return Ok(HashMap::new()) };
        Ok(get_roads(bytes).ok_or(Stop::Damaged)?.into_iter().collect())
    }

    /// The roads of one block on which no route begins or ends now: closed, or one of a few that closed ones cut off.
    /// With `islands` that is only so if they are few.
    pub fn barred(&self, key: BlockKey, leaving: bool, islands: bool) -> Result<Vec<u32>, Stop> {
        let closed = self.roads(key)?.into_iter().filter(|x| x.1 == 0);
        let cut = self.entries[CUT].get(&key).map(|b| get_roads(b).ok_or(Stop::Damaged)).transpose()?;
        let bit = if leaving { 1 } else { 2 };
        let bit = if islands { bit } else { bit * (1 | LARGE) };
        let cut = cut.unwrap_or_default().into_iter().filter(|x| x.1 & bit != 0);
        Ok(closed.chain(cut).map(|x| x.0).collect())
    }

    /// A search block with closed roads, and `speeds`, in it. `None` if it is as every day.
    pub fn part(
        &self,
        s: &Store,
        data: &Data,
        up: bool,
        block: u32,
        speeds: bool,
    ) -> Result<Option<Rc<Changed>>, Stop> {
        let which = section(up, speeds);
        if let Some(p) = self.read.borrow().get(&(which, block)) {
            return Ok(Some(p.clone()));
        }
        let before = if speeds { self.part(s, data, up, block, false)? } else { None };
        let Some(bytes) = self.entries[which].get(&block.into()) else { return Ok(before) };
        let before = match before {
            Some(b) => b,
            None => Rc::new(Changed::usual(&*data.part(s, up, block)?)),
        };
        let changed = Rc::new(Changes::apply(bytes, &before, data.mode.shares()).ok_or(Stop::Damaged)?);
        self.read.borrow_mut().insert((which, block), changed.clone());
        Ok(Some(changed))
    }
}

/// What is known about the roads of a search: by their number there, with their usual speed.
#[derive(Default)]
pub struct News(HashMap<u32, (Live, u32)>);

impl News {
    /// What is known about a road when one gets there after so many milliseconds.
    pub fn at(&self, road: u32, ms: u32) -> Live {
        self.0.get(&road).map_or(Live::Unknown, |&(now, free)| later(now, free, ms))
    }

    /// Whether a speed is known: that says less the later one gets there.
    pub fn fade(&self) -> bool {
        self.0.values().any(|x| x.0 != Live::Closed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::{Parent, put_lists};

    #[test]
    fn speeds_come_back() {
        for free in [5, 30, 50, 100, 130] {
            for s in [1, 7, 20, 49, 50, 99, 130].into_iter().filter(|&s| s <= 2 * free) {
                let b = to_byte(Live::kmh(s), free).unwrap();
                let Live::Speed(back) = from_byte(b, free) else { panic!("{s} of {free} is closed") };
                assert!((back / PARTS).abs_diff(s) <= free / 100 + 1, "{s} of {free}: {back}");
            }
            assert_eq!(from_byte(to_byte(Live::Closed, free).unwrap(), free), Live::Closed);
        }
    }

    #[test]
    fn a_speed_fades_within_the_hour_and_a_closure_does_not() {
        let at = |minutes: u32| later(Live::kmh(20), 100, minutes * 60_000);
        assert_eq!([0, 30, 60].map(at), [Live::kmh(20), Live::kmh(60), Live::Unknown]);
        assert_eq!(later(Live::Closed, 100, FADED * 2), Live::Closed);
        // who gets there a second later isn't through minutes earlier
        let through = |ms| {
            let Live::Speed(s) = later(Live::kmh(6), 98, ms) else { panic!("no speed") };
            crate::cost::measured_ms(2379, 400, s, 140)
        };
        assert!(through(38_540).abs_diff(through(39_622)) < 6_000);
    }

    #[test]
    fn changes_are_applied_and_cut_ones_refused() {
        let usual = Part {
            above: Some(0),
            parent: vec![Parent::Above(5), Parent::Here(0), Parent::Here(1)],
            depth: vec![9, 10, 11],
            first: vec![0, 2, 3, 5],
            arcs: vec![(8, 100), (0, 90), (9, 1), (10, 700), (3, 40)],
        };
        let keys: Vec<BlockKey> = (1..10).map(|k| k << 40).collect();
        let lists: [(&[u32], bool); 3] = [(&[1, 2], true), (&[], false), (&[7], false)];
        let named = lists.map(|(l, fast)| (l.iter().map(|&b| keys[b as usize]).collect(), fast)).to_vec();
        let c = Changes {
            old: vec![(1, Change::Gone), (3, Change::Way(650, 0, 200)), (4, Change::Cost(45))],
            new: vec![(1, 4, 77, 1, 100), (2, 9, 5, 2, 50)],
            lists: named.clone(),
        };
        let bytes = c.to_bytes(&usual, &put_lists(&lists, &keys));
        let before = Changed::usual(&usual);
        let got = Changes::apply(&bytes, &before, 200).unwrap();
        assert_eq!(got.takes, [None, None, Some((77, 3_850)), Some((650, 65_000)), Some((5, 125)), None]);
        assert_eq!(got.lists, named);
        assert_eq!(got.part.first, [0, 1, 3, 6]);
        assert_eq!(got.part.arcs, [(8, 100), (9, 1), (4, 77), (10, 650), (9, 5), (3, 45)]);
        let ways = [
            Way::Usual(0),
            Way::Usual(2),
            Way::New(1, NONE),
            Way::New(0, 3),
            Way::New(2, NONE),
            Way::Usual(4),
        ];
        assert_eq!(got.ways, ways);
        for n in 0..bytes.len() {
            assert_eq!(Changes::apply(&bytes[..n], &before, 200), None);
        }
        // and more changes on top of these: the ways that stay are the same ones
        let more = Changes {
            old: vec![
                (1, Change::Gone),
                (2, Change::Other(70, 40)),
                (3, Change::Cost(640)),
                (5, Change::Way(50, 0, 200)),
            ],
            new: vec![(0, 3, 8, 1, 200)],
            lists: named[1..].to_vec(),
        };
        let bytes = more.to_bytes(&got.part, &put_lists(&lists[1..], &keys));
        let then = Changes::apply(&bytes, &got, 200).unwrap();
        let takes = [(8, 800), (70, 1_400), (650, 65_000), (5, 125), (50, 5_000)].map(Some);
        assert_eq!((then.takes[0], &then.takes[1..]), (None, &takes[..]));
        assert_eq!(then.part.first, [0, 2, 3, 6]);
        assert_eq!(then.part.arcs, [(8, 100), (3, 8), (4, 70), (10, 640), (9, 5), (3, 50)]);
        let ways = [
            Way::Usual(0),
            Way::New(4, NONE),
            Way::New(1, NONE),
            Way::New(0, 3),
            Way::New(2, NONE),
            Way::New(3, 4),
        ];
        assert_eq!(then.ways, ways);
        assert_eq!(then.lists, [&named[..], &named[1..]].concat());
    }

    #[test]
    fn entries_and_roads_come_back() {
        let all: Entries = [(0, vec![1, 2]), (1 << 40, vec![]), (5 << 40, vec![3])].into();
        let bytes = put_entries(&all);
        assert_eq!(get_entries(&bytes), Some(all));
        (0..bytes.len()).for_each(|n| assert_eq!(get_entries(&bytes[..n]), None));
        let roads = [(0, 0), (4, 100), (900, 50)];
        assert_eq!(get_roads(&put_roads(&roads)), Some(roads.to_vec()));
    }
}
