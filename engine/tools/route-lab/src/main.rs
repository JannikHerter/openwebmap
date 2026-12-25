//! How large does a hierarchy get that knows every turn, live speeds and options, and are its routes right?
//!   route-lab <valhalla_tiles.tar> <west,south,east,north> <work folder> [--traffic traffic.tar[,later.tar…]] [--routes n]
//!     [--cell states] [--kb block size] [--block junctions] [--yardstick 0] [--parts corridor,live,options,then]
//!     [--jams share of busy squares]

mod live;

use graph_pack::{convert, order, valhalla};
use owm_graph::block::Block;
use owm_graph::search::{Blocks, Search};
use owm_route::cost::{Car, Live};
use owm_route::states::{Graph, INF, NONE, Phase, Roads};
use owm_route::vehicle::{Mode, Vehicle};
use owm_store::cell::Key;
use route_build::hierarchy::{self as lab, Hierarchy, Layout, Task};
use route_build::speeds;
use route_build::util::*;
use std::rc::Rc;

struct Memory<'a>(&'a Roads);
impl Blocks for Memory<'_> {
    type Miss = ();
    fn block(&self, b: Key) -> Result<Rc<Block>, ()> {
        Ok(self.0.blocks[self.0.find(b).ok_or(())? as usize].clone())
    }
}

/// The live speeds of a `traffic.tar`, by our road numbers.
fn traffic(path: &str, g: &valhalla::Graph, number: &[u32]) -> Vec<Live> {
    let now = speeds::traffic(path);
    let mut live = vec![Live::Unknown; g.edges.len()];
    for (e, &n) in g.edges.iter().zip(number) {
        live[n as usize] = now.get(&(e.tile, e.index)).copied().unwrap_or_default();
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
    let o = order::order(&g, number("--block", 1024));
    let c = convert::Converter::new(&a, &g, &o, 4096);
    let blocks: Vec<(Key, Rc<Block>)> = (0..c.blocks()).map(|b| (c.key(b), Rc::new(c.block(b)))).collect();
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
    let roads = Roads::new(Mode::Car, Rc::new(d), blocks);
    let mut states = Graph::new(&roads);
    let turns = states.complete();
    let states = states;
    let count = states.states.len();
    let phase = |p: Phase| states.states.iter().filter(|s| s.phase == p).count();
    println!(
        "{} junctions, {} directed roads; {count} states ({} ordinary, {} in the streets around the destination; {} remember a restriction, {} half a U-turn), {} turns, {} forbidden by signs",
        place.len(),
        roads.count(),
        phase(Phase::Out),
        phase(Phase::In),
        states.states.iter().filter(|s| s.carry != 0).count(),
        states.states.iter().filter(|s| s.begun).count(),
        turns.head.len(),
        states.banned
    );
    let mut then: Vec<Vec<Live>> = option("--traffic")
        .map(|p| p.split(',').map(|p| traffic(p, &g, &ours)).collect())
        .unwrap_or_default();
    // more jams than there are: main roads that are slow in some squares of about 3 km
    let jams = option("--jams").map_or(0.0, |v| v.parse::<f64>().unwrap());
    for live in &mut then {
        for r in (0..roads.count() as u32).filter(|&r| roads.lane(r).class <= 3) {
            let p = place[roads.junction(roads.start(r)) as usize];
            let square = (p.0 / 300_000) as u64 * 100_003 + (p.1 / 450_000) as u64;
            // the two directions aren't slow together
            let mut rng = Rng(square * 2 + u64::from(r < roads.opposite(r)));
            if rng.f() < jams && live[r as usize] != Live::Closed {
                live[r as usize] =
                    Live::Speed((f64::from(roads.lane(r).speed) * (0.2 + 0.6 * rng.f())) as u32);
            }
        }
    }
    let live = then.first().cloned();
    // roads a truck of 4 m and 40 t may not use, by their signs
    let mut narrow = vec![Live::Unknown; roads.count()];
    let by_place: std::collections::HashMap<(u32, u32), u32> =
        g.edges.iter().zip(&ours).map(|(e, &n)| ((e.tile, e.index), n)).collect();
    for t in a.tiles.values() {
        for (e, kind, value) in t.limits() {
            let (what, whom) = (kind & 63, kind >> 6 & 0xfff);
            let over = matches!((what, value), (1, 0..400) | (4, 0..4000));
            if let Some(&n) = by_place.get(&(t.key, e)).filter(|_| whom & 8 != 0 && over) {
                narrow[n as usize] = Live::Closed;
            }
        }
    }
    drop((by_place, g, o));

    // both directions of a road next to each other: the order is one of roads
    let pair = |s: u32| {
        let r = states.states[s as usize].road;
        r.min(roads.opposite(r))
    };
    let position: Vec<(i32, i32)> = (0..count as u32)
        .map(|s| {
            let r = states.states[s as usize].road;
            let [p, q] = [r, roads.opposite(r)].map(|r| place[roads.junction(roads.start(r)) as usize]);
            (p.0 / 2 + q.0 / 2, p.1 / 2 + q.1 / 2)
        })
        .collect();
    let arcs: Vec<(u32, u32)> =
        (0..count as u32).flat_map(|s| turns.out(s).iter().map(move |&t| (s, t))).collect();
    let group: Vec<u32> = (0..count as u32).map(pair).collect();
    let task = Task { count, arcs: &arcs, group: &group, position: &position, outer: &[] };
    let h = Hierarchy::new(&task, &format!("{folder}/turns.rank"));
    let tenths = |ms: Vec<u32>| -> Vec<u32> {
        ms.into_iter().map(|w| if w >= INF { INF } else { (w + 50) / 100 }).collect()
    };
    let none = |_: u32| Live::Unknown;
    let ms = states.all_costs(&turns, &Vehicle::default(), &none);
    let usual = h.metric(arcs.iter().copied(), tenths(ms.clone()));
    let l = Layout::new(&h, &usual, &group, number("--cell", 512) as u32, number("--kb", 32) as f32, None);

    // from junction to junction, as the yardstick
    let mut rng = Rng(7);
    let at = |j: u32| {
        let b = roads.nodes.partition_point(|&k| k <= j) as u32 - 1;
        (b, j - roads.nodes[b as usize])
    };
    let named = |j: u32| (roads.keys[at(j).0 as usize], at(j).1);
    let out = |j: u32| {
        let (b, n) = at(j);
        let first = roads.road(b, n);
        first..first + roads.blocks[b as usize].nodes[n as usize].count
    };
    let begin = |j: u32, car: &Car, live: &dyn Fn(u32) -> Live| -> Vec<(u32, u32)> {
        let open = out(j).filter(|&r| states.all(r).next().is_some());
        let mut all = Vec::new();
        for r in open {
            let w = car.along(&roads.lane(r), roads.edge(r).1, live(r));
            let fresh = |s: &u32| {
                let s = &states.states[*s as usize];
                s.phase == Phase::Out && !s.begun && s.carry == 0
            };
            all.extend(states.all(r).filter(fresh).map(|s| (s, w)));
        }
        all
    };
    let finish = |j: u32| -> Vec<u32> {
        let into = out(j).map(|r| roads.opposite(r)).filter(|&r| r != NONE);
        into.flat_map(|r| states.all(r)).collect()
    };
    let in_tenths = |from: &[(u32, u32)]| from.iter().map(|&(s, w)| (s, (w + 50) / 100)).collect::<Vec<_>>();
    let mut plain = lab::Plain::new(&turns.first, &turns.head);
    let n = number("--routes", 200);
    let mut asked = Vec::new();
    while asked.len() < n {
        let [x, y] = [0, 1].map(|_| rng.below(place.len()) as u32);
        if x != y && !begin(x, &Car::default(), &none).is_empty() && !finish(y).is_empty() {
            asked.push((x, y));
        }
    }

    // right?
    let store = Memory(&roads);
    let (mut same, mut worse, mut better, mut only, mut bad) = (0, 0, 0, 0, 0);
    let mut work = lab::Work::default();
    for &(x, y) in &asked {
        let (from, to) = (begin(x, &Car::default(), &none), finish(y));
        let truth = plain.run(&ms, &from, &to);
        let found = h.query(&usual, &in_tenths(&from), &to, &mut work);
        let ours = found.map(|f| h.price(&usual, &arcs, &turns.first, &ms, &f, &from));
        // the hierarchy adds up tenths of seconds, so among equal ways it may take one a little dearer
        match (truth, ours) {
            (Some(t), Some(o)) if o <= t + t / 5000 + 1000 && o >= t => {}
            (None, None) => {}
            _ => {
                bad += 1;
                println!("  hierarchy {ours:?}, plain search {truth:?}");
            }
        }
        if number("--yardstick", 1) == 0 {
            continue;
        }
        // (relaxed: what `Mode::keeps_out` says of cars)
        let theirs = Search::new(&roads.d, &store, true).run(named(x), named(y)).unwrap();
        // where our rules leave the yardstick's way
        let explain = || {
            let Some(f) = &theirs else { return };
            let way: Vec<u32> =
                f.roads.iter().map(|&(b, k)| roads.edges[roads.find(b).unwrap() as usize] + k).collect();
            let mut now: Vec<(u32, u32)> =
                from.iter().copied().filter(|x| states.states[x.0 as usize].road == way[0]).collect();
            for (k, &r) in way.iter().enumerate().skip(1) {
                let mut next: Vec<(u32, u32)> = Vec::new();
                for &(s, w) in &now {
                    for i in turns.first[s as usize]..turns.first[s as usize + 1] {
                        let t = turns.head[i as usize];
                        if states.states[t as usize].road == r {
                            next.push((t, w + ms[i as usize]));
                        }
                    }
                }
                let show = |r: u32| {
                    let (l, e) = (roads.lane(r), roads.edge(r).1);
                    let (b, n) = roads.start(r);
                    let p = place[roads.junction((b, n)) as usize];
                    format!(
                        "{r} {:?} kind {} {} m residents {} nowhere {} {}",
                        p,
                        l.kind,
                        e.length,
                        l.destination_only,
                        e.not_thru,
                        if r == roads.opposite(way[k - 1]) { "U-turn" } else { "" }
                    )
                };
                if next.is_empty() {
                    println!(
                        "    turn {k} of {}: {} → {} (states before {:?})",
                        way.len(),
                        show(way[k - 1]),
                        show(r),
                        now.iter().map(|x| states.states[x.0 as usize]).collect::<Vec<_>>()
                    );
                    return;
                }
                now = next;
            }
            println!("    our price for its way: {:?} of {}", now.iter().map(|x| x.1).min(), f.cost);
        };
        match (theirs.as_ref().map(|f| f.cost), truth) {
            (Some(a), Some(b)) if a == b => same += 1,
            (Some(a), Some(b)) => {
                if a < b {
                    worse += 1
                } else {
                    better += 1
                }
                println!("  {x} → {y}: states {b}, yardstick {a}");
                explain();
            }
            (None, None) => same += 1,
            (cost, _) => {
                only += 1;
                println!("  {x} → {y}: states {truth:?}, yardstick {cost:?}");
                explain();
            }
        }
    }
    println!("{n} routes: hierarchy against plain search on the states: {bad} wrong");
    println!(
        "states against the yardstick: {same} the same, {worse} dearer, {better} cheaper, {only} only one of them"
    );
    println!("a query looks at {} states, {} arcs", work.nodes / n, work.arcs / n);

    // corridors: the blocks along the hierarchy's best ways, then a search in them with other costs
    let live_now = live.clone().unwrap_or_else(|| vec![Live::Unknown; roads.count()]);
    let block_kb = |b: u32| roads.blocks[b as usize].edges.len() as f64 * 2.9 / 1024.0;
    println!(
        "a truck of 4 m and 40 t may not use {} roads",
        narrow.iter().filter(|x| **x == Live::Closed).count()
    );
    let slow = Car { top_speed: 100, ..Car::default() };
    let no_motorway = Car { avoid_motorways: true, ..Car::default() };
    let wishes: [(&str, Car, &[Live]); 4] = [
        ("truck 4 m, 40 t", Car::default(), &narrow),
        ("live speeds of now", Car::default(), &live_now),
        ("at most 100 km/h", slow, &[]),
        ("no motorways", no_motorway, &[]),
    ];
    let wanted = |part: &str| option("--parts").is_none_or(|p| p.contains(part));
    for (name, car, special) in wishes.into_iter().filter(|_| wanted("corridor")) {
        let state = |r: u32| special.get(r as usize).copied().unwrap_or_default();
        let costs = states.all_costs(&turns, &Vehicle::Car(car), &state);
        let truths: Vec<Option<u32>> =
            asked.iter().map(|&(x, y)| plain.run(&costs, &begin(x, &car, &state), &finish(y))).collect();
        println!("corridor for \"{name}\"");
        for (more, most) in [(0.0, 1), (0.05, 20), (0.2, 200)] {
            let (mut right, mut lost, mut over, mut kb, mut count) =
                (0, 0, Vec::new(), Vec::new(), Vec::new());
            for (&(x, y), truth) in asked.iter().zip(&truths) {
                let Some(truth) = *truth else { continue };
                let (from, to) = (begin(x, &Car::default(), &none), finish(y));
                let mut near = std::collections::HashSet::new();
                for f in h.ways(&usual, &in_tenths(&from), &to, &mut work, more, most) {
                    near.extend(
                        h.unpack(&usual, &f).iter().map(|&s| roads.place(states.states[s as usize].road).0),
                    );
                }
                near.extend([at(x).0, at(y).0]);
                let inside = |s: u32| near.contains(&roads.place(states.states[s as usize].road).0);
                match plain.within(&costs, &begin(x, &car, &state), &to, &inside) {
                    Some(c) => {
                        right += usize::from(c == truth);
                        over.push(f64::from(c - truth) / f64::from(truth) * 100.0);
                    }
                    None => lost += 1,
                }
                kb.push(near.iter().map(|&b| block_kb(b)).sum());
                count.push(near.len() as f64);
            }
            let (o, k, c) = (pct(&over), pct(&kb), pct(&count));
            println!(
                "  ways up to {:.0} % longer: {right} of {} the best, {lost} none found, dearer by {:.2} / {:.2} / {:.2} %; {:.0} / {:.0} KB in {:.0} blocks",
                more * 100.0,
                truths.iter().flatten().count(),
                o.0,
                o.1,
                o.2,
                k.0,
                k.1,
                c.0
            );
        }
    }

    // bytes of a route from a place on a road to another
    l.routes(&h, 1000, &mut rng, &|s| {
        let r = states.states[s as usize].road;
        let o = roads.opposite(r);
        states.all(r).chain(states.all(o)).collect()
    });

    if wanted("ways") {
        let used: Vec<_> = (0..roads.count()).map(|_| std::cell::Cell::new(false)).collect();
        let ways = lab::Ways::new(&h, &usual, &l, &|_, s, to| {
            let r = states.states[s as usize].road;
            used[r as usize].set(true);
            to(roads.place(r).0);
            0
        });
        ways.report(&h, &l);
        let roads_used: Vec<bool> = used.into_iter().map(|x| x.get()).collect();
        let used = roads_used.iter().filter(|x| **x).count();
        println!(
            "roads that shortcuts above the cells use: {used} of {} ({:.1} %)",
            roads_used.len(),
            used as f64 / roads_used.len() as f64 * 100.0
        );
        let mut busy = vec![0u32; roads.blocks.len()];
        for (r, _) in roads_used.iter().enumerate().filter(|x| *x.1) {
            busy[roads.place(r as u32).0 as usize] += 1;
        }
        // what a route's middle reads: whole blocks, or only the roads that shortcuts use
        let (mut count, mut kb, mut less, mut own) = (vec![], vec![], vec![], vec![]);
        for &(x, y) in &asked {
            let from = begin(x, &Car::default(), &none);
            let Some(f) = h.query(&usual, &in_tenths(&from), &finish(y), &mut work) else { continue };
            let way = h.unpack(&usual, &f);
            let near: std::collections::BTreeSet<u32> =
                way.iter().map(|&s| roads.place(states.states[s as usize].road).0).collect();
            count.push(near.len() as f64);
            kb.push(near.iter().map(|&b| block_kb(b)).sum());
            less.push(near.iter().map(|&b| f64::from(busy[b as usize]) * 2.9 / 1024.0).sum());
            own.push(way.len() as f64);
        }
        let show = |v: &[f64]| {
            let p = pct(v);
            format!("{:.0} / {:.0} / {:.0}", p.0, p.1, p.2)
        };
        println!(
            "a way: {} roads in {} blocks of {} KB (search part), with only the used roads {} KB (estimate: 2.9 bytes a road)",
            show(&own),
            show(&count),
            show(&kb),
            show(&less)
        );
    }

    if !then.is_empty() && option("--parts").is_some_and(|p| p.contains("then")) {
        for t in &then {
            let known = t.iter().filter(|x| **x != Live::Unknown).count();
            println!(
                "live: {known} roads, {} of them closed",
                t.iter().filter(|x| **x == Live::Closed).count()
            );
        }
        let near = |a: u32, b: u32| dist_m(place[a as usize], place[b as usize]) < 150_000.0;
        let trips: Vec<_> = asked
            .iter()
            .filter(|x| near(x.0, x.1))
            .map(|&(x, y)| (begin(x, &Car::default(), &none).iter().map(|b| b.0).collect(), finish(y)))
            .collect();
        let best = std::cell::RefCell::new((vec![INF; count], Vec::new()));
        let net = live::Net { roads: &roads, states: &states, turns: &turns, h: &h, l: &l, best };
        live::measure(&net, &arcs, &then, &trips);
    }
    if let Some(live) = live.filter(|_| wanted("live")) {
        let known = live.iter().filter(|x| **x != Live::Unknown).count();
        let closed = live.iter().filter(|x| **x == Live::Closed).count();
        println!("\nlive: {known} roads, {closed} of them closed");
        let now = h.metric(
            arcs.iter().copied(),
            tenths(states.all_costs(&turns, &Vehicle::default(), &|r| live[r as usize])),
        );
        l.changes(&h, &usual, &now);
    }
    for (name, car) in [
        ("no motorways", Car { avoid_motorways: true, ..Car::default() }),
        ("no tolls", Car { avoid_tolls: true, ..Car::default() }),
        ("no ferries", Car { avoid_ferries: true, ..Car::default() }),
        ("at most 100 km/h", Car { top_speed: 100, ..Car::default() }),
    ]
    .into_iter()
    .filter(|_| wanted("options"))
    {
        println!("\n{name}");
        let m = h.metric(arcs.iter().copied(), tenths(states.all_costs(&turns, &Vehicle::Car(car), &none)));
        l.changes(&h, &usual, &m);
    }
    println!("peak {} MB", rss_mb());
}
