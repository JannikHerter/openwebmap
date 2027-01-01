//! Makes the engine's road graph from a Valhalla graph, and checks that nothing was lost.
//!   graph-pack <valhalla_tiles.tar> <west,south,east,north> [--out graph.pack] [--name release] [--limits]
<<<<<<< HEAD
//!     [--block junctions: 1024] [--ways in the table: 4096] [--routes 40, or 40-80] [--host localhost:8002]
//! `--limits`: with driving speeds that follow the tagged speed limit instead of Valhalla's.
//! `--routes`: so many random routes, compared with those of a running Valhalla.
=======
//!     [--block junctions: 1024] [--ways in the table: 4096] [--routes 40, or 40-80] [--tight] [--host localhost:8002]
//! `--limits`: with driving speeds that follow the tagged speed limit instead of Valhalla's.
//! `--routes`: so many random routes, compared with those of a running Valhalla. `--tight`: routes that
//! would go through low, narrow or weak roads instead.
>>>>>>> t3/search-small-tables

use graph_pack::pack::{self, Checked, Reader};
use graph_pack::valhalla::{Archive, Graph};
use graph_pack::{compare, convert, cpu, order};
use owm_graph::block::{self, CONTEXT_NAMES};
use owm_graph::rans::{Counter, Tables};
use owm_graph::shapes;
use owm_store::PackWriter;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let option = |name: &str| args.iter().position(|a| a == name).map(|i| args[i + 1].as_str());
    let number = |name: &str, default: usize| option(name).map_or(default, |v| v.parse().unwrap());
    let bbox: Vec<f64> = args[2].split(',').map(|v| v.parse().unwrap()).collect();
    let bbox: [f64; 4] = bbox.try_into().unwrap();
    let max = number("--block", 1024);
    let file = std::fs::File::open(&args[1]).unwrap();
    let map = unsafe { memmap2::Mmap::map(&file).unwrap() };
    let a = Archive::new(&map);
    let mut g = Graph::read(&a, bbox);
    if args.iter().any(|a| a == "--limits") {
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
    let c = convert::Converter::new(&a, &g, &o, number("--ways", 4096));
    println!(
        "{} blocks of at most {max} junctions, {} kinds of ways, {} rare combinations",
        c.blocks(),
        c.kinds,
        c.d.rare.len()
    );
    println!(
        "{} kinds of turn restrictions over several roads, {} reach beyond the box",
        c.d.rules.len(),
        c.cut_off
    );

    let t = pack::train(&a, &c);
    let more = convert::More::new(&a, &g);
    let mut bytes = Vec::new();
    let mut p = PackWriter::new(&mut bytes);
    let cells = pack::cells(&a, &c, &more, &t);
    let spill = [(); 2].map(|_| std::io::Cursor::new(Vec::new()));
    pack::write(&mut p, &c.d, &t, option("--name").unwrap_or("try"), cells, spill).unwrap();
    let built = p.finish().unwrap();
    if let Some(path) = option("--out") {
        std::fs::write(path, &bytes).unwrap();
        println!("{path}: root at {}, id {:032x}", built.root, built.id);
    }

    // everything again, from the pack
    let store = Reader::new(&bytes, built.root).unwrap();
    assert!(store.d == c.d);
    let mut sizes = [Vec::new(), Vec::new(), Vec::new()];
    let mut all = Checked::default();
    for b in 0..c.blocks() {
        all += store.check(&a, &c, &more, b).unwrap();
        let stored = |section| store.stored(section, c.key(b)).unwrap().unwrap();
        let [roads, lines, guide] = ["roads", "shapes", "guide"].map(stored);
        let zipped = miniz_oxide::deflate::compress_to_vec(&guide, 9);
        [roads.len(), lines.len(), zipped.len()].into_iter().zip(&mut sizes).for_each(|(n, s)| s.push(n));
    }
<<<<<<< HEAD
    let Checked { odd_turns, odd_shapes, points, memory, guide: raw, text, ways, things, nowhere } = all;
    println!("every bit of every road and junction is the same, read back from the pack");
    println!("junctions with turns that the rules don't give: {odd_turns}");
    println!("{points} points between junctions; ends of shapes that aren't at their junction: {odd_shapes}");
=======
    let Checked { odd_turns, moved, points, memory, guide: raw, text, ways, things, nowhere } = all;
    println!("every bit of every road and junction but their positions is the same, read back from the pack");
    println!("junctions with turns that the rules don't give: {odd_turns}");
    println!("{points} points between junctions, the same as Valhalla's");
    println!("{}", moved.report());
>>>>>>> t3/search-small-tables
    println!("roads that leave the box: {nowhere}");

    let packed: Vec<_> =
        (0..c.blocks()).map(|b| (c.key(b), store.stored("roads", c.key(b)).unwrap().unwrap())).collect();
    let start = cpu();
    let mut read = 0;
    for _ in 0..5 {
        for (key, bytes) in &packed {
            read += block::decode(&store.d, &t.roads, *key, bytes).unwrap().edges.len();
        }
    }
    let spent = (cpu() - start) / 5;
    assert_eq!(read, 5 * g.edges.len());

    println!("\nbits per directed edge");
    report(CONTEXT_NAMES, &t.counters[0], &t.roads, edges);
    report(shapes::CONTEXT_NAMES, &t.counters[1], &t.shapes, edges);
    let per = |n: usize| n as f64 / edges;
    let [roads, lines, guides] = [0, 1, 2].map(|k| sizes[k].iter().sum::<usize>());
    println!("blocks {roads} B, {:.3} B per directed edge", per(roads));
    println!("shapes {lines} B, {:.3} B per directed edge", per(lines));
    println!(
<<<<<<< HEAD
        "names, signs, limits {guides} B deflated, {:.3} B per directed edge ({raw} B raw, {text} B of it text; {ways} ways, {things} signs, lanes, limits)",
=======
        "names, signs, lanes {guides} B deflated, {:.3} B per directed edge ({raw} B raw, {text} B of it text; {ways} ways, {things} signs, lanes)",
>>>>>>> t3/search-small-tables
        per(guides)
    );
    let shared = [block::shared_to_bytes(&c.d, &t.roads), t.shapes.to_bytes()];
    let small = shared.each_ref().map(|b| miniz_oxide::deflate::compress_to_vec(b, 9).len());
    println!("shared: {} + {} B, deflated {} + {} B", shared[0].len(), shared[1].len(), small[0], small[1]);
    println!("the pack {} B, {:.3} B per directed edge", bytes.len(), per(bytes.len()));
    sizes[0].sort_unstable();
    println!(
        "a block: {} B stored in the middle, {} B at most, {} B in memory on average",
        sizes[0][c.blocks() / 2],
        sizes[0][c.blocks() - 1],
        memory / c.blocks()
    );
    println!(
        "decoding: {:.0} ns per directed edge, {:.0} µs per block",
        spent.as_nanos() as f64 / edges,
        spent.as_micros() as f64 / c.blocks() as f64
    );
    if let Some(n) = option("--routes") {
        let (from, to) = n.split_once('-').unwrap_or(("0", n));
        let which = from.parse().unwrap()..to.parse().unwrap();
<<<<<<< HEAD
        compare::run(&a, &g, &o, &store, bbox, which, option("--host").unwrap_or("localhost:8002"));
=======
        let tight = args.iter().any(|a| a == "--tight");
        compare::run(&a, &g, &o, &store, bbox, which, tight, option("--host").unwrap_or("localhost:8002"));
>>>>>>> t3/search-small-tables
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
