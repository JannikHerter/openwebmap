//! Whether a piece of a graph, built on its own, has the same cells as the whole, and how far from its rim they
//! start to differ. Both packs with the same tables.
//!   seam <whole.pack> <its root> <piece.pack> <its root> <west,south,east,north of the piece>

use graph_pack::pack::Reader;
use owm_graph::guide::Guide;
use owm_graph::search::Blocks;
use owm_store::cell::{self, Key};
use std::collections::{BTreeMap, BTreeSet};

/// Kilometres from a cell to the nearest side of a box, less than 0 if it isn't all inside.
fn inside(key: Key, b: &[f64]) -> f64 {
    let (x, y, level) = cell::place(key);
    let size = f64::from(1 << level.min(30)) * f64::from(level.saturating_sub(30) + 1);
    let lon = |x: u32| f64::from(x) / size * 360.0 - 180.0;
    let lat = |y: u32| (std::f64::consts::PI * (1.0 - 2.0 * f64::from(y) / size)).sinh().atan().to_degrees();
    let (north, south) = (lat(y), lat(y + 1));
    let across = north.to_radians().cos();
    [(lon(x) - b[0]) * across, (b[2] - lon(x + 1)) * across, south - b[1], b[3] - north]
        .into_iter()
        .fold(f64::MAX, f64::min)
        * 111.2
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let files = [1, 3].map(|i| std::fs::File::open(&args[i]).unwrap());
    let maps = files.each_ref().map(|f| unsafe { memmap2::Mmap::map(f).unwrap() });
    let [whole, piece] = [0, 1].map(|i| {
        Reader::new(&maps[i], args[2 + 2 * i].parse().unwrap()).unwrap_or_else(|_| panic!("no pack"))
    });
    assert!(whole.d == piece.d, "other tables");
    let b: Vec<f64> = args[5].split(',').map(|v| v.parse().unwrap()).collect();
    let there: BTreeSet<Key> = piece.keys("roads").unwrap_or_default().into_iter().collect();
    const FAR: [f64; 8] = [0.0, 1.0, 2.0, 5.0, 10.0, 20.0, 40.0, f64::MAX];
    // by distance: cells, cut in another way, other roads, shapes, guides, other guides whatever the order
    let mut counts = [[0u32; 6]; FAR.len()];
    let mut reasons: BTreeMap<&str, (u32, f64)> = BTreeMap::new();
    for key in whole.keys("roads").unwrap_or_default() {
        let km = inside(key, &b);
        if km < 0.0 {
            continue;
        }
        let n = &mut counts[FAR.partition_point(|&f| f <= km)];
        n[0] += 1;
        let mut says = |what, differs: bool| {
            if differs {
                let r = reasons.entry(what).or_insert((0, 0.0));
                *r = (r.0 + 1, r.1.max(km));
            }
        };
        if !there.contains(&key) {
            n[1] += 1;
            says("cut in another way", true);
            continue;
        }
        let get = |r: &Reader, section: &str| r.stored(section, key).ok().flatten().expect(section);
        let [roads, shapes, guides] = ["roads", "shapes", "guide"].map(|s| [get(&whole, s), get(&piece, s)]);
        n[3] += u32::from(shapes[0] != shapes[1]);
        if guides[0] != guides[1] {
            n[4] += 1;
            let [p, q] = guides.each_ref().map(|g| {
                let g = Guide::from_bytes(g).unwrap();
                let mut ids: Vec<u64> = g.roads.iter().map(|&w| g.ways[w as usize].way).collect();
                ids.sort_unstable();
                (ids, g.more.len())
            });
            n[5] += u32::from(p != q);
            says("guide: ways or number of signs", p != q);
        }
        if roads[0] == roads[1] {
            continue;
        }
        n[2] += 1;
        let (p, q) = (whole.block(key).ok().unwrap(), piece.block(key).ok().unwrap());
        if p.nodes.len() != q.nodes.len() || p.edges.len() != q.edges.len() {
            says("roads: other junctions or roads", true);
            continue;
        }
        let nodes = || p.nodes.iter().zip(&q.nodes);
        let edges = || p.edges.iter().zip(&q.edges);
        says("junction: density", nodes().any(|(a, b)| a.density != b.density));
        says(
            "junction: kind, intersection",
            nodes().any(|(a, b)| (a.kind, a.intersection) != (b.kind, b.intersection)),
        );
        says(
            "junction: country or time zone",
            nodes().any(|(a, b)| (a.admin, a.time_zone) != (b.admin, b.time_zone)),
        );
        says(
            "junction: access, flags, drivable",
            nodes().any(|(a, b)| (a.access, a.flags, a.drivable) != (b.access, b.flags, b.drivable)),
        );
        says(
            "roads: where they lead",
            edges().any(|(a, b)| (a.to, a.back) != (b.to, b.back)) || p.border != q.border,
        );
        says("roads: length", edges().any(|(a, b)| a.length != b.length));
        says("roads: density", edges().any(|(a, b)| a.density != b.density));
        says("roads: not through", edges().any(|(a, b)| a.not_thru != b.not_thru));
        says("roads: kind of way", edges().any(|(a, b)| whole.d.way(&p, a.way) != piece.d.way(&q, b.way)));
        says("roads: against the way", edges().any(|(a, b)| a.reversed != b.reversed));
        says(
            "roads: rest",
            edges().any(|(a, b)| {
                (a.grade, a.up, a.down, a.curvature, a.restrictions, a.heading, a.same_name, a.rare)
                    != (b.grade, b.up, b.down, b.curvature, b.restrictions, b.heading, b.same_name, b.rare)
            }),
        );
        says("turns", p.odd_turns != q.odd_turns);
        says("turn restrictions over several roads", p.longer != q.longer || p.extra_rules != q.extra_rules);
    }
    println!(
        "km from the rim   cells  cut otherwise  other roads  other shapes  other guides  (of them other ways or signs)"
    );
    for (k, n) in counts.iter().enumerate().skip(1) {
        let to = if k + 1 < FAR.len() { format!("{:3}", FAR[k]) } else { "...".into() };
        println!(
            "{:4} - {to}      {:7} {:14} {:12} {:13} {:13} {:10}",
            FAR[k - 1],
            n[0],
            n[1],
            n[2],
            n[3],
            n[4],
            n[5]
        );
    }
    println!("what differs, in how many cells, and in which one furthest from the rim (km)");
    for (what, (n, km)) in reasons {
        println!("  {what:40} {n:6} {km:8.1}");
    }
}
