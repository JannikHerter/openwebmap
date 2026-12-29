//! The customizable hierarchy: chordal completion, customization, perfect customization.
use owm_route::states::INF;

pub const NONE: u32 = u32::MAX;

/// Everything by rank: node 0 is contracted first.
pub struct Cch {
    pub n: usize,
    pub first: Vec<u32>,
    pub head: Vec<u32>,   // sorted per node
    pub parent: Vec<u32>, // elimination tree
}

impl Cch {
    /// `edges`: undirected, by rank.
    pub fn build(n: usize, edges: &[(u32, u32)]) -> Cch {
        let mut f = vec![0u32; n + 1];
        for &(a, b) in edges {
            f[a.min(b) as usize + 1] += 1;
        }
        for i in 0..n {
            f[i + 1] += f[i];
        }
        let mut at = f.clone();
        let mut own = vec![0u32; edges.len()];
        for &(a, b) in edges {
            let l = a.min(b) as usize;
            own[at[l] as usize] = a.max(b);
            at[l] += 1;
        }
        drop(at);
        let mut first = vec![0u32; n + 1];
        let mut head: Vec<u32> = Vec::with_capacity(edges.len() * 2);
        let mut parent = vec![NONE; n];
        // children lists of the elimination tree
        let mut child = vec![NONE; n];
        let mut sibling = vec![NONE; n];
        let mut mark = vec![NONE; n];
        let mut list: Vec<u32> = vec![];
        for v in 0..n {
            list.clear();
            mark[v] = v as u32;
            for &u in &own[f[v] as usize..f[v + 1] as usize] {
                if mark[u as usize] != v as u32 {
                    mark[u as usize] = v as u32;
                    list.push(u);
                }
            }
            let mut c = child[v];
            while c != NONE {
                for a in first[c as usize]..first[c as usize + 1] {
                    let u = head[a as usize];
                    if mark[u as usize] != v as u32 {
                        mark[u as usize] = v as u32;
                        list.push(u);
                    }
                }
                c = sibling[c as usize];
            }
            list.sort_unstable();
            head.extend_from_slice(&list);
            first[v + 1] = u32::try_from(head.len()).unwrap();
            if let Some(&p) = list.first() {
                parent[v] = p;
                sibling[v] = child[p as usize];
                child[p as usize] = v as u32;
            }
        }
        head.shrink_to_fit();
        Cch { n, first, head, parent }
    }
    pub fn up(&self, v: usize) -> std::ops::Range<usize> {
        self.first[v] as usize..self.first[v + 1] as usize
    }
    pub fn arc(&self, u: u32, w: u32) -> usize {
        let r = self.up(u as usize);
        r.start + self.head[r].binary_search(&w).unwrap()
    }
}

/// Weights of every arc in both directions, and the node a shortcut goes through.
#[derive(Clone)]
pub struct Metric {
    pub up: Vec<u32>, // from the lower node to the higher one
    pub dn: Vec<u32>,
    pub mu: Vec<u32>, // the lower node in the middle, NONE = a road
    pub md: Vec<u32>,
}

/// Weights of the graph's own arcs, given by rank: (from, to, weight).
pub fn initial(c: &Cch, arcs: impl Iterator<Item = (u32, u32, u32)>) -> (Vec<u32>, Vec<u32>) {
    let mut up = vec![INF; c.head.len()];
    let mut dn = vec![INF; c.head.len()];
    for (a, b, w) in arcs {
        if a != b {
            let i = c.arc(a.min(b), a.max(b));
            let x = if a < b { &mut up[i] } else { &mut dn[i] };
            *x = (*x).min(w);
        }
    }
    (up, dn)
}

/// Lower triangles, bottom up. Returns the metric and how many triangles it looked at. `inner`: the nodes that ways
/// may go over here, the others belong to the hierarchy between the parts.
pub fn customize(c: &Cch, up: Vec<u32>, dn: Vec<u32>, inner: &dyn Fn(usize) -> bool) -> (Metric, u64) {
    let a = c.head.len();
    let mut m = Metric { up, dn, mu: vec![NONE; a], md: vec![NONE; a] };
    let mut tri = 0u64;
    for v in (0..c.n).filter(|&v| inner(v)) {
        let r = c.up(v);
        for i in r.clone() {
            let u = c.head[i] as usize;
            let mut k = c.first[u] as usize;
            let (dv, uv) = (m.dn[i], m.up[i]); // u→v, v→u
            for j in i + 1..r.end {
                let w = c.head[j];
                while c.head[k] != w {
                    k += 1;
                }
                let x = dv + m.up[j]; // u→v→w
                if x < m.up[k] {
                    m.up[k] = x;
                    m.mu[k] = v as u32;
                }
                let y = m.dn[j] + uv; // w→v→u
                if y < m.dn[k] {
                    m.dn[k] = y;
                    m.md[k] = v as u32;
                }
            }
            tri += (r.end - i - 1) as u64;
        }
    }
    (m, tri)
}

/// Which arcs a search needs: bit 0 = up (lower → higher), bit 1 = down. The others are longer
/// than, or as long as, a way over higher nodes, and get that way's weight. Leaves alone the arcs of nodes that aren't
/// `inner`: their weights and `keep` have to be right already.
pub fn needed(c: &Cch, m: &mut Metric, keep: &mut [u8], inner: &dyn Fn(usize) -> bool) {
    // the weights of this node's arcs as they were; those of the nodes above are the best ways already
    let (mut up, mut dn) = (Vec::new(), Vec::new());
    for v in (0..c.n).rev().filter(|&v| inner(v)) {
        let r = c.up(v);
        up.clear();
        dn.clear();
        up.extend_from_slice(&m.up[r.clone()]);
        dn.extend_from_slice(&m.dn[r.clone()]);
        for i in r.clone() {
            let u = c.head[i] as usize;
            let mut k = c.first[u] as usize;
            let x = i - r.start;
            for j in i + 1..r.end {
                let w = c.head[j];
                while c.head[k] != w {
                    k += 1;
                }
                let y = j - r.start;
                let (uw, wu) = (m.up[k], m.dn[k]); // u→w, w→u
                // v→w by u, v→u by w
                let (a, b) = (up[x] + uw, up[y] + wu);
                if a <= up[y] {
                    keep[j] &= !1;
                    m.up[j] = m.up[j].min(a);
                }
                if b <= up[x] {
                    keep[i] &= !1;
                    m.up[i] = m.up[i].min(b);
                }
                // w→v by u, u→v by w
                let (a, b) = (wu + dn[x], uw + dn[y]);
                if a <= dn[y] {
                    keep[j] &= !2;
                    m.dn[j] = m.dn[j].min(a);
                }
                if b <= dn[x] {
                    keep[i] &= !2;
                    m.dn[i] = m.dn[i].min(b);
                }
            }
        }
    }
}

/// The arcs that lead somewhere, as [`needed`] begins with them.
pub fn finite(m: &Metric) -> Vec<u8> {
    m.up.iter().zip(&m.dn).map(|(&a, &b)| (a < INF) as u8 | ((b < INF) as u8) << 1).collect()
}

/// Renumbers so that every subtree of the elimination tree is contiguous (postorder).
pub fn build(e: &[(u32, u32)], mut rank: Vec<u32>) -> (Cch, Vec<u32>) {
    let n = rank.len();
    let by = |rank: &[u32]| -> Vec<(u32, u32)> {
        e.iter().map(|e| (rank[e.0 as usize], rank[e.1 as usize])).collect()
    };
    let c = Cch::build(n, &by(&rank));
    // postorder: children before parents, biggest subtree last (next to its parent)
    let mut size = vec![1u32; n];
    for v in 0..n {
        if c.parent[v] != NONE {
            size[c.parent[v] as usize] += size[v];
        }
    }
    let mut new = vec![0u32; n];
    let mut end = vec![0u32; n]; // of the subtree's range, exclusive
    let mut left = vec![0u32; n]; // the next free end inside a node's range
    let mut root_end = n as u32;
    // parents come later in rank order: go down from the top; bigger children first
    let mut kids: Vec<u32> = (0..n as u32).collect();
    kids.sort_unstable_by_key(|&v| (c.parent[v as usize], std::cmp::Reverse(size[v as usize])));
    let mut kf = vec![0u32; n + 1];
    for &v in &kids {
        if c.parent[v as usize] != NONE {
            kf[c.parent[v as usize] as usize + 1] += 1;
        }
    }
    for i in 0..n {
        kf[i + 1] += kf[i];
    }
    for v in (0..n).rev() {
        if c.parent[v] == NONE {
            end[v] = root_end;
            root_end -= size[v];
        }
        new[v] = end[v] - 1;
        left[v] = end[v] - 1;
        for k in kf[v]..kf[v + 1] {
            let u = kids[k as usize] as usize;
            end[u] = left[v];
            left[v] -= size[u];
        }
    }
    for r in rank.iter_mut() {
        *r = new[*r as usize];
    }
    drop(c);
    let edges = by(&rank);
    let c = Cch::build(n, &edges);
    (c, rank)
}
