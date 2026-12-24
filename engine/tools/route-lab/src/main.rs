//! How large does a hierarchy get that knows every turn, live speeds and options, and are its routes right?
//!   route-lab <valhalla_tiles.tar> <west,south,east,north> <work folder> [--traffic traffic.tar] [--routes n]
//!     [--cell states] [--kb block size]

mod cch;
mod cells;
mod dissect;
mod layout;
mod lab;
mod util;
#[path = "../../graph-pack/src/convert.rs"]
#[allow(dead_code)]
mod convert;
#[path = "../../graph-pack/src/order.rs"]
#[allow(dead_code)]
mod order;
#[path = "../../graph-pack/src/valhalla.rs"]
#[allow(dead_code)]
mod valhalla;

use lab::{Hierarchy, Layout, Task};
use owm_graph::block::Block;
use owm_graph::search::{Blocks, Search};
use owm_route::cost::{Car, Live};
use owm_route::states::{Graph, INF, NONE, Phase, Roads};
use std::rc::Rc;
use util::*;

struct Memory<'a>(&'a [Rc<Block>]);
impl Blocks for Memory<'_> {
    type Miss = ();
    fn block(&self, b: u32) -> Result<Rc<Block>, ()> {
        Ok(self.0[b as usize].clone())
    }
}

/// The live speeds of a `traffic.tar`, by our road numbers.
fn traffic(path: &str, g: &valhalla::Graph, number: &[u32]) -> Vec<Live> {
    let file = std::fs::File::open(path).unwrap();
    let map = unsafe { memmap2::Mmap::map(&file).unwrap() };
    let mut tiles = std::collections::HashMap::new();
    let mut p = 0;
    while p + 512 <= map.len() && map[p] != 0 {
        let f = &map[p + 124..p + 136];
        let size = if f[0] & 0x80 != 0 {
            f[4..].iter().fold(0usize, |a, &b| a << 8 | b as usize)
        } else {
            let digits = f.iter().filter(|c| (b'0'..=b'7').contains(c));
            digits.fold(0usize, |a, &c| a * 8 + (c - b'0') as usize)
        };
        if size > 32 {
            let d = &map[p + 512..p + 512 + size];
            tiles.insert(valhalla::u64_at(d, 0) as u32 & 0x1ff_ffff, d);
        }
        p += 512 + size.div_ceil(512) * 512;
    }
    let mut live = vec![Live::Unknown; g.edges.len()];
    for (e, &n) in g.edges.iter().zip(number) {
        let Some(d) = tiles.get(&e.tile) else { continue };
        let w = valhalla::u64_at(d, 32 + e.index as usize * 8);
        if w >> 28 & 0xff != 0 && w & 0x7f != 127 {
            live[n as usize] = match (w & 0x7f) as u32 * 2 {
                0 => Live::Closed,
                s => Live::Speed(s),
            };
        }
    }
    live
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let option = |name: &str| args.iter().position(|a| a == name).map(|i| args[i + 1].clone());
    let number = |name: &str, default: usize| option(name).map_or(default, |v| v.parse().unwrap());
    let bbox: Vec<f64> = args[2].split(',').map(|v| v.parse().unwrap()).collect();
    let folder = &args[3];
    std::fs::create_dir_all(folder).unwrap();

    let file = std::fs::File::open(&args[1]).unwrap();
    let map = unsafe { memmap2::Mmap::map(&file).unwrap() };
    let a = valhalla::Archive::new(&map);
    let g = valhalla::Graph::read(&a, bbox.try_into().unwrap());
    let o = order::order(&g, 4096);
    let c = convert::Converter::new(&a, &g, &o, 4096);
    let blocks: Vec<Rc<Block>> = (0..c.blocks()).map(|b| Rc::new(c.block(b))).collect();
    let d = c.d.clone();
    // our number of each road of Valhalla's
    let mut ours = vec![0u32; g.edges.len()];
    let mut next = 0;
    let mut place = Vec::new();
    for &n in &o.nodes {
        let n = &g.nodes[n as usize];
        place.push((n.lat, n.lon));
        for e in n.first..n.first + n.count {
            ours[e as usize] = next;
            next += 1;
        }
    }
    drop(c);
    let roads = Roads::new(d, blocks);
    let states = Graph::new(&roads);
    let count = states.states.len();
    let phase = |p: Phase| states.states.iter().filter(|s| s.phase == p).count();
    println!(
        "{} junctions, {} directed roads; {count} states ({} ordinary, {} for the end, {} for the start; {} remember a restriction, {} half a U-turn), {} turns, {} forbidden by signs",
        place.len(),
        roads.opposite.len(),
        phase(Phase::Through),
        phase(Phase::End),
        phase(Phase::Start),
        states.states.iter().filter(|s| s.carry != 0).count(),
        states.states.iter().filter(|s| s.begun).count(),
        states.head.len(),
        states.banned
    );
    let live = option("--traffic").map(|p| traffic(&p, &g, &ours));
    drop((g, o));

    // both directions of a road next to each other: the order is one of roads
    let pair = |s: u32| {
        let r = states.states[s as usize].road;
        r.min(roads.opposite[r as usize])
    };
    let position: Vec<(i32, i32)> = (0..count as u32)
        .map(|s| {
            let r = states.states[s as usize].road;
            let [p, q] = [r, roads.opposite[r as usize]].map(|r| place[roads.junction(roads.start(r)) as usize]);
            (p.0 / 2 + q.0 / 2, p.1 / 2 + q.1 / 2)
        })
        .collect();
    let arcs: Vec<(u32, u32)> =
        (0..count as u32).flat_map(|s| states.out(s).iter().map(move |&t| (s, t))).collect();
    let task = Task { count, arcs: &arcs, group: &(0..count as u32).map(pair).collect::<Vec<_>>(), position: &position };
    let h = Hierarchy::new(&task, &format!("{folder}/turns.rank"));
    let tenths = |ms: Vec<u32>| -> Vec<u32> {
        ms.into_iter().map(|w| if w >= INF { INF } else { (w + 50) / 100 }).collect()
    };
    let none = |_: u32| Live::Unknown;
    let ms = states.costs(&roads, &Car::default(), &none);
    let usual = h.metric(&arcs, &tenths(ms.clone()));
    let l = Layout::new(&h, &usual, number("--cell", 2048) as u32, number("--kb", 32) as f32);

    // right? from junction to junction, as the yardstick
    let mut rng = Rng(7);
    let n = number("--routes", 200);
    let good: Vec<u32> = (0..place.len() as u32).collect();
    let store = Memory(&roads.blocks);
    let mut plain = lab::Plain::new(&states.first, &states.head);
    let (mut asked, mut same, mut worse, mut better, mut only) = (0, 0, 0, 0, 0);
    let mut work = lab::Work::default();
    let mut bad = 0;
    while asked < n {
        let [x, y] = [0, 1].map(|_| good[rng.below(good.len())]);
        let at = |j: u32| {
            let b = roads.nodes.partition_point(|&k| k <= j) as u32 - 1;
            (b, j - roads.nodes[b as usize])
        };
        let out = |j: u32| {
            let (b, n) = at(j);
            let first = roads.road(b, n);
            first..first + roads.blocks[b as usize].nodes[n as usize].count
        };
        let car = Car::default();
        let from: Vec<(u32, u32)> = out(x)
            .filter(|&r| states.of_road[r as usize] != NONE)
            .flat_map(|r| {
                let (_, e) = roads.edge(r);
                let w = car.along(&roads.lane(r), e, Live::Unknown);
                states.all(r).filter(|&s| states.states[s as usize].phase != Phase::End && !states.states[s as usize].begun && states.states[s as usize].carry == 0).map(move |s| (s, w))
            })
            .collect();
        let to: Vec<u32> = out(y).filter(|&r| roads.opposite[r as usize] != NONE).flat_map(|r| states.all(roads.opposite[r as usize])).collect();
        if from.is_empty() || to.is_empty() || x == y {
            continue;
        }
        asked += 1;
        let truth = plain.run(&ms, &from, &to);
        let tenth: Vec<(u32, u32)> = from.iter().map(|&(s, w)| (s, (w + 50) / 100)).collect();
        let found = h.query(&usual, &tenth, &to, &mut work);
        let ours = found.map(|f| h.price(&usual, &arcs, &states.first, &ms, &f, &from));
        // the hierarchy adds up tenths of seconds, so among equal ways it may take one a little dearer
        match (truth, ours) {
            (Some(t), Some(o)) if o <= t + t / 5000 + 1000 && o >= t => {}
            (None, None) => {}
            _ => {
                bad += 1;
                println!("  hierarchy {ours:?}, plain search {truth:?}");
            }
        }
        let theirs = Search::new(&roads.d, &store, false).run(at(x), at(y)).unwrap().map(|f| f.cost);
        match (theirs, truth) {
            (Some(a), Some(b)) if a == b => same += 1,
            (Some(a), Some(b)) => {
                if a < b { worse += 1 } else { better += 1 }
                println!("  {x} → {y}: states {b}, yardstick {a}");
            }
            (None, None) => same += 1,
            _ => {
                only += 1;
                println!("  {x} → {y}: states {truth:?}, yardstick {theirs:?}");
            }
        }
    }
    println!("{asked} routes: hierarchy against plain search on the states: {bad} wrong");
    println!("states against the yardstick: {same} the same, {worse} dearer, {better} cheaper, {only} only one of them");
    println!("a query looks at {} states, {} arcs", work.nodes / n, work.arcs / n);

    // bytes of a route from a place on a road to another
    l.routes(&h, 1000, &mut rng, &|s| {
        let r = states.states[s as usize].road;
        let o = roads.opposite[r as usize];
        states.all(r).chain(states.all(o)).collect()
    });

    if let Some(live) = live {
        let known = live.iter().filter(|x| **x != Live::Unknown).count();
        let closed = live.iter().filter(|x| **x == Live::Closed).count();
        println!("\nlive: {known} roads, {closed} of them closed");
        let now = h.metric(&arcs, &tenths(states.costs(&roads, &Car::default(), &|r| live[r as usize])));
        l.changes(&h, &usual, &now);
    }
    for (name, car) in [
        ("no motorways", Car { avoid_motorways: true, ..Car::default() }),
        ("no tolls", Car { avoid_tolls: true, ..Car::default() }),
        ("no ferries", Car { avoid_ferries: true, ..Car::default() }),
        ("at most 100 km/h", Car { top_speed: 100, ..Car::default() }),
    ] {
        println!("\n{name}");
        let m = h.metric(&arcs, &tenths(states.costs(&roads, &car, &none)));
        l.changes(&h, &usual, &m);
    }
    println!("peak {} MB", rss_mb());
}
