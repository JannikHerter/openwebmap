//! Which junctions make a block: quadtree cells of at most `max` junctions, in web mercator. A cell is cut where
//! it holds more, so the cut follows from the data alone and an updated file can equal a rebuilt one.

use crate::valhalla::{Graph, NONE, Node};
use owm_graph::block::walk;
use owm_store::cell::{self, Key, LEVELS};

pub struct Order {
    /// New position -> node of the graph
    pub nodes: Vec<u32>,
    /// First new position of each block, and the end.
    pub blocks: Vec<u32>,
    /// The blocks' cells, ascending.
    pub keys: Vec<Key>,
    /// Graph node -> new position, `NONE` for those that aren't the graph's own
    pub position: Vec<u32>,
    /// New position -> block
    pub block_of: Vec<u32>,
    /// The cells of the junctions that aren't the graph's own, 0 if nobody knows.
    beyond: Vec<Key>,
}

impl Order {
    /// The cell of a graph's node.
    pub fn cell(&self, node: u32) -> Key {
        match self.position[node as usize] {
            NONE => self.beyond[node as usize - self.nodes.len()],
            p => self.keys[self.block_of[p as usize] as usize],
        }
    }
}

pub fn code(p: (i32, i32)) -> u64 {
    let (x, y) = cell::mercator(p.0, p.1);
    cell::morton(x, y)
}

/// Cuts cells until each has at most `max` of the junctions, whose ascending codes these are. Where each cell
/// starts, and its key; none for empty ones.
pub fn cut(codes: &[u64], roots: &[Key], max: usize) -> Vec<(usize, Key)> {
    let mut out = vec![];
    for &root in roots {
        let codes_of = |key: Key| {
            let half = key & key.wrapping_neg();
            codes.partition_point(|&c| c < key - half)..codes.partition_point(|&c| c <= key + (half - 1))
        };
        let all = codes_of(root);
        let mut todo = vec![(all.start, all.end, cell::level(root))];
        while let Some((a, b, z)) = todo.pop() {
            if a == b {
                continue;
            }
            if b - a <= max || z == LEVELS {
                out.push((a, cell::around(codes[a], z)));
                continue;
            }
            let quarter = |c: u64| (c >> (62 - 2 * z)) & 3;
            let cuts: [usize; 5] =
                std::array::from_fn(|q| a + codes[a..b].partition_point(|&c| quarter(c) < q as u64));
            todo.extend((0..4).rev().map(|q| (cuts[q], cuts[q + 1], z + 1)));
        }
    }
    out
}

pub fn order(g: &Graph, max: usize) -> Order {
    order_area(g, &[WORLD], max, |_| 0)
}

/// The key of the whole plane.
pub const WORLD: Key = 1 << 63;

/// The order of a part of a larger graph: the cells inside `roots`. `beyond` knows the cell of a junction that
/// isn't the graph's own, 0 if it has none.
pub fn order_area(g: &Graph, roots: &[Key], max: usize, beyond: impl Fn(&Node) -> Key) -> Order {
    let code: Vec<u64> = g.nodes.iter().map(|n| code((n.lon, n.lat))).collect();
    let mut nodes: Vec<u32> = (0..g.own as u32).collect();
    nodes.sort_by_key(|&n| (code[n as usize], n));
    let sorted: Vec<u64> = nodes.iter().map(|&n| code[n as usize]).collect();
    let (mut blocks, keys): (Vec<u32>, Vec<Key>) =
        cut(&sorted, roots, max).into_iter().map(|(at, key)| (at as u32, key)).unzip();
    blocks.push(nodes.len() as u32);
    let beyond = g.nodes[g.own..].iter().map(beyond).collect();
    // inside a block: the walk along the roads
    let mut position = vec![NONE; g.nodes.len()];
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
    Order { nodes, blocks, keys, position, block_of, beyond }
}

/// The cell that has a code, 0 if none does.
pub fn find(cells: &[Key], code: u64) -> Key {
    // (a code lies between the smallest and the largest key inside its cell, and may equal the first)
    let k = cells.partition_point(|&key| key <= code);
    let has = |key: &&Key| cell::around(code, cell::level(**key)) == **key;
    cells[k.saturating_sub(1)..(k + 1).min(cells.len())].iter().find(has).copied().unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_is_cut_like_the_whole() {
        let mut seed = 7u64;
        let mut codes: Vec<u64> = (0..20_000)
            .map(|k| {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                // half of them close together
                cell::morton((seed >> 32) as u32 >> (k % 2 * 9), seed as u32 >> (k % 2 * 9))
            })
            .collect();
        codes.sort_unstable();
        let whole = cut(&codes, &[WORLD], 50);
        let roots: Vec<Key> = cut(&codes, &[WORLD], 3_000).into_iter().map(|x| x.1).collect();
        assert!(roots.len() > 5);
        assert_eq!(cut(&codes, &roots, 50), whole);
        let keys: Vec<Key> = whole.iter().map(|x| x.1).collect();
        assert!(keys.is_sorted());
        for (k, &code) in codes.iter().enumerate() {
            let cell = whole.partition_point(|x| x.0 <= k) - 1;
            assert_eq!(find(&keys, code), keys[cell]);
        }
        assert_eq!(find(&keys[..1], u64::MAX), 0);
        assert_eq!(find(&[], 0), 0);
    }
}
