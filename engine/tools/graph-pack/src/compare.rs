//! Asks a running Valhalla for the same ways as the search on our blocks, and prices Valhalla's answers with our
//! costs: equal prices show that the costs are right, and no answer of ours may be dearer than Valhalla's.

use crate::order::Order;
use crate::pack::Reader;
use crate::valhalla::{Archive, Graph, NONE, bits, decode_shape, forward};
<<<<<<< HEAD
=======
use owm_graph::block::Limit;
use owm_graph::car::too_large;
>>>>>>> t3/search-small-tables
use owm_graph::search::{Blocks, Id, Search};
use std::collections::HashSet;
use std::io::{Read, Write};

fn ask(host: &str, body: &str) -> String {
    let mut s = std::net::TcpStream::connect(host).unwrap();
    let head = format!(
        "POST /route HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    s.write_all((head + body).as_bytes()).unwrap();
    let mut out = String::new();
    let mut buffer = vec![0; 1 << 16];
    let mut length = usize::MAX;
    while out.len() < length {
        let n = s.read(&mut buffer).unwrap();
        if n == 0 {
            break;
        }
        out.push_str(std::str::from_utf8(&buffer[..n]).unwrap());
        if let Some(at) = out.find("\r\n\r\n") {
            let head = out[..at].to_lowercase();
            length = head
                .split("content-length: ")
                .nth(1)
                .map_or(usize::MAX, |v| at + 4 + v.lines().next().unwrap().trim().parse::<usize>().unwrap());
        }
    }
    out
}

/// The value after a key, as text: enough for the few fields we want.
fn field<'t>(json: &'t str, key: &str) -> Option<&'t str> {
    let at = json.find(&format!("\"{key}\":"))? + key.len() + 3;
    let rest = &json[at..];
    let text = rest.strip_prefix('"');
    let rest = text.unwrap_or(rest);
    Some(&rest[..rest.find(if text.is_some() { &['"'][..] } else { &[',', '}'][..] })?])
}

fn polyline(s: &str) -> Vec<(i32, i32)> {
    let s = s.replace("\\\\", "\\").replace("\\/", "/");
    let (mut v, mut shift, mut n) = (0u32, 0, 0);
    let mut at = [0i32; 2];
    let mut out = Vec::new();
    for c in s.bytes() {
        let c = u32::from(c) - 63;
        v |= (c & 31) << shift;
        shift += 5;
        if c < 32 {
            at[n] += ((v >> 1) as i32) ^ -((v & 1) as i32);
            (v, shift) = (0, 0);
            if n == 1 {
                out.push((at[1], at[0]));
            }
            n = 1 - n;
        }
    }
    out
}

/// The roads whose shapes make up a line from junction `n` on.
fn follow(a: &Archive, g: &Graph, mut n: usize, line: &[(i32, i32)], to: usize) -> Option<Vec<u32>> {
    let near = |p: (i32, i32), q: (i32, i32)| (p.0 - q.0).abs() <= 2 && (p.1 - q.1).abs() <= 2;
    let mut out = Vec::new();
    let mut k = 0;
    while k + 1 < line.len() || (n != to && out.len() < line.len()) {
        let mut best: Option<(usize, u32)> = None;
        for (s, e) in g.out(n).iter().enumerate().filter(|x| x.1.to != NONE && x.1.w[3] & 1 == 1) {
            let mut shape = decode_shape(a.tiles[&e.tile].info(bits(e.w[1], 0, 25) as usize).shape);
            if forward(&e.w) == 0 {
                shape.reverse();
            }
            shape.dedup();
            if k + shape.len() <= line.len()
                && shape.iter().zip(&line[k..]).all(|(&p, &q)| near(p, q))
                && best.is_none_or(|b| shape.len() > b.0)
            {
                best = Some((shape.len(), g.nodes[n].first + s as u32));
            }
        }
        let (points, e) = best?;
        out.push(e);
        n = g.edges[e as usize].to as usize;
        k += points - 1;
    }
    (n == to).then_some(out)
}

<<<<<<< HEAD
=======
/// Routes that would go through a road with a limit of less than twice a car (height, width, length, weight), from the
/// junction before it to the one after it: random routes hardly meet the few in ten thousand. First those through roads
/// that are too small for a car, and how many that are. Who may pass is Valhalla's to say.
fn tight(a: &Archive, g: &Graph) -> (Vec<(usize, usize)>, usize) {
    let (mut closed, mut others) = (HashSet::new(), HashSet::new());
    let tiles: HashSet<u32> = g.edges.iter().map(|e| e.tile).collect();
    for t in tiles.iter().map(|k| &a.tiles[k]) {
        for (index, kind, value) in t.limits() {
            let limit = |value| Limit { edge: index, kind, value };
            if too_large(&limit(value)) {
                closed.insert((t.key, index));
            } else if too_large(&limit(value / 2)) {
                others.insert((t.key, index));
            }
        }
    }
    // (a road can have two limits)
    others.retain(|e| !closed.contains(e));
    let is = |set: &HashSet<(u32, u32)>, e: &crate::valhalla::Edge| set.contains(&(e.tile, e.index));
    let drives =
        |e: &crate::valhalla::Edge| e.to != NONE && e.opposite != NONE && e.w[3] & 1 == 1 && !is(&closed, e);
    let through = |set: &HashSet<(u32, u32)>| {
        let mut out = Vec::new();
        for n in 0..g.own {
            for e in g.out(n).iter().filter(|e| e.to != NONE && e.w[3] & 1 == 1 && is(set, e)) {
                let before = g.out(n).iter().filter(|x| x.to != e.to && x.to != NONE && x.opposite != NONE);
                let before = before.filter(|x| drives(&g.edges[x.opposite as usize])).map(|x| x.to as usize);
                let after = g.out(e.to as usize).iter().filter(|x| drives(x) && x.to as usize != n);
                let ends = before.zip(after.map(|x| x.to as usize)).next();
                out.extend(ends.filter(|x| x.0 != x.1));
            }
        }
        out
    };
    let mut out = through(&closed);
    let small = out.len();
    out.extend(through(&others));
    (out, small)
}

/// `only_tight`: the routes of [`tight`] instead of random ones.
#[allow(clippy::too_many_arguments)]
>>>>>>> t3/search-small-tables
pub fn run(
    a: &Archive,
    g: &Graph,
    o: &Order,
    store: &Reader,
    bbox: [f64; 4],
    which: std::ops::Range<usize>,
<<<<<<< HEAD
    host: &str,
) {
=======
    only_tight: bool,
    host: &str,
) {
    let (tight, small) = if only_tight { tight(a, g) } else { Default::default() };
    if only_tight {
        println!(
            "{} routes at roads with limits, the first {small} at roads too small for a car",
            tight.len()
        );
    }
>>>>>>> t3/search-small-tables
    let id = |n: usize| -> Id {
        let p = o.position[n];
        let b = o.block_of[p as usize] as usize;
        (o.keys[b], p - o.blocks[b])
    };
    let road = |e: u32| -> Id {
        let n = g.nodes.partition_point(|n| n.first <= e) - 1;
        let (b, k) = id(n);
        (b, store.block(b).unwrap().nodes[k as usize].first + e - g.nodes[n].first)
    };
    let back = |r: Id| -> u32 {
        let b = store.block(r.0).unwrap();
        let k = b.nodes.partition_point(|n| n.first <= r.1) - 1;
        let first = o.blocks[o.keys.binary_search(&r.0).unwrap()] as usize;
        g.nodes[o.nodes[first + k] as usize].first + r.1 - b.nodes[k].first
    };
    // junctions where cars come from and go to
    let drives = |e: &crate::valhalla::Edge| e.to != NONE && e.opposite != NONE && e.w[3] & 1 == 1;
    let good: Vec<usize> = (0..g.nodes.len())
        .filter(|&n| {
            let out = g.out(n);
            bits(g.nodes[n].w[0], 52, 12) & 1 == 1
                && out.iter().any(drives)
                && out.iter().any(|e| drives(e) && drives(&g.edges[e.opposite as usize]))
        })
        .collect();
    // unpack everything first: the time below is that of the searches alone
    o.keys.iter().for_each(|&b| _ = store.block(b).unwrap());
    let mut seed = 1u64;
    let mut random = |n: usize| {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((seed >> 33) as usize) % n
    };
    let (mut same, mut cheaper, mut dearer, mut strange, mut neither, mut priced, mut odd_price) =
        (0, 0, 0, 0, 0, 0, 0);
    let (mut second, mut agreed) = (0, 0);
    let (mut outside, mut asked, mut better, mut gain, mut stored, mut searches) = (0, 0, 0, 0.0, 0, 0);
    let b = bbox.map(|d| (d * 1e6) as i32);
    let (mut spent, mut settled, mut blocks, mut pages) = (0.0, 0, 0, 0);
    let mut worst = 0.0f64;
<<<<<<< HEAD
    for q in 0..which.end {
        let (from, to) = (good[random(good.len())], good[random(good.len())]);
=======
    let end = if only_tight { which.end.min(tight.len()) } else { which.end };
    for q in 0..end {
        let mut any = || good[random(good.len())];
        let (from, to) = tight.get(q).copied().unwrap_or_else(|| (any(), any()));
>>>>>>> t3/search-small-tables
        if from == to || q < which.start {
            continue;
        }
        let place = |lon: f64, lat: f64, kind: &str| {
            format!(
                "{{\"lat\":{lat:.7},\"lon\":{lon:.7},\"type\":\"{kind}\",\"radius\":0,\"minimum_reachability\":0,\"node_snap_tolerance\":2}}"
            )
        };
        let junction = |n: usize| {
            let n = &g.nodes[n];
            place(f64::from(n.lon) * 1e-7, f64::from(n.lat) * 1e-7, "break")
        };
        // `through`: places on the way, each with a comma after it
        let request = |through: &str, exact: bool| {
            format!(
                "{{\"locations\":[{},{through}{}],\"costing\":\"auto\",\"costing_options\":{{\"auto\":{{\"speed_types\":[],\"disable_hierarchy_pruning\":{exact}}}}},\"directions_type\":\"none\"}}",
                junction(from),
                junction(to)
            )
        };
        let body = |exact: bool| request("", exact);
        let answer = ask(host, &body(true));
        let price = |answer: &str| -> Option<f64> { field(answer, "cost").and_then(|v| v.parse().ok()) };
        let theirs = price(&answer);
        let line = field(&answer, "shape").map(polyline).unwrap_or_default();
        if line.iter().any(|p| p.0 < b[0] || p.0 > b[2] || p.1 < b[1] || p.1 > b[3]) {
            outside += 1;
            continue;
        }
<<<<<<< HEAD
        let mut ours = None;
=======
        let (mut ours, mut second_try) = (None, false);
>>>>>>> t3/search-small-tables
        for relaxed in [false, true] {
            let t = crate::cpu();
            let mut s = Search::new(&store.d, store, relaxed);
            ours = s.run(id(from), id(to)).unwrap();
<<<<<<< HEAD
=======
            second_try = relaxed;
>>>>>>> t3/search-small-tables
            if ours.is_some() || relaxed {
                spent += (crate::cpu() - t).as_secs_f64();
                let w = s.work();
                settled += w.settled;
                blocks += w.blocks;
                stored +=
                    s.touched().map(|b| store.stored("roads", b).unwrap().unwrap().len()).sum::<usize>();
                searches += 1;
                let mut touched = HashSet::new();
                for r in s.roads() {
                    let e = &g.edges[back(r) as usize];
                    let n = &g.nodes[e.to as usize];
                    let t = &a.tiles[&e.tile];
                    touched.insert((
                        e.tile,
                        (272 + t.nodes * 32 + t.transitions * 8 + e.index as usize * 48) / 4096,
                    ));
                    touched.insert((n.tile, (272 + n.index as usize * 32) / 4096));
                }
                pages += touched.len();
                second += usize::from(relaxed && ours.is_some());
                break;
            }
        }
        let (Some(theirs), Some(ours)) = (theirs, ours.as_ref()) else {
            if theirs.is_none() && ours.is_none() {
                neither += 1;
            } else {
                strange += 1;
                println!(
                    "  {q}: only {} found a way: {body}",
                    if ours.is_some() { "we" } else { "Valhalla" },
                    body = body(true)
                );
            }
            continue;
        };
        // our own way, added up once more from its start to its end
<<<<<<< HEAD
        let again = Search::new(&store.d, store, false).price(&ours.roads).unwrap();
=======
        let again = Search::new(&store.d, store, second_try).price(&ours.roads).unwrap();
>>>>>>> t3/search-small-tables
        assert_eq!(again, (ours.cost, None), "route {q}");
        let cost = f64::from(ours.cost) / 1000.0;
        let path = follow(a, g, from, &line, to);
        // as the server is asked today
        if let Some(today) = price(&ask(host, &body(false))) {
            asked += 1;
            if today - cost > 1.0 + today * 1e-3 {
                better += 1;
                gain += (today - cost) / today;
            }
        }
        let mut note = String::new();
        if let Some(path) = &path {
            let roads: Vec<Id> = path.iter().map(|&e| road(e)).collect();
<<<<<<< HEAD
            let (sum, forbidden) = Search::new(&store.d, store, false).price(&roads).unwrap();
=======
            let (sum, forbidden) = Search::new(&store.d, store, second_try).price(&roads).unwrap();
>>>>>>> t3/search-small-tables
            let sum = f64::from(sum) / 1000.0;
            priced += 1;
            if (sum - theirs).abs() > 0.5 + theirs * 1e-4 {
                odd_price += 1;
                note = format!("we price it {sum:.1}");
            }
            if let Some(k) = forbidden {
                note += &format!(" forbidden at {:?}", roads[k]);
            }
        } else {
            note = "can't follow its line".into();
        }
        let difference = cost - theirs;
        if difference < -0.5 - theirs * 1e-4 {
            // would Valhalla drive our way, if it had thought of it? Asked with the middles of some of its roads
            // (a request may have 10 places)
            let some = (1..9).map(|k| back(ours.roads[k * (ours.roads.len() - 1) / 9]));
            let through: String = some
                .map(|e| {
                    let e = &g.edges[e as usize];
                    let line = decode_shape(a.tiles[&e.tile].info(bits(e.w[1], 0, 25) as usize).shape);
                    let (p, q) = (line[(line.len() - 1) / 2], line[line.len() / 2]);
                    let middle = |p: i32, q: i32| f64::from(p + q) / 2e6;
                    place(middle(p.0, q.0), middle(p.1, q.1), "through") + ","
                })
                .collect();
            // (the last one is the whole trip's)
            let answer = ask(host, &request(&through, true));
            let led = answer.rfind("\"cost\":").and_then(|at| price(&answer[at..]));
            note += &led.map_or(format!(" led along our way: {answer}"), |v| {
                format!(" led along our way it pays {v:.1}")
            });
            agreed += usize::from(led.is_some_and(|v| (v - cost).abs() <= 0.5 + cost * 1e-4));
        }
        worst = worst.max(difference);
        if difference.abs() <= 0.5 + theirs * 1e-4 {
            same += 1;
        } else if difference < 0.0 {
            cheaper += 1;
        } else {
            dearer += 1;
        }
        if difference.abs() > 0.5 + theirs * 1e-4 || !note.is_empty() {
            let p = &g.nodes[from];
            let r = &g.nodes[to];
            println!(
                "  {q}: ours {cost:.1}, Valhalla {theirs:.1}; {note} ({},{} to {},{})",
                p.lat, p.lon, r.lat, r.lon
            );
        }
    }
    let n = same + cheaper + dearer;
    println!(
        "{n} routes: {same} the same cost, {cheaper} ours cheaper, {dearer} ours dearer (at most {worst:.1} s)"
    );
    println!(
        "not compared: {outside} where Valhalla leaves the box, {neither} without a way in both; {strange} in one only"
    );
    println!("led along our cheaper way, Valhalla pays what we do: {agreed} of {cheaper}");
    println!("found at the second try, with streets for residents: {second}");
    println!("Valhalla's ways at our prices: {} of {priced} equal", priced - odd_price);
    println!(
        "asked as today, with its shortcuts: {better} of {asked} are dearer than ours, by {:.1} % on average",
        gain * 100.0 / f64::from(better.max(1))
    );
    println!(
        "a search on average: {:.1} ms CPU, {} roads settled, {} blocks of {} KB together; in Valhalla's tiles it would read {} pages of 4 KiB",
        spent * 1e3 / searches.max(1) as f64,
        settled / searches.max(1),
        blocks / searches.max(1),
        stored / searches.max(1) / 1000,
        pages / searches.max(1)
    );
}
