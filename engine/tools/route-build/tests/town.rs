//! An artificial town, from its blocks to the files and back to routes: every route must be as good as a search
//! over the whole town finds it, and break no rule.

use owm_graph::block::{BORDER, Block, Border, Dictionary, Edge, Limit, Longer, Node, walk};
use owm_graph::shapes::{Point, Shapes};
use owm_route::cost::Live;
use owm_route::live::Frame;
use owm_route::route::many::{Many, ManyJob};
use owm_route::route::{Request, Route, RouteJob};
use owm_route::snap::Why;
use owm_route::states::Roads;
use owm_route::vehicle::{Mode, Vehicle};
use owm_store::cell::{self, Key};
use owm_store::{Job, PackWriter, Step, Trailer, retry};
use route_build::packs::Files;
use route_build::util::Rng;
use route_build::{graph, tree};
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

/// Junctions along one side of a block, blocks along one side of the town.
const SIDE: usize = 8;
const BLOCKS: usize = 4;
const TOWN: usize = SIDE * BLOCKS;
/// The town that is a countryside: the next junction is often far away, and in another block.
const WIDE: u64 = 3;
/// The town in which every other junction is two metres from the one before it.
const CLOSE: u64 = 6;

struct Street {
    to: usize,
    way: u32,
    reversed: bool,
    length: u32,
    heading: u8,
    points: Vec<Point>,
}

struct Town {
    d: Dictionary,
    blocks: Vec<Block>,
    shapes: Vec<Shapes>,
    /// Longitude, latitude.
    at: Vec<Point>,
}

/// One direction of a way: Valhalla's words. Every way is open to cars with several people (bit 7), which many
/// closed ones are: that must not open it to others. Bikes (bit 2) and walkers (1 and 8) may use all but the largest
/// roads, most of them also where cars may not, on a surface that is too bad for wheelchairs, or a lane of their own.
fn side(speed: u64, class: u64, open: bool, back: bool, residents: bool) -> [u64; 3] {
    let slow = |open| if class > 0 && (open || class != 4) { 0b1_0000_0110 } else { 0 };
    let who = |open| u64::from(open) | 1 << 7 | slow(open);
    let access = who(open) | who(back) << 12;
    let (surface, lane) = (if open { 1 } else { 4 }, class / 2);
    // (some have a limit for cars)
    [speed | class << 54 | surface << 57, access | lane << 37, u64::from(residents) | 1 << 25]
}

/// The blocks are numbered as their keys sort: four by four, and four of those.
fn block_of(j: usize) -> usize {
    let (x, y) = (j % TOWN / SIDE, j / TOWN / SIDE);
    x & 1 | (y & 1) << 1 | (x & 2) << 1 | (y & 2) << 2
}

fn key(b: usize) -> Key {
    let (x, y) = (b & 1 | b >> 1 & 2, b >> 1 & 1 | b >> 2 & 2);
    cell::from_place(2116 + x as u32, 1392 + y as u32, 12).unwrap()
}

fn town(seed: u64) -> Town {
    let mut rng = Rng(seed);
    let mut ways = Vec::new();
    for class in [0, 2, 4, 6] {
        let speed = [110, 0, 70, 0, 45, 0, 25][class as usize];
        for (there, back, residents) in
            [(true, true, false), (true, false, false), (true, true, true), (false, false, false)]
        {
            let (a, b) =
                (side(speed, class, there, back, residents), side(speed, class, back, there, residents));
            ways.push([a[0], a[1], a[2], b[0], b[1], b[2]]);
        }
    }
    let d = Dictionary {
        ways,
        rare: vec![0],
        access: vec![0xfff],
        // for cars, and for all
        rules: vec![[0, 0, 1 << 4], [0, 0, 0b1_0000_0111 << 4]],
        admins: vec![vec![]],
    };
    let wide = if seed == WIDE { 9 } else { 1 };
    let mut at: Vec<Point> = (0..TOWN * TOWN)
        .map(|j| {
            let mut near = |v: usize| ((v * 1500 + rng.below(700)) * wide) as i32;
            (6_000_000 + near(j % TOWN), 49_500_000 + near(j / TOWN))
        })
        .collect();
    if seed == CLOSE {
        (0..at.len()).filter(|j| j % 2 == 1).for_each(|j| at[j] = (at[j - 1].0 + 30, at[j - 1].1));
    }
    let mut streets: Vec<Vec<Street>> = (0..at.len()).map(|_| Vec::new()).collect();
    let mut join = |a: usize, b: usize, class: usize, rng: &mut Rng| {
        let kind = [0, 0, 0, 0, 0, 0, 1, 1, 2, 3][rng.below(10)];
        let way = (class * 4 + kind) as u32;
        let (dx, dy) = (f64::from(at[b].0 - at[a].0) * 0.65, f64::from(at[b].1 - at[a].1));
        let length = ((dx * dx + dy * dy).sqrt() * 0.1113) as u32 + 1;
        let turns = dx.atan2(dy) / std::f64::consts::TAU;
        let heading = |t: f64| (t.rem_euclid(1.0) * 255.0) as u8;
        let mut points = Vec::new();
        if rng.below(2) == 0 {
            points.push(((at[a].0 + at[b].0) / 2 + 40, (at[a].1 + at[b].1) / 2 - 30));
        }
        let turned = rng.below(2) == 0;
        streets[a].push(Street {
            to: b,
            way,
            reversed: turned,
            length,
            heading: heading(turns),
            points: points.clone(),
        });
        streets[b].push(Street {
            to: a,
            way,
            reversed: !turned,
            length,
            heading: heading(turns + 0.5),
            points,
        });
    };
    for j in 0..TOWN * TOWN {
        let (x, y) = (j % TOWN, j / TOWN);
        for (more, to, line) in [(x + 1 < TOWN, j + 1, y), (y + 1 < TOWN, j + TOWN, x)] {
            let class = if line % 11 == 5 {
                0
            } else if line % 5 == 2 {
                1
            } else {
                2 + rng.below(2)
            };
            if more && rng.below(10) != 0 {
                join(j, to, class, &mut rng);
            }
        }
    }
    let slot_back = |a: usize, k: usize| {
        let s = &streets[a][k];
        streets[s.to].iter().position(|o| o.to == a).unwrap()
    };
    // the roads between two blocks have numbers that both know
    let mut between: BTreeMap<(usize, usize), BTreeSet<(usize, usize)>> = BTreeMap::new();
    let pair = |a: usize, b: usize| (a.min(b), a.max(b));
    for (j, s) in streets.iter().enumerate().flat_map(|(j, all)| all.iter().map(move |s| (j, s))) {
        between.entry(pair(block_of(j), block_of(s.to))).or_default().insert(pair(j, s.to));
    }
    let rank = |a: usize, b: usize| {
        between[&pair(block_of(a), block_of(b))].iter().position(|&x| x == pair(a, b)).unwrap() as u32
    };
    let mut blocks: Vec<Block> =
        (0..BLOCKS * BLOCKS).map(|b| Block { key: key(b), ..Block::default() }).collect();
    let mut shapes = vec![Shapes::default(); BLOCKS * BLOCKS];
    // block by block, and in each as the format wants them: along the roads
    let mut order = Vec::new();
    let mut number = vec![0; at.len()];
    for b in 0..blocks.len() {
        let mut own: Vec<usize> = (0..at.len()).filter(|&j| block_of(j) == b).collect();
        let place = |j: usize| own.iter().position(|&o| o == j).map(|k| k as u32);
        let near = |k: u32| {
            streets[own[k as usize]].iter().filter_map(|s| place(s.to)).collect::<Vec<_>>().into_iter()
        };
        own = walk(own.len() as u32, near).iter().map(|&k| own[k as usize]).collect();
        own.iter().zip(0..).for_each(|(&j, k)| number[j] = k);
        order.extend(own);
    }
    for &j in &order {
        let b = block_of(j);
        let block = &mut blocks[b];
        shapes[b].positions.push(at[j]);
        let first = block.edges.len() as u32;
        for (k, s) in streets[j].iter().enumerate() {
            let (tb, tn) = (block_of(s.to), number[s.to]);
            let (to, back) = if tb == b {
                (tn, slot_back(j, k) as u8)
            } else {
                block.border.push(Border { cell: key(tb), rank: rank(j, s.to), edge: first + k as u32 });
                (BORDER | (block.border.len() as u32 - 1), 0)
            };
            let many = streets[s.to].len();
            // now and then a turn that isn't allowed, or one after the next road
            let restrictions = if rng.below(8) == 0 { 1 << rng.below(many) } else { 0 };
            if rng.below(12) == 0 {
                let on = rng.below(many);
                let then = rng.below(streets[streets[s.to][on].to].len());
                let slots = vec![on as u8, then as u8];
                block.longer.push(Longer {
                    backwards: false,
                    edge: first + k as u32,
                    slots,
                    rule: k as u16 % 2,
                });
            }
            let edge = Edge {
                to,
                back,
                reversed: s.reversed,
                // those for residents lead nowhere too
                not_thru: s.way % 4 == 2,
                way: s.way,
                length: s.length,
                density: 3,
                grade: 4 + s.length as u8 % 5,
                restrictions,
                heading: s.heading,
                ..Edge::default()
            };
            // a few streets are too narrow for cars, and at some it depends on the hour
            if let Some(&(kind, value)) = [(2, 150), (6, 0), (2, 250)].get(s.length as usize % 40) {
                block.limits.push(Limit { edge: first + k as u32, kind: 1 << 6 | kind, value });
            }
            block.edges.push(edge);
        }
        let count = block.edges.len() as u32 - first;
        block.nodes.push(Node {
            first,
            count,
            access: 0xfff,
            density: 4,
            flags: 1 << 3,
            drivable: ((1u32 << (2 * count)) - 1) as u16,
            ..Node::default()
        });
    }
    // the shapes, once the blocks know their roads
    let mut done = vec![0; blocks.len()];
    for &j in &order {
        let b = block_of(j);
        for s in &streets[j] {
            let shape = &mut shapes[b];
            let start = shape.points.len() as u32;
            let mut line = (0, 0);
            if Shapes::keeps(&blocks[b], done[b]) {
                shape.points.extend(&s.points);
                line = (start, shape.points.len() as u32);
            }
            shape.lines.push(line);
            done[b] += 1;
        }
    }
    Town { d, blocks, shapes, at }
}

/// Goes along a route and looks for anything a driver may not do. Written without the engine's own rules.
fn check(roads: &Roads, d: &Dictionary, r: &Route) {
    let who = match roads.mode {
        Mode::Car => 1,
        Mode::Bike => 1 << 2,
        Mode::Foot => 1 << 1,
        Mode::Wheelchair => 1 << 8,
    };
    let way: Vec<u32> =
        r.roads.iter().map(|x| roads.edges[roads.find(x.0.0).unwrap() as usize] + x.0.1).collect();
    let limit = |road: u32, kind: u32| {
        let (b, k) = roads.place(road);
        let x = roads.blocks[b as usize].limits.iter().find(|x| x.edge == k && x.kind & 63 == kind);
        x.map(|x| x.value)
    };
    let hours = way.iter().any(|&r| limit(r, 6).is_some());
    assert_eq!(r.hours, who == 1 && hours, "whether it depends on the hour");
    let slot = |road: u32| road - roads.road(roads.start(road).0, roads.start(road).1);
    for (i, &road) in way.iter().enumerate() {
        let (_, e) = roads.edge(road);
        let w = d.ways[e.way as usize];
        assert_eq!(if e.reversed { w[4] } else { w[1] } & who, who, "against a one-way street");
        assert!(who != 1 || limit(road, 2) != Some(150), "a car in a street that is too narrow");
        let Some(&next) = way.get(i + 1) else { continue };
        let (at, came) = roads.end(road).unwrap();
        assert_eq!(at, roads.start(next), "a gap");
        let walks = matches!(roads.mode, Mode::Foot | Mode::Wheelchair);
        assert!(walks || e.restrictions >> slot(next) & 1 == 0, "a turn that isn't allowed");
        if slot(next) == came as u32 {
            assert!(!way[..i].contains(&next), "back and forth");
        }
        let (b, k) = roads.place(road);
        for x in roads.blocks[b as usize].longer.iter().filter(|x| x.edge == k) {
            if d.rules[x.rule as usize][2] >> 4 & who == 0 {
                continue;
            }
            let turns: Vec<u8> = way[i + 1..].iter().take(x.slots.len()).map(|&r| slot(r) as u8).collect();
            assert_ne!(turns, x.slots, "a restriction over several roads");
        }
    }
}

/// The stated length is that of the drawn line, and who drives a part of the last road waits before it all the same.
fn measure(roads: &Roads, vehicle: &Vehicle, r: &Route) {
    let drawn: f64 = r
        .line
        .windows(2)
        .map(|w| (f64::from(w[1].0 - w[0].0) * 0.65).hypot(f64::from(w[1].1 - w[0].1)))
        .sum();
    let off = drawn * 0.1113 - f64::from(r.length);
    assert!(off.abs() < 4.0 + 2.0 * r.roads.len() as f64 + drawn * 0.0012, "{off} m of {}", r.length);
    let way: Vec<u32> =
        r.roads.iter().map(|x| roads.edges[roads.find(x.0.0).unwrap() as usize] + x.0.1).collect();
    let (_, length, time) = r.roads[way.len() - 1];
    let (wait, _) = roads.time(vehicle, &|_| Live::Unknown, &way)[way.len() - 1];
    let last = way[way.len() - 1];
    let speed = vehicle.speed(&roads.lane(last), roads.edge(last).1);
    let metre = u64::from(vehicle.takes(1, 400, 1));
    let drive = (u64::from(time - wait) * u64::from(speed) / metre) as u32;
    assert!(way.len() == 1 || drive.abs_diff(length) < 2, "{length} m, {time} ms, {wait} of them before it");
}

/// The whole town at once, or in about seven parts.
const WHOLE: usize = usize::MAX;
const PARTS: usize = 150;

fn build(seed: u64, part: usize, vehicle: Vehicle) -> (Town, String) {
    let t = town(seed);
    let folder = format!("{}/town-{seed}-{part}", env!("CARGO_TARGET_TMPDIR"));
    std::fs::create_dir_all(&folder).unwrap();
    let source = graph::Source {
        d: &t.d,
        count: t.blocks.len(),
        block: &|b| t.blocks[b].clone(),
        shapes: &|b, _| t.shapes[b].clone(),
        guide: &|_, _| vec![0; 4],
    };
    graph::write(&source, &folder, "town", "\"box\":[6,49.5,6.05,49.55]");
    tree::write(&folder, &options(vehicle, part));
    (t, folder)
}

/// Small cells, so that a town this size has a hierarchy, and small search blocks, so that it is a high one.
fn options(vehicle: Vehicle, part: usize) -> tree::Options {
    tree::Options { vehicle, cell: 60, kb: 0.3, fast: 200, part }
}

const OTHERS: [(u64, usize, &str); 4] =
    [(21, WHOLE, "bike-city"), (22, PARTS, "bike-road"), (23, PARTS, "foot"), (24, WHOLE, "foot-wheelchair")];

#[test]
fn routes_are_the_best_and_break_no_rule() {
    let cars = [WHOLE, PARTS].into_iter().flat_map(|part| (1..=3).map(move |seed| (seed, part, "car")));
    // (seeds of their own: the files of a town are in one folder)
    for (seed, part, name) in cars.chain(OTHERS) {
        let vehicle = Vehicle::named(name).unwrap();
        let (t, folder) = build(seed, part, vehicle);
        let blocks = t.blocks.iter().map(|b| (b.key, Rc::new(b.clone()))).collect();
        let roads = Roads::new(vehicle.mode(), Rc::new(t.d.clone()), blocks);
        let mut files = Files::of(&folder, &vehicle);
        let mut rng = Rng(seed + 100);
        let (mut found, mut far, mut fast) = (0, 0, 0);
        for i in 0..300 {
            let beside = if seed == WIDE { 6000 } else { 600 };
            let mut near = |p: Point| {
                let mut by = |v: i32| v + rng.below(2 * beside) as i32 - beside as i32;
                (by(p.0), by(p.1))
            };
            let from = near(t.at[(i * 389 + 7) % t.at.len()]);
            // every other destination is close to the start: often on its road, and behind it
            let to = if i % 2 == 0 { near(t.at[(i * 601 + 90) % t.at.len()]) } else { near(from) };
            let ask = Request { from, to, vehicle };
            let got = files.ask(&mut RouteJob::new(files.data.clone(), ask.clone())).unwrap().0;
            let mut job = RouteJob::new(files.data.clone(), ask.clone());
            let truth = files.ask(&mut retry(|s| job.truth(s, &roads))).unwrap().0;
            let (Some(got), Some(truth)) = (&got, &truth) else {
                assert_eq!(got.is_some(), truth.is_some(), "{ask:?}");
                continue;
            };
            check(&roads, &t.d, got);
            measure(&roads, &vehicle, got);
            // the hierarchy counts tenths of seconds: among nearly equal ways it may take the other one
            let slack = 100 * got.roads.len() as u32;
            assert!(
                got.cost >= truth.cost && got.cost <= truth.cost + slack,
                "{ask:?}: {} {}",
                got.cost,
                truth.cost
            );
            if got.roads == truth.roads {
                assert_eq!(got.line, truth.line, "{ask:?}");
            }
            found += 1;
            far += usize::from(got.work.expected != u32::MAX);
            fast += usize::from(got.work.fast > 0);
        }
        assert!(found > 240, "only {found} routes");
        assert!(far > 100, "only {far} by the hierarchy");
        println!("town {seed} by {name}: {found} routes, {far} by the hierarchy, {fast} over fast roads");
        assert!(fast > 60, "only {fast} over fast roads");
    }
}

/// With closed roads and jams a route is as good as a search over the whole town finds it with them.
#[test]
fn closed_roads_and_jams_count() {
    let mut before = None;
    // (seeds of their own: the tests run at the same time)
    for (seed, jams, only_out) in [(31, false, false), (32, true, false), (33, false, true)] {
        let (vehicle, at) = (Vehicle::default(), 1_800_000_000_000);
        let (t, folder) = build(seed, WHOLE, vehicle);
        let mut rng = Rng(seed + 400);
        let blocks = t.blocks.iter().map(|b| (b.key, Rc::new(b.clone()))).collect();
        let roads = Roads::new(vehicle.mode(), Rc::new(t.d.clone()), blocks);
        let mut known = BTreeMap::new();
        for (b, block) in t.blocks.iter().enumerate() {
            let slow = (jams && rng.below(2) == 0).then(|| 5 + rng.below(20) as u32);
            for (e, i) in block.edges.iter().zip(0..) {
                let road = roads.edges[b] + i;
                // nobody gets out of one block (nor into it), and in there all is as usual
                let around = b == 9 && e.to & BORDER != 0;
                if around || b != 9 && rng.below(25) == 0 {
                    // every other road in both directions
                    let both = if around { !only_out } else { rng.below(2) == 0 };
                    for r in [road, roads.opposite(road)].into_iter().take(1 + usize::from(both)) {
                        let (b, k) = roads.place(r);
                        known.insert((t.blocks[b as usize].key, k), Live::Closed);
                    }
                } else if let Some(slow) = slow {
                    known.entry((block.key, i)).or_insert(Live::kmh(slow));
                }
            }
        }
        let known: Vec<_> = known.into_iter().map(|((b, r), l)| (b, r, l)).collect();
        let file = tree::live::live(&folder, &options(vehicle, WHOLE), &known, 0, at);
        let frame = Rc::new(Frame::new(&file).unwrap());
        assert!(frame.fresh(at + 60_000) && !frame.fresh(at + 3_600_000));
        let mut files = Files::open(&folder);
        let shut: Vec<usize> =
            (0..t.at.len()).filter(|&j| t.shapes[9].positions.contains(&t.at[j])).collect();
        let (mut found, mut other, mut worse, mut within, mut moved, mut among, mut apart) =
            (0, 0, 0, 0, 0, 0, 0);
        for i in 0..300 {
            // beside the roads: where that one is closed, the route begins or ends on another
            let mut near = |i: usize| {
                let p = t.at[i % t.at.len()];
                let mut by = |v: i32| v + rng.below(1200) as i32 - 600;
                (by(p.0), by(p.1))
            };
            // every tenth trip inside the block that is shut off
            let at = |k: usize| if i % 10 == 0 { shut[k % shut.len()] } else { k };
            let ask = Request { from: near(at(i * 389 + 7)), to: near(at(i * 601 + 90)), vehicle };
            let new = || RouteJob::new(files.data.clone(), ask.clone());
            let [mut job, mut whole, mut usual] =
                [new().now(Some(frame.clone())), new().now(Some(frame.clone())), new()];
            let got = files.ask(&mut job).unwrap().0;
            let truth = files.ask(&mut retry(|s| whole.truth(s, &roads))).unwrap().0;
            let usual = files.ask(&mut usual).unwrap().0;
            // where closed roads cut one end of a trip off with a few others, it is on the nearest road they don't
            assert_eq!(got.is_some(), truth.is_some(), "{ask:?}");
            let Some(usual) = usual else { continue };
            let inside = usual.roads.iter().all(|r| r.0.0 == t.blocks[9].key);
            let open = |r: &Route| r.roads.iter().all(|r| !known.contains(&(r.0.0, r.0.1, Live::Closed)));
            if !jams && inside && open(&usual) {
                assert_eq!(got.as_ref().map(|r| &r.roads), Some(&usual.roads), "{ask:?}");
                within += 1;
            }
            // no way into the block or out of it
            let (Some(got), Some(truth)) = (got, truth) else { continue };
            check(&roads, &t.d, &got);
            for end in job.places().map(Option::unwrap) {
                moved += usize::from(end.missed.is_some_and(|m| m.1 == Why::Closed && m.0 <= end.away));
            }
            assert!(open(&got), "{ask:?} over a closed road");
            let slack = 100 * got.roads.len() as u32;
            worse += usize::from(got.cost > truth.cost + slack);
            // Closed roads are closed whenever one gets there. The hierarchy doesn't know which jams are over by then,
            // and a search with costs that change on the way (this one, and Valhalla's) can miss the best by a little.
            let faded = if jams { truth.cost / 20 } else { 0 };
            let near = truth.cost - faded..=truth.cost + slack + faded;
            assert!(near.contains(&got.cost), "{ask:?}: {} {}", got.cost, truth.cost);
            found += 1;
            other += usize::from(usual.roads != got.roads);

            // The same trip among many. It never begins or ends on an island, as some of these routes do.
            if i % 10 == 0 || job.places().iter().flatten().any(|p| p.missed.is_some()) {
                continue;
            }
            let many = Many { from: ask.from, to: vec![ask.to], vehicle };
            let mut many = ManyJob::new(files.data.clone(), many).now(Some(frame.clone()));
            let trip = files.ask(&mut many).unwrap().0[0].unwrap();
            assert_eq!(many.live(), Some(frame.at));
            // how much of a jam is left when one gets there is a guess
            let guess = if jams { got.cost / 5 } else { 0 };
            let near = trip.cost.abs_diff(got.cost) <= slack + guess
                && (jams || trip.time.abs_diff(got.time) <= slack + got.time / 50);
            apart += usize::from(!near);
            among += 1;
        }
        // made for another hierarchy: it doesn't count
        if let Some(old) = before.replace(frame) {
            let ask = Request { from: t.at[7], to: t.at[90], vehicle };
            let mut job = RouteJob::new(files.data.clone(), ask.clone()).now(Some(old));
            let got = files.ask(&mut job).unwrap().0;
            assert_eq!(
                (got, job.live()),
                (files.ask(&mut RouteJob::new(files.data.clone(), ask)).unwrap().0, None)
            );
        }
        println!(
            "town {seed}: {found} routes, {other} not as usual, {worse} not the best, {moved} ends moved, {apart} of {among} times not the route's"
        );
        assert!(among > 120 && apart < 6, "{apart} of {among} times not the route's");
        assert!(
            found > 240 && other > 100 && (jams || within > 10),
            "{within} in the block that is shut off"
        );
        assert!(moved > 20, "{moved} ends moved");
        assert!(worse < 10, "{worse} not the best");
    }
}

/// The times to many places at once are those of the single routes.
#[test]
fn times_to_many_places_are_those_of_the_routes() {
    // seeds of their own: the tests run at the same time
    for seed in 11..=13 {
        let (t, folder) = build(seed, if seed == 12 { PARTS } else { WHOLE }, Vehicle::default());
        let mut files = Files::open(&folder);
        let mut rng = Rng(seed + 300);
        let (mut some, mut close, mut waited) = (0, 0, 0);
        for i in 0..12 {
            let mut near = |p: Point, far: usize| {
                let mut by = |v: i32| v + rng.below(2 * far) as i32 - far as i32;
                (by(p.0), by(p.1))
            };
            let from = near(t.at[(i * 389 + 7) % t.at.len()], 600);
            // every other destination is close to the start: often on its road, and behind it
            let to: Vec<Point> = (0..20)
                .map(|k| {
                    if k % 2 == 0 {
                        near(t.at[(i * 20 + k) * 601 % t.at.len()], 600)
                    } else {
                        near(from, 600)
                    }
                })
                .collect();
            let vehicle = Vehicle::default();
            let ask = Many { from, to: to.clone(), vehicle };
            let all = files.ask(&mut ManyJob::new(files.data.clone(), ask.clone())).unwrap().0;
            assert_eq!(all.len(), to.len());

            // and the same if another question finds the places while this one waits for them
            let mut both = Files::open(&folder);
            let data = both.data.clone();
            let _ =
                both.ask(&mut RouteJob::new(data.clone(), Request { from, to: from, vehicle })).unwrap().0;
            let mut first = ManyJob::new(data.clone(), ask.clone());
            waited += usize::from(matches!(first.step(&both.store), Step::Load));
            both.ask(&mut ManyJob::new(data, Many { from: t.at[0], ..ask })).unwrap();
            assert_eq!(both.ask(&mut first).unwrap().0, all);
            for (k, (trip, to)) in all.into_iter().zip(to).enumerate() {
                let ask = Request { from, to, vehicle };
                let one = files.ask(&mut RouteJob::new(files.data.clone(), ask.clone())).unwrap().0;
                let (Some(trip), Some(one)) = (trip, &one) else {
                    assert_eq!(trip.is_some(), one.is_some(), "{ask:?}");
                    continue;
                };
                // tenths of a second in every part of the way
                let slack = 100 * one.roads.len() as u32;
                assert!(
                    trip.cost.abs_diff(one.cost) <= slack,
                    "{ask:?}: {trip:?} {} {:?}",
                    one.cost,
                    one.work
                );
                assert!(
                    trip.time.abs_diff(one.time) <= slack + one.time / 50,
                    "{ask:?}: {trip:?} {}",
                    one.time
                );
                some += 1;
                close += k % 2;
            }
        }
        println!("town {seed}: {some} times, {close} of them close");
        assert!(some > 100 && close > 40 && waited > 6);
    }
}

/// At a junction every road is there to begin or end on: that is never worse than a place a few metres along one of
/// them, however good that road is.
#[test]
fn at_a_junction_all_its_roads_count() {
    let route = |files: &mut Files, from: Point, to: Point| {
        let ask = Request { from, to, vehicle: Vehicle::default() };
        let r = files.ask(&mut RouteJob::new(files.data.clone(), ask)).unwrap().0?;
        Some((r.cost, [r.line[0], r.line[r.line.len() - 1]]))
    };
    let inside = |k: usize| (k % (TOWN - 2) + 1) + (k / 7 % (TOWN - 2) + 1) * TOWN;
    for seed in [5, CLOSE] {
        let (t, folder) = build(seed, WHOLE, Vehicle::default());
        let mut files = Files::open(&folder);
        let (mut compared, mut other_one) = (0, 0);
        for i in 0..60 {
            let asked = [inside(i * 389 + 7), inside(i * 601 + 90)];
            let Some((whole, ends)) = route(&mut files, t.at[asked[0]], t.at[asked[1]]) else { continue };
            for (k, at) in asked.into_iter().enumerate() {
                if seed == CLOSE {
                    other_one += usize::from(ends[k] == t.at[at ^ 1]);
                    compared += 1;
                    continue;
                }
                // no car may use any road there
                if ends[k] != t.at[at] {
                    continue;
                }
                for next in [at - 1, at + 1, at - TOWN, at + TOWN] {
                    let part = |a: i32, b: i32| a + (b - a) / 10;
                    let mut p = asked.map(|j| t.at[j]);
                    p[k] = (part(p[k].0, t.at[next].0), part(p[k].1, t.at[next].1));
                    // the few metres themselves
                    let Some(other) = route(&mut files, p[0], p[1]).map(|r| r.0 + 4000) else { continue };
                    assert!(whole <= other, "{asked:?}: {whole}, by a road of {at} {other}");
                    compared += 1;
                }
            }
        }
        println!("town {seed}: {compared} compared, {other_one} at the junction beside the one asked for");
        assert!(compared > 100 && other_one * 20 < compared);
    }
}

#[test]
fn the_same_data_gives_the_same_files() {
    let (_, a) = build(9, PARTS, Vehicle::default());
    let read = |name: &str| std::fs::read(format!("{a}/{name}")).unwrap();
    let before = ["graph.pack", "hierarchy.car.pack", "manifest.json"].map(read);
    build(9, PARTS, Vehicle::default());
    assert!(before == ["graph.pack", "hierarchy.car.pack", "manifest.json"].map(read));
    // and from the finished graph
    let copy = format!("{a}-copy");
    std::fs::create_dir_all(&copy).unwrap();
    graph::copy(&format!("{a}/graph.pack"), &copy, "6,49.5,6.05,49.55");
    assert!(std::fs::read(format!("{copy}/graph.pack")).unwrap() == before[0]);
}

/// Writes a pack again with some bytes of one block changed. The checksums are right: this is what a faulty
/// builder or somebody with bad intentions could publish.
fn spoil(files: &mut Files, pack: usize, rng: &mut Rng) -> (Vec<u8>, String) {
    let data = files.data.clone();
    let set = [&data.graph, &data.tree][pack].clone();
    let root = files.ask(&mut retry(|s| s.root(set.0[0]))).unwrap().0;
    let x = &root.sections[rng.below(root.sections.len())].name;
    let keys = files.ask(&mut retry(|s| s.keys(&set, x))).unwrap().0;
    let bad = keys[rng.below(keys.len())];
    let change = |b: &mut Vec<u8>| match rng.below(4) {
        _ if b.is_empty() => {}
        0 => b.truncate(rng.below(b.len())),
        1 => b.extend([rng.below(256) as u8; 3]),
        _ => {
            for _ in 0..=rng.below(3) {
                let at = rng.below(b.len());
                b[at] = rng.below(256) as u8;
            }
        }
    };
    (with_block(files, pack, (x, bad), change), format!("{x} {bad}"))
}

/// A pack with one block changed.
fn with_block(
    files: &mut Files,
    pack: usize,
    bad: (&str, u64),
    change: impl FnOnce(&mut Vec<u8>),
) -> Vec<u8> {
    let data = files.data.clone();
    let set = [&data.graph, &data.tree][pack].clone();
    let root = files.ask(&mut retry(|s| s.root(set.0[0]))).unwrap().0;
    let mut change = Some(change);
    let mut out = Vec::new();
    let mut w = PackWriter::new(&mut out);
    for x in &root.sections {
        w.section(&x.name, x.version, x.kind, x.codec);
        w.meta(x.meta.clone());
        let keys = files.ask(&mut retry(|s| s.keys(&set, &x.name))).unwrap().0;
        for key in keys {
            let mut b = files.ask(&mut retry(|s| s.block(&set, &x.name, key))).unwrap().0.unwrap().to_vec();
            if (&x.name[..], key) == bad {
                change.take().unwrap()(&mut b);
            }
            w.block(key, &b).unwrap();
        }
    }
    w.finish().unwrap();
    out
}

/// Damage may cost the answer or make it a bad one. It may not stop the program.
/// `ROUNDS=<n> SEED=<n>`: more than usual.
#[test]
fn damaged_files_never_panic() {
    let (t, folder) = build(4, WHOLE, Vehicle::default());
    let mut whole = Files::open(&folder);
    let number = |name: &str, usual| std::env::var(name).map_or(usual, |v| v.parse().unwrap());
    let mut rng = Rng(number("SEED", 5));
    let rounds = number("ROUNDS", 60);
    let (mut refused, mut changed) = (0, 0);
    let broken = format!("{folder}-broken-{}", rng.0);
    std::fs::create_dir_all(&broken).unwrap();
    let names = ["graph", "hierarchy.car"];
    let open = |pack: usize, bytes: &[u8]| {
        let trailer = Trailer::parse(bytes).unwrap();
        let other = names[1 - pack];
        std::fs::copy(format!("{folder}/{other}.pack"), format!("{broken}/{other}.pack")).unwrap();
        std::fs::write(format!("{broken}/{}.pack", names[pack]), bytes).unwrap();
        let manifest = std::fs::read_to_string(format!("{folder}/manifest.json")).unwrap();
        let start = manifest.find(&format!("\"{}\":", names[pack])).unwrap();
        let end = start + manifest[start..].find('}').unwrap();
        let now = format!("\"{}\":{{\"len\":{},\"root\":{}", names[pack], bytes.len(), trailer.root);
        std::fs::write(
            format!("{broken}/manifest.json"),
            [&manifest[..start], &now, &manifest[end..]].concat(),
        )
        .unwrap();
        Files::open(&broken)
    };
    // a search block that says it is below one that is below it
    let round = with_block(&mut whole, 1, ("up", 0), |b| b[0] = 2);
    for (files, right) in [(&mut whole, true), (&mut open(1, &round), false)] {
        let data = files.data.clone();
        assert_eq!(files.ask(&mut retry(|s| data.part(s, true, 0))).is_some(), right);
    }
    for _ in 0..rounds {
        let pack = rng.below(2);
        let (bytes, what) = spoil(&mut whole, pack, &mut rng);
        let mut files = open(pack, &bytes);
        let to = (0..8).map(|_| t.at[rng.below(t.at.len())]).collect();
        let ask = Many { from: t.at[rng.below(t.at.len())], to, vehicle: Vehicle::default() };
        let mut job = ManyJob::new(files.data.clone(), ask);
        let got = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| files.ask(&mut job)));
        assert!(got.is_ok(), "{what}, times");
        for _ in 0..12 {
            let ask = Request {
                from: t.at[rng.below(t.at.len())],
                to: t.at[rng.below(t.at.len())],
                vehicle: Vehicle::default(),
            };
            let mut job = RouteJob::new(files.data.clone(), ask.clone());
            let got = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| files.ask(&mut job)));
            let Ok(got) = got else { panic!("{what}, {ask:?}") };
            let right = whole.ask(&mut RouteJob::new(whole.data.clone(), ask)).unwrap().0;
            match got {
                None => refused += 1,
                Some((r, _)) => changed += u64::from(r.map(|r| r.line) != right.map(|r| r.line)),
            }
        }
    }
    println!("{rounds} damaged blocks: {refused} questions refused, {changed} other answers");
    assert!(refused > rounds / 2, "the damage doesn't get as far as the search");
}
