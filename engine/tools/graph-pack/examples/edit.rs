//! How many blocks change when a road does: takes single random roads out of a graph, packs it again with the same
//! tables, and counts the blocks whose bytes differ. Nothing but the road's own block (or both, if it leads from
//! one into the other) should, except where a cell splits or joins.
//!   edit <valhalla_tiles.tar> <west,south,east,north> [how many roads: 10] [first one: 0]

use graph_pack::convert::{Converter, More};
use graph_pack::order::order;
use graph_pack::pack::train;
use graph_pack::valhalla::{Archive, Graph, NONE};
use owm_graph::rans::Tables;
use owm_graph::{block, shapes};
use owm_store::cell::Key;
use std::collections::BTreeMap;

const PER_BLOCK: usize = 1024;

/// Every block's three parts.
fn blocks(a: &Archive, g: &Graph, c: &Converter, t: [&Tables; 2]) -> BTreeMap<Key, [Vec<u8>; 3]> {
    let more = More::new(a, g);
    (0..c.blocks())
        .map(|b| {
            let mut x = c.block(b);
            let mut s = c.shapes(a, b, &x, &mut 0);
            let guide = c.guide(a, &more, b, &x).to_bytes();
            let lines = shapes::encode(&x, t[1], &mut s).unwrap();
            (c.key(b), [block::encode(&c.d, t[0], &mut x).unwrap(), lines, guide])
        })
        .collect()
}

/// The graph without a road, in both directions.
fn without(g: &Graph, road: u32) -> Graph {
    let gone = [road, g.edges[road as usize].opposite];
    let kept: Vec<u32> = (0..g.edges.len() as u32).filter(|k| !gone.contains(k)).collect();
    let now = |k: u32| if k == NONE { NONE } else { kept.partition_point(|&x| x < k) as u32 };
    let edges = kept.iter().map(|&k| g.edges[k as usize]);
    let edges = edges.map(|e| graph_pack::valhalla::Edge { opposite: now(e.opposite), ..e }).collect();
    let mut nodes = g.nodes.clone();
    for n in &mut nodes {
        (n.first, n.count) = (now(n.first), now(n.first + n.count) - now(n.first));
    }
    Graph { own: nodes.len(), nodes, edges, shortcuts: 0, oddities: Vec::new() }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let number = |i: usize, default: u64| args.get(i).map_or(default, |v| v.parse().unwrap());
    let bbox: Vec<f64> = args[2].split(',').map(|v| v.parse().unwrap()).collect();
    let file = std::fs::File::open(&args[1]).unwrap();
    let map = unsafe { memmap2::Mmap::map(&file).unwrap() };
    let a = Archive::new(&map);
    let g = Graph::read(&a, bbox.try_into().unwrap());
    let o = order(&g, PER_BLOCK);
    let c = Converter::new(&a, &g, &o, 4096);
    let t = train(&a, &c);
    let tables = [&t.roads, &t.shapes];
    let before = blocks(&a, &g, &c, tables);
    println!("{} blocks", before.len());
    let first = number(4, 0);
    let block = |n: usize| o.block_of[o.position[n] as usize];
    // roads inside a block, and between two
    let mut roads = [Vec::new(), Vec::new()];
    for n in 0..g.nodes.len() {
        for (k, e) in (g.nodes[n].first..).zip(g.out(n)).filter(|x| x.1.opposite != NONE) {
            roads[usize::from(block(n) != block(e.to as usize))].push(k);
        }
    }
    println!("{} of {} directed roads lead into another block", roads[1].len(), g.edges.len());
    for i in first..first + number(3, 10) {
        let crosses = i % 2 == 1;
        let some = &roads[usize::from(crosses)];
        let road = some[((i + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 20) as usize % some.len()] as usize;
        let h = without(&g, road as u32);
        let p = order(&h, PER_BLOCK);
        let after = blocks(&a, &h, &Converter::with(&a, &h, &p, c.d.clone()), tables);
        assert!(after.keys().eq(before.keys()));
        let changed = |part: usize| before.iter().filter(|(k, x)| after[k][part] != x[part]).count();
        println!(
            "road {road}{}: {} blocks of roads changed, {} of shapes, {} of names",
            if crosses { " between two blocks" } else { "" },
            changed(0),
            changed(1),
            changed(2)
        );
    }
}
