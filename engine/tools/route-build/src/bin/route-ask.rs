//! Asks for routes from files as an app does, and counts what that loads.
//!   route-ask <folder> <lon,lat> <lon,lat>                       one route
//!   route-ask <folder> --stdin                                   questions and answers as the apps get them, one a line
//!   route-ask <folder> --routes <n> [--near metres] [--truth] [--valhalla host:port] [--warm]
//!   route-ask <folder> --many <n> [--routes <n>] [--around metres [--here]]   times to n places at once, next to single routes
//! `--near`: the destination is at most so far from the start, so often on the same road.
//! `--truth`: also searches the whole graph. `--valhalla`: also asks a server for the same routes.
//! `--live <file>`: with closed roads and measured speeds as `route-live` wrote them, however old. The server then takes
//! into account those it has.
//! `--warm`: what one route has loaded is there for the next.

use owm_graph::shapes::Point;
use owm_route::live::Frame;
use owm_route::route::many::{Many, ManyJob};
use owm_route::route::{Nothing, Request, RouteJob};
use owm_route::states::BlockKey;
use owm_route::vehicle::Vehicle;
use owm_store::retry;
use route_build::packs::Files;
use route_build::util::{Rng, pct};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Write};
use std::rc::Rc;

/// CPU time of this thread in milliseconds.
fn cpu() -> f64 {
    graph_pack::cpu().as_secs_f64() * 1000.0
}

/// Seconds and metres of a server's route. `None` if it leaves the box: its graph is larger than ours.
fn valhalla(
    host: &str,
    vehicle: &Vehicle,
    live: bool,
    a: Point,
    b: Point,
    bbox: &[f64],
) -> Option<(f64, f64, f64)> {
    let place =
        |p: Point| format!("{{\"lon\":{:.6},\"lat\":{:.6}}}", f64::from(p.0) * 1e-6, f64::from(p.1) * 1e-6);
    // as the web app asks (apps/web/src/directions/valhalla.ts)
    let bike = |x: &str| {
        format!(
            "\"costing\":\"bicycle\",\"costing_options\":{{\"bicycle\":{{\"use_ferry\":0.5,\"bicycle_type\":{x}}}}}"
        )
    };
    let options = match vehicle.name() {
        "bike-city" => bike("\"Hybrid\""),
        "bike-road" => bike("\"Road\",\"use_roads\":0.6"),
        "bike-mountain" => bike("\"Mountain\",\"avoid_bad_surfaces\":0"),
        "bike-electric" => bike("\"Hybrid\",\"cycling_speed\":22,\"use_hills\":0.8"),
        "foot" => "\"costing\":\"pedestrian\",\"costing_options\":{\"pedestrian\":{\"use_ferry\":0.5,\"walkway_factor\":0.75,\"sidewalk_factor\":0.85,\"use_tracks\":0.8}}".into(),
        "foot-wheelchair" => "\"costing\":\"pedestrian\",\"costing_options\":{\"pedestrian\":{\"use_ferry\":0.5,\"type\":\"wheelchair\"}}".into(),
        _ if live => "\"date_time\":{\"type\":0},\"costing\":\"auto\",\"costing_options\":{\"auto\":{\"speed_types\":[\"freeflow\",\"constrained\",\"predicted\",\"current\"]}}".into(),
        // (with a time it searches by other rules: `Mode::keeps_out`)
        _ => "\"date_time\":{\"type\":0},\"costing\":\"auto\",\"costing_options\":{\"auto\":{\"speed_types\":[\"freeflow\",\"constrained\"]}}"
            .into(),
    };
    let body =
        format!("{{\"locations\":[{},{}],{options},\"directions_type\":\"none\"}}", place(a), place(b));
    let mut s = std::net::TcpStream::connect(host).ok()?;
    write!(s, "POST /route HTTP/1.0\r\nHost: x\r\nContent-Length: {}\r\n\r\n{body}", body.len()).ok()?;
    let mut answer = String::new();
    s.read_to_string(&mut answer).ok()?;
    let sum = answer.rsplit_once("\"summary\":")?.1;
    let get = |name: &str| -> Option<f64> {
        let v = sum.split_once(&format!("\"{name}\":"))?.1;
        v.split([',', '}']).next()?.parse().ok()
    };
    let inside = get("min_lon")? > bbox[0]
        && get("min_lat")? > bbox[1]
        && get("max_lon")? < bbox[2]
        && get("max_lat")? < bbox[3];
    inside.then_some(())?;
    Some((get("time")?, get("length")? * 1000.0, get("cost")?))
}

fn show(name: &str, v: &[f64]) {
    let p = pct(v);
    println!("  {name}: {:.1} / {:.1} / {:.1} (middle / 95 % / most)", p.0, p.1, p.2);
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let option = |name: &str| args.iter().position(|a| a == name).map(|i| args[i + 1].clone());
    let has = |name: &str| args.iter().any(|a| a == name);
    let vehicle = option("--vehicle").map_or(Vehicle::default(), |v| Vehicle::named(&v).expect("a vehicle"));
    let mut files = Files::of(&args[1], &vehicle);
    let live =
        option("--live").map(|p| Rc::new(Frame::new(&std::fs::read(p).unwrap()).expect("a live file")));
    let point = |s: &str| -> Point {
        let (a, b) = s.split_once(',').unwrap();
        let f = |v: &str| (v.trim().parse::<f64>().unwrap() * 1e6).round() as i32;
        (f(a), f(b))
    };
    if has("--stdin") {
        for line in std::io::stdin().lines() {
            let mut job = owm_route::ask::Asked::new(
                |name| (name == vehicle.name()).then(|| files.data.clone()),
                live.clone(),
                line.unwrap().as_bytes(),
            );
            let answer = files.ask(&mut job).map_or("{\"error\":\"damaged\"}".into(), |a| a.0);
            println!("{}", String::from_utf8(answer).unwrap());
        }
        return;
    }
    if !args[2].starts_with("--") {
        let ask = Request { from: point(&args[2]), to: point(&args[3]), vehicle };
        let from = cpu();
        let got = files.ask(&mut RouteJob::new(files.data.clone(), ask).now(live));
        let Some((Ok(r), t)) = got else { return println!("{:?}", got.map(|x| (x.0.err(), x.1))) };
        println!(
            "{} s, {} m, cost {}, {} roads, {} points; {t:?}, {:.1} ms of CPU, {:?}",
            r.time / 1000,
            r.length,
            r.cost,
            r.roads.len(),
            r.line.len(),
            cpu() - from,
            r.work
        );
        println!("from {:?} to {:?}", r.line[0], r.line[r.line.len() - 1]);
        if has("--roads") {
            let data = files.data.clone();
            for (road, length, time) in &r.roads {
                let data = data.clone();
                let ((b, e), key) = (*road, road.0);
                let (block, d) =
                    files.ask(&mut retry(move |s| Ok((data.block(s, key)?, data.shared(s)?.0)))).unwrap().0;
                let edge = &block.edges[e as usize];
                let node = block.nodes[block.nodes.partition_point(|n| n.first <= e) - 1];
                let lane = vehicle.mode().lane(d.way(&block, edge.way), edge.reversed);
                println!(
                    "  {b:x}/{e}: {length} m, {:.1} s, {:.1} km/h, class {}, kind {}, junction kind {} flags {:b}, residents {}, nowhere {}",
                    f64::from(*time) / 1000.0,
                    // (a walker's is in thousandths)
                    f64::from(vehicle.speed(&lane, edge)) * 3600.0 / f64::from(vehicle.takes(1, 400, 1)),
                    lane.class,
                    lane.kind,
                    node.kind,
                    node.flags,
                    lane.destination_only,
                    edge.not_thru
                );
            }
        }
        return;
    }
    let manifest = std::fs::read_to_string(format!("{}/manifest.json", args[1])).unwrap();
    let bbox = manifest.split_once("\"box\":[").unwrap().1.split_once(']').unwrap().0;
    let bbox: Vec<f64> = bbox.split(',').map(|v| v.parse().unwrap()).collect();
    // places next to junctions anywhere in the graph
    let n: usize = option("--routes").map_or(100, |v| v.parse().unwrap());
    let tree = files.data.clone();
    let keys = files.keys();
    let all: BTreeSet<BlockKey> = keys.iter().copied().collect();
    let mut rng = Rng(11);
    let mut places: BTreeMap<BlockKey, Vec<Point>> = BTreeMap::new();
    let mut pick = |files: &mut Files| {
        let b = keys[rng.below(keys.len())];
        let list = places.entry(b).or_insert_with(|| {
            let data = files.data.clone();
            files.ask(&mut retry(move |s| data.shapes(s, b))).unwrap().0.positions
        });
        let p = list[rng.below(list.len())];
        // a few metres beside the road
        (p.0 + rng.below(400) as i32 - 200, p.1 + rng.below(400) as i32 - 200)
    };
    let mut asked: Vec<(Point, Point)> = Vec::new();
    // `--km 500`: places about so far apart in a straight line
    let km = option("--km").map(|v| v.parse::<u64>().unwrap() * 1000);
    let mut tries = 0;
    while asked.len() < n {
        let (a, b) = (pick(&mut files), pick(&mut files));
        tries += 1;
        assert!(tries < 2_000_000, "no places so far apart");
        if km.is_none_or(|k| (k * 9 / 10..k * 11 / 10).contains(&owm_route::snap::metres(a, b))) {
            asked.push((a, b));
        }
    }
    if let Some(many) = option("--many") {
        // a start, and destinations around another place (all over the graph without --around)
        let many: usize = many.parse().unwrap();
        let around = option("--around").map(|v| v.parse::<usize>().unwrap() * 9);
        let (mut trips, mut kb, mut ms, mut off) = (vec![], vec![], vec![], vec![]);
        let (mut none, mut different) = (0, 0);
        let mut single = Files::of(&args[1], &vehicle);
        let mut beside = Rng(12);
        for (from, mut middle) in asked {
            // `--here`: around the start
            if has("--here") {
                middle = from;
            }
            let to: Vec<Point> = (0..many)
                .map(|_| match around {
                    None => pick(&mut files),
                    Some(m) => {
                        let mut by = |v: i32| v + beside.below(2 * m) as i32 - m as i32;
                        (by(middle.0), by(middle.1))
                    }
                })
                .collect();
            let mut cold = Files::of(&args[1], &vehicle);
            let start = cpu();
            let ask = Many { from, to: to.clone(), vehicle };
            let (all, t) = cold.ask(&mut ManyJob::new(cold.data.clone(), ask)).expect("damaged files");
            ms.push(cpu() - start);
            trips.push(t.round_trips as f64);
            kb.push(t.bytes as f64 / 1024.0);
            for (trip, to) in all.iter().zip(to) {
                let ask = Request { from, to, vehicle };
                let one = single.ask(&mut RouteJob::new(single.data.clone(), ask)).unwrap().0.ok();
                let (Some(trip), Some(one)) = (trip, &one) else {
                    none += 1;
                    different += usize::from(trip.is_some() != one.is_some());
                    continue;
                };
                let far = f64::from(trip.time) / f64::from(one.time.max(1)) - 1.0;
                off.push(far.abs() * 100.0);
                if trip.cost.abs_diff(one.cost) > 1000 || trip.time.abs_diff(one.time) > 2000 + one.time / 100
                {
                    different += 1;
                    println!("  {from:?} → {to:?}: {trip:?}, as a route {} {}", one.cost, one.time);
                }
            }
        }
        println!("{} times, {none} without a way, {different} different from the route's", off.len());
        show("round trips", &trips);
        show("KB", &kb);
        show("ms of CPU", &ms);
        show("% off", &off);
        return;
    }
    if let Some(metres) = option("--near") {
        let far = metres.parse::<usize>().unwrap() * 9;
        let mut by = |v: i32| v + rng.below(2 * far) as i32 - far as i32;
        asked.iter_mut().for_each(|(a, b)| *b = (by(a.0), by(a.1)));
    }
    let mut truth = Files::of(&args[1], &vehicle);
    let whole = has("--truth").then(|| {
        let all = all.clone();
        let mut job = retry(move |s| {
            tree.prefetch(s);
            tree.roads(s, &all)
        });
        truth.ask(&mut job).unwrap().0
    });
    files = Files::of(&args[1], &vehicle);
    let (mut trips, mut requests, mut kb, mut ms, mut inside, mut settled) =
        (vec![], vec![], vec![], vec![], vec![], vec![]);
    let mut again = 0;
    let (mut closed, mut none, mut wrong, mut lines, mut off) = (0, 0, 0, 0, Vec::new());
    let mut sections: BTreeMap<String, [usize; 12]> = BTreeMap::new();
    let (mut slower, mut longer, mut theirs) = (Vec::new(), Vec::new(), 0);
    for &(a, b) in &asked {
        if !has("--warm") {
            files = Files::of(&args[1], &vehicle);
        }
        let ask = Request { from: a, to: b, vehicle };
        let from = cpu();
        let mut job = RouteJob::new(files.data.clone(), ask.clone()).now(live.clone());
        let Some((route, t)) = files.ask(&mut job) else {
            println!("  {a:?} → {b:?}: the files are damaged");
            continue;
        };
        ms.push(cpu() - from);
        let log = owm_store::store::LOG.with(|l| l.take());
        owm_store::store::ROUND.with(|r| r.set(0));
        let mut sum = 0;
        // noted in the last step = never loaded
        for (name, len, round) in log.values().filter(|x| x.2 < t.round_trips) {
            let e = sections.entry(name.clone()).or_insert([0usize; 12]);
            e[0] += 1;
            e[1] += len;
            e[2 + (*round).min(8)] += len;
            sum += len;
        }
        sections.entry("between (joined requests)".into()).or_insert([0; 12])[1] +=
            t.bytes.saturating_sub(sum);
        closed += usize::from(matches!(route, Err(Nothing::Closed)));
        let route = route.ok();
        trips.push(t.round_trips as f64);
        requests.push(t.requests as f64);
        kb.push(t.bytes as f64 / 1024.0);
        none += usize::from(route.is_none());
        if let Some(r) = &route {
            inside.push(r.work.blocks as f64);
            settled.push(r.work.states as f64);
            again += r.work.again.min(1);
            if has("--each") {
                println!(
                    "  {a:?} → {b:?}: {} s, {} m, cost {}, {:?}, {t:?}",
                    r.time / 1000,
                    r.length,
                    r.cost,
                    r.work
                );
            }
        }
        if let Some(roads) = &whole {
            let mut job = RouteJob::new(truth.data.clone(), ask).now(live.clone());
            let best = truth.ask(&mut retry(move |s| job.truth(s, roads))).unwrap().0.ok();
            let costs = [&route, &best].map(|r| r.as_ref().map(|r| r.cost));
            if costs[0] != costs[1] {
                wrong += 1;
                println!("  {a:?} → {b:?}: {costs:?}");
            }
            if let [Some(x), Some(y)] = [&route, &best]
                && x.roads == y.roads
                && x.line != y.line
            {
                lines += 1;
                println!("  {a:?} → {b:?}: another line");
            }
            if let [Some(x), Some(y)] = costs {
                off.push((f64::from(x) / f64::from(y.max(1)) - 1.0) * 100.0);
            }
        }
        if let (Some(host), Some(r)) = (option("--valhalla"), &route)
            && let Some((time, length, cost)) = valhalla(&host, &vehicle, live.is_some(), a, b, &bbox)
        {
            theirs += 1;
            let ratio = f64::from(r.time) / 1000.0 / time.max(1.0);
            slower.push((ratio - 1.0) * 100.0);
            longer.push((f64::from(r.length) / length.max(1.0) - 1.0) * 100.0);
            if !(0.95..1.05).contains(&ratio) {
                println!(
                    "  {a:?} → {b:?}: {} s, {} m; the server {time} s, {length:.0} m; cost {} and {cost:.0}",
                    r.time / 1000,
                    r.length,
                    r.cost / 1000
                );
            }
        }
    }
    println!("{n} routes, {none} without a way ({closed} because of closed roads), {again} again");
    println!("{:28} {:>7} {:>8}   KB by round trip", "section", "blocks", "KB");
    for (k, v) in &sections {
        let kb = |x: usize| x as f64 / 1024.0 / n as f64;
        println!(
            "{k:28} {:7.1} {:8.1}   {}",
            v[0] as f64 / n as f64,
            kb(v[1]),
            v[2..9].iter().map(|&x| format!("{:7.1}", kb(x))).collect::<String>()
        );
    }
    show("round trips", &trips);
    show("requests", &requests);
    show("KB", &kb);
    show("ms of CPU", &ms);
    show("blocks in the last search", &inside);
    show("states it came to", &settled);
    println!(
        "  KB of the graph and the hierarchy, last route: {:?}",
        files.loaded.iter().map(|b| b / 1024).collect::<Vec<_>>()
    );
    if has("--truth") {
        println!("{wrong} not the best, {lines} the same roads with another line");
        show("% dearer", &off);
    }
    if theirs > 0 {
        println!("against the server, {theirs} routes:");
        let near = |v: &[f64], x: f64| v.iter().filter(|d| d.abs() <= x).count();
        println!(
            "  time within 1 %: {}, within 5 %: {}; length within 1 %: {}",
            near(&slower, 1.0),
            near(&slower, 5.0),
            near(&longer, 1.0)
        );
        show("% longer time", &slower);
        show("% more metres", &longer);
    }
}
