//! Makes the engine's road graph from a Valhalla graph, and checks that nothing was lost.
//!   graph-pack <valhalla_tiles.tar> <west,south,east,north> [junctions per block]

mod convert;
mod order;
mod valhalla;

use owm_graph::block::{self, CONTEXT_NAMES, CONTEXTS};
use owm_graph::rans::{Counter, Tables};
use valhalla::{Archive, Graph};

/// CPU time of this thread: the clock on the wall says little on a busy machine.
fn cpu() -> std::time::Duration {
    let mut t = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut t) };
    std::time::Duration::new(t.tv_sec as u64, t.tv_nsec as u32)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let bbox: Vec<f64> = args[2].split(',').map(|v| v.parse().unwrap()).collect();
    let max: usize = args.get(3).map_or(512, |v| v.parse().unwrap());
    let file = std::fs::File::open(&args[1]).unwrap();
    let map = unsafe { memmap2::Mmap::map(&file).unwrap() };
    let a = Archive::new(&map);
    let g = Graph::read(&a, bbox.try_into().unwrap());
    let edges = g.edges.len() as f64;
    println!("{} junctions, {} directed edges, without {} shortcuts", g.nodes.len(), g.edges.len(), g.shortcuts);
    for (what, n) in g.oddities.iter().filter(|x| x.1 > 0) {
        println!("  {what}: {n}");
    }
    let o = order::order(&g, max);
    let c = convert::Converter::new(&a, &g, &o);
    println!("{} blocks of at most {max} junctions, {} kinds of ways, {} rare combinations", c.blocks(), c.d.ways.len(), c.d.rare.len());

    let mut counter = Counter::new(CONTEXTS);
    let mut odd = 0;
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
    }
    println!("{why:?}");
    let tables = Tables::train(&counter);
    println!("junctions with turns that the rules don't give: {odd}");
    let (mut core, mut border) = (0, 0);
    let mut packed = Vec::new();
    for b in 0..c.blocks() {
        let mut x = c.block(b);
        let bytes = block::encode(&c.d, &tables, &mut x).unwrap();
        core += bytes.len();
        border += block::encode_border(&x.border, |n| o.blocks[n as usize + 1] - o.blocks[n as usize]).len();
        let mut y = block::decode(&c.d, &tables, &bytes).unwrap_or_else(|e| panic!("block {b}: {e}"));
        y.border = x.border.clone();
        c.check(b, &y).unwrap();
        assert!(x == y, "block {b} differs");
        packed.push(bytes);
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
    for (i, &(name, from)) in CONTEXT_NAMES.iter().enumerate() {
        let to = CONTEXT_NAMES.get(i + 1).map_or(CONTEXTS, |x| x.1);
        let mut sum = 0.0;
        for k in from..to {
            let counts = &counter.counts[k];
            sum += (0..256).filter(|&v| counts[v] > 0).map(|v| counts[v] as f64 * tables.cost(k, v)).sum::<f64>();
            sum += counter.raw_bits[k] as f64;
        }
        println!("  {name:32} {:7.3}", sum / edges);
    }
    let per = |n: usize| n as f64 / edges;
    println!("blocks {core} B, {:.3} B per directed edge; borders {border} B, {:.3}", per(core), per(border));
    println!("tables {} B, ways {} B", tables.to_bytes().len(), c.d.ways.len() * 48);
    println!("decoding: {:.0} ns per directed edge, {:.0} µs per block", spent.as_nanos() as f64 / edges, spent.as_micros() as f64 / c.blocks() as f64);
}
