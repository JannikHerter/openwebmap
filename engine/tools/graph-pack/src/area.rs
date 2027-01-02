//! A graph larger than the memory: cut into areas that are read, converted and packed one at a time. Each area
//! gives the same bytes as if the whole graph had been read at once.

use crate::order::{self, WORLD, code, cut};
use crate::valhalla::{Archive, Graph, tile_of};
use owm_store::cell::{self, Key};
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering::Relaxed};
use std::sync::mpsc;

/// The finest squares that junctions are counted in: 10 km at the equator.
const FINE: u32 = 12;

pub struct Area {
    /// Squares next to each other in the order of their keys.
    pub roots: Vec<Key>,
    /// Valhalla's tiles that its junctions are in, on all levels.
    pub tiles: Vec<u32>,
    /// Which of the plan's cells are inside.
    pub cells: Range<usize>,
}

/// West, south, east, north in 1e-7 degrees; east and north aren't inside.
type Bounds = [i64; 4];

fn inside(b: &Bounds, p: (i32, i32)) -> bool {
    (b[0]..b[2]).contains(&i64::from(p.0)) && (b[1]..b[3]).contains(&i64::from(p.1))
}

pub struct Plan {
    pub areas: Vec<Area>,
    /// The cells of the whole graph, ascending.
    pub cells: Vec<Key>,
    pub junctions: usize,
    /// At most so many in a cell.
    max: usize,
    bbox: Bounds,
}

/// Does work side by side and takes the results in order.
pub fn each<T: Send>(
    count: usize,
    threads: usize,
    work: impl Fn(usize) -> T + Sync,
    mut take: impl FnMut(T),
) {
    let next = AtomicUsize::new(0);
    std::thread::scope(|s| {
        let (send, receive) = mpsc::sync_channel(threads);
        for _ in 0..threads {
            let (send, next, work) = (send.clone(), &next, &work);
            s.spawn(move || {
                loop {
                    let k = next.fetch_add(1, Relaxed);
                    if k >= count || send.send((k, work(k))).is_err() {
                        break;
                    }
                }
            });
        }
        drop(send);
        let mut waiting = BTreeMap::new();
        for k in 0..count {
            while !waiting.contains_key(&k) {
                // (an error: the thread that had it has panicked)
                let (k, x) = receive.recv().expect("every part of the work");
                waiting.insert(k, x);
            }
            take(waiting.remove(&k).unwrap());
        }
    });
}

impl Plan {
    /// Cells of at most `max` junctions, areas of about `size`. `bbox`: only what is inside, in degrees; a graph
    /// that was cut out of a larger one has junctions at its rim whose roads aren't all there.
    pub fn new(a: &Archive, bbox: Option<[f64; 4]>, max: usize, size: usize, threads: usize) -> Plan {
        let bbox = bbox.unwrap_or([-181.0, -91.0, 181.0, 91.0]).map(|d| (d * 1e7) as i64);
        let junctions = |t: u32| a.junctions(&a.tiles[&t]).filter(|x| inside(&bbox, x.2));
        let mut tiles: Vec<u32> = a.tiles.keys().copied().collect();
        tiles.sort_unstable();
        let fine = |code: u64| (code >> (64 - 2 * FINE)) as usize;
        let counts: Vec<AtomicU32> = (0..1usize << (2 * FINE)).map(|_| AtomicU32::new(0)).collect();
        let count = |k: usize| {
            junctions(tiles[k]).for_each(|x| _ = counts[fine(code(x.2))].fetch_add(1, Relaxed));
        };
        each(tiles.len(), threads, count, |()| ());
        let mut before = vec![0usize];
        let mut sum = 0;
        before.extend(counts.iter().map(|n| {
            sum += n.load(Relaxed) as usize;
            sum
        }));
        drop(counts);

        // the largest squares with at most `size` junctions, then as many of them as make an area
        let mut roots: Vec<(Key, usize)> = Vec::new();
        let mut todo = vec![(WORLD, 0..1usize << (2 * FINE))];
        while let Some((key, r)) = todo.pop() {
            let n = before[r.end] - before[r.start];
            let level = cell::level(key);
            if n == 0 {
                continue;
            }
            if n <= size || level == FINE {
                roots.push((key, n));
                continue;
            }
            let quarter = r.len() / 4;
            todo.extend((0..4).rev().map(|q| {
                let from = r.start + q * quarter;
                (cell::around((from as u64) << (64 - 2 * FINE), level + 1), from..from + quarter)
            }));
        }
        let mut areas: Vec<Area> = Vec::new();
        let mut filled = usize::MAX;
        for (key, n) in roots {
            if filled.saturating_add(n) > size {
                areas.push(Area { roots: vec![], tiles: vec![], cells: 0..0 });
                filled = 0;
            }
            areas.last_mut().unwrap().roots.push(key);
            filled += n;
        }

        // an area ends where the next one starts
        let starts: Vec<u64> = areas.iter().map(|x| *cell::inside(x.roots[0]).start() - 1).collect();
        let area_of = |k: usize| {
            let mut found = BTreeSet::new();
            for (i, w, at) in junctions(tiles[k]) {
                let area = starts.partition_point(|&s| s <= code(at)) - 1;
                found.insert((area, tiles[k]));
                if w[2] >> 21 & 7 > 0 {
                    let ids = a.members(u64::from(tiles[k]) | u64::from(i) << 25);
                    found.extend(ids.into_iter().flatten().map(|id| (area, tile_of(id))));
                }
            }
            found
        };
        each(tiles.len(), threads, area_of, |found| {
            found.into_iter().for_each(|(area, tile)| areas[area].tiles.push(tile));
        });
        for x in &mut areas {
            x.tiles.sort_unstable();
            x.tiles.dedup();
        }

        let mut cells = Vec::new();
        let mut ends = Vec::new();
        let cut_area = |k: usize| {
            let mut codes: Vec<u64> = (areas[k].tiles.iter())
                .flat_map(|&t| junctions(t))
                .map(|x| code(x.2))
                .filter(|&c| areas[k].has(c))
                .collect();
            codes.sort_unstable();
            cut(&codes, &areas[k].roots, max).into_iter().map(|x| x.1).collect::<Vec<Key>>()
        };
        each(areas.len(), threads, cut_area, |mut keys| {
            cells.append(&mut keys);
            ends.push(cells.len());
        });
        let mut from = 0;
        for (x, end) in areas.iter_mut().zip(ends) {
            x.cells = from..end;
            from = end;
        }
        assert!(cells.is_sorted_by(|a, b| a < b));
        Plan { areas, cells, junctions: sum, max, bbox }
    }

    /// Reads an area, and what its roads lead to.
    pub fn read(&self, a: &Archive, area: usize) -> (Graph, order::Order) {
        let x = &self.areas[area];
        let g = Graph::area(a, &x.tiles, |at| inside(&self.bbox, at) && x.has(code(at)));
        let o = order::order_area(&g, &x.roots, self.max, |n| {
            let at = (n.lon, n.lat);
            if inside(&self.bbox, at) { order::find(&self.cells, code(at)) } else { 0 }
        });
        assert!(o.keys == self.cells[x.cells.clone()], "area {area} is cut in another way");
        (g, o)
    }
}

impl Area {
    fn has(&self, code: u64) -> bool {
        // (the squares follow each other: what is between them is empty)
        let (first, last) = (self.roots[0], self.roots[self.roots.len() - 1]);
        let start = cell::inside(first).start() - 1;
        (start..=*cell::inside(last).end()).contains(&code)
    }
}
