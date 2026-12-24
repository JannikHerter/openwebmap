//! Asks for routes from files as an app does, and counts what that loads.
//!   route-ask <folder> <lon,lat> <lon,lat>                       one route
//!   route-ask <folder> --routes <n> [--truth] [--valhalla host:port] [--warm]
//! `--truth`: also searches the whole graph. `--valhalla`: also asks a server for the same routes.
//! `--warm`: what one route has loaded is there for the next.

use owm_graph::shapes::Point;
use owm_route::cost::{Car, Lane};
use owm_route::data::Data;
use owm_route::route::{Request, RouteJob};
use owm_store::{Dataset, Job, Store, Traffic, drive, retry};
use route_build::util::{Rng, pct};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::{Read, Write};
use std::os::unix::fs::FileExt;
use std::rc::Rc;

struct Files {
    store: Store,
    data: Rc<Data>,
    files: Vec<File>,
    /// Bytes by section would need the root: by file.
    loaded: Vec<usize>,
}

fn field(manifest: &str, pack: &str, name: &str) -> u64 {
    let m = manifest.split_once(&format!("\"{pack}\":")).unwrap().1;
    let v = m.split_once(&format!("\"{name}\":")).unwrap().1;
    v.split(|c: char| !c.is_ascii_digit()).next().unwrap().parse().unwrap()
}

impl Files {
    fn open(folder: &str) -> Self {
        let manifest = std::fs::read_to_string(format!("{folder}/manifest.json")).unwrap();
        let store = Store::new(256 << 20);
        let mut files = Vec::new();
        let sets = ["graph", "hierarchy.car"].map(|name| {
            files.push(File::open(format!("{folder}/{name}.pack")).unwrap());
            Dataset(vec![store.open(field(&manifest, name, "len"), field(&manifest, name, "root"))])
        });
        let [graph, tree] = sets;
        Files { store, data: Rc::new(Data::new(graph, tree)), files, loaded: vec![0; 2] }
    }

    fn ask<J: Job>(&mut self, job: &mut J) -> Option<(J::Out, Traffic)> {
        let (files, loaded) = (&self.files, &mut self.loaded);
        drive(&self.store, job, 8 << 10, |r| {
            let mut b = vec![0; r.len];
            files[r.pack.0 as usize].read_exact_at(&mut b, r.offset).ok()?;
            loaded[r.pack.0 as usize] += r.len;
            Some(b)
        })
    }
}

/// CPU time of this thread in milliseconds.
fn cpu() -> f64 {
    graph_pack::cpu().as_secs_f64() * 1000.0
}

/// Seconds and metres of a server's route. `None` if it leaves the box: its graph is larger than ours.
fn valhalla(host: &str, a: Point, b: Point, bbox: &[f64]) -> Option<(f64, f64)> {
    let place =
        |p: Point| format!("{{\"lon\":{:.6},\"lat\":{:.6}}}", f64::from(p.0) * 1e-6, f64::from(p.1) * 1e-6);
    let options = "\"costing\":\"auto\",\"costing_options\":{\"auto\":{\"speed_types\":[\"freeflow\",\"constrained\"]}}";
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
    Some((get("time")?, get("length")? * 1000.0))
}

fn show(name: &str, v: &[f64]) {
    let p = pct(v);
    println!("  {name}: {:.1} / {:.1} / {:.1} (middle / 95 % / most)", p.0, p.1, p.2);
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let option = |name: &str| args.iter().position(|a| a == name).map(|i| args[i + 1].clone());
    let has = |name: &str| args.iter().any(|a| a == name);
    let mut files = Files::open(&args[1]);
    let point = |s: &str| -> Point {
        let (a, b) = s.split_once(',').unwrap();
        let f = |v: &str| (v.trim().parse::<f64>().unwrap() * 1e6).round() as i32;
        (f(a), f(b))
    };
    if !args[2].starts_with("--") {
        let ask = Request { from: point(&args[2]), to: point(&args[3]), car: Car::default() };
        let from = cpu();
        let got = files.ask(&mut RouteJob::new(files.data.clone(), ask));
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
        if has("--roads") {
            let data = files.data.clone();
            for (road, length, time) in &r.roads {
                let data = data.clone();
                let ((b, e), key) = (*road, road.0);
                let (block, d) =
                    files.ask(&mut retry(move |s| Ok((data.block(s, key)?, data.shared(s)?.0)))).unwrap().0;
                let edge = &block.edges[e as usize];
                let node = block.nodes[block.nodes.partition_point(|n| n.first <= e) - 1];
                let lane = Lane::new(d.way(&block, edge.way), edge.reversed);
                println!(
                    "  {b}/{e}: {length} m, {:.1} s, {} km/h, class {}, kind {}, junction kind {} flags {:b}",
                    f64::from(*time) / 1000.0,
                    lane.speed,
                    lane.class,
                    lane.kind,
                    node.kind,
                    node.flags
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
    let (data, tree) = (files.data.clone(), files.data.clone());
    let mut count = retry(move |s| Ok(s.root(data.graph.0[0])?.section("roads").map_or(0, |x| x.count)));
    let count = files.ask(&mut count).unwrap().0 as u32;
    let all: BTreeSet<u32> = (0..count).collect();
    let mut rng = Rng(11);
    let mut places: BTreeMap<u32, Vec<Point>> = BTreeMap::new();
    let mut pick = |files: &mut Files| {
        let b = rng.below(count as usize) as u32;
        let list = places.entry(b).or_insert_with(|| {
            let data = files.data.clone();
            files.ask(&mut retry(move |s| data.shapes(s, b))).unwrap().0.positions
        });
        let p = list[rng.below(list.len())];
        // a few metres beside the road
        (p.0 + rng.below(400) as i32 - 200, p.1 + rng.below(400) as i32 - 200)
    };
    let asked: Vec<(Point, Point)> = (0..n).map(|_| (pick(&mut files), pick(&mut files))).collect();
    let mut truth = Files::open(&args[1]);
    let whole = has("--truth").then(|| {
        let all = all.clone();
        let mut job = retry(move |s| {
            tree.prefetch(s);
            tree.roads(s, &all)
        });
        truth.ask(&mut job).unwrap().0
    });
    files = Files::open(&args[1]);
    let (mut trips, mut requests, mut kb, mut ms, mut inside, mut settled) =
        (vec![], vec![], vec![], vec![], vec![], vec![]);
    let (mut none, mut wrong, mut off) = (0, 0, Vec::new());
    let (mut slower, mut longer, mut theirs) = (Vec::new(), Vec::new(), 0);
    for &(a, b) in &asked {
        if !has("--warm") {
            files = Files::open(&args[1]);
        }
        let ask = Request { from: a, to: b, car: Car::default() };
        let from = cpu();
        let Some((route, t)) = files.ask(&mut RouteJob::new(files.data.clone(), ask.clone())) else {
            println!("  {a:?} → {b:?}: the files are damaged");
            continue;
        };
        ms.push(cpu() - from);
        trips.push(t.round_trips as f64);
        requests.push(t.requests as f64);
        kb.push(t.bytes as f64 / 1024.0);
        none += usize::from(route.is_none());
        if let Some(r) = &route {
            inside.push(r.work.blocks as f64);
            settled.push(r.work.states as f64);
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
            let mut job = RouteJob::new(truth.data.clone(), ask);
            let best = truth.ask(&mut retry(move |s| job.truth(s, roads))).unwrap().0;
            let costs = [&route, &best].map(|r| r.as_ref().map(|r| r.cost));
            if costs[0] != costs[1] {
                wrong += 1;
                println!("  {a:?} → {b:?}: {costs:?}");
            }
            if let [Some(x), Some(y)] = costs {
                off.push((f64::from(x) / f64::from(y.max(1)) - 1.0) * 100.0);
            }
        }
        if let (Some(host), Some(r)) = (option("--valhalla"), &route)
            && let Some((time, length)) = valhalla(&host, a, b, &bbox)
        {
            theirs += 1;
            let ratio = f64::from(r.time) / 1000.0 / time.max(1.0);
            slower.push((ratio - 1.0) * 100.0);
            longer.push((f64::from(r.length) / length.max(1.0) - 1.0) * 100.0);
            if !(0.95..1.05).contains(&ratio) {
                println!(
                    "  {a:?} → {b:?}: {} s, {} m; the server {time} s, {length} m",
                    r.time / 1000,
                    r.length
                );
            }
        }
    }
    println!("{n} routes, {none} without a way");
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
        println!("{wrong} not the best");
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
