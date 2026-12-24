//! Cuts the stops into a binary tree of cells where few lines cross (inertial flow).

use std::collections::{HashMap, VecDeque};

use crate::curve_order;
use crate::model::Timetable;
use crate::walks::Walks;

/// Leaf cell per stop; the cell on level `l` (leaf = 0) is `leaf >> l`.
pub struct Cells {
    pub leaf: Vec<u32>,
    /// number of binary cuts; level `depth` is everything
    pub depth: u32,
}

/// Goes by all days of the timetable: a stop without service on the days looked at would land in some cell, away from
/// the stops one walks to from it. A stop without any lies where its neighbours do: tomorrow's timetable, or an extra train, may use it.
pub fn cut(tt: &Timetable, walks: &Walks, depth: u32) -> Cells {
    let n = tt.stops.len();
    let mut edges: HashMap<(u32, u32), u32> = HashMap::new();
    let mut add = |a: u32, b: u32, w: u32| {
        if a != b {
            *edges.entry((a.min(b), a.max(b))).or_default() += w;
        }
    };
    let mut weight = vec![0u64; n];
    let mut runs = vec![0u32; tt.patterns.len()];
    let mut days = 0;
    for t in &tt.trips {
        runs[t.pattern as usize] += t.days.count_ones();
        days |= t.days;
    }
    for (p, runs) in tt.patterns.iter().zip(runs) {
        for s in &p.stops {
            weight[*s as usize] += 1;
        }
        for w in p.stops.windows(2) {
            add(w[0], w[1], 4 + (runs / days.count_ones()).min(200) / 8);
        }
    }
    // a cut walk would make every departure on both sides an entry of its own
    walks.1.iter().for_each(|(a, b, _)| add(*a, *b, 100_000));
    let list: Vec<((u32, u32), u32)> = edges.into_iter().collect();
    let mut adj: Vec<Vec<(u32, u32)>> = vec![Vec::new(); n];
    for ((a, b), w) in list {
        adj[a as usize].push((b, w));
        adj[b as usize].push((a, w));
    }
    adj.iter_mut().for_each(|a| a.sort_unstable());
    let served: Vec<u32> = (0..n as u32).filter(|s| weight[*s as usize] > 0).collect();
    let mut leaf = vec![0u32; n];
    let mut sets = vec![served];
    for _ in 0..depth {
        let halves: Vec<(Vec<u32>, Vec<u32>)> = std::thread::scope(|sc| {
            let chunk = sets.len().div_ceil(3);
            let jobs: Vec<_> = sets
                .chunks(chunk)
                .map(|c| {
                    let (adj, weight) = (&adj, &weight);
                    sc.spawn(move || c.iter().map(|s| halve(tt, adj, weight, s)).collect::<Vec<_>>())
                })
                .collect();
            jobs.into_iter().flat_map(|j| j.join().unwrap()).collect()
        });
        sets = halves.into_iter().flat_map(|(a, b)| [a, b]).collect();
    }
    for (i, s) in sets.iter().enumerate() {
        s.iter().for_each(|s| leaf[*s as usize] = i as u32);
    }
    let curve = curve_order(tt);
    let mut along: Vec<usize> = (0..n).collect();
    along.sort_unstable_by_key(|s| curve[*s]);
    let mut last = along.iter().find(|s| weight[**s] > 0).map_or(0, |s| leaf[*s]);
    for s in along {
        if weight[s] == 0 {
            leaf[s] = last;
        }
        last = leaf[s];
    }
    // another platform of a station
    for (idle, to, _) in &walks.2 {
        leaf[*idle as usize] = leaf[*to as usize];
    }
    Cells { leaf, depth }
}

fn halve(tt: &Timetable, adj: &[Vec<(u32, u32)>], weight: &[u64], set: &[u32]) -> (Vec<u32>, Vec<u32>) {
    if set.len() < 2 {
        return (set.to_vec(), Vec::new());
    }
    let total: u64 = set.iter().map(|s| weight[*s as usize]).sum();
    let local: HashMap<u32, u32> = set.iter().enumerate().map(|(i, s)| (*s, i as u32)).collect();
    let mut best: Option<(f64, Vec<bool>)> = None;
    for dir in [(1.0, 0.0), (0.0, 1.0), (0.7, 0.7), (0.7, -0.7)] {
        let place = |s: u32| {
            let s = &tt.stops[s as usize];
            s.lon * s.lat.to_radians().cos() * dir.0 + s.lat * dir.1
        };
        let mut order: Vec<u32> = (0..set.len() as u32).collect();
        order.sort_by(|a, b| place(set[*a as usize]).total_cmp(&place(set[*b as usize])).then(a.cmp(b)));
        // 0 free, 1 source, 2 sink
        let mut side = vec![0u8; set.len()];
        let mut sum = 0;
        for i in &order {
            sum += weight[set[*i as usize] as usize];
            if sum * 100 > total * 30 {
                break;
            }
            side[*i as usize] = 1;
        }
        sum = 0;
        for i in order.iter().rev() {
            sum += weight[set[*i as usize] as usize];
            if sum * 100 > total * 30 || side[*i as usize] == 1 {
                break;
            }
            side[*i as usize] = 2;
        }
        side[order[0] as usize] = 1;
        side[order[order.len() - 1] as usize] = 2;
        let (flow, left) = min_cut(set, adj, &local, &side);
        let a: u64 = set.iter().zip(&left).filter(|x| *x.1).map(|x| weight[*x.0 as usize]).sum();
        let score = (flow as f64 + 1.0) / a.min(total - a).max(1) as f64;
        if best.as_ref().is_none_or(|b| score < b.0) {
            best = Some((score, left));
        }
    }
    let left = best.unwrap().1;
    let pick = |want: bool| set.iter().zip(&left).filter(|x| *x.1 == want).map(|x| *x.0).collect();
    (pick(true), pick(false))
}

/// Dinic from all sources to all sinks; the source side of a smallest cut.
fn min_cut(set: &[u32], adj: &[Vec<(u32, u32)>], local: &HashMap<u32, u32>, side: &[u8]) -> (u64, Vec<bool>) {
    let n = set.len();
    let mut first = Vec::with_capacity(n + 1);
    let (mut to, mut cap) = (Vec::new(), Vec::new());
    for s in set {
        first.push(to.len());
        for (t, w) in &adj[*s as usize] {
            if let Some(t) = local.get(t) {
                to.push(*t);
                cap.push(*w);
            }
        }
    }
    first.push(to.len());
    let back: Vec<usize> = (0..n)
        .flat_map(|v| (first[v]..first[v + 1]).map(move |e| (v, e)))
        .map(|(v, e)| {
            let u = to[e] as usize;
            // lists are in the order of the global numbers, and so are the local ones only if set is sorted
            (first[u]..first[u + 1]).find(|r| to[*r] as usize == v).unwrap()
        })
        .collect();
    let mut flow = 0u64;
    let mut dist = vec![u32::MAX; n];
    loop {
        dist.fill(u32::MAX);
        let mut q: VecDeque<usize> = (0..n).filter(|v| side[*v] == 1).collect();
        q.iter().for_each(|v| dist[*v] = 0);
        let mut reached = false;
        while let Some(v) = q.pop_front() {
            if side[v] == 2 {
                reached = true;
                continue;
            }
            for e in first[v]..first[v + 1] {
                let u = to[e] as usize;
                if cap[e] > 0 && dist[u] == u32::MAX {
                    dist[u] = dist[v] + 1;
                    q.push_back(u);
                }
            }
        }
        if !reached {
            return (flow, dist.iter().map(|d| *d != u32::MAX).collect());
        }
        let mut next = first.clone();
        for s in (0..n).filter(|v| side[*v] == 1) {
            let mut path: Vec<usize> = Vec::new();
            let mut v = s;
            loop {
                if side[v] == 2 {
                    let f = path.iter().map(|e| cap[*e]).min().unwrap();
                    flow += f as u64;
                    let mut cutoff = 0;
                    for (i, e) in path.iter().enumerate().rev() {
                        cap[*e] -= f;
                        cap[back[*e]] += f;
                        if cap[*e] == 0 {
                            cutoff = i;
                        }
                    }
                    path.truncate(cutoff);
                    v = path.last().map_or(s, |e| to[*e] as usize);
                    continue;
                }
                let e = next[v];
                if e == first[v + 1] {
                    let Some(e) = path.pop() else { break };
                    let u = to[back[e]] as usize;
                    next[u] += 1;
                    v = u;
                } else if cap[e] > 0 && dist[to[e] as usize] == dist[v] + 1 {
                    path.push(e);
                    v = to[e] as usize;
                } else {
                    next[v] += 1;
                }
            }
        }
    }
}
