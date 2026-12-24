//! Makes the engine's road graph from a Valhalla graph, and checks that nothing was lost.
//! `--limits`: with driving speeds that follow the tagged speed limit instead of Valhalla's.
//!   graph-pack <valhalla_tiles.tar> <west,south,east,north> [junctions per block] [ways in the table]
//!     [routes to compare with Valhalla: 40, or 40-80] [its host:port]

mod compare;
mod convert;
mod order;
mod valhalla;

use owm_graph::block::{self, CONTEXT_NAMES, CONTEXTS};
use owm_graph::guide::Guide;
use owm_graph::rans::{Counter, Tables};
use owm_graph::shapes;
use valhalla::{Archive, Graph};

/// CPU time of this thread: the clock on the wall says little on a busy machine.
fn cpu() -> std::time::Duration {
    let mut t = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut t) };
    std::time::Duration::new(t.tv_sec as u64, t.tv_nsec as u32)
}

fn main() {
    let (flags, args): (Vec<String>, Vec<String>) = std::env::args().partition(|a| a.starts_with("--"));
    let bbox: Vec<f64> = args[2].split(',').map(|v| v.parse().unwrap()).collect();
    let max: usize = args.get(3).map_or(512, |v| v.parse().unwrap());
    let file = std::fs::File::open(&args[1]).unwrap();
    let map = unsafe { memmap2::Mmap::map(&file).unwrap() };
    let a = Archive::new(&map);
    let bbox: [f64; 4] = bbox.try_into().unwrap();
    let mut g = Graph::read(&a, bbox);
    if flags.iter().any(|f| f == "--limits") {
        println!("{} directed edges are faster by their speed limit", convert::use_limits(&a, &mut g));
    }
    let edges = g.edges.len() as f64;
    println!(
        "{} junctions, {} directed edges, without {} shortcuts",
        g.nodes.len(),
        g.edges.len(),
        g.shortcuts
    );
    for (what, n) in g.oddities.iter().filter(|x| x.1 > 0) {
        println!("  {what}: {n}");
    }
    let o = order::order(&g, max);
    let c = convert::Converter::new(&a, &g, &o, args.get(4).map_or(4096, |v| v.parse().unwrap()));
    println!(
        "{} blocks of at most {max} junctions, {} kinds of ways, {} rare combinations",
        c.blocks(),
        c.kinds,
        c.d.rare.len()
    );

    let mut counter = Counter::new(CONTEXTS);
    c.d.count(&mut counter);
    let mut shape_counter = Counter::new(shapes::CONTEXTS);
    let (mut odd, mut odd_shapes, mut points) = (0, 0, 0);
    let mut why = std::collections::BTreeMap::new();
    for b in 0..c.blocks() {
        let mut x = c.block(b);
        odd += x.odd_turns.len();
        for (n, was) in &x.odd_turns {
            let mut now = Vec::new();
            block::computed_turns(&c.d, &x, *n as usize, &mut now);
            let (mut kind, mut left, mut stop, mut right) = (0, 0, 0, 0);
            for (a, b) in was.iter().zip(&now) {
                let d = a ^ b;
                kind |= d & 0xff_ffff;
                left |= d >> 24 & 0xff;
                stop |= d >> 32 & 0xff_ffff;
                right |= d >> 56;
            }
            *why.entry((kind != 0, left != 0, stop != 0, right != 0, was.len().min(9))).or_insert(0) += 1;
        }
        block::count(&c.d, &mut x, &mut counter).unwrap();
        let mut s = c.shapes(&a, b, &x, &mut odd_shapes);
        points += s.points.len();
        shapes::count(&x, &mut s, &mut shape_counter).unwrap();
    }
    println!("{why:?}");
    let tables = Tables::train(&counter);
    println!("junctions with turns that the rules don't give: {odd}");
    let shape_tables = Tables::train(&shape_counter);
    println!("{points} points between junctions; ends of shapes that aren't at their junction: {odd_shapes}");
    println!(
        "{} kinds of turn restrictions over several roads, {} reach beyond the box",
        c.d.rules.len(),
        c.cut_off
    );
    let (mut core, mut border, mut lines) = (0, 0, 0);
    let more = convert::More::new(&a, &g);
    let (mut guides, mut guide_sizes) = (0, [0usize; 4]);
    let (mut packed, mut borders) = (Vec::new(), Vec::new());
    for b in 0..c.blocks() {
        let mut x = c.block(b);
        let bytes = block::encode(&c.d, &tables, &mut x).unwrap();
        core += bytes.len();
        let size = |n: u32| Some(o.blocks.get(n as usize + 1)? - o.blocks[n as usize]);
        let edge = block::encode_border(b as u32, &x.border, |n| size(n).unwrap());
        border += edge.len();
        let mut y = block::decode(&c.d, &tables, &bytes).unwrap_or_else(|e| panic!("block {b}: {e}"));
        block::decode_border(b as u32, &edge, size, &mut y.border).unwrap();
        c.check(b, &y).unwrap();
        assert!(x == y, "block {b} differs");
        packed.push(bytes);
        let guide = c.guide(&a, &more, b, &x);
        let bytes = guide.to_bytes();
        assert!(Guide::from_bytes(&bytes).as_ref() == Some(&guide), "guide of block {b} differs");
        let zipped = miniz_oxide::deflate::compress_to_vec(&bytes, 9).len();
        guides += zipped;
        let text = guide.texts.iter().map(Vec::len).sum();
        for (sum, n) in guide_sizes.iter_mut().zip([bytes.len(), text, guide.ways.len(), guide.more.len()]) {
            *sum += n;
        }
        borders.push(edge);
        let mut s = c.shapes(&a, b, &x, &mut odd_shapes);
        let bytes = shapes::encode(&x, &shape_tables, &mut s).unwrap();
        lines += bytes.len();
        assert!(shapes::decode(&y, &shape_tables, &bytes).as_ref() == Ok(&s), "shapes of block {b} differ");
    }
    let t = cpu();
    let mut read = 0;
    for _ in 0..5 {
        for bytes in &packed {
            read += block::decode(&c.d, &tables, bytes).unwrap().edges.len();
        }
    }
    let spent = (cpu() - t) / 5;
    assert_eq!(read, 5 * g.edges.len());
    println!("every bit of every road and junction is the same after decoding");

    println!("\nbits per directed edge");
    report(CONTEXT_NAMES, &counter, &tables, edges);
    report(shapes::CONTEXT_NAMES, &shape_counter, &shape_tables, edges);
    let per = |n: usize| n as f64 / edges;
    println!("blocks {core} B, {:.3} B per directed edge; borders {border} B, {:.3}", per(core), per(border));
    println!("shapes {lines} B, {:.3} B per directed edge", per(lines));
    let [raw, text, ways, things] = guide_sizes;
    println!(
        "names, signs, limits {guides} B deflated, {:.3} B per directed edge ({raw} B raw, {text} B of it text; {ways} ways, {things} signs, lanes, limits)",
        per(guides)
    );
    let shared = c.d.to_bytes(&tables);
    assert!(block::Dictionary::from_bytes(&shared, &tables).as_ref() == Some(&c.d));
    println!(
        "shared: tables {} + {} B, {} ways {} B",
        tables.to_bytes().len(),
        shape_tables.to_bytes().len(),
        c.d.ways.len(),
        shared.len()
    );
    let mut sizes: Vec<usize> = packed.iter().map(Vec::len).collect();
    sizes.sort_unstable();
    let memory: usize = packed.iter().map(|p| block::decode(&c.d, &tables, p).unwrap().size()).sum();
    println!(
        "a block: {} B stored in the middle, {} B at most, {} B in memory on average",
        sizes[sizes.len() / 2],
        sizes[sizes.len() - 1],
        memory / c.blocks()
    );
    println!(
        "decoding: {:.0} ns per directed edge, {:.0} µs per block",
        spent.as_nanos() as f64 / edges,
        spent.as_micros() as f64 / c.blocks() as f64
    );
    if let Some(n) = args.get(5) {
        let (from, to) = n.split_once('-').unwrap_or(("0", n));
        let which = from.parse().unwrap()..to.parse().unwrap();
        let sizes = o.blocks.windows(2).map(|w| w[1] - w[0]).collect();
        let store = compare::Store::new(&c.d, &tables, packed, borders, sizes);
        compare::run(&a, &g, &o, &store, bbox, which, args.get(6).map_or("localhost:8002", |v| v));
    }
}

fn report(names: &[(&str, usize)], counter: &Counter, tables: &Tables, edges: f64) {
    for (i, &(name, from)) in names.iter().enumerate() {
        let to = names.get(i + 1).map_or(counter.counts.len(), |x| x.1);
        let mut sum = 0.0;
        for k in from..to {
            let counts = &counter.counts[k];
            sum += (0..256)
                .filter(|&v| counts[v] > 0)
                .map(|v| counts[v] as f64 * tables.cost(k, v))
                .sum::<f64>();
            sum += counter.raw_bits[k] as f64;
        }
        println!("  {name:32} {:7.3}", sum / edges);
    }
}
