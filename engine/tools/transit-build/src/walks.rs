//! Walks between stops as nigiri makes them (work/transit/notes/nigiri-rules.md, section 3), so that
//! answers can be compared.

use std::collections::{BinaryHeap, HashMap};

use crate::model::{NONE, Timetable};

/// Metres between stops of two feeds that people walk.
const BETWEEN_FEEDS: f64 = 300.0;

pub fn metres(a: (f64, f64), b: (f64, f64)) -> f64 {
    let k = 111_320.0;
    let x = (a.1 - b.1) * a.0.to_radians().cos() * k;
    let y = (a.0 - b.0) * k;
    (x * x + y * y).sqrt()
}

pub fn haversine(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (p, q) = (a.0.to_radians(), b.0.to_radians());
    let s =
        ((p - q) / 2.0).sin().powi(2) + p.cos() * q.cos() * ((a.1 - b.1).to_radians() / 2.0).sin().powi(2);
    2.0 * 6_371_000.0 * s.sqrt().asin()
}

/// Minutes to change at each stop, and (from, to, minutes) between served stops, ascending. Then the same from other platforms of
/// their stations to them: no planned trip stops there, but an extra one may.
pub type Walks = (Vec<i16>, Vec<(u32, u32, i16)>, Vec<(u32, u32, i16)>);

pub fn links(tt: &Timetable, link: f64) -> Walks {
    let n = tt.stops.len();
    let mut change: Vec<i16> = vec![i16::MAX; n];
    let mut edges: HashMap<(u32, u32), i32> = HashMap::new();
    for (a, b, s) in &tt.transfers {
        let t = (s / 60) as i32;
        if a == b {
            change[*a as usize] = change[*a as usize].min(t as i16);
        } else {
            edges.entry((*a, *b)).or_insert(t);
        }
    }
    change.iter_mut().filter(|c| **c == i16::MAX).for_each(|c| *c = 2);
    let given: Vec<((u32, u32), i32)> = edges.iter().map(|(k, v)| (*k, *v)).collect();
    for ((a, b), t) in given {
        edges.entry((b, a)).or_insert(t);
    }
    let at: Vec<(f64, f64)> = tt.stops.iter().map(|s| (s.lat, s.lon)).collect();
    let real = |s: usize| at[s].0.abs() > 0.001 || at[s].1.abs() > 0.001;
    let mut children: Vec<Vec<u32>> = vec![Vec::new(); n];
    let mut named: HashMap<(u32, &str), Vec<u32>> = HashMap::new();
    let cell = 0.002;
    let key = |p: (f64, f64)| ((p.0 / cell).floor() as i32, (p.1 / cell).floor() as i32);
    let mut grid: HashMap<(i32, i32), Vec<u32>> = HashMap::new();
    for (i, s) in tt.stops.iter().enumerate() {
        if s.parent != NONE {
            children[s.parent as usize].push(i as u32);
        }
        named.entry((s.feed, &s.name)).or_default().push(i as u32);
        if real(i) {
            grid.entry(key(at[i])).or_default().push(i as u32);
        }
    }
    for s in 0..n {
        let mut set = vec![s as u32];
        // a name like "Station" is used all over the country: only the near ones survive below
        set.extend(
            named[&(tt.stops[s].feed, tt.stops[s].name.as_str())]
                .iter()
                .filter(|x| metres(at[s], at[**x as usize]) <= 2000.0),
        );
        if real(s) {
            let k = key(at[s]);
            for x in -1..=1 {
                for y in -2..=2 {
                    let near = grid.get(&(k.0 + x, k.1 + y)).into_iter().flatten();
                    set.extend(near.filter(|t| {
                        tt.stops[**t as usize].feed == tt.stops[s].feed
                            && haversine(at[s], at[**t as usize]) < link
                    }));
                }
            }
        }
        let mut seen: std::collections::HashSet<u32> = set.iter().copied().collect();
        let mut i = 0;
        while i < set.len() {
            let x = set[i] as usize;
            let up = (tt.stops[x].parent != NONE).then_some(tt.stops[x].parent);
            for y in children[x].iter().copied().chain(up) {
                if seen.insert(y) {
                    set.push(y);
                }
            }
            i += 1;
        }
        set.sort_unstable();
        set.dedup();
        set.retain(|x| {
            let d = metres(at[s], at[*x as usize]);
            let family = tt.stops[s].parent == *x || tt.stops[*x as usize].parent == s as u32;
            d <= 2000.0 && (d <= 500.0 || family)
        });
        for i in 0..set.len() {
            let more = children[set[i] as usize].clone();
            set.extend(more);
        }
        set.sort_unstable();
        set.dedup();
        for x in set {
            let t = ((metres(at[s], at[x as usize]) / 1.5 / 60.0).ceil() as i32).max(2);
            if x != s as u32 && t <= 511 {
                edges.entry((s as u32, x)).or_insert(t);
                edges.entry((x, s as u32)).or_insert(t);
            }
        }
    }
    // from the stops of one feed to those of another
    for s in (0..n).filter(|s| tt.feeds.len() > 1 && real(*s)) {
        let k = key(at[s]);
        // a degree of longitude is short in the north
        for (x, y) in (-2..=2).flat_map(|x| (-4..=4).map(move |y| (x, y))) {
            for t in grid.get(&(k.0 + x, k.1 + y)).into_iter().flatten().map(|t| *t as usize) {
                let d = haversine(at[s], at[t]);
                if tt.stops[t].feed != tt.stops[s].feed && d < BETWEEN_FEEDS {
                    let minutes = ((d / 90.0).round() as i32).max(change[s] as i32).max(change[t] as i32);
                    edges.entry((s as u32, t as u32)).or_insert(minutes);
                }
            }
        }
    }
    // components
    let mut adj: Vec<Vec<(u32, i32)>> = vec![Vec::new(); n];
    for ((a, b), t) in &edges {
        let w = (*t).max(change[*a as usize] as i32).max(change[*b as usize] as i32);
        adj[*a as usize].push((*b, w));
        adj[*b as usize].push((*a, w));
    }
    let mut served = vec![false; n];
    for p in &tt.patterns {
        p.stops.iter().for_each(|s| served[*s as usize] = true);
    }
    let adjust = |a: u32, b: u32, t: i32| {
        let d = haversine(at[a as usize], at[b as usize]);
        (d <= 22_950.0).then(|| t.max((d / 90.0) as i32))
    };
    let mut station = vec![false; n];
    for (s, _) in tt.stops.iter().zip(&served).filter(|(s, served)| **served && s.parent != NONE) {
        station[s.parent as usize] = true;
    }
    let idle = |s: u32| {
        let parent = tt.stops[s as usize].parent;
        !served[s as usize] && parent != NONE && station[parent as usize]
    };
    let (mut out, mut from_idle) = (Vec::new(), Vec::new());
    let mut dist = vec![i32::MAX; n];
    for s in (0..n as u32).filter(|s| served[*s as usize] || idle(*s)) {
        let near = &adj[s as usize];
        let pair = !near.is_empty()
            && near.iter().all(|x| x.0 == near[0].0)
            && adj[near[0].0 as usize].iter().all(|x| x.0 == s);
        let mut reached = Vec::new();
        if pair {
            let b = near[0].0;
            let w = |t: i32| t.max(change[s as usize] as i32).max(change[b as usize] as i32);
            reached.push((b, w(edges[&(s, b)])));
        } else {
            let mut heap = BinaryHeap::from([(0, s)]);
            let mut all = vec![s];
            dist[s as usize] = 0;
            while let Some((d, v)) = heap.pop() {
                if -d > dist[v as usize] {
                    continue;
                }
                for (u, w) in &adj[v as usize] {
                    let e = -d + w;
                    if e < 15 && e < dist[*u as usize] {
                        if dist[*u as usize] == i32::MAX {
                            all.push(*u);
                        }
                        dist[*u as usize] = e;
                        heap.push((-e, *u));
                    }
                }
            }
            for v in all {
                let d = std::mem::replace(&mut dist[v as usize], i32::MAX);
                if v != s {
                    reached.push((v, d.max(change[s as usize] as i32).max(change[v as usize] as i32)));
                }
            }
        }
        for (v, t) in reached {
            if served[v as usize] {
                if let Some(t) = adjust(s, v, t) {
                    let list = if served[s as usize] { &mut out } else { &mut from_idle };
                    list.push((s, v, t as i16));
                }
            }
        }
    }
    out.sort_unstable();
    from_idle.sort_unstable();
    (change, out, from_idle)
}
