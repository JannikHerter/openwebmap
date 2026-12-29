//! Nested dissection order: leaves and degree-2 nodes first, then the core by recursive
//! FlowCutter cuts from inertial (geographic) terminals.  order <dir> [threads] [directions]
use std::sync::{Condvar, Mutex};

/// A part of the core with its own node numbers.
pub struct Part {
    pub ids: Vec<u32>,
    pub first: Vec<u32>,
    pub head: Vec<u32>,
    pub lo: u32, // its ranks are lo..lo+n
}

struct Cutter<'a> {
    g: &'a Part,
    rev: &'a [u32],
    flow: Vec<i8>,
    mark: Vec<u8>, // 1 = source terminal, 2 = target terminal, 4 = source reachable, 8 = reaches target
    par: Vec<u32>,
}

/// One end of the flow: its terminals (closed: nothing beyond them has room left), and what can
/// be reached from them on top.
struct End {
    term: u8,
    bit: u8,
    sign: i8,
    terminals: usize,
    extra: Vec<u32>,
    cand: Vec<u32>, // nodes next to terminals, some may be reached by now
}

impl Cutter<'_> {
    fn arcs(&self, v: u32) -> std::ops::Range<usize> {
        self.g.first[v as usize] as usize..self.g.first[v as usize + 1] as usize
    }
    /// Extends what an end reaches from the nodes in `q` (already marked); stops at `stop`.
    fn grow(&mut self, q: &mut Vec<u32>, bit: u8, sign: i8, stop: u8) -> Option<u32> {
        let mut i = 0;
        while i < q.len() {
            let v = q[i];
            i += 1;
            for a in self.arcs(v) {
                let u = self.g.head[a];
                if self.mark[u as usize] & bit == 0 && self.flow[a] * sign < 1 {
                    self.mark[u as usize] |= bit;
                    self.par[u as usize] = a as u32;
                    q.push(u);
                    if self.mark[u as usize] & stop != 0 {
                        return Some(u);
                    }
                }
            }
        }
        None
    }
    fn close(&mut self, e: &mut End) {
        for &v in &e.extra {
            self.mark[v as usize] |= e.term;
        }
        e.terminals += e.extra.len();
        for v in std::mem::take(&mut e.extra) {
            for a in self.arcs(v) {
                let u = self.g.head[a];
                if self.mark[u as usize] & e.term == 0 {
                    e.cand.push(u);
                }
            }
        }
    }
    /// Again from the terminals, after the flow changed.
    fn refresh(&mut self, e: &mut End) {
        for v in std::mem::take(&mut e.extra) {
            self.mark[v as usize] &= !e.bit;
        }
        let mark = &self.mark;
        e.cand.retain(|&u| mark[u as usize] & e.term == 0);
        let mut q = vec![];
        for &u in &e.cand {
            if self.mark[u as usize] & e.bit == 0
                && self
                    .arcs(u)
                    .any(|a| self.mark[self.g.head[a] as usize] & e.term != 0 && -self.flow[a] * e.sign < 1)
            {
                self.mark[u as usize] |= e.bit;
                q.push(u);
            }
        }
        self.grow(&mut q, e.bit, e.sign, 0);
        e.extra = q;
    }
    /// Pushes as much flow as fits between the terminals; gives up beyond `limit`. Every sweep
    /// looks at a node once and finds many paths: it goes depth first towards the target.
    fn max_flow(&mut self, sources: &[u32], targets: &[u32], limit: usize) -> (usize, usize) {
        let n = self.mark.len();
        let mut level = vec![u32::MAX; n];
        let mut q: Vec<u32> = targets.to_vec();
        for &v in targets {
            level[v as usize] = 0;
        }
        let mut i = 0;
        while i < q.len() {
            let v = q[i];
            i += 1;
            for a in self.arcs(v) {
                let u = self.g.head[a];
                if level[u as usize] == u32::MAX {
                    level[u as usize] = level[v as usize] + 1;
                    q.push(u);
                }
            }
        }
        drop(q);
        let (mut total, mut sweeps) = (0, 0);
        let mut seen = vec![false; n];
        let mut stack: Vec<u32> = vec![];
        loop {
            sweeps += 1;
            seen.iter_mut().for_each(|x| *x = false);
            for &v in sources {
                seen[v as usize] = true;
            }
            let before = total;
            for &s in sources {
                loop {
                    stack.clear();
                    let mut v = s;
                    let found = loop {
                        if self.mark[v as usize] & 2 != 0 {
                            break true;
                        }
                        let next = self
                            .arcs(v)
                            .filter(|&a| self.flow[a] < 1 && !seen[self.g.head[a] as usize])
                            .min_by_key(|&a| level[self.g.head[a] as usize]);
                        if let Some(a) = next {
                            v = self.g.head[a];
                            seen[v as usize] = self.mark[v as usize] & 2 == 0;
                            stack.push(a as u32);
                        } else {
                            let Some(a) = stack.pop() else { break false };
                            v = self.g.head[self.rev[a as usize] as usize];
                        }
                    };
                    if !found {
                        break;
                    }
                    total += 1;
                    for &a in &stack {
                        self.flow[a as usize] += 1;
                        self.flow[self.rev[a as usize] as usize] -= 1;
                    }
                }
            }
            if total == before || total > limit {
                return (total, sweeps);
            }
        }
    }
}

/// The best cut for direction `k`: (score, side of each node). `best`: the best score of all directions so far and its
/// direction. Of equally good ones the first direction counts, whichever thread is faster.
fn flow_cutter(
    g: &Part,
    rev: &[u32],
    key: &[f32],
    k: usize,
    best: &Mutex<(f64, usize)>,
) -> Option<(f64, Vec<bool>)> {
    let n = g.ids.len();
    let mut ord: Vec<u32> = (0..n as u32).collect();
    ord.sort_unstable_by(|&a, &b| key[a as usize].total_cmp(&key[b as usize]));
    let t = if n > 2000 { n / 20 } else { (n / 8).max(1) };
    let mut c = Cutter { g, rev, flow: vec![0; g.head.len()], mark: vec![0; n], par: vec![0; n] };
    let mut s = End { term: 1, bit: 4, sign: 1, terminals: 0, extra: ord[..t].to_vec(), cand: vec![] };
    let mut e = End { term: 2, bit: 8, sign: -1, terminals: 0, extra: ord[n - t..].to_vec(), cand: vec![] };
    let mut rank = vec![0u32; n];
    for (i, &v) in ord.iter().enumerate() {
        rank[v as usize] = i as u32;
    }
    for x in [&mut s, &mut e] {
        for &v in &x.extra {
            c.mark[v as usize] |= x.bit;
        }
        c.close(x);
    }
    let dbg = n > 200_000 && std::env::var("OWM_DBG").is_ok();
    let t0 = std::time::Instant::now();
    let limit = (best.lock().unwrap().0 * n as f64 / 2.0).ceil().min(1e9) as usize;
    let (mut flow, sweeps) = c.max_flow(&ord[..t], &ord[n - t..], limit);
    drop(ord);
    if flow > limit {
        return None; // another direction has a better cut already
    }
    if dbg {
        println!("    first flow {flow} in {sweeps} sweeps after {:.1} s", t0.elapsed().as_secs_f64());
    }
    let (mut steps, mut augs, mut work) = (0u64, 0u64, 0u64);
    c.refresh(&mut s);
    c.refresh(&mut e);
    let mut out: Option<(f64, Vec<bool>)> = None;
    loop {
        let (sr, tr) = (s.terminals + s.extra.len(), e.terminals + e.extra.len());
        let small = sr.min(tr);
        let source = sr <= tr;
        // no later cut of this run can be better than flow / half
        let hopeless = (flow as f64 / (n as f64 / 2.0), k) > *best.lock().unwrap();
        let (x, y) = if source { (&mut s, &mut e) } else { (&mut e, &mut s) };
        c.close(x);
        let mark = &c.mark;
        x.cand.retain(|&u| mark[u as usize] & x.bit == 0);
        let far = |v: u32| if source { rank[v as usize] } else { n as u32 - rank[v as usize] };
        let p = x
            .cand
            .iter()
            .copied()
            .filter(|&v| c.mark[v as usize] & y.term == 0)
            .min_by_key(|&v| (c.mark[v as usize] & y.bit != 0, far(v)));
        let augment = p.is_some_and(|p| c.mark[p as usize] & y.bit != 0);
        let done = hopeless || small * 2 >= n || p.is_none();
        // the last cut of this size is its best one
        if (augment || done) && small as f64 >= 0.2 * n as f64 {
            let score = flow as f64 / small as f64;
            if out.as_ref().is_none_or(|o| score < o.0) {
                let mut b = best.lock().unwrap();
                if (score, k) <= *b {
                    *b = (score, k);
                    out = Some((score, c.mark.iter().map(|m| m & x.bit != 0).collect()));
                }
            }
        }
        steps += 1;
        augs += augment as u64;
        work += x.cand.len() as u64;
        if dbg && (done || steps % 20000 == 0) {
            println!(
                "    step {steps} ({augs} augmenting, {work} candidates): flow {flow}, sides {sr} {tr}, {:.1} s",
                t0.elapsed().as_secs_f64()
            );
        }
        if done {
            break;
        }
        let p = p.unwrap();
        c.mark[p as usize] |= x.term | x.bit;
        x.terminals += 1;
        for a in c.arcs(p) {
            let u = c.g.head[a];
            if c.mark[u as usize] & x.bit == 0 {
                x.cand.push(u);
            }
        }
        let mut q = vec![p];
        if augment {
            while let Some(mut v) = c.grow(&mut q, x.bit, x.sign, y.term) {
                flow += 1;
                while v != p {
                    let a = c.par[v as usize] as usize;
                    c.flow[a] += x.sign;
                    c.flow[c.rev[a] as usize] -= x.sign;
                    v = c.g.head[c.rev[a] as usize];
                }
                for &u in &q[1..] {
                    c.mark[u as usize] &= !x.bit;
                }
                q.truncate(1);
            }
            c.refresh(y);
        } else {
            c.grow(&mut q, x.bit, x.sign, 0);
        }
        q.swap_remove(0);
        x.extra = q;
    }
    out
}

/// Fewest nodes that touch every cut edge (König, from a maximum matching).
fn separator(g: &Part, side: &[bool]) -> Vec<u32> {
    let mut left = vec![];
    for v in 0..g.ids.len() {
        if side[v] && (g.first[v]..g.first[v + 1]).any(|a| !side[g.head[a as usize] as usize]) {
            left.push(v as u32);
        }
    }
    use std::collections::HashMap;
    let mut mate: HashMap<u32, u32> = HashMap::new(); // both ways
    let across = |v: u32| {
        (g.first[v as usize]..g.first[v as usize + 1])
            .map(|a| g.head[a as usize])
            .filter(|&u| side[u as usize] != side[v as usize])
            .collect::<Vec<_>>()
    };
    fn try_match(
        v: u32,
        across: &dyn Fn(u32) -> Vec<u32>,
        mate: &mut HashMap<u32, u32>,
        seen: &mut std::collections::HashSet<u32>,
    ) -> bool {
        for u in across(v) {
            if seen.insert(u) {
                let m = mate.get(&u).copied();
                if m.is_none() || try_match(m.unwrap(), across, mate, seen) {
                    mate.insert(u, v);
                    mate.insert(v, u);
                    return true;
                }
            }
        }
        false
    }
    for &v in &left {
        try_match(v, &across, &mut mate, &mut Default::default());
    }
    // alternating reachability from unmatched left nodes
    let mut z: std::collections::HashSet<u32> =
        left.iter().copied().filter(|v| !mate.contains_key(v)).collect();
    let mut st: Vec<u32> = z.iter().copied().collect();
    while let Some(v) = st.pop() {
        if side[v as usize] {
            for u in across(v) {
                if mate.get(&v) != Some(&u) && z.insert(u) {
                    st.push(u);
                }
            }
        } else if let Some(&m) = mate.get(&v)
            && z.insert(m)
        {
            st.push(m);
        }
    }
    let mut out: Vec<u32> = left.iter().copied().filter(|v| !z.contains(v)).collect();
    let mut right: Vec<u32> = z.iter().copied().filter(|&v| !side[v as usize]).collect();
    right.sort_unstable();
    out.extend(right);
    out
}

fn sub_part(g: &Part, nodes: &[u32], local: &mut [u32], comp: &[u32], c: u32, lo: u32) -> Part {
    for (i, &v) in nodes.iter().enumerate() {
        local[v as usize] = i as u32;
    }
    let mut first = Vec::with_capacity(nodes.len() + 1);
    let mut head = vec![];
    first.push(0);
    for &v in nodes {
        for a in g.first[v as usize]..g.first[v as usize + 1] {
            let u = g.head[a as usize];
            if comp[u as usize] == c {
                head.push(local[u as usize]);
            }
        }
        first.push(head.len() as u32);
    }
    Part { ids: nodes.iter().map(|&v| g.ids[v as usize]).collect(), first, head, lo }
}

/// Splits a part by its components, `removed` nodes out; returns the pieces.
pub fn components(g: &Part, removed: &[u32], lo: u32) -> Vec<Part> {
    let n = g.ids.len();
    let mut comp = vec![u32::MAX; n];
    for &v in removed {
        comp[v as usize] = u32::MAX - 1;
    }
    let mut local = vec![0u32; n];
    let mut out = vec![];
    let mut lo = lo;
    let mut q: Vec<u32> = vec![];
    let mut c = 0;
    for s in 0..n as u32 {
        if comp[s as usize] != u32::MAX {
            continue;
        }
        q.clear();
        q.push(s);
        comp[s as usize] = c;
        let mut i = 0;
        while i < q.len() {
            let v = q[i] as usize;
            i += 1;
            for a in g.first[v]..g.first[v + 1] {
                let u = g.head[a as usize];
                if comp[u as usize] == u32::MAX {
                    comp[u as usize] = c;
                    q.push(u);
                }
            }
        }
        out.push(sub_part(g, &q, &mut local, &comp, c, lo));
        lo += q.len() as u32;
        c += 1;
    }
    out
}

fn reverse_arcs(g: &Part) -> Vec<u32> {
    let mut rev = vec![0u32; g.head.len()];
    // small adjacency lists: a linear search is enough (no parallel edges)
    for v in 0..g.ids.len() as u32 {
        for a in g.first[v as usize]..g.first[v as usize + 1] {
            let u = g.head[a as usize] as usize;
            let b = (g.first[u]..g.first[u + 1]).find(|&b| g.head[b as usize] == v).unwrap();
            rev[a as usize] = b;
        }
    }
    rev
}

/// One step: ranks of the separator into `rank`, the rest as new parts.
fn split(
    g: Part,
    pos: &[(i32, i32)],
    dirs: usize,
    rank: &Mutex<Vec<(u32, u32)>>,
    par: usize,
) -> (Vec<Part>, usize) {
    let n = g.ids.len();
    if n <= 3 {
        let mut o: Vec<(u32, u32)> = (0..n).map(|v| (g.first[v + 1] - g.first[v], g.ids[v])).collect();
        o.sort();
        rank.lock().unwrap().extend(o.iter().enumerate().map(|(i, x)| (x.1, g.lo + i as u32)));
        return (vec![], 0);
    }
    let sep = match halve(&g, pos, dirs, par) {
        Some(side) => separator(&g, &side),
        None => {
            // a clump without a cut: take out the node with the most neighbours
            vec![(0..n as u32).max_by_key(|&v| g.first[v as usize + 1] - g.first[v as usize]).unwrap()]
        }
    };
    assert!(!sep.is_empty(), "no separator in a part of {n} nodes");
    if std::env::var("OWM_DBG").is_ok() && n < 30000 {
        println!("n {n} sep {}", sep.len());
    }
    let hi = g.lo + (n - sep.len()) as u32;
    rank.lock().unwrap().extend(sep.iter().enumerate().map(|(i, &v)| (g.ids[v as usize], hi + i as u32)));
    let k = sep.len();
    (components(&g, &sep, g.lo), k)
}

/// The side of each node for the best cut found from several directions.
pub fn halve(g: &Part, pos: &[(i32, i32)], dirs: usize, par: usize) -> Option<Vec<bool>> {
    let rev = reverse_arcs(g);
    let best = Mutex::new((f64::INFINITY, dirs));
    let coslat = (pos[g.ids[0] as usize].0 as f64 * 1e-7).to_radians().cos();
    let run = |k: usize| {
        let a = std::f64::consts::PI * k as f64 / dirs as f64;
        let key: Vec<f32> = g
            .ids
            .iter()
            .map(|&v| {
                let p = pos[v as usize];
                (p.1 as f64 * coslat * a.cos() + p.0 as f64 * a.sin()) as f32
            })
            .collect();
        flow_cutter(g, &rev, &key, k, &best)
    };
    let results: Vec<Option<(f64, Vec<bool>)>> = if par > 1 {
        let next = std::sync::atomic::AtomicUsize::new(0);
        let res = Mutex::new(vec![]);
        std::thread::scope(|s| {
            for _ in 0..par {
                s.spawn(|| {
                    loop {
                        let k = next.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        if k >= dirs {
                            break;
                        }
                        let r = run(k);
                        res.lock().unwrap().push((k, r));
                    }
                });
            }
        });
        let mut r = res.into_inner().unwrap();
        r.sort_by_key(|x| x.0);
        r.into_iter().map(|x| x.1).collect()
    } else {
        // backwards: the test compares it with several threads, which begin at the other end
        let mut r: Vec<_> = (0..dirs).rev().map(run).collect();
        r.reverse();
        r
    };
    results.into_iter().flatten().min_by(|a, b| a.0.total_cmp(&b.0)).map(|x| x.1)
}

/// The order of a graph given as undirected edges: node → rank.
pub fn nested_dissection(
    n: usize,
    edges: Vec<(u32, u32)>,
    pos: &[(i32, i32)],
    threads: usize,
    dirs: usize,
) -> Vec<u32> {
    let mut first = vec![0u32; n + 1];
    for &(a, b) in &edges {
        first[a as usize + 1] += 1;
        first[b as usize + 1] += 1;
    }
    for i in 0..n {
        first[i + 1] += first[i];
    }
    let mut at = first.clone();
    let mut head = vec![0u32; first[n] as usize];
    for &(a, b) in &edges {
        head[at[a as usize] as usize] = b;
        at[a as usize] += 1;
        head[at[b as usize] as usize] = a;
        at[b as usize] += 1;
    }
    drop((at, edges));
    // 1. leaves, again and again; then 2. degree-2 nodes, chain by chain, their middles last
    let mut deg: Vec<u32> = (0..n).map(|v| first[v + 1] - first[v]).collect();
    let mut rank = vec![u32::MAX; n];
    let mut next = 0u32;
    let mut st: Vec<u32> = (0..n as u32).filter(|&v| deg[v as usize] <= 1).collect();
    let mut i = 0;
    while i < st.len() {
        let v = st[i] as usize;
        i += 1;
        if rank[v] != u32::MAX {
            continue;
        }
        rank[v] = next;
        next += 1;
        for a in first[v]..first[v + 1] {
            let u = head[a as usize] as usize;
            if rank[u] == u32::MAX {
                deg[u] -= 1;
                if deg[u] == 1 {
                    st.push(u as u32);
                }
            }
        }
    }
    let leaves = next;
    let core = |v: usize, rank: &[u32]| rank[v] == u32::MAX && deg[v] != 2;
    let mut core_edges: Vec<(u32, u32)> = vec![];
    let mut chain: Vec<u32> = vec![];
    for s in 0..n {
        if !core(s, &rank) {
            continue;
        }
        for a in first[s]..first[s + 1] {
            let mut u = head[a as usize] as usize;
            if rank[u] != u32::MAX && deg[u] != 2 {
                continue; // a leaf
            }
            if rank[u] != u32::MAX && rank[u] < leaves {
                continue;
            }
            let mut prev = s;
            chain.clear();
            let mut done = false;
            while deg[u] == 2 && !core(u, &rank) {
                if rank[u] != u32::MAX {
                    done = true; // walked from its other end already
                    break;
                }
                chain.push(u as u32);
                let mut nx = usize::MAX;
                for b in first[u]..first[u + 1] {
                    let x = head[b as usize] as usize;
                    if x != prev && !(rank[x] != u32::MAX && rank[x] < leaves) {
                        nx = x;
                    }
                }
                if nx == usize::MAX {
                    done = true;
                    break;
                }
                prev = u;
                u = nx;
            }
            // dissection of the path: every second one first
            let mut idx: Vec<usize> = (0..chain.len()).collect();
            idx.sort_by_key(|&i| (i + 1).trailing_zeros());
            for i in idx {
                rank[chain[i] as usize] = next;
                next += 1;
            }
            if !done && u != s && (chain.is_empty() && s < u || !chain.is_empty()) {
                core_edges.push((s.min(u) as u32, s.max(u) as u32));
            }
        }
    }
    // rings without a core node
    for v in 0..n {
        if rank[v] == u32::MAX && deg[v] == 2 {
            rank[v] = next;
            next += 1;
        }
    }
    drop((first, head, deg));
    core_edges.sort_unstable();
    core_edges.dedup();
    let ids: Vec<u32> = (0..n as u32).filter(|&v| rank[v as usize] == u32::MAX).collect();
    println!(
        "order: {n} nodes, {leaves} in dead ends, {} of degree 2, core {} nodes {} edges",
        next - leaves,
        ids.len(),
        core_edges.len()
    );
    let mut local = vec![0u32; n];
    for (i, &v) in ids.iter().enumerate() {
        local[v as usize] = i as u32;
    }
    let k = ids.len();
    let mut first = vec![0u32; k + 1];
    for &(a, b) in &core_edges {
        first[local[a as usize] as usize + 1] += 1;
        first[local[b as usize] as usize + 1] += 1;
    }
    for i in 0..k {
        first[i + 1] += first[i];
    }
    let mut at = first.clone();
    let mut head = vec![0u32; first[k] as usize];
    for &(a, b) in &core_edges {
        let (a, b) = (local[a as usize], local[b as usize]);
        head[at[a as usize] as usize] = b;
        at[a as usize] += 1;
        head[at[b as usize] as usize] = a;
        at[b as usize] += 1;
    }
    drop((at, local, core_edges));
    let whole = Part { ids, first, head, lo: next };
    let found = Mutex::new(vec![]);
    let mut parts = components(&whole, &[], next);
    drop(whole);
    // the big ones one after the other, directions in parallel; then the rest in parallel
    let small = (k / 16).max(20_000);
    loop {
        parts.sort_by_key(|p| p.ids.len());
        if parts.last().is_none_or(|p| p.ids.len() <= small) {
            break;
        }
        let p = parts.pop().unwrap();
        let sz = p.ids.len();
        let (more, sep) = split(p, pos, dirs * 2, &found, threads);
        let mut s: Vec<usize> = more.iter().map(|p| p.ids.len()).collect();
        s.sort_by(|a, b| b.cmp(a));
        println!("  part of {sz} nodes: separator {sep}, pieces {:?}", &s[..s.len().min(3)]);
        parts.extend(more);
    }
    let state = Mutex::new((parts, 0usize));
    let cv = Condvar::new();
    std::thread::scope(|s| {
        for _ in 0..threads {
            s.spawn(|| {
                loop {
                    let job = {
                        let mut g = state.lock().unwrap();
                        loop {
                            if let Some(p) = g.0.pop() {
                                g.1 += 1;
                                break Some(p);
                            }
                            if g.1 == 0 {
                                break None;
                            }
                            g = cv.wait(g).unwrap();
                        }
                    };
                    let Some(p) = job else {
                        cv.notify_all();
                        break;
                    };
                    // depth first, but leave bigger pieces to the others
                    let mut mine = vec![p];
                    while let Some(p) = mine.pop() {
                        let (more, _) = split(p, pos, dirs, &found, 1);
                        for q in more {
                            if q.ids.len() > 5000 {
                                state.lock().unwrap().0.push(q);
                                cv.notify_one();
                            } else {
                                mine.push(q);
                            }
                        }
                    }
                    let mut g = state.lock().unwrap();
                    g.1 -= 1;
                    drop(g);
                    cv.notify_all();
                }
            });
        }
    });
    for (v, r) in found.into_inner().unwrap() {
        rank[v as usize] = r;
    }
    let mut seen = vec![false; n];
    for &r in &rank {
        assert!(!std::mem::replace(&mut seen[r as usize], true));
    }
    rank
}

#[cfg(test)]
mod tests {
    use super::*;

    /// In a grid many cuts are equally good: which one is found may not depend on which thread is faster.
    #[test]
    fn threads_do_not_change_the_cut() {
        for side in 12..32u32 {
            let node = |x: u32, y: u32| y * side + x;
            let mut g = Part { ids: (0..side * side).collect(), first: vec![0], head: vec![], lo: 0 };
            let mut pos = Vec::new();
            for y in 0..side {
                for x in 0..side {
                    let near = [(x.wrapping_sub(1), y), (x + 1, y), (x, y.wrapping_sub(1)), (x, y + 1)];
                    g.head.extend(near.iter().filter(|p| p.0 < side && p.1 < side).map(|p| node(p.0, p.1)));
                    g.first.push(g.head.len() as u32);
                    pos.push((y as i32 * 1000, x as i32 * 1000));
                }
            }
            let alone = halve(&g, &pos, 8, 1);
            assert!(halve(&g, &pos, 8, 2) == alone, "{side}");
        }
    }
}
