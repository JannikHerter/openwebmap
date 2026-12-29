//! The file of what is different right now ([`owm_route::live`]), for a hierarchy that is there.
//!
//! Works out the weights of all shortcuts again, for every day and for now, and writes down those that are
//! different. That takes as long as building the hierarchy without its order.

use super::*;
use crate::speeds::Known;
use owm_route::live::{self, Change, Changes, Entries};
use owm_store::{Codec, Kind, PackWriter};

/// `more`: shortcuts whose cost changes by at most so many thousandths stay as they are. `at`: when this was known,
/// UTC in milliseconds.
pub fn live(folder: &str, o: &Options, known: &Known, more: u32, at: u64) -> Vec<u8> {
    assert!(o.part == usize::MAX, "not in parts yet");
    let start = Instant::now();
    let mut files = Files::of(folder, &o.vehicle);
    let data = files.data.clone();
    assert!(files.ask(&mut retry(move |s| data.fits(s))).unwrap().0, "a hierarchy of another graph");
    let keys = files.keys();
    let split = split(&mut files, &keys, o.vehicle.mode(), o.part, 2);
    let blocks = vec![(0..keys.len() as u32).collect()];
    let plan = Plan { o, folder, keys, split, blocks, names: Vec::new(), number: HashMap::new(), start };
    let Piece { h, m, group } = Piece::new(&plan, &mut files, 0);
    let main = Main::new(&h, &m, None);
    let keep = cch::finite(&m);
    let usual = h.finish(m, keep);
    let l = Layout::new(&h, &usual, &group, o.cell, o.kb, None);
    let index = l.index();

    let a = plan.area(&mut files, 0);
    let roads = &a.roads;
    let (states, turns) = a.states(&[]);
    // the speeds as a device reads them
    let mut bytes: BTreeMap<u32, u8> = BTreeMap::new();
    for &(key, road, live) in known {
        let Some(b) = roads.find(key) else { continue };
        let r = roads.edges[b as usize] + road;
        bytes.extend(live::to_byte(live, roads.lane(r).speed).map(|byte| (r, byte)));
    }
    let known = |r: u32| bytes.get(&r).map_or(Live::Unknown, |&b| live::from_byte(b, roads.lane(r).speed));
    let closed = |r: u32| if bytes.get(&r) == Some(&0) { Live::Closed } else { Live::Unknown };
    let weigh = |now: &dyn Fn(u32) -> Live| {
        let mut costs = states.all_costs(&turns, &o.vehicle, now);
        costs.iter_mut().filter(|w| **w < INF).for_each(|w| *w = (*w + 50) / 100);
        let m = h.weigh(all_turns(&turns), costs);
        let main = Main::new(&h, &m, None);
        let keep = cch::finite(&m);
        (main, h.finish(m, keep))
    };
    let (main_now, by_closed) = weigh(&closed);
    let weights = [usual, by_closed, weigh(&known).1];
    plan.say("weights are there");
    let news: [&dyn Fn(u32) -> Live; 3] = [&|_| Live::Unknown, &closed, &known];
    let ways = [0, 1, 2].map(|k| {
        Ways::new(&h, &weights[k], &l, &|s, t, to| {
            let [r, t] = [s, t].map(|s| states.states[s as usize].road);
            to(roads.place(t).0);
            let (wait, along) = roads.time(&o.vehicle, news[k], &[r, t])[1];
            wait + along
        })
    });
    let fast = hierarchy::fast(&h, &weights[0], &l, o.fast);
    plan.say("ways are there");

    let mut out: [Entries; 6] = Default::default();
    // of closed roads, and of speeds on top of them
    let mut count = [[0; 4]; 2];
    for (b, up) in (0..l.blocks.nodes.len()).flat_map(|b| [(b, true), (b, false)]) {
        let part = |w: usize| Tree { h: &h, w: &weights[w], l: &l, index: &index }.part(b, up);
        let usual = part(0);
        let mut looked = false;
        for speeds in [false, true] {
            let which = usize::from(speeds);
            let layer = Layer {
                h: &h,
                l: &l,
                weights: [&weights[which], &weights[which + 1]],
                ways: [&ways[which], &ways[which + 1]],
                fast: &fast,
                deep: o.fast,
                more: if speeds { more } else { 0 },
                whole: o.vehicle.mode().shares(),
            };
            let (mut c, lists) = layer.changes(b, up, &mut count[which]);
            if c.is_empty() {
                continue;
            }
            let named = |l: &(&[u32], bool)| (l.0.iter().map(|&b| plan.keys[b as usize]).collect(), l.1);
            c.lists = lists.iter().map(named).collect();
            let section = live::section(up, speeds);
            // (looked at once)
            if !std::mem::replace(&mut looked, true) {
                let data = files.data.clone();
                let there = files.ask(&mut retry(move |s| data.part(s, up, b as u32))).unwrap().0;
                assert!(*there == usual, "a hierarchy made with other options");
            }
            // what a device has when it reads this: the block with the closed roads in it
            let bytes = c.to_bytes(
                &if speeds { part(1) } else { usual.clone() },
                &files::put_lists(&lists, &plan.keys),
            );
            out[section].insert(b as u64, bytes);
        }
    }
    // Open roads from which only closed ones lead away, or to which only closed ones lead, and whether they are few: in
    // a village whose only road out is closed people still drive around.
    let costs = states.all_costs(&turns, &o.vehicle, &closed);
    let passes = (0..states.states.len() as u32).flat_map(|s| {
        let from = turns.first[s as usize] as usize;
        (from..).zip(turns.out(s)).filter(|x| costs[x.0] < INF).map(move |x| (s, *x.1))
    });
    let lost = |main: &[bool], s: u32| !main[h.rank[s as usize] as usize];
    let road = |s: u32| states.states[s as usize].road;
    // whoever can get to one of these is one of them too, and the same the other way
    let (mut away, mut there): (Vec<_>, Vec<_>) = Default::default();
    for (s, t) in passes {
        if lost(&main_now.left, s) {
            away.push((s, t));
        }
        // (the costs close the turns onto a closed road, not those from it)
        if lost(&main_now.entered, t) && bytes.get(&road(s)) != Some(&0) {
            there.push((t, s));
        }
    }
    there.sort_unstable();
    let mut cut: BTreeMap<u32, u8> = BTreeMap::new();
    for r in (0..roads.count() as u32).filter(|r| bytes.get(r) != Some(&0)) {
        let all: Vec<usize> = states.all(r).map(|s| h.rank[s as usize] as usize).collect();
        let lost = |was: &[bool], is: &[bool]| all.iter().any(|&v| was[v]) && !all.iter().any(|&v| is[v]);
        let size = |few: bool| if few { 1 } else { live::LARGE };
        let mut byte = 0;
        if lost(&main.left, &main_now.left) {
            byte |= size(few(&states, r, &away, &|r| roads.end(r).map(|e| e.0), &|_| false));
        }
        if lost(&main.entered, &main_now.entered) {
            byte |= size(few(&states, r, &there, &|r| Some(roads.start(r)), &|_| false)) << 1;
        }
        if byte != 0 {
            cut.insert(r, byte);
        }
    }
    for (section, list) in [(0, &bytes), (live::CUT, &cut)] {
        let mut by_block: BTreeMap<u32, Vec<(u32, u8)>> = BTreeMap::new();
        for (&r, &byte) in list {
            let (b, k) = roads.place(r);
            by_block.entry(b).or_default().push((k, byte));
        }
        for (b, list) in by_block {
            out[section].insert(roads.keys[b as usize], live::put_roads(&list));
        }
    }
    let data = files.data.clone();
    let tree = files.ask(&mut retry(move |s| data.tree_crc(s))).unwrap().0;
    let mut file = Vec::new();
    let mut p = PackWriter::new(&mut file);
    let mut size = 0;
    for (name, block) in [("live", live::Frame::head(at, tree))]
        .into_iter()
        .chain(live::SECTIONS.into_iter().zip(out.iter().map(live::put_entries)))
    {
        p.section(name, files::VERSION, Kind::Dense, Codec::Deflate);
        p.block(0, &block).unwrap();
        println!("  {name}: {} bytes unpacked", block.len());
        size += block.len();
    }
    p.finish().unwrap();
    for (name, c) in ["closed roads", "speeds"].iter().zip(count) {
        println!(
            "  {name}: {} arcs not needed any more, {} for another cost, {} another way, {} new",
            c[0], c[1], c[2], c[3]
        );
    }
    plan.say(&format!(
        "{} roads, {} closed, {} cut off; {} KB, unpacked {}",
        bytes.len(),
        bytes.values().filter(|&&b| b == 0).count(),
        cut.len(),
        file.len() / 1024,
        size / 1024
    ));
    file
}

/// From some weights to others.
struct Layer<'a> {
    h: &'a Hierarchy,
    l: &'a Layout,
    weights: [&'a Weighted; 2],
    ways: [&'a Ways; 2],
    /// The fast roads: pairs of states.
    fast: &'a [(u32, u32)],
    /// Shortcuts from a node above so many states name the blocks whose fast roads are enough.
    deep: u32,
    more: u32,
    /// Of [`files::time_share`].
    whole: u32,
}

impl<'a> Layer<'a> {
    /// What is different in a search block, but for the names of the blocks in the lists. An arc of nearly the same
    /// cost only stays as it is if its way does: its old one could be closed now.
    fn changes(&self, block: usize, up: bool, count: &mut [usize; 4]) -> (Changes, Vec<(&'a [u32], bool)>) {
        let (h, k) = (self.h, usize::from(!up));
        let costs = self.weights.map(|w| if up { &w.m.up } else { &w.m.dn });
        let mut c = Changes::default();
        // of the arcs that were there, and of the new ones: blocks, and whether their fast roads are enough
        let mut lists: [Vec<(&[u32], bool)>; 2] = Default::default();
        let mut arc = 0;
        for (n, &v) in (0..).zip(&self.l.blocks.nodes[block]) {
            for i in h.c.up(v as usize) {
                let [was, is] = self.weights.map(|w| w.keep[i] >> k & 1 == 1);
                let [before, cost] = costs.map(|c| c[i]);
                arc += u32::from(was);
                let near = |before: u32, now: u32| {
                    u64::from(before.abs_diff(now)) * 1000 <= u64::from(before) * u64::from(self.more)
                };
                if !is && !was {
                    continue;
                }
                if !is {
                    c.old.push((arc - 1, Change::Gone));
                    count[0] += 1;
                    continue;
                }
                let (list, time) = self.ways[1].of_arc(v, i, up);
                let [low, high] = [h.node[v as usize], h.node[h.c.head[i] as usize]];
                let source = if up { low } else { high };
                let way = hierarchy::Found { cost, source, target: NONE, arcs: vec![(i as u32, up)] };
                let way = h.unpack(self.weights[1], &way);
                let deep = h.t.size[v as usize] >= self.deep;
                let on_fast = deep && way.windows(2).all(|t| self.fast.binary_search(&(t[0], t[1])).is_ok());
                // (a way round a closed road can be in the same blocks, but not on their fast roads)
                let (list_before, time_before) =
                    if was { self.ways[0].of_arc(v, i, up) } else { (&[][..], 0) };
                let same = was && (on_fast || !deep) && list_before == list;
                let share = files::time_share(cost, time, self.whole);
                // (at a measured speed a road can take longer and cost the same)
                if same && near(before, cost) && near(time_before, time) {
                    continue;
                }
                if same {
                    // (other roads in the same blocks can have the cost of a street for residents only)
                    let delayed = i64::from(time_before) + (i64::from(cost) - i64::from(before)) * 100;
                    let right = delayed.abs_diff(time.into()) <= u64::from(1000 + time / 50);
                    c.old
                        .push((arc - 1, if right { Change::Cost(cost) } else { Change::Other(cost, share) }));
                    count[1] += 1;
                    continue;
                }
                let lists = &mut lists[usize::from(!was)];
                let number = lists.len() as u32;
                lists.push((list, on_fast));
                if was {
                    c.old.push((arc - 1, Change::Way(cost, number, share)));
                    count[2] += 1;
                } else {
                    c.new.push((n, h.t.depth[h.c.head[i] as usize], cost, number, share));
                    count[3] += 1;
                }
            }
        }
        // the lists of the old arcs come first
        let [old, new] = lists;
        c.new.iter_mut().for_each(|x| x.3 += old.len() as u32);
        (c, [old, new].concat())
    }
}
