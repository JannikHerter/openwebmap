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
    let keys = files.keys();
    let split = split(&mut files, &keys, o.vehicle.mode(), o.part, 2);
    let blocks = vec![(0..keys.len() as u32).collect()];
    let plan = Plan { o, folder, keys, split, blocks, names: Vec::new(), number: HashMap::new(), start };
    let Piece { h, m, group } = Piece::new(&plan, &mut files, 0);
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
        let keep = cch::finite(&m);
        h.finish(m, keep)
    };
    let weights = [usual, weigh(&closed), weigh(&known)];
    plan.say("weights are there");
    let step: &hierarchy::Step = &|_, t, to| {
        to(roads.place(states.states[t as usize].road).0);
        0
    };
    let ways = weights.each_ref().map(|w| Ways::new(&h, w, &l, step));
    let fast = hierarchy::fast(&h, &weights[0], &l, o.fast);
    plan.say("ways are there");

    let mut out: [Entries<u64>; 5] = Default::default();
    // of closed roads, and of speeds on top of them
    let mut count = [[0; 4]; 2];
    for (b, up) in (0..l.blocks.nodes.len()).flat_map(|b| [(b, true), (b, false)]) {
        let part = |w: usize| Tree { h: &h, w: &weights[w], l: &l, index: &index }.part(b, up);
        let usual = part(0);
        let mut crc = None;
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
            };
            let (mut c, lists) = layer.changes(b, up, &mut count[which]);
            if c.is_empty() {
                continue;
            }
            let named = |l: &(&[u32], bool)| (l.0.iter().map(|&b| plan.keys[b as usize]).collect(), l.1);
            c.lists = lists.iter().map(named).collect();
            let section = live::section(up, speeds);
            // (looked at once)
            let crc = *crc.get_or_insert_with(|| {
                let (data, name, key) = (files.data.clone(), live::SECTIONS[section].1, b as u64);
                let there = files.ask(&mut retry(move |s| {
                    Ok((s.block(&data.tree, name, key)?, s.block_crc(&data.tree, name, key)?))
                }));
                let (there, crc) = there.unwrap().0;
                assert!(there.is_some_and(|x| *x == usual.to_bytes()), "a hierarchy made with other options");
                live::check(crc.unwrap())
            });
            // what a device has when it reads this: the block with the closed roads in it
            let bytes = c.to_bytes(
                &if speeds { part(1) } else { usual.clone() },
                &files::put_lists(&lists, &plan.keys),
            );
            out[section].insert(b as u64, (crc, bytes));
        }
    }
    let mut by_block: BTreeMap<u32, Vec<(u32, u8)>> = BTreeMap::new();
    for (&r, &byte) in &bytes {
        let (b, k) = roads.place(r);
        by_block.entry(b).or_default().push((k, byte));
    }
    for (b, list) in by_block {
        let (data, key) = (files.data.clone(), roads.keys[b as usize]);
        let crc = files.ask(&mut retry(move |s| s.block_crc(&data.graph, "roads", key))).unwrap().0;
        out[0].insert(key, (live::check(crc.unwrap()), live::put_roads(&list)));
    }
    let mut file = Vec::new();
    let mut p = PackWriter::new(&mut file);
    let mut size = 0;
    for (name, block) in [("live", at.to_le_bytes().to_vec())]
        .into_iter()
        .chain(live::SECTIONS.map(|x| x.0).into_iter().zip(out.iter().map(live::put_entries)))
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
        "{} roads, {} closed; {} KB, unpacked {}",
        bytes.len(),
        bytes.values().filter(|&&b| b == 0).count(),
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
}

impl<'a> Layer<'a> {
    /// What is different in a search block, but for the names of the blocks in the lists.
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
                let near =
                    u64::from(before.abs_diff(cost)) * 1000 <= u64::from(before) * u64::from(self.more);
                if !is && !was || was && near {
                    continue;
                }
                if !is {
                    c.old.push((arc - 1, Change::Gone));
                    count[0] += 1;
                    continue;
                }
                let list = self.ways[1].of_arc(v, i, up).0;
                let [low, high] = [h.node[v as usize], h.node[h.c.head[i] as usize]];
                let source = if up { low } else { high };
                let way = hierarchy::Found { cost, source, target: NONE, arcs: vec![(i as u32, up)] };
                let way = h.unpack(self.weights[1], &way);
                let deep = h.t.size[v as usize] >= self.deep;
                let on_fast = deep && way.windows(2).all(|t| self.fast.binary_search(&(t[0], t[1])).is_ok());
                // (a way round a closed road can be in the same blocks, but not on their fast roads)
                if was && (on_fast || !deep) && self.ways[0].of_arc(v, i, up).0 == list {
                    c.old.push((arc - 1, Change::Cost(cost)));
                    count[1] += 1;
                    continue;
                }
                let lists = &mut lists[usize::from(!was)];
                let number = lists.len() as u32;
                lists.push((list, on_fast));
                if was {
                    c.old.push((arc - 1, Change::Way(cost, number)));
                    count[2] += 1;
                } else {
                    c.new.push((n, h.t.depth[h.c.head[i] as usize], cost, number));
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
