//! What a file of live changes costs and what it is good for: closures and speeds of now, in the shortcuts.
//!
//! The truth is a search over the whole graph by Valhalla's rules: a measured speed counts less the later one gets
//! there and not at all after an hour, a closure always. A device searches only in the blocks along the best ways that
//! the hierarchy names, as it is every day and with what the file says is different now.

use owm_route::cost::Live;
use owm_route::files::put_lists;
use owm_route::states::{Graph, INF, NONE, Roads, Turns};
use owm_route::vehicle::Vehicle;
use route_build::hierarchy::{Found, Hierarchy, Layout, Ways, Weighted};
use route_build::layout::pack_columns;
use route_build::util::*;
use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashSet};

pub struct Net<'a> {
    pub roads: &'a Roads,
    pub states: &'a Graph<'a>,
    pub turns: &'a Turns,
    pub h: &'a Hierarchy,
    pub l: &'a Layout,
    /// By state the best cost so far, and which are to be put back.
    pub best: RefCell<(Vec<u32>, Vec<u32>)>,
}

/// Weights with the blocks behind each shortcut.
pub struct Full {
    w: Weighted,
    ways: Ways,
}

/// What a device has: the weights of every day with those of a file in their place.
struct Known {
    w: [Vec<u32>; 2],
    /// Whose way an arc stands for: its place in the list of [`Full`]s.
    of: [Vec<u8>; 2],
}

fn side(w: &Weighted, k: usize) -> &[u32] {
    if k == 0 { &w.m.up } else { &w.m.dn }
}

impl Net<'_> {
    pub fn full(&self, arcs: &[(u32, u32)], live: &dyn Fn(u32) -> Live) -> Full {
        let mut costs = self.states.all_costs(self.turns, &Vehicle::default(), live);
        costs.iter_mut().filter(|w| **w < INF).for_each(|w| *w = (*w + 50) / 100);
        let w = self.h.metric(arcs.iter().copied(), costs);
        let ways = Ways::new(self.h, &w, self.l, &|_, s, to| {
            to(self.roads.place(self.states.states[s as usize].road).0);
            0
        });
        Full { w, ways }
    }

    fn above(&self, v: usize) -> bool {
        self.l.cells.of[v] == NONE
    }

    fn start(&self, f: &Full) -> Known {
        let w = [0, 1].map(|k| {
            let all = side(&f.w, k).iter().zip(&f.w.keep);
            all.map(|(&w, keep)| if keep >> k & 1 == 1 { w } else { INF }).collect()
        });
        Known { of: [0, 1].map(|_| vec![0; f.w.keep.len()]), w }
    }

    /// Adds what is different by more than a share of `more`: a file. Prints its size.
    fn add(&self, name: &str, base: &Known, all: &[Full], new: usize, more: f64) -> Known {
        let now = &all[new];
        let mut out = Known { w: base.w.clone(), of: base.of.clone() };
        let (mut weights, mut lists) = (Vec::new(), Vec::new());
        let (mut count, mut gone, mut fresh, mut other) = (0, 0, 0, 0);
        for nodes in &self.l.blocks.nodes {
            let mut o: [Vec<u8>; 3] = Default::default();
            let mut own: Vec<(&[u32], bool)> = Vec::new();
            for k in 0..2 {
                let mut gap = 0;
                for &v in nodes {
                    for i in self.h.c.up(v as usize) {
                        let kept = now.w.keep[i] >> k & 1 == 1;
                        let (w0, w1) = (base.w[k][i], side(&now.w, k)[i]);
                        let near = w0 < INF && f64::from(w0.abs_diff(w1)) <= f64::from(w0) * more;
                        if near || w0 >= INF && !kept {
                            gap += 1;
                            continue;
                        }
                        count += 1;
                        put_varint(&mut o[0], gap);
                        gap = 0;
                        if !kept {
                            // there is another way as good as this one
                            gone += 1;
                            o[1].push(0);
                            out.w[k][i] = INF;
                            continue;
                        }
                        fresh += usize::from(w0 >= INF);
                        let list = now.ways.of_arc(v, i, k == 0).0;
                        let same =
                            w0 < INF && all[base.of[k][i] as usize].ways.of_arc(v, i, k == 0).0 == list;
                        o[1].push(1 + u8::from(same) + 2 * u8::from(w0 >= INF));
                        put_varint(&mut o[2], if w0 < INF { zigzag(w1 as i32 - w0 as i32) } else { w1 });
                        if !same {
                            other += 1;
                            own.push((list, false));
                        }
                        out.w[k][i] = w1;
                        out.of[k][i] = new as u8;
                    }
                }
            }
            if !o[0].is_empty() {
                weights.extend(pack_columns(&o));
                lists.extend(put_lists(&own, &self.roads.keys));
            }
        }
        // inside a cell a device knows every road
        for v in (0..self.h.c.n).filter(|&v| !self.above(v)) {
            for i in self.h.c.up(v) {
                for k in 0..2 {
                    out.w[k][i] = if now.w.keep[i] >> k & 1 == 1 { side(&now.w, k)[i] } else { INF };
                    out.of[k][i] = new as u8;
                }
            }
        }
        println!(
            "{name}, different by more than {:.0} %: {count} arcs ({gone} not needed any more, {fresh} new, {other} other ways): {:.0} KB + {:.0} KB which blocks",
            more * 100.0,
            deflate(&weights).len() as f64 / 1024.0,
            deflate(&lists).len() as f64 / 1024.0,
        );
        out
    }

    /// The blocks along the best way of what is known.
    fn blocks(&self, known: &Known, all: &[Full], from: &[(u32, u32)], to: &[u32], out: &mut HashSet<u32>) {
        let h = self.h;
        let sides = [0, 1].map(|k| {
            let ends: Vec<(u32, u32)> =
                if k == 0 { from.to_vec() } else { to.iter().map(|&t| (t, 0)).collect() };
            let nodes = h.above(ends.iter().map(|x| x.0));
            let mut label = vec![(INF, NONE, NONE); nodes.len()];
            for (s, x) in ends {
                let l = &mut label[nodes.binary_search(&h.rank[s as usize]).unwrap()];
                l.0 = l.0.min(x);
            }
            for j in 0..nodes.len() {
                let d = label[j].0;
                if d >= INF {
                    continue;
                }
                for i in h.c.up(nodes[j] as usize) {
                    let w = known.w[k][i];
                    if w < INF {
                        let l = &mut label[nodes.binary_search(&h.c.head[i]).unwrap()];
                        if d + w < l.0 {
                            *l = (d + w, i as u32, nodes[j]);
                        }
                    }
                }
            }
            (nodes, label)
        });
        let [up, down] = &sides;
        let meet = up.0.iter().zip(&up.1).filter_map(|(v, l)| {
            let j = down.0.binary_search(v).ok()?;
            Some((l.0 + down.1[j].0, *v)).filter(|x| x.0 < INF)
        });
        let Some((_, top)) = meet.min() else { return };
        for (k, (nodes, label)) in sides.iter().enumerate() {
            let mut v = top;
            loop {
                let (_, i, tail) = label[nodes.binary_search(&v).unwrap()];
                out.insert(self.block(h.node[v as usize]));
                if i == NONE {
                    break;
                }
                let full = &all[known.of[k][i as usize] as usize];
                if self.above(tail as usize) {
                    out.extend(full.ways.of_arc(tail, i as usize, k == 0).0);
                } else {
                    let f = Found { cost: 0, source: 0, target: 0, arcs: vec![(i, k == 0)] };
                    let way = h.unpack(&full.w, &f);
                    out.extend(way[1..].iter().map(|&s| self.block(s)));
                }
                v = tail;
            }
        }
    }

    fn block(&self, s: u32) -> u32 {
        self.roads.place(self.states.states[s as usize].road).0
    }

    /// What is known about a road when one gets there after so many milliseconds.
    fn then(&self, live: &[Live], r: u32, ms: u32) -> Live {
        match live[r as usize] {
            Live::Speed(s) if ms < 3_600_000 => {
                let usual = u64::from(self.roads.lane(r).speed);
                let later = u64::from(ms);
                Live::Speed(((u64::from(s) * (3_600_000 - later) + usual * later) / 3_600_000) as u32)
            }
            Live::Speed(_) => Live::Unknown,
            x => x,
        }
    }

    /// Dijkstra as Valhalla does it with a time of departure: what the best way costs and how long it takes.
    /// `inside`: the blocks it may use.
    fn drive(
        &self,
        live: &[Live],
        from: &[u32],
        to: &[u32],
        inside: Option<&HashSet<u32>>,
    ) -> Option<[u32; 2]> {
        let car = Vehicle::default();
        let (best, touched) = &mut *self.best.borrow_mut();
        touched.drain(..).for_each(|s| best[s as usize] = INF);
        let mut heap = BinaryHeap::new();
        for &s in from {
            let r = self.states.states[s as usize].road;
            let now = |r: u32| self.then(live, r, 0);
            let along = car.along(&self.roads.lane(r), self.roads.edge(r).1, now(r));
            if along < INF {
                best[s as usize] = along;
                touched.push(s);
                heap.push(Reverse((along, s, self.roads.time(&car, &now, &[r])[0].1)));
            }
        }
        let mut costs = Vec::new();
        while let Some(Reverse((d, s, ms))) = heap.pop() {
            if d > best[s as usize] {
                continue;
            }
            if to.contains(&s) {
                return Some([d, ms]);
            }
            let now = |r: u32| self.then(live, r, ms);
            let turns = self.turns.out(s);
            costs.clear();
            self.states.costs(s, turns, &car, &now, &mut costs);
            for (&t, &w) in turns.iter().zip(&costs) {
                let x = d.saturating_add(w);
                if w >= INF || best[t as usize] <= x {
                    continue;
                }
                if inside.is_some_and(|i| !i.contains(&self.block(t))) {
                    continue;
                }
                best[t as usize] = x;
                touched.push(t);
                let road = |s: u32| self.states.states[s as usize].road;
                let (wait, along) = self.roads.time(&car, &now, &[road(s), road(t)])[1];
                heap.push(Reverse((x, t, ms + wait + along)));
            }
        }
        None
    }
}

/// Closures that aren't jams.
pub fn only_closed(live: &[Live]) -> Vec<Live> {
    live.iter().map(|&l| if l == Live::Closed { l } else { Live::Unknown }).collect()
}

/// `then`: the live values at some moments. `trips`: junctions' states to begin with and to end with.
pub fn measure(n: &Net, arcs: &[(u32, u32)], then: &[Vec<Live>], trips: &[(Vec<u32>, Vec<u32>)]) {
    let begin = std::time::Instant::now();
    let mut all = vec![n.full(arcs, &|_| Live::Unknown)];
    let closed = only_closed(&then[0]);
    all.push(n.full(arcs, &|r| closed[r as usize]));
    for t in then {
        all.push(n.full(arcs, &|r| t[r as usize]));
    }
    println!("weights after {:.0} s", begin.elapsed().as_secs_f32());
    let usual = n.start(&all[0]);
    let closures = n.add("closures", &usual, &all, 1, 0.0);
    let last = only_closed(&then[then.len() - 1]);
    println!("{} closed otherwise at the end", last.iter().zip(&closed).filter(|x| x.0 != x.1).count());
    let mut kinds: Vec<(String, Vec<&Known>)> =
        vec![("as every day".into(), vec![&usual]), ("closures".into(), vec![&usual, &closures])];
    let files: Vec<(f64, Known)> = [0.0, 0.05, 0.1]
        .into_iter()
        .map(|more| (more, n.add("speeds on top of closures", &closures, &all, 2, more)))
        .collect();
    for (more, file) in &files {
        for later in 3..all.len() {
            n.add(&format!("  {} later", later - 2), file, &all, later, *more);
        }
    }
    let all_new = n.add("closures and speeds", &usual, &all, 2, 0.05);
    kinds.push(("every day and all by 5 %".into(), vec![&usual, &all_new]));
    for (more, file) in &files {
        kinds.push((format!("closures and speeds by {:.0} %", more * 100.0), vec![&closures, file]));
    }

    let live = &then[0];
    type Row = (Option<[u32; 2]>, Vec<(Option<[u32; 2]>, usize)>);
    let car = Vehicle::default();
    let trip = |(from, to): &(Vec<u32>, Vec<u32>)| -> Row {
        let truth = n.drive(live, from, to, None);
        let along = |s: u32| {
            let r = n.states.states[s as usize].road;
            (car.along(&n.roads.lane(r), n.roads.edge(r).1, live[r as usize]).min(INF) + 50) / 100
        };
        let starts: Vec<(u32, u32)> = from.iter().map(|&s| (s, along(s))).collect();
        let found = kinds.iter().map(|(_, known)| {
            let mut inside = HashSet::new();
            known.iter().for_each(|k| n.blocks(k, &all, &starts, to, &mut inside));
            inside.extend(from.iter().chain(to).map(|&s| n.block(s)));
            (n.drive(live, from, to, Some(&inside)), inside.len())
        });
        (truth, found.collect())
    };
    let rows: Vec<Row> = trips.iter().map(trip).collect();
    println!("{} trips after {:.0} s", rows.len(), begin.elapsed().as_secs_f32());
    let ways = rows.iter().filter(|r| r.0.is_some()).count();
    println!("{ways} of {} trips are possible", rows.len());
    for (k, (name, _)) in kinds.iter().enumerate() {
        let (mut lost, mut over, mut late, mut blocks) = (0, Vec::new(), Vec::new(), Vec::new());
        for (truth, found) in &rows {
            let Some(t) = truth else { continue };
            blocks.push(found[k].1 as f64);
            match found[k].0 {
                Some(f) => {
                    over.push(f64::from(f[0] - t[0]) / f64::from(t[0]) * 100.0);
                    late.push((f64::from(f[1]) - f64::from(t[1])) / 1000.0);
                }
                None => lost += 1,
            }
        }
        let more = |x: f64| over.iter().filter(|o| **o > x).count();
        let (o, b, l) = (pct(&over), pct(&blocks), pct(&late));
        println!(
            "{name}: {lost} not found, {} not the best, {} by more than 1 %, {} by more than 5 %; dearer {:.2} / {:.2} %, later {:.0} / {:.0} s (95 % / most); {:.0} / {:.0} blocks",
            more(0.0),
            more(1.0),
            more(5.0),
            o.1,
            o.2,
            l.1,
            l.2,
            b.0,
            b.1
        );
    }
}
