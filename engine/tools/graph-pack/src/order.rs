//! Which junctions make a block: quadtree cells of at most `max` junctions, in web mercator. A cell is cut where
//! it holds more, so the cut follows from the data alone and an updated file can equal a rebuilt one.

use crate::valhalla::{Graph, NONE};
use owm_graph::block::walk;

/// Web mercator as two 32-bit numbers, x to the east and y to the south.
pub fn mercator(lon: i32, lat: i32) -> (u32, u32) {
    let x = (f64::from(lon) * 1e-7 + 180.0) / 360.0;
    let s = (f64::from(lat) * 1e-7).to_radians().sin();
    let y = 0.5 - ((1.0 + s) / (1.0 - s)).ln() / (4.0 * std::f64::consts::PI);
    let f = |v: f64| (v * 4294967296.0).clamp(0.0, 4294967295.0) as u32;
    (f(x), f(y))
}

pub fn morton(x: u32, y: u32) -> u64 {
    let spread = |v: u32| {
        let mut v = u64::from(v);
        v = (v | v << 16) & 0x0000_ffff_0000_ffff;
        v = (v | v << 8) & 0x00ff_00ff_00ff_00ff;
        v = (v | v << 4) & 0x0f0f_0f0f_0f0f_0f0f;
        v = (v | v << 2) & 0x3333_3333_3333_3333;
        (v | v << 1) & 0x5555_5555_5555_5555
    };
    spread(x) | spread(y) << 1
}

pub struct Order {
    /// New position -> node of the graph
    pub nodes: Vec<u32>,
    /// First new position of each block, and the end.
    pub blocks: Vec<u32>,
    /// Graph node -> new position
    pub position: Vec<u32>,
    /// New position -> block
    pub block_of: Vec<u32>,
}

pub fn order(g: &Graph, max: usize) -> Order {
    let code: Vec<u64> = g
        .nodes
        .iter()
        .map(|n| {
            let (x, y) = mercator(n.lon, n.lat);
            morton(x, y)
        })
        .collect();
    let mut nodes: Vec<u32> = (0..g.nodes.len() as u32).collect();
    nodes.sort_by_key(|&n| (code[n as usize], n));
    let mut blocks = vec![];
    let mut todo = vec![(0usize, nodes.len(), 0u32)];
    while let Some((a, b, z)) = todo.pop() {
        if a == b {
            continue;
        }
        if b - a <= max || z == 32 {
            blocks.push(a as u32);
            continue;
        }
        let quarter = |n: u32| (code[n as usize] >> (62 - 2 * z)) & 3;
        let cuts: [usize; 5] =
            std::array::from_fn(|q| a + nodes[a..b].partition_point(|&n| quarter(n) < q as u64));
        todo.extend((0..4).rev().map(|q| (cuts[q], cuts[q + 1], z + 1)));
    }
    blocks.push(nodes.len() as u32);
    // inside a block: the walk along the roads
    let mut position = vec![NONE; nodes.len()];
    let mut block_of = vec![0u32; nodes.len()];
    for (b, w) in blocks.windows(2).enumerate() {
        let cell = nodes[w[0] as usize..w[1] as usize].to_vec();
        for (k, &n) in cell.iter().enumerate() {
            position[n as usize] = w[0] + k as u32;
        }
        let order = walk(cell.len() as u32, |k| {
            g.out(cell[k as usize] as usize).iter().filter_map(|e| {
                let p = if e.to == NONE { NONE } else { position[e.to as usize] };
                (p >= w[0] && p < w[1]).then(|| p - w[0])
            })
        });
        for (k, &c) in order.iter().enumerate() {
            nodes[w[0] as usize + k] = cell[c as usize];
            block_of[w[0] as usize + k] = b as u32;
        }
        // positions of junctions in later blocks are still unset or their own: set these for good
        for (k, &c) in order.iter().enumerate() {
            position[cell[c as usize] as usize] = w[0] + k as u32;
        }
    }
    Order { nodes, blocks, position, block_of }
}
