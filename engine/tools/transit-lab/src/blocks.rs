//! What a question loads: one block per cell and level, with every line and stop that people who pass
//! through the cell need there, and all its trips for all days.

use std::collections::HashMap;

use crate::model::Timetable;
use crate::net::Net;
use crate::partition::Cells;
use crate::ranks::Ranks;
use crate::size::{curve_order, varint, zigzag};

/// Highest level where getting on / off is needed, per pattern and stop, over all trips and days asked.
pub struct Need(pub Vec<Option<Box<[(u8, u8)]>>>);

type Key<'a> = (&'a [u32], &'a [u8], u32);

impl Need {
    pub fn new(tt: &Timetable, days: &[(&Net, &Ranks)]) -> Need {
        let mut need: HashMap<Key, Box<[(u8, u8)]>> = HashMap::new();
        for (net, ranks) in days {
            for l in &net.lines {
                let of = need.entry(key(tt, l.pattern)).or_insert_with(|| vec![(0, 0); l.len as usize].into());
                for (i, n) in of.iter_mut().enumerate() {
                    let e = (l.times + i as u32 * l.trips) as usize;
                    let most = |v: &[u8]| *v[e..e + l.trips as usize].iter().max().unwrap();
                    *n = (n.0.max(most(&ranks.board)), n.1.max(most(&ranks.alight)));
                }
            }
        }
        Need((0..tt.patterns.len() as u32).map(|p| need.get(&key(tt, p)).cloned()).collect())
    }
}

fn key(tt: &Timetable, pattern: u32) -> Key<'_> {
    let p = &tt.patterns[pattern as usize];
    (&p.stops, &p.flags, tt.routes[p.route as usize].kind)
}

pub struct Blocks {
    /// deflated size by (level needed, cell on the level below)
    pub size: HashMap<(u32, u32), usize>,
    pub columns: [(&'static str, usize); 6],
}

pub fn encode(tt: &Timetable, net: &Net, cells: &Cells, need: &Need) -> Blocks {
    let rank = curve_order(tt);
    let mut by_pattern: Vec<Vec<u32>> = vec![Vec::new(); tt.patterns.len()];
    for (i, t) in tt.trips.iter().enumerate() {
        by_pattern[t.pattern as usize].push(i as u32);
    }
    for v in &mut by_pattern {
        v.sort_by_key(|t| (tt.trips[*t as usize].start, tt.trips[*t as usize].profile, *t));
    }
    let mut day_use: HashMap<u64, u32> = HashMap::new();
    for t in &tt.trips {
        *day_use.entry(t.days).or_default() += 1;
    }
    let mut sets: Vec<(u64, u32)> = day_use.into_iter().collect();
    sets.sort_by_key(|s| (std::cmp::Reverse(s.1), s.0));
    let set_no: HashMap<u64, u32> = sets.iter().enumerate().map(|(i, s)| (s.0, i as u32)).collect();

    // (level, cell) → pattern and its positions there
    let mut content: HashMap<(u32, u32), Vec<(u32, Vec<u32>)>> = HashMap::new();
    for (p, pat) in tt.patterns.iter().enumerate() {
        for k in 0..=cells.depth {
            let mut at: HashMap<u32, Vec<u32>> = HashMap::new();
            for (i, s) in pat.stops.iter().enumerate() {
                let n = need.0[p].as_ref().map_or((0, 0), |n| n[i]);
                if k == 0 || n.0 as u32 >= k || n.1 as u32 >= k {
                    at.entry(cells.leaf[*s as usize] >> k.saturating_sub(1)).or_default().push(i as u32);
                }
            }
            for (c, pos) in at {
                content.entry((k, c)).or_default().push((p as u32, pos));
            }
        }
    }
    let mut out = Blocks {
        size: HashMap::new(),
        columns: ["lines", "profiles", "starts", "profile numbers", "day sets", "walks"].map(|n| (n, 0)),
    };
    let mut keys: Vec<_> = content.keys().copied().collect();
    keys.sort_unstable();
    for at in keys {
        let mut list = content.remove(&at).unwrap();
        list.sort_by_key(|(p, pos)| (tt.patterns[*p as usize].route, rank[tt.patterns[*p as usize].stops[pos[0] as usize] as usize], *p));
        let mut s: Vec<Vec<u8>> = vec![Vec::new(); 6];
        let mut stops: Vec<u32> = list.iter().flat_map(|(p, pos)| pos.iter().map(|i| tt.patterns[*p as usize].stops[*i as usize])).collect();
        stops.sort_unstable_by_key(|s| rank[*s as usize]);
        stops.dedup();
        let number: HashMap<u32, u32> = stops.iter().enumerate().map(|(i, s)| (*s, i as u32)).collect();
        let mut last = 0;
        for (i, st) in stops.iter().enumerate() {
            varint(&mut s[5], (rank[*st as usize] - last) as u64);
            last = rank[*st as usize];
            varint(&mut s[5], net.change[*st as usize] as u64);
            let walks: Vec<_> = net.walks_from(*st).iter().filter_map(|w| Some((*number.get(&w.0)?, w.1))).collect();
            varint(&mut s[5], walks.len() as u64);
            for (v, w) in walks {
                varint(&mut s[5], zigzag(v as i64 - i as i64));
                varint(&mut s[5], w as u64);
            }
        }
        let mut last_pattern = 0;
        for (p, pos) in &list {
            let pat = &tt.patterns[*p as usize];
            varint(&mut s[0], zigzag(*p as i64 - last_pattern));
            last_pattern = *p as i64;
            varint(&mut s[0], pos.len() as u64);
            let (mut last, mut last_pos) = (0, 0);
            for i in pos {
                let n = number[&pat.stops[*i as usize]] as i64;
                varint(&mut s[0], zigzag(n - last) << 1 | (*i != last_pos + 1) as u64);
                if *i != last_pos + 1 {
                    varint(&mut s[0], *i as u64);
                }
                (last, last_pos) = (n, *i);
                s[0].push(pat.flags[*i as usize] ^ 3);
            }
            let mut local: Vec<Vec<(i16, i16)>> = Vec::new();
            let mut last = 0i64;
            varint(&mut s[2], by_pattern[*p as usize].len() as u64);
            for t in &by_pattern[*p as usize] {
                let t = &tt.trips[*t as usize];
                let full = &tt.profiles[t.profile as usize];
                let base = full[pos[0] as usize].0;
                let cut: Vec<(i16, i16)> = pos.iter().map(|i| (full[*i as usize].0 - base, full[*i as usize].1 - base)).collect();
                let start = t.start as i64 + base as i64;
                varint(&mut s[2], zigzag(start - last));
                last = start;
                let l = local.iter().position(|x| *x == cut).unwrap_or_else(|| {
                    let first = local.first();
                    let mut now = 0;
                    for (i, (a, d)) in cut.iter().enumerate() {
                        let base = first.map_or((i > 0) as i16, |f| if i == 0 { 0 } else { f[i].0 - f[i - 1].1 });
                        varint(&mut s[1], zigzag((a - now - base) as i64) << 1 | (d > a) as u64);
                        if d > a {
                            varint(&mut s[1], (d - a) as u64);
                        }
                        now = *d;
                    }
                    local.push(cut.clone());
                    local.len() - 1
                });
                varint(&mut s[3], l as u64);
                varint(&mut s[4], set_no[&t.days] as u64);
            }
        }
        for (c, b) in out.columns.iter_mut().zip(&s) {
            c.1 += miniz_oxide::deflate::compress_to_vec(b, 6).len();
        }
        out.size.insert(at, miniz_oxide::deflate::compress_to_vec(&s.concat(), 8).len());
    }
    out
}

impl Blocks {
    /// Blocks and bytes for a question between two stops.
    pub fn load(&self, cells: &Cells, ends: &[u32]) -> (usize, usize) {
        let mut keys: Vec<(u32, u32)> = Vec::new();
        for e in ends {
            let leaf = cells.leaf[*e as usize];
            keys.push((0, leaf));
            keys.extend((1..=cells.depth).map(|k| (k, leaf >> (k - 1) ^ 1)));
        }
        keys.sort_unstable();
        keys.dedup();
        // what is near one end is needed from there on a lower level
        keys.retain(|(k, c)| {
            *k == 0 || ends.iter().all(|e| cells.leaf[*e as usize] >> (k - 1) != *c)
        });
        let sizes = keys.iter().filter_map(|k| self.size.get(k));
        (keys.len(), sizes.sum())
    }
}
