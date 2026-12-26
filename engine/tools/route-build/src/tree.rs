//! Writes the pack `hierarchy.car` for the `graph` in the same folder.

use crate::graph::{Cells, Crossings, add_cells};
use crate::hierarchy::{self, Hierarchy, Layout, Task, Ways, Weighted};
use crate::packs::{Files, entry, keyed, open, section};
use owm_graph::shapes::Point;
use owm_route::cost::{Car, Live};
use owm_route::fast::{self, Fast, FastState, FastTurn};
use owm_route::files::{self, Around, Link, Links, Near, Parent, Part};
use owm_route::route::inner;
use owm_route::states::{BlockKey, Graph, INF, NONE, Roads, Turns};
use owm_store::retry;
use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

pub struct Options {
    /// Most states of a part of the graph below the hierarchy.
    pub cell: u32,
    /// Size of a search block.
    pub kb: f32,
    /// Shortcuts from nodes with at least so many below them are made of fast roads.
    pub fast: u32,
}

impl Default for Options {
    fn default() -> Self {
        Options { cell: 512, kb: 32.0, fast: 65_536 }
    }
}

/// Which states can be reached from a well connected one, and which can reach it.
fn mainland(turns: &Turns, count: usize) -> [Vec<bool>; 2] {
    let mut first = vec![0u32; count + 1];
    for &t in &turns.head {
        first[t as usize + 1] += 1;
    }
    for i in 0..count {
        first[i + 1] += first[i];
    }
    let mut at = first.clone();
    let mut back = vec![0; turns.head.len()];
    for v in 0..count as u32 {
        for &t in turns.out(v) {
            back[at[t as usize] as usize] = v;
            at[t as usize] += 1;
        }
    }
    let reach = |seed: u32, first: &[u32], head: &[u32]| {
        let mut seen = vec![false; count];
        let mut todo = vec![seed];
        seen[seed as usize] = true;
        while let Some(v) = todo.pop() {
            for &t in &head[first[v as usize] as usize..first[v as usize + 1] as usize] {
                if !std::mem::replace(&mut seen[t as usize], true) {
                    todo.push(t);
                }
            }
        }
        seen
    };
    let size = |x: &[Vec<bool>; 2]| x[0].iter().zip(&x[1]).filter(|x| *x.0 && *x.1).count();
    (1..8)
        .map(|k| (count / 8 * k) as u32)
        .map(|seed| [reach(seed, &turns.first, &turns.head), reach(seed, &first, &back)])
        .max_by_key(size)
        .unwrap()
}

struct Tree<'a> {
    h: &'a Hierarchy,
    w: &'a Weighted,
    l: &'a Layout,
    /// Of each node its place in its search block.
    index: &'a [u32],
}

impl Tree<'_> {
    fn part(&self, block: usize, up: bool) -> Part {
        let (c, l) = (&self.h.c, self.l);
        let above = Some(l.blocks.parent[block]).filter(|&b| b != NONE);
        let mut p = Part { above, first: vec![0], ..Part::default() };
        let (weights, bit) = if up { (&self.w.m.up, 1) } else { (&self.w.m.dn, 2) };
        for &v in &l.blocks.nodes[block] {
            let v = v as usize;
            p.parent.push(match c.parent[v] {
                NONE => Parent::Top,
                q if l.blocks.of[q as usize] == block as u32 => Parent::Here(self.index[q as usize]),
                q => {
                    assert_eq!(Some(l.blocks.of[q as usize]), above);
                    Parent::Above(self.index[q as usize])
                }
            });
            p.depth.push(self.h.t.depth[v]);
            for i in c.up(v).filter(|&i| self.w.keep[i] & bit != 0) {
                p.arcs.push((self.h.t.depth[c.head[i] as usize], weights[i]));
            }
            p.first.push(p.arcs.len() as u32);
        }
        p
    }
}

/// The search blocks above a node of the hierarchy.
fn chain(l: &Layout, node: u32, out: &mut BTreeSet<u32>) {
    let mut b = l.blocks.of[node as usize];
    while b != NONE && out.insert(b) {
        b = l.blocks.parent[b as usize];
    }
}

fn all_turns(t: &Turns) -> impl Iterator<Item = (u32, u32)> {
    (0..t.first.len() as u32 - 1).flat_map(|s| t.out(s).iter().map(move |&to| (s, to)))
}

/// The graph's blocks, where their junctions are, and their checksums.
fn read(files: &mut Files, keys: &[BlockKey]) -> (Roads, Vec<Vec<Point>>, Vec<u32>) {
    let (mut blocks, mut positions, mut crcs) = (Vec::new(), Vec::new(), Vec::new());
    for &b in keys {
        let data = files.data.clone();
        let one = files.ask(&mut retry(move |s| {
            Ok((data.block(s, b)?, data.shapes(s, b)?, s.block_crc(&data.graph, "roads", b)?))
        }));
        let (block, shapes, crc) = one.unwrap().0;
        blocks.push((b, block));
        positions.push(shapes.positions.clone());
        crcs.push(crc.unwrap());
    }
    let data = files.data.clone();
    let d = files.ask(&mut retry(move |s| data.shared(s))).unwrap().0.0;
    (Roads::new(d, blocks), positions, crcs)
}

/// The roads of every small map cell.
fn small_cells(files: &mut Files, roads: &Roads) -> Cells {
    let mut shapes = |key: BlockKey| {
        let data = files.data.clone();
        files.ask(&mut retry(move |s| data.shapes(s, key))).unwrap().0
    };
    let blocks = || roads.keys.iter().zip(&roads.blocks);
    let mut crossings = Crossings::default();
    blocks().for_each(|(&key, b)| crossings.add(b, &shapes(key).positions));
    let mut small = Cells::new();
    (0..).zip(blocks()).for_each(|(i, (&key, b))| add_cells(i, b, &shapes(key), &crossings, &mut small));
    small
}

/// The fast roads of every block, with the states of the graph that they are.
fn fast_blocks(
    roads: &Roads,
    states: &Graph,
    turns: &[(u32, u32)],
) -> BTreeMap<BlockKey, (Vec<u8>, Vec<u32>)> {
    let block = |s: u32| roads.place(states.states[s as usize].road).0;
    let out = |s: u32| {
        let from = turns.partition_point(|t| t.0 < s);
        turns[from..].iter().take_while(move |t| t.0 == s).map(|t| t.1)
    };
    let mut all: BTreeMap<u32, BTreeSet<u32>> = BTreeMap::new();
    for s in turns.iter().flat_map(|t| [t.0, t.1]) {
        all.entry(block(s)).or_default().insert(s);
    }
    // along the roads: first from where a way comes into the block
    let mut entered = BTreeSet::new();
    turns.iter().filter(|t| block(t.0) == block(t.1)).for_each(|t| {
        entered.insert(t.1);
    });
    let mut index = BTreeMap::new();
    let order: Vec<(u32, Vec<u32>)> = all
        .iter()
        .map(|(&b, own)| {
            let mut order = Vec::new();
            for &s in own.iter().filter(|s| !entered.contains(s)).chain(own) {
                let mut next = Some(s);
                while let Some(s) = next.filter(|s| !index.contains_key(s)) {
                    index.insert(s, order.len() as u32);
                    order.push(s);
                    next = out(s).find(|t| block(*t) == b && !index.contains_key(t));
                }
            }
            (b, order)
        })
        .collect();
    let car = Car::default();
    let make = |(b, order): (u32, Vec<u32>)| {
        let others: BTreeSet<u32> =
            order.iter().flat_map(|&s| out(s)).map(block).filter(|&o| o != b).collect();
        let others: Vec<u32> = others.into_iter().collect();
        let mut f = Fast {
            others: others.iter().map(|&o| roads.keys[o as usize]).collect(),
            first: vec![0],
            ..Fast::default()
        };
        let mut costs = Vec::new();
        for &s in &order {
            let state = states.states[s as usize];
            let (lane, e) = (roads.lane(state.road), roads.edge(state.road).1);
            f.states.push(FastState {
                edge: roads.place(state.road).1,
                phase: state.phase,
                begun: state.begun,
                carry: states.carry_of(s).clone(),
                length: e.length,
                speed: lane.speed,
                factor: car.factor(&lane, e, Live::Unknown),
            });
            for t in out(s) {
                let road = states.states[t as usize].road;
                costs.clear();
                states.costs(s, &[t], &car, &|_| Live::Unknown, &mut costs);
                let along = car.along(&roads.lane(road), roads.edge(road).1, Live::Unknown);
                f.turns.push(FastTurn {
                    block: others.binary_search(&block(t)).ok().map(|k| k as u32),
                    state: index[&t],
                    cost: costs[0] - along,
                    wait: roads.time(&car, &|_| Live::Unknown, &[state.road, road])[1].0,
                });
            }
            f.first.push(f.turns.len() as u32);
        }
        (roads.keys[b as usize], (f.to_bytes(), order))
    };
    order.into_iter().map(make).collect()
}

pub fn write(folder: &str, o: &Options) {
    let start = Instant::now();
    let say = |what: &str| {
        let (now, most) = (crate::util::now_mb(), crate::util::rss_mb());
        println!("[{:.0} s, {now} MB, at most {most} MB] {what}", start.elapsed().as_secs_f32())
    };
    let mut files = Files::open(folder);
    let keys = files.keys();
    // In three steps, so that the graph and the weights of all shortcuts aren't in memory at once.
    // 1. the order of the nodes, and what the turns cost
    let (turns, costs, group, position) = {
        let (roads, positions, _) = read(&mut files, &keys);
        let mut states = Graph::new(&roads);
        let turns = states.complete();
        let count = states.states.len();
        let pair = |s: u32| {
            let r = states.states[s as usize].road;
            r.min(roads.opposite(r))
        };
        let position: Vec<(i32, i32)> = (0..count as u32)
            .map(|s| {
                let r = states.states[s as usize].road;
                let [p, q] = [r, roads.opposite(r)]
                    .map(|r| roads.start(r))
                    .map(|(b, n)| positions[b as usize][n as usize]);
                // latitude first, in 1e-7 degrees
                (5 * (p.1 + q.1), 5 * (p.0 + q.0))
            })
            .collect();
        drop(positions);
        let group: Vec<u32> = (0..count as u32).map(pair).collect();
        let mut costs = states.all_costs(&turns, &Car::default(), &|_| Live::Unknown);
        // in tenths of a second
        costs.iter_mut().filter(|w| **w < INF).for_each(|w| *w = (*w + 50) / 100);
        say(&format!("{count} states, {} turns", turns.head.len()));
        (turns, costs, group, position)
    };
    let h = {
        let arcs: Vec<(u32, u32)> = all_turns(&turns).collect();
        let task = Task { count: group.len(), arcs: &arcs, group: &group, position: &position };
        Hierarchy::new(&task, &format!("{folder}/order"))
    };
    drop(position);
    say("the order is there");
    // 2. the shortcuts
    let count = h.rank.len();
    let mut w = h.metric(all_turns(&turns), costs);
    drop(turns);
    let l = Layout::new(&h, &w, &group, o.cell, o.kb);
    drop(group);
    let mut index = vec![NONE; count];
    for nodes in &l.blocks.nodes {
        nodes.iter().enumerate().for_each(|(i, &v)| index[v as usize] = i as u32);
    }
    let kinds = [("up", "ways-up", true), ("down", "ways-down", false)];
    let parts = {
        let tree = Tree { h: &h, w: &w, l: &l, index: &index };
        kinds.map(|k| (0..l.blocks.nodes.len()).map(|b| tree.part(b, k.2).to_bytes()).collect::<Vec<_>>())
    };
    (w.m.up, w.m.dn) = Default::default();
    say("weights are there");
    // 3. what connects them with the graph, whose states get the same numbers again
    let (roads, _, crcs) = read(&mut files, &keys);
    let mut states = Graph::new(&roads);
    let turns = states.complete();
    assert_eq!(states.states.len(), count);
    let ways = Ways::new(
        &h,
        &w,
        &l,
        roads.count(),
        &|s| {
            let r = states.states[s as usize].road;
            (roads.place(r).0, r)
        },
        &|from, to| {
            let [a, b] = [from, to].map(|s| states.states[s as usize].road);
            let (wait, along) = roads.time(&Car::default(), &|_| Live::Unknown, &[a, b])[1];
            wait + along
        },
    );
    let fast_turns = hierarchy::fast(&h, &w, &l, o.fast);
    drop(w);
    say("ways are there");

    let cell_of = |road: u32| keys[roads.place(road).0 as usize];
    // a restriction that has begun is described in the block where it did
    let begun_in = |state: u32| states.carry_of(state).iter().map(|c| c.0);
    // Below the hierarchy the graph falls into parts. Around each: its roads, the junctions they lead to, the
    // roads by which one leaves and enters it, and the search blocks above it.
    let mut part = vec![NONE; count];
    let mut around: Vec<Around> = Vec::new();
    for v in (0..count).rev().filter(|&v| l.cells.of[v] != NONE) {
        let p = h.c.parent[v];
        part[v] = if p != NONE { part[p as usize] } else { NONE };
        if part[v] == NONE {
            part[v] = around.len() as u32;
            let mut a = Around::default();
            for i in h.c.up(v) {
                let state = h.node[h.c.head[i] as usize];
                a.blocks.insert(cell_of(states.states[state as usize].road));
                a.blocks.extend(begun_in(state));
                chain(&l, h.c.head[i], &mut a.search);
            }
            around.push(a);
        }
        let road = states.states[h.node[v] as usize].road;
        let blocks = &mut around[part[v] as usize].blocks;
        blocks.extend([road, roads.opposite(road)].map(cell_of));
        blocks.extend(begun_in(h.node[v]));
    }
    let [entered, left] = mainland(&turns, count);
    let mut links = Vec::new();
    let mut lost = [0, 0];
    for b in 0..keys.len() as u32 {
        let mut x = Links { crc: crcs[b as usize], ..Links::default() };
        for road in roads.edges[b as usize]..roads.edges[b as usize + 1] {
            let k = road - roads.edges[b as usize];
            let all: Vec<u32> = states.all(road).collect();
            if all.is_empty() {
                continue;
            }
            if !all.iter().any(|&s| left[s as usize]) {
                x.no_exit.push(k);
            }
            if !all.iter().any(|&s| entered[s as usize]) {
                x.no_entry.push(k);
            }
            // the search around a destination relies on it
            let above = |&s: &u32| l.cells.of[h.rank[s as usize] as usize] == NONE;
            assert!(all.iter().all(above) || !all.iter().any(above));
            for s in all {
                let v = h.rank[s as usize];
                if l.cells.of[v as usize] != NONE {
                    continue;
                }
                let state = states.states[s as usize];
                x.links.push(Link {
                    road: k,
                    phase: state.phase,
                    begun: state.begun,
                    carry: states.carry_of(s).clone(),
                    at: (l.blocks.of[v as usize], index[v as usize]),
                });
            }
        }
        lost[0] += x.no_exit.len();
        lost[1] += x.no_entry.len();
        links.push(x.to_bytes());
    }
    // what is needed around the roads of a small map cell
    let small = small_cells(&mut files, &roads);
    let of_cell = |list: &Vec<(u32, u32)>| {
        let mut a = Around::default();
        let mut parts = BTreeSet::new();
        for &(b, e) in list {
            let road = roads.edges[b as usize] + e;
            for r in [road, roads.opposite(road)].into_iter().filter(|&r| r != NONE) {
                // the junction behind a one-way road too, which has no states there
                a.blocks.insert(cell_of(r));
                for s in states.all(r) {
                    match part[h.rank[s as usize] as usize] {
                        NONE => chain(&l, h.rank[s as usize], &mut a.search),
                        p => {
                            parts.insert(p);
                        }
                    }
                }
            }
        }
        for p in parts {
            a.blocks.extend(&around[p as usize].blocks);
            a.search.extend(&around[p as usize].search);
        }
        a
    };
    let near: Vec<(u64, BTreeMap<usize, Around>)> = small
        .iter()
        .map(|(&key, cells)| (key, cells.iter().map(|(&k, list)| (k, of_cell(list))).collect()))
        .collect();
    let middle = |f: &dyn Fn(&Around) -> usize| {
        let v: Vec<f64> = near.iter().flat_map(|x| x.1.values()).map(|x| f(x) as f64).collect();
        crate::util::pct(&v)
    };
    println!(
        "an end of a route needs {:?} blocks of the graph, {:?} search blocks (middle, 95 %, most)",
        middle(&|x| x.blocks.len()),
        middle(&|x| x.search.len())
    );
    println!("roads one can't leave: {}, can't get to: {}", lost[0], lost[1]);

    let fast = fast_blocks(&roads, &states, &fast_turns);
    let mut lines = Vec::new();
    for (&key, (_, order)) in &fast {
        let all: BTreeSet<u32> = order.iter().map(|&s| states.states[s as usize].road).collect();
        let from: BTreeSet<BlockKey> =
            all.iter().flat_map(|&r| [r, roads.opposite(r)]).map(cell_of).collect();
        let data = files.data.clone();
        let shapes =
            files.ask(&mut retry(move |s| from.iter().map(|&b| Ok((b, data.shapes(s, b)?))).collect()));
        let shapes: BTreeMap<_, _> = shapes.unwrap().0;
        let line = |&r: &u32| {
            let (_, n) = roads.start(r);
            let mut l = vec![shapes[&key].positions[n as usize]];
            l.extend(inner(&roads, &shapes, r).unwrap());
            let other = all.range(..r).position(|&o| o == roads.opposite(r));
            (l, other.map(|o| o as u32))
        };
        lines.push((key, fast::put_lines(&all.iter().map(line).collect::<Vec<_>>())));
    }
    say(&format!("{} fast turns in {} of {} blocks", fast_turns.len(), fast.len(), keys.len()));
    let mut p = open(&format!("{folder}/hierarchy.car.pack"));
    let mut times = Vec::new();
    for (&(name, _, up), parts) in kinds.iter().zip(parts) {
        let shares = parts.iter().zip(&l.blocks.nodes).map(|(part, nodes)| {
            let costs = Part::from_bytes(part).unwrap().arcs.into_iter().map(|a| a.1);
            costs.zip(ways.times(&h, nodes, up)).map(|(cost, time)| files::time_share(cost, time)).collect()
        });
        times.push(shares.collect::<Vec<Vec<u8>>>());
        section(&mut p, name, parts);
    }
    keyed(&mut p, "links", keys.iter().copied().zip(links));
    keyed(&mut p, "near", near.iter().map(|(k, cells)| (*k, Near::new(cells).to_bytes())));
    for (_, name, up) in kinds {
        keyed(
            &mut p,
            name,
            (0..l.blocks.nodes.len()).flat_map(|b| {
                let lists = ways.of_block(&h, &l.blocks.nodes[b], up, o.fast);
                let pieces = lists.chunks(files::LISTS as usize).enumerate();
                pieces
                    .map(|(i, x)| {
                        (files::ways_key(b as u32, i as u32 * files::LISTS).0, files::put_lists(x, &keys))
                    })
                    .collect::<Vec<_>>()
            }),
        );
    }
    for (name, times) in ["times-up", "times-down"].into_iter().zip(times) {
        section(&mut p, name, times);
    }
    keyed(&mut p, "fast", fast.into_iter().map(|(k, f)| (k, f.0)));
    keyed(&mut p, "fast-shapes", lines);
    let built = p.finish().unwrap();
    let manifest = std::fs::read_to_string(format!("{folder}/manifest.json")).unwrap();
    let manifest = manifest.split(",\"hierarchy.car\"").next().unwrap().trim_end().trim_end_matches('}');
    let manifest = format!("{manifest}}},{}}}\n", entry("hierarchy.car", &built));
    std::fs::write(format!("{folder}/manifest.json"), manifest).unwrap();
    say(&format!("hierarchy {:.2} MB", built.len as f64 / 1e6));
}
