//! Writes the packs `graph` and `hierarchy.car` of a part of a Valhalla graph, and `manifest.json` next to them.
//!   route-build <valhalla_tiles.tar> <west,south,east,north> <folder> [--name release] [--block junctions]
//!     [--cell states] [--kb size of a search block] [--limits]
//! `--limits`: driving speeds follow the tagged speed limit. The order is kept in the folder for the next time.

use graph_pack::{convert, order, valhalla};
use owm_graph::block::{self, Block, CONTEXTS};
use owm_graph::rans::{Counter, Tables};
use owm_graph::shapes::{self, Shapes};
use owm_route::cost::{Car, Live};
use owm_route::files::{self, Link, Links, Near, NearBlock, Parent, Part, Places, VERSION};
use owm_route::snap::{cell_of, small_cell};
use owm_route::states::{Graph, INF, NONE, Roads, Turns};
use owm_store::{Built, Codec, Kind, PackWriter, crc32};
use route_build::hierarchy::{Hierarchy, Layout, Task, Ways, Weighted};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::BufWriter;
use std::rc::Rc;
use std::time::Instant;

type Pack = PackWriter<BufWriter<File>>;

fn open(path: &str) -> Pack {
    PackWriter::new(BufWriter::new(File::create(path).unwrap()))
}

fn section(p: &mut Pack, name: &str, codec: Codec, blocks: impl IntoIterator<Item = Vec<u8>>) {
    p.section(name, VERSION, Kind::Dense, codec);
    let mut bytes = 0;
    let mut n = 0;
    for (i, b) in blocks.into_iter().enumerate() {
        bytes += b.len();
        n = i + 1;
        p.block(i as u64, &b).unwrap();
    }
    println!("  {name}: {n} blocks, {:.3} MB{}", bytes as f64 / 1e6, if codec == Codec::Raw { "" } else { " before deflating" });
}

fn keyed(p: &mut Pack, name: &str, blocks: impl IntoIterator<Item = (u64, Vec<u8>)>) {
    p.section(name, VERSION, Kind::Keyed, Codec::Deflate);
    let mut bytes = 0;
    let mut n = 0;
    for (k, b) in blocks {
        bytes += b.len();
        n += 1;
        p.block(k, &b).unwrap();
    }
    println!("  {name}: {n} blocks, {:.3} MB before deflating", bytes as f64 / 1e6);
}

/// Which small map cells a block's roads pass through: only the roads whose shape it keeps.
fn cells_of(b: &Block, s: &Shapes, far: impl Fn(usize) -> Option<(i32, i32)>) -> BTreeSet<(u32, u32)> {
    let mut out = BTreeSet::new();
    for (n, node) in b.nodes.iter().enumerate() {
        for e in node.first as usize..(node.first + node.count) as usize {
            if !Shapes::keeps(b, e) {
                continue;
            }
            let mut line = vec![s.positions[n]];
            line.extend(s.line(b, e).unwrap());
            line.extend(far(e));
            for w in line.windows(2) {
                let (p, q) = (small_cell(w[0]), small_cell(w[1]));
                out.extend([p, q]);
                let steps = 8 * p.0.abs_diff(q.0).max(p.1.abs_diff(q.1)) as i64;
                for i in 1..steps {
                    let at = |a: i32, b: i32| (i64::from(a) + (i64::from(b) - i64::from(a)) * i / steps) as i32;
                    out.insert(small_cell((at(w[0].0, w[1].0), at(w[0].1, w[1].1))));
                }
            }
        }
    }
    out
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
    index: Vec<u32>,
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

    /// The search blocks above a node of the hierarchy.
    fn chain(&self, node: u32, out: &mut BTreeSet<u32>) {
        let mut b = self.l.blocks.of[node as usize];
        while b != NONE && out.insert(b) {
            b = self.l.blocks.parent[b as usize];
        }
    }
}

fn main() {
    let start = Instant::now();
    let say = |what: &str| println!("[{:.0} s, {} MB] {what}", start.elapsed().as_secs_f32(), route_build::util::rss_mb());
    let args: Vec<String> = std::env::args().collect();
    let option = |name: &str| args.iter().position(|a| a == name).map(|i| args[i + 1].clone());
    let number = |name: &str, default: usize| option(name).map_or(default, |v| v.parse().unwrap());
    let bbox: Vec<f64> = args[2].split(',').map(|v| v.parse().unwrap()).collect();
    let folder = &args[3];
    std::fs::create_dir_all(folder).unwrap();
    let release = option("--name").unwrap_or("try".into());

    let file = File::open(&args[1]).unwrap();
    // the file isn't written while this runs
    let map = unsafe { memmap2::Mmap::map(&file).unwrap() };
    let a = valhalla::Archive::new(&map);
    let mut g = valhalla::Graph::read(&a, bbox.try_into().unwrap());
    if args.iter().any(|a| a == "--limits") {
        convert::use_limits(&a, &mut g);
    }
    let o = order::order(&g, number("--block", 1024));
    let c = convert::Converter::new(&a, &g, &o, 4096);
    let n = c.blocks();

    // the graph
    let mut counter = Counter::new(CONTEXTS);
    c.d.count(&mut counter);
    let mut shape_counter = Counter::new(shapes::CONTEXTS);
    let mut odd = 0;
    for b in 0..n {
        let mut x = c.block(b);
        block::count(&c.d, &mut x, &mut counter).unwrap();
        shapes::count(&x, &mut c.shapes(&a, b, &x, &mut odd), &mut shape_counter).unwrap();
    }
    let (tables, shape_tables) = (Tables::train(&counter), Tables::train(&shape_counter));
    say(&format!("{} junctions, {} directed roads in {n} blocks", g.nodes.len(), g.edges.len()));
    let size = |b: u32| o.blocks[b as usize + 1] - o.blocks[b as usize];
    let more = convert::More::new(&a, &g);
    let mut blocks = Vec::new();
    let mut packed: [Vec<Vec<u8>>; 4] = Default::default();
    let mut small: BTreeMap<u64, BTreeMap<usize, BTreeSet<u32>>> = BTreeMap::new();
    let round = |n: &valhalla::Node| {
        let r = |v: i32| (v + if v < 0 { -5 } else { 5 }) / 10;
        (r(n.lon), r(n.lat))
    };
    for b in 0..n {
        let mut x = c.block(b);
        let mut s = c.shapes(&a, b, &x, &mut odd);
        let far = |e: usize| {
            let to = x.edges[e].to;
            let at = if to & block::BORDER == 0 {
                o.blocks[b] + to
            } else {
                let y = x.border[(to & !block::BORDER) as usize];
                o.blocks.get(y.block as usize)? + y.node
            };
            Some(round(&g.nodes[o.nodes[at as usize] as usize]))
        };
        for cell in cells_of(&x, &s, far) {
            let (key, which) = cell_of(cell);
            small.entry(key).or_default().entry(which).or_default().insert(b as u32);
        }
        packed[0].push(block::encode(&c.d, &tables, &mut x).unwrap());
        packed[1].push(files::put_border(b as u32, &x.border, size));
        packed[2].push(shapes::encode(&x, &shape_tables, &mut s).unwrap());
        packed[3].push(c.guide(&a, &more, b, &x).to_bytes());
        blocks.push((b as u32, Rc::new(x)));
    }
    let crcs: Vec<u32> = packed[0].iter().map(|b| crc32(b)).collect();
    let places: BTreeMap<u64, Places> = small
        .into_iter()
        .map(|(key, cells)| {
            let blocks: BTreeSet<u32> = cells.values().flatten().copied().collect();
            let blocks: Vec<u32> = blocks.into_iter().collect();
            let of = |k| cells.get(&k).into_iter().flatten().map(|b| blocks.binary_search(b).unwrap() as u32).collect();
            let cells = (0..256).map(of).collect();
            (key, Places { blocks, cells })
        })
        .collect();
    let d = Rc::new(c.d.clone());
    let positions: Vec<(i32, i32)> = o.nodes.iter().map(|&n| (g.nodes[n as usize].lat, g.nodes[n as usize].lon)).collect();
    let mut p = open(&format!("{folder}/graph.pack"));
    section(&mut p, "shared", Codec::Deflate, [files::put_shared(&d, &tables), shape_tables.to_bytes()]);
    p.meta(release.clone().into_bytes());
    let [roads, borders, lines, guide] = packed;
    section(&mut p, "roads", Codec::Raw, roads);
    section(&mut p, "borders", Codec::Raw, borders);
    section(&mut p, "shapes", Codec::Raw, lines);
    section(&mut p, "guide", Codec::Deflate, guide);
    keyed(&mut p, "places", places.iter().map(|(k, x)| (*k, x.to_bytes())));
    let graph = p.finish().unwrap();
    drop(more);
    drop(c);
    drop((g, o));
    say("the graph is written");

    // the hierarchy
    let roads = Roads::new(d, blocks);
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
            let [p, q] = [r, roads.opposite(r)].map(|r| positions[roads.junction(roads.start(r)) as usize]);
            (p.0 / 2 + q.0 / 2, p.1 / 2 + q.1 / 2)
        })
        .collect();
    let arcs: Vec<(u32, u32)> = (0..count as u32).flat_map(|s| turns.out(s).iter().map(move |&t| (s, t))).collect();
    let group: Vec<u32> = (0..count as u32).map(pair).collect();
    say(&format!("{count} states, {} turns", arcs.len()));
    let h = Hierarchy::new(&Task { count, arcs: &arcs, group: &group, position: &position }, &format!("{folder}/order"));
    drop((group, position, positions));
    let costs = states.all_costs(&turns, &Car::default(), &|_| Live::Unknown);
    let tenths: Vec<u32> = costs.iter().map(|&w| if w >= INF { INF } else { (w + 50) / 100 }).collect();
    let w = h.metric(&arcs, &tenths);
    drop((arcs, costs, tenths));
    let l = Layout::new(&h, &w, number("--cell", 2048) as u32, number("--kb", 32) as f32);
    let mut index = vec![NONE; count];
    for nodes in &l.blocks.nodes {
        nodes.iter().enumerate().for_each(|(i, &v)| index[v as usize] = i as u32);
    }
    let tree = Tree { h: &h, w: &w, l: &l, index };
    say("weights are there");

    let block_of = |s: u32| roads.place(states.states[s as usize].road).0;
    // around each cell: its roads, the junctions they lead to, the roads by which one leaves and enters it
    let mut around: Vec<BTreeSet<u32>> = vec![BTreeSet::new(); l.cells.roots.len()];
    for v in 0..count {
        let cell = l.cells.of[v];
        if cell != NONE {
            let s = h.node[v];
            around[cell as usize].insert(block_of(s));
            around[cell as usize].insert(roads.place(roads.opposite(states.states[s as usize].road)).0);
        }
    }
    let mut above: Vec<BTreeSet<u32>> = vec![BTreeSet::new(); l.cells.roots.len()];
    for (i, (blocks, above)) in around.iter_mut().zip(&mut above).enumerate() {
        for v in l.cells.border(&h.c, i as u32) {
            blocks.insert(block_of(h.node[v as usize]));
            tree.chain(v, above);
        }
    }
    let [entered, left] = mainland(&turns, count);
    let mut near = Vec::new();
    let mut links = Vec::new();
    let mut lost = [0, 0];
    for b in 0..n as u32 {
        let mut x = Links { crc: crcs[b as usize], ..Links::default() };
        let mut cells = BTreeSet::new();
        let (mut blocks, mut search) = (BTreeSet::from([b]), BTreeSet::new());
        for road in roads.edges[b as usize]..roads.edges[b as usize + 1] {
            let k = road - roads.edges[b as usize];
            let mut all: Vec<u32> = states.all(road).collect();
            if all.is_empty() {
                continue;
            }
            if !all.iter().any(|&s| left[s as usize]) {
                x.no_exit.push(k);
            }
            if !all.iter().any(|&s| entered[s as usize]) {
                x.no_entry.push(k);
            }
            for &s in &all {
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
                    at: (l.blocks.of[v as usize], tree.index[v as usize]),
                });
            }
            let other = roads.opposite(road);
            all.extend(states.all(other));
            blocks.insert(roads.place(other).0);
            for s in all {
                let v = h.rank[s as usize];
                match l.cells.of[v as usize] {
                    NONE => tree.chain(v, &mut search),
                    cell => {
                        cells.insert(cell);
                    }
                }
            }
        }
        for cell in cells {
            blocks.extend(&around[cell as usize]);
            search.extend(&above[cell as usize]);
        }
        lost[0] += x.no_exit.len();
        lost[1] += x.no_entry.len();
        links.push(x.to_bytes());
        near.push(NearBlock { blocks: blocks.into_iter().collect(), search: search.into_iter().collect() });
    }
    let middle = |f: &dyn Fn(&NearBlock) -> usize| {
        let v: Vec<f64> = near.iter().map(|x| f(x) as f64).collect();
        route_build::util::pct(&v)
    };
    println!("an end of a route needs {:?} blocks of the graph, {:?} search blocks (middle, 95 %, most)", middle(&|x| x.blocks.len()), middle(&|x| x.search.len()));
    println!("roads one can't leave: {}, can't get to: {}", lost[0], lost[1]);

    let ways = Ways::new(&h, &w, &l, roads.count(), &|s| {
        let r = states.states[s as usize].road;
        (roads.place(r).0, r)
    });
    say("ways are there");
    let mut p = open(&format!("{folder}/hierarchy.car.pack"));
    let kinds = [("up", "ways-up", true), ("down", "ways-down", false)];
    for (name, _, up) in kinds {
        section(&mut p, name, Codec::Deflate, (0..l.blocks.nodes.len()).map(|b| tree.part(b, up).to_bytes()));
    }
    section(&mut p, "links", Codec::Deflate, links);
    keyed(&mut p, "near", places.iter().map(|(k, x)| {
        (*k, Near(x.blocks.iter().map(|&b| near[b as usize].clone()).collect()).to_bytes())
    }));
    for (_, name, up) in kinds {
        keyed(&mut p, name, (0..l.blocks.nodes.len()).flat_map(|b| {
            let lists = ways.of_block(&h, &l.blocks.nodes[b], up);
            let pieces = lists.chunks(files::LISTS as usize).enumerate();
            pieces.map(|(i, x)| (files::ways_key(b as u32, i as u32 * files::LISTS).0, files::put_lists(x.iter().copied()))).collect::<Vec<_>>()
        }));
    }
    let hierarchy = p.finish().unwrap();
    let entry = |file: &str, b: &Built| format!("{{\"url\":\"{file}\",\"len\":{},\"root\":{},\"id\":\"{:032x}\"}}", b.len, b.root, b.id);
    let manifest = format!(
        "{{\"release\":\"{release}\",\"box\":[{}],\"graph\":{},\"hierarchy.car\":{}}}\n",
        args[2],
        entry("graph.pack", &graph),
        entry("hierarchy.car.pack", &hierarchy)
    );
    std::fs::write(format!("{folder}/manifest.json"), manifest).unwrap();
    say(&format!("graph {:.2} MB, hierarchy {:.2} MB", graph.len as f64 / 1e6, hierarchy.len as f64 / 1e6));
}
