//! Joins the lines with the same attributes in a tile, so that a road is one long line with room for its name.
//!
//! Ported from Planetiler's LoopLineMerger.java (Apache License 2.0, https://github.com/onthegomap/planetiler,
//! see `LICENSE-planetiler`), in whole numbers and with an order for everything the original leaves open.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BinaryHeap, HashMap};

use crate::geometry;
use crate::mvt::Point;
use crate::tile::{point, world};

/// In steps of the tile's grid.
#[derive(Clone, Copy)]
pub struct Rules {
    /// Shorter lines are left out in the end, and of two ways around a loop that is shorter the longer one.
    pub min_length: f64,
    /// Shorter ends that hang off a line are left out.
    pub min_stub: f64,
    pub tolerance: f64,
}

/// A line between two nodes, in one direction. It and its reverse are neighbours in `Net::halves`: the even one
/// is the line as it came.
struct Half {
    from: usize,
    to: usize,
    length: f64,
    path: Vec<Point>,
    removed: bool,
}

struct Node {
    at: Point,
    /// The halves that start here.
    halves: Vec<usize>,
}

#[derive(Default)]
struct Net {
    nodes: Vec<Node>,
    halves: Vec<Half>,
}

/// The lines, joined: where two ends meet, and through larger junctions the two that go on straightest.
pub fn join(lines: &[Vec<Point>], rules: Rules) -> Vec<Vec<Point>> {
    let mut net = Net::new(lines);
    net.join_all_pairs();
    if rules.min_length > 0.0 {
        net.break_loops(rules.min_length);
        net.join_all_pairs();
    }
    if rules.min_stub > 0.0 {
        net.remove_stubs(rules.min_stub);
    }
    net.simplify(rules.tolerance);
    net.remove_doubles();
    net.join_all_pairs();
    net.join_straight();
    net.join_all_pairs();
    let long = |h: &&usize| h.is_multiple_of(2) && net.halves[**h].length >= rules.min_length;
    net.nodes.iter().flat_map(|n| n.halves.iter().filter(long)).map(|h| net.halves[*h].path.clone()).collect()
}

fn length(path: &[Point]) -> f64 {
    path.windows(2).map(|s| distance(s[0], s[1])).sum()
}

fn distance(a: Point, b: Point) -> f64 {
    let (dx, dy) = ((a.0 - b.0) as f64, (a.1 - b.1) as f64);
    (dx * dx + dy * dy).sqrt()
}

impl Net {
    /// Lines are cut wherever another one has a corner too.
    fn new(lines: &[Vec<Point>]) -> Net {
        let mut times: HashMap<Point, u32> = HashMap::new();
        lines.iter().flatten().for_each(|p| *times.entry(*p).or_default() += 1);
        let mut net = Net::default();
        let mut nodes: BTreeMap<Point, usize> = BTreeMap::new();
        for line in lines.iter().filter(|l| l.len() >= 2) {
            let mut start = 0;
            for at in 1..line.len() {
                if at < line.len() - 1 && times[&line[at]] < 2 {
                    continue;
                }
                let path = line[start..=at].to_vec();
                start = at;
                let mut node = |at: Point| {
                    *nodes.entry(at).or_insert_with(|| {
                        net.nodes.push(Node { at, halves: Vec::new() });
                        net.nodes.len() - 1
                    })
                };
                let (from, to) = (node(path[0]), node(path[path.len() - 1]));
                let length = length(&path);
                net.add(from, to, path, length);
            }
        }
        net
    }

    fn add(&mut self, from: usize, to: usize, path: Vec<Point>, length: f64) -> usize {
        let half = self.halves.len();
        let back = path.iter().rev().copied().collect();
        self.halves.push(Half { from, to, length, path, removed: false });
        self.halves.push(Half { from: to, to: from, length, path: back, removed: false });
        self.attach(from, half);
        if from != to {
            self.attach(to, half + 1);
        }
        half
    }

    /// Unless the same line is there already.
    fn attach(&mut self, node: usize, half: usize) {
        let same = |other: &usize| self.halves[*other].path == self.halves[half].path;
        if !self.nodes[node].halves.iter().any(same) {
            self.nodes[node].halves.push(half);
        }
    }

    fn detach(&mut self, node: usize, half: usize) {
        self.nodes[node].halves.retain(|h| *h != half);
    }

    fn remove(&mut self, half: usize) {
        let Half { from, to, removed, .. } = self.halves[half];
        if !removed {
            self.detach(from, half);
            self.detach(to, half ^ 1);
            self.halves[half].removed = true;
        }
    }

    fn is_loop(&self, half: usize) -> bool {
        self.halves[half].from == self.halves[half].to
    }

    fn join_all_pairs(&mut self) {
        for node in 0..self.nodes.len() {
            self.join_pair(node);
        }
    }

    /// If exactly two lines meet here.
    fn join_pair(&mut self, node: usize) -> Option<usize> {
        match self.nodes[node].halves[..] {
            [a, b] if !self.is_loop(a) && !self.is_loop(b) => Some(self.join_two(node, a, b)),
            _ => None,
        }
    }

    fn join_two(&mut self, node: usize, one: usize, other: usize) -> usize {
        // a line that came into this node goes on in its direction
        let (a, b) = if one.is_multiple_of(2) { (other, one) } else { (one, other) };
        self.detach(node, a);
        self.detach(node, b);
        let mut path: Vec<Point> = self.halves[a].path.iter().rev().copied().collect();
        path.extend(&self.halves[b].path[1..]);
        let (from, to) = (self.halves[a].to, self.halves[b].to);
        self.detach(from, a ^ 1);
        self.detach(to, b ^ 1);
        self.add(from, to, path, self.halves[a].length + self.halves[b].length)
    }

    /// Of several ways between two nodes that are shorter than `limit` together only the shortest stays.
    fn break_loops(&mut self, limit: f64) {
        for node in 0..self.nodes.len() {
            if self.nodes[node].halves.len() < 2 {
                continue;
            }
            for current in self.nodes[node].halves.clone() {
                if !self.nodes[node].halves.contains(&current) {
                    continue;
                }
                let (from, to) = (self.halves[current].from, self.halves[current].to);
                let mut loops: Vec<(f64, usize)> = Vec::new();
                for &other in self.nodes[node].halves.iter().filter(|h| self.halves[**h].length <= limit) {
                    let Half { length, to: start, .. } = self.halves[other];
                    if let Some(rest) = self.shortest(start, to, from, limit - length)
                        && length + rest <= limit
                    {
                        loops.push((length + rest, other));
                    }
                }
                let shortest = loops.iter().copied().reduce(|a, b| if b.0 < a.0 { b } else { a });
                for (_, half) in loops.into_iter().filter(|l| Some(*l) != shortest) {
                    self.remove(half);
                }
            }
        }
    }

    /// The length of the shortest way from `start` to `end` that isn't through `without`, if it is at most `limit`.
    fn shortest(&self, start: usize, end: usize, without: usize, limit: f64) -> Option<f64> {
        if start == without {
            return None;
        }
        // lengths as whole numbers for the queue: positive floats have the order of their bits
        let mut queue = BinaryHeap::from([(Reverse(0f64.to_bits()), start)]);
        let mut best: BTreeMap<usize, f64> = BTreeMap::new();
        while let Some((Reverse(length), node)) = queue.pop() {
            let length = f64::from_bits(length);
            if node == end {
                return Some(length);
            }
            for &half in &self.nodes[node].halves {
                let (next, length) = (self.halves[half].to, length + self.halves[half].length);
                let at_least = length + distance(self.nodes[next].at, self.nodes[end].at);
                if next != without && at_least <= limit && best.get(&next).is_none_or(|b| length < *b) {
                    best.insert(next, length);
                    queue.push((Reverse(length.to_bits()), next));
                }
            }
        }
        None
    }

    fn is_stub(&self, half: usize, limit: f64) -> bool {
        let h = &self.halves[half];
        let alone = |node: usize| self.nodes[node].halves.len() == 1;
        !h.removed && h.length < limit && (alone(h.from) || alone(h.to) || self.is_loop(half))
    }

    fn remove_stubs(&mut self, limit: f64) {
        let key = |net: &Net, half: usize| (Reverse(net.halves[half].length.to_bits()), Reverse(half));
        let stubs = self.nodes.iter().flat_map(|n| &n.halves).filter(|h| self.is_stub(**h, limit));
        let mut queue: BinaryHeap<_> = stubs.map(|h| key(self, *h)).collect();
        while let Some((_, Reverse(half))) = queue.pop() {
            if self.halves[half].removed {
                continue;
            }
            if self.is_stub(half, limit) {
                self.remove(half);
            }
            let (from, to) = (self.halves[half].from, self.halves[half].to);
            for node in if from == to { vec![from] } else { vec![from, to] } {
                if let Some(joined) = self.join_pair(node) {
                    queue.push(key(self, joined));
                }
                if let [other] = self.nodes[node].halves[..]
                    && self.is_stub(other, limit)
                {
                    queue.push(key(self, other));
                }
            }
        }
    }

    /// Between the nodes, so that what is connected stays so.
    fn simplify(&mut self, tolerance: f64) {
        let lines: Vec<usize> =
            self.nodes.iter().flat_map(|n| &n.halves).copied().filter(|h| h.is_multiple_of(2)).collect();
        for half in lines {
            let path: Vec<_> = self.halves[half].path.iter().map(world).collect();
            let path: Vec<Point> = geometry::simplify(&path, tolerance).iter().map(point).collect();
            let gone = path.len() < 2 || (path.len() == 2 && path[0] == path[1]);
            self.halves[half + 1].path = path.iter().rev().copied().collect();
            self.halves[half].path = path;
            if gone {
                self.remove(half);
            }
        }
    }

    fn remove_doubles(&mut self) {
        for node in 0..self.nodes.len() {
            let halves = self.nodes[node].halves.clone();
            for (n, &half) in halves.iter().enumerate() {
                if halves[..n].iter().any(|h| self.halves[*h].path == self.halves[half].path) {
                    self.remove(half);
                }
            }
        }
    }

    /// At each junction the two lines that go on straightest, then the next two.
    fn join_straight(&mut self) {
        for node in 0..self.nodes.len() {
            let halves = self.nodes[node].halves.clone();
            let mut pairs: Vec<(f64, usize, usize)> = Vec::new();
            for (n, &a) in halves.iter().enumerate() {
                pairs.extend(halves[n + 1..].iter().map(|&b| (self.angle(a, b), a, b)));
            }
            pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut joined: Vec<usize> = Vec::new();
            for (_, a, b) in pairs.into_iter().rev() {
                if !joined.contains(&a) && !joined.contains(&b) {
                    self.join_two(node, a, b);
                    joined.extend([a, b]);
                }
            }
        }
    }

    /// Between two lines where they start: half a turn if one goes on as the other.
    fn angle(&self, a: usize, b: usize) -> f64 {
        use std::f64::consts::PI;
        let direction = |half: usize| {
            let path = &self.halves[half].path;
            libm::atan2((path[1].1 - path[0].1) as f64, (path[1].0 - path[0].0) as f64)
        };
        let turn = (direction(a) - direction(b)).abs();
        if turn > PI { 2.0 * PI - turn } else { turn }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RULES: Rules = Rules { min_length: 8.0, min_stub: 8.0, tolerance: 1.6 };

    #[test]
    fn lines_join_where_two_ends_meet() {
        let lines = [vec![(0, 0), (100, 50)], vec![(200, 0), (100, 50)]];
        assert_eq!(join(&lines, RULES), vec![vec![(0, 0), (100, 50), (200, 0)]]);
    }

    #[test]
    fn at_a_junction_the_straight_road_goes_on() {
        // the side road was cut out of the middle of the main one, and is no end of it
        let lines = [vec![(0, 0), (100, 0), (200, 3)], vec![(100, 0), (100, 90)]];
        let mut joined = join(&lines, RULES);
        joined.sort();
        assert_eq!(joined, vec![vec![(0, 0), (100, 0), (200, 3)], vec![(100, 0), (100, 90)]]);
    }

    #[test]
    fn hair_and_tiny_loops_go() {
        let lines = [
            vec![(0, 0), (100, 0), (104, 0), (200, 0)],
            vec![(100, 0), (100, 5)],
            vec![(100, 0), (102, 1), (104, 0)],
        ];
        assert_eq!(join(&lines, RULES), vec![vec![(0, 0), (200, 0)]]);
    }

    #[test]
    fn a_ring_stays_whole() {
        let ring = vec![(0, 0), (100, 0), (100, 100), (0, 100), (0, 0)];
        assert_eq!(join(std::slice::from_ref(&ring), RULES), vec![ring]);
    }
}
