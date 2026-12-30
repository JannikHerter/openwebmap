//! Asks for routes from files as an app does, and counts what that loads.
//!   route-ask <folder> <lon,lat> <lon,lat>                       one route
//!   route-ask <folder> --stdin                                   questions and answers as the apps get them, one a line
//!   route-ask <folder> --routes <n> [--near metres | --km n] [--truth] [--valhalla host:port] [--warm]
//!   route-ask <folder> --many <n> [--routes <n>] [--around metres [--here]]   times to n places at once, next to single routes
//! `--near`: the destination is at most so far from the start, so often on the same road.
//! `--km`: the places are about so far apart. `--truth`: also searches the whole graph, by the same rules: it doesn't notice a wrong one. `--valhalla`: also asks a
//! server for the same routes, whether or not there is one here.
//! `--live <file>`: with closed roads and measured speeds as `route-live` wrote them, however old. The server then takes
//! into account those it has.
//! `--warm`: what one route has loaded is there for the next.

use owm_graph::shapes::Point;
use owm_route::live::Frame;
use owm_route::route::many::{Many, ManyJob};
use owm_route::route::{Request, RouteJob};
use owm_route::snap::metres;
use owm_route::states::BlockKey;
use owm_route::vehicle::Vehicle;
use owm_store::{cell, retry};
use route_build::packs::{Files, number};
use route_build::util::{Rng, pct};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{Read, Write};
use std::rc::Rc;

/// CPU time of this thread in milliseconds.
fn cpu() -> f64 {
    graph_pack::cpu().as_secs_f64() * 1000.0
}

/// What a server says to a question.
enum Theirs {
    Route {
        seconds: f64,
        metres: f64,
        cost: f64,
        line: Vec<Point>,
    },
    /// It leaves the box: the server's graph is larger than ours.
    Outside,
    /// Its error.
    None(String),
}

/// Points of a line in Valhalla's writing, six digits after the point.
fn points(text: &str) -> Vec<Point> {
    let (mut out, mut bytes, mut at) = (Vec::new(), text.bytes(), [0i32; 2]);
    loop {
        for x in &mut at {
            let (mut v, mut shift) = (0u32, 0);
            loop {
                let Some(b) = bytes.next() else { return out };
                v |= u32::from((b - 63) & 31) << shift;
                shift += 5;
                if b - 63 < 32 {
                    break;
                }
            }
            *x += (v >> 1) as i32 ^ -((v & 1) as i32);
        }
        out.push((at[1], at[0]));
    }
}

/// Points every few metres along a line.
fn steps(line: &[Point]) -> Vec<Point> {
    let mut out = line[..1].to_vec();
    for w in line.windows(2) {
        let n = (metres(w[0], w[1]) / 10 + 1) as i64;
        let part = |a: i32, b: i32, i: i64| (i64::from(a) + (i64::from(b) - i64::from(a)) * i / n) as i32;
        out.extend((1..=n).map(|i| (part(w[0].0, w[1].0, i), part(w[0].1, w[1].1, i))));
    }
    out
}

/// How much of a line lies within 30 m of another one, in percent.
fn shared(line: &[Point], other: &[Point]) -> f64 {
    // squares that are at least 30 m wide up to 65° north
    let square = |p: Point| (p.0.div_euclid(700), p.1.div_euclid(300));
    let mut near: HashMap<(i32, i32), Vec<Point>> = HashMap::new();
    steps(other).into_iter().for_each(|p| near.entry(square(p)).or_default().push(p));
    let all = steps(line);
    let close = |p: &&Point| {
        let (x, y) = square(**p);
        let around = (x - 1..=x + 1).flat_map(|x| (y - 1..=y + 1).map(move |y| (x, y)));
        around.filter_map(|k| near.get(&k)).flatten().any(|&q| metres(**p, q) <= 30)
    };
    all.iter().filter(close).count() as f64 * 100.0 / all.len() as f64
}

/// Who travels, as the web app says it.
fn options(vehicle: &Vehicle, live: bool) -> String {
    // as the web app asks (apps/web/src/directions/valhalla.ts)
    let bike = |x: &str| {
        format!(
            "\"costing\":\"bicycle\",\"costing_options\":{{\"bicycle\":{{\"use_ferry\":0.5,\"bicycle_type\":{x}}}}}"
        )
    };
    let car = |x: &str| {
        // with a time it searches by other rules: `Mode::keeps_out`
        let now = if live { ",\"predicted\",\"current\"" } else { "" };
        format!(
            "\"date_time\":{{\"type\":0}},\"costing\":\"auto\",\"costing_options\":{{\"auto\":{{\"speed_types\":[\"freeflow\",\"constrained\"{now}]{x}}}}}"
        )
    };
    match vehicle.name() {
        "bike-city" => bike("\"Hybrid\""),
        "bike-road" => bike("\"Road\",\"use_roads\":0.6"),
        "bike-mountain" => bike("\"Mountain\",\"avoid_bad_surfaces\":0"),
        "bike-electric" => bike("\"Hybrid\",\"cycling_speed\":22,\"use_hills\":0.8"),
        "foot" => "\"costing\":\"pedestrian\",\"costing_options\":{\"pedestrian\":{\"use_ferry\":0.5,\"walkway_factor\":0.75,\"sidewalk_factor\":0.85,\"use_tracks\":0.8}}".into(),
        "foot-wheelchair" => "\"costing\":\"pedestrian\",\"costing_options\":{\"pedestrian\":{\"use_ferry\":0.5,\"type\":\"wheelchair\"}}".into(),
        "car-eco" => car(",\"top_speed\":100"),
        _ => car(""),
    }
}

fn post(host: &str, action: &str, body: &str) -> String {
    let mut answer = String::new();
    std::net::TcpStream::connect(host)
        .and_then(|mut s| {
            let n = body.len();
            write!(s, "POST /{action} HTTP/1.0\r\nHost: x\r\nContent-Length: {n}\r\n\r\n{body}")?;
            s.read_to_string(&mut answer)
        })
        .expect("the server doesn't answer");
    answer
}

/// The field of a route's summary; the last one is that of the whole trip.
fn summed(answer: &str, name: &str) -> Option<f64> {
    let v = answer.rsplit_once("\"summary\":")?.1.split_once(&format!("\"{name}\":"))?.1;
    v.split([',', '}']).next()?.parse().ok()
}

/// What a server's own rules make of our way.
fn priced(host: &str, vehicle: &Vehicle, line: &[Point]) -> Option<f64> {
    let mut text = String::new();
    owm_route::ask::polyline(line, &mut text);
    let body = format!(
        "{{\"encoded_polyline\":\"{}\",\"shape_match\":\"map_snap\",{},\"directions_type\":\"none\"}}",
        text.replace('\\', "\\\\"),
        options(vehicle, false)
    );
    summed(&post(host, "trace_route", &body), "cost")
}

/// Asks a server for a route.
fn valhalla(host: &str, vehicle: &Vehicle, live: bool, a: Point, b: Point, bbox: &[f64]) -> Theirs {
    let place =
        |p: Point| format!("{{\"lon\":{:.6},\"lat\":{:.6}}}", f64::from(p.0) * 1e-6, f64::from(p.1) * 1e-6);
    let body = format!(
        "{{\"locations\":[{},{}],{},\"directions_type\":\"none\"}}",
        place(a),
        place(b),
        options(vehicle, live)
    );
    let answer = post(host, "route", &body);
    if !answer.contains("\"summary\":") {
        let error = answer.split_once("\"error\":\"").and_then(|x| x.1.split_once('"'));
        return Theirs::None(error.unwrap_or_else(|| panic!("the server says {answer}")).0.into());
    }
    let get = |name: &str| summed(&answer, name).unwrap();
    let inside = get("min_lon") > bbox[0]
        && get("min_lat") > bbox[1]
        && get("max_lon") < bbox[2]
        && get("max_lat") < bbox[3];
    if !inside {
        return Theirs::Outside;
    }
    // (a backslash is a letter of its writing, a quotation mark isn't)
    let line = answer.split_once("\"shape\":\"").and_then(|x| x.1.split_once('"')).unwrap().0;
    let line = points(&line.replace("\\\\", "\\"));
    Theirs::Route { seconds: get("time"), metres: get("length") * 1000.0, cost: get("cost"), line }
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
    let (data, frame) = (files.data.clone(), live.clone());
    let mut fits = retry(move |s| {
        Ok((data.fits(s)?, frame.as_ref().map(|f| f.fits(s, &data)).transpose()?.unwrap_or(true)))
    });
    let fits = files.ask(&mut fits);
    assert_eq!(
        fits.map(|x| x.0),
        Some((true, true)),
        "a hierarchy of this graph, a live file of this hierarchy"
    );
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
        let Some((Some(r), t)) = got else { return println!("{:?}", got.map(|x| x.1)) };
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
                let lane = vehicle.mode().lane(&d, &block, e);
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
    if let Some(host) = option("--valhalla") {
        // the two only agree on the same roads
        let theirs = number(&post(&host, "status", "{}"), "tileset_last_modified");
        assert_eq!(number(&manifest, "tiles"), theirs, "the server has other roads than these files");
    }
    // places next to junctions anywhere in the graph
    let n: usize = option("--routes").map_or(100, |v| v.parse().unwrap());
    let tree = files.data.clone();
    let keys = files.keys();
    let all: BTreeSet<BlockKey> = keys.iter().copied().collect();
    let mut rng = Rng(11);
    let mut places: BTreeMap<BlockKey, Vec<Point>> = BTreeMap::new();
    // anywhere, or in the block next to a point
    let mut pick = |files: &mut Files, near: Option<Point>| {
        let b = match near {
            None => keys[rng.below(keys.len())],
            Some(p) => {
                let (x, y) = cell::mercator(p.0 * 10, p.1 * 10);
                let code = cell::morton(x, y);
                keys[keys.partition_point(|&k| k < code).min(keys.len() - 1)]
            }
        };
        let list = places.entry(b).or_insert_with(|| {
            let data = files.data.clone();
            files.ask(&mut retry(move |s| data.shapes(s, b))).unwrap().0.positions
        });
        let p = list[rng.below(list.len())];
        // a few metres beside the road
        (p.0 + rng.below(400) as i32 - 200, p.1 + rng.below(400) as i32 - 200)
    };
    // `--km`: about so far apart in a straight line
    let km = option("--km").map(|v| v.parse::<f64>().unwrap());
    let mut turn = Rng(13);
    let mut far = |from: Point, km: f64| {
        let angle = turn.below(360) as f64 * std::f64::consts::PI / 180.0;
        let north = km * 1000.0 / 111_320.0 * 1e6;
        let east = north / (f64::from(from.1) * 1e-6).to_radians().cos();
        ((f64::from(from.0) + east * angle.cos()) as i32, (f64::from(from.1) + north * angle.sin()) as i32)
    };
    let mut asked: Vec<(Point, Point)> = Vec::new();
    for _ in 0..n * 1000 {
        if asked.len() == n {
            break;
        }
        let a = pick(&mut files, None);
        let b = pick(&mut files, km.map(|km| far(a, km)));
        // the sea, or outside the map
        if km.is_none_or(|km| (km * 0.8..km * 1.2).contains(&(metres(a, b) as f64 / 1000.0))) {
            asked.push((a, b));
        }
    }
    assert_eq!(asked.len(), n, "no places so far apart");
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
                    None => pick(&mut files, None),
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
                let one = single.ask(&mut RouteJob::new(single.data.clone(), ask)).unwrap().0;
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
    let (mut none, mut wrong, mut lines, mut off) = (0, 0, 0, Vec::new());
    let (mut slower, mut longer, mut dearer, mut same) = (vec![], vec![], vec![], vec![]);
    let (mut hours, mut agreed, mut better, mut worse, mut unpriced) = (0, 0, 0, 0, 0);
    let (mut only_ours, mut only_theirs, mut neither, mut outside, mut elsewhere) = (0, 0, 0, 0, 0);
    let mut sections: BTreeMap<String, [usize; 12]> = BTreeMap::new();
    // what this tool itself has read
    owm_store::store::LOG.with(|l| l.take());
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
        trips.push(t.round_trips as f64);
        requests.push(t.requests as f64);
        kb.push(t.bytes as f64 / 1024.0);
        none += usize::from(route.is_none());
        if route.is_none() {
            println!(
                "  no way: {},{} {},{}",
                f64::from(a.0) / 1e6,
                f64::from(a.1) / 1e6,
                f64::from(b.0) / 1e6,
                f64::from(b.1) / 1e6
            );
        }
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
            let best = truth.ask(&mut retry(move |s| job.truth(s, roads))).unwrap().0;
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
        let Some(host) = option("--valhalla") else { continue };
        // whatever we found ourselves
        let (seconds, length, cost, line) =
            match (valhalla(&host, &vehicle, live.is_some(), a, b, &bbox), &route) {
                (Theirs::Outside, _) => {
                    outside += 1;
                    continue;
                }
                (Theirs::None(_), None) => {
                    neither += 1;
                    continue;
                }
                (Theirs::None(why), Some(r)) => {
                    only_ours += 1;
                    println!("  {a:?} → {b:?}: {} m, the server has none: {why}", r.length);
                    continue;
                }
                (Theirs::Route { seconds, metres, .. }, None) => {
                    only_theirs += 1;
                    println!("  {a:?} → {b:?}: none, the server {seconds} s, {metres:.0} m");
                    continue;
                }
                (Theirs::Route { seconds, metres, cost, line }, Some(_)) => (seconds, metres, cost, line),
            };
        let r = route.unwrap();
        hours += usize::from(r.hours);
        let percent = |ours: u32, theirs: f64| (f64::from(ours) / theirs.max(1.0) - 1.0) * 100.0;
        slower.push(percent(r.time, seconds * 1000.0));
        longer.push(percent(r.length, length));
        dearer.push(percent(r.cost, cost * 1000.0));
        same.push(shared(&r.line, &line));
        // along a given way it counts other speeds than on its own when there are measured ones
        let price = if live.is_none() { priced(&host, &vehicle, &r.line) } else { None };
        let price = price.unwrap_or(f64::NAN);
        agreed += usize::from(percent(r.cost, price * 1000.0).abs() <= 1.0);
        // (a route's own price can have more in it: how far its ends are from the road)
        let theirs = if live.is_none() { priced(&host, &vehicle, &line) } else { None };
        better += usize::from(theirs.is_some_and(|t| price < t * 0.99));
        worse += usize::from(theirs.is_some_and(|t| price > t * 1.01));
        unpriced += usize::from(live.is_none() && (price.is_nan() || theirs.is_none()));
        let ends = [(r.line[0], line[0]), (r.line[r.line.len() - 1], line[line.len() - 1])];
        let apart = ends.map(|(p, q)| metres(p, q));
        elsewhere += usize::from(apart.iter().any(|&m| m > 50));
        let last = same.len() - 1;
        if slower[last].abs() > 5.0 || same[last] < 80.0 || apart.iter().any(|&m| m > 50) {
            println!(
                "  {a:?} → {b:?}: {} s, {} m, cost {}; the server {seconds} s, {length:.0} m, cost {cost:.0}, and ours would cost it {price:.0}; {:.0} % on its way{}, ends {apart:?} m apart",
                r.time / 1000,
                r.length,
                r.cost / 1000,
                same[last],
                if r.hours { ", depends on the hour" } else { "" }
            );
        }
    }
    println!("{n} routes, {none} without a way, {again} again");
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
    if has("--valhalla") {
        println!(
            "against the server: {} routes on both sides, {only_ours} only here, {only_theirs} only there, {neither} on neither; {outside} left out because the server's leaves the box",
            slower.len()
        );
    }
    if !slower.is_empty() {
        let near = |v: &[f64], x: f64| v.iter().filter(|d| d.abs() <= x).count();
        println!(
            "  within 1 %: time {}, length {}, cost {}; within 5 %: time {}, length {}, cost {}",
            near(&slower, 1.0),
            near(&longer, 1.0),
            near(&dearer, 1.0),
            near(&slower, 5.0),
            near(&longer, 5.0),
            near(&dearer, 5.0)
        );
        let on = |x: f64| same.iter().filter(|&&s| s >= x).count();
        println!(
            "  on the server's way: {} all along (99 %), {} mostly (80 %); {elsewhere} begin or end more than 50 m from the server's; {hours} depend on the hour",
            on(99.0),
            on(80.0)
        );
        if live.is_none() {
            println!(
                "  the server gives our way the same cost (1 %) {agreed} times; by its own rules ours is more than 1 % cheaper than its own way {better} times, dearer {worse} times; {unpriced} without a price"
            );
        }
        show("% longer time", &slower);
        show("% more metres", &longer);
        show("% dearer", &dearer);
    }
}
