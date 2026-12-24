//! How small the whole timetable gets: simple column encodings, then deflate.

use std::collections::HashMap;

use crate::model::Timetable;

pub fn varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

pub fn zigzag(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

/// Stops numbered along a space-filling curve, so that neighbours on a line are close in number.
pub fn curve_order(tt: &Timetable) -> Vec<u32> {
    let key = |i: u32| {
        let s = &tt.stops[i as usize];
        let (x, y) = (((s.lon + 180.0) * 1e5) as u64, ((s.lat + 90.0) * 1e5) as u64);
        (0..26).fold(0u64, |k, b| k | (x >> b & 1) << (2 * b) | (y >> b & 1) << (2 * b + 1))
    };
    let mut order: Vec<u32> = (0..tt.stops.len() as u32).collect();
    order.sort_by_cached_key(|i| (key(*i), *i));
    let mut rank = vec![0; order.len()];
    for (r, i) in order.iter().enumerate() {
        rank[*i as usize] = r as u32;
    }
    rank
}

pub fn whole(tt: &Timetable) {
    let rank = curve_order(tt);
    let mut by_pattern: Vec<Vec<usize>> = vec![Vec::new(); tt.patterns.len()];
    for (i, t) in tt.trips.iter().enumerate() {
        by_pattern[t.pattern as usize].push(i);
    }
    let mut day_use: HashMap<u64, u32> = HashMap::new();
    for t in &tt.trips {
        *day_use.entry(t.days).or_default() += 1;
    }
    let mut sets: Vec<(u64, u32)> = day_use.into_iter().collect();
    sets.sort_by_key(|s| (std::cmp::Reverse(s.1), s.0));
    let set_no: HashMap<u64, u32> = sets.iter().enumerate().map(|(i, s)| (s.0, i as u32)).collect();
    let mut order: Vec<usize> = (0..tt.patterns.len()).collect();
    order.sort_by_key(|p| (tt.patterns[*p].route, rank[tt.patterns[*p].stops[0] as usize], *p));
    let names = ["pattern stops", "pattern flags", "profiles", "trip starts", "trip profiles", "trip day sets", "day sets"];
    let mut s: Vec<Vec<u8>> = vec![Vec::new(); names.len()];
    for (d, _) in &sets {
        s[6].extend_from_slice(&d.to_le_bytes());
    }
    for p in order {
        let pat = &tt.patterns[p];
        varint(&mut s[0], pat.stops.len() as u64);
        let mut last = 0i64;
        for st in &pat.stops {
            let r = rank[*st as usize] as i64;
            varint(&mut s[0], zigzag(r - last));
            last = r;
        }
        s[1].extend(pat.flags.iter().map(|f| f ^ 3));
        let trips = &mut by_pattern[p];
        trips.sort_by_key(|t| (tt.trips[*t].start, tt.trips[*t].profile));
        let mut local: Vec<u32> = Vec::new();
        let mut last = 0i64;
        varint(&mut s[3], trips.len() as u64);
        for t in trips.iter() {
            let t = &tt.trips[*t];
            varint(&mut s[3], zigzag(t.start as i64 - last));
            last = t.start as i64;
            let l = local.iter().position(|x| *x == t.profile).unwrap_or_else(|| {
                // driving times against the pattern's first profile, waiting times
                let p = &tt.profiles[t.profile as usize];
                let first = local.first().map(|f| &tt.profiles[*f as usize]);
                let mut now = 0;
                for (i, (a, d)) in p.iter().enumerate().skip(1) {
                    let base = first.map_or(1, |f| f[i].0 - f[i - 1].1);
                    varint(&mut s[2], zigzag((a - now - base) as i64) << 1 | (d > a) as u64);
                    if d > a {
                        varint(&mut s[2], (d - a) as u64);
                    }
                    now = *d;
                }
                local.push(t.profile);
                local.len() - 1
            });
            varint(&mut s[4], l as u64);
            varint(&mut s[5], set_no[&t.days] as u64);
        }
    }
    let mut sum = (0, 0);
    for (n, b) in names.iter().zip(&s) {
        let z = miniz_oxide::deflate::compress_to_vec(b, 9).len();
        println!("{n:15} {:9} bytes, deflate {z:9}", b.len());
        sum = (sum.0 + b.len(), sum.1 + z);
    }
    println!("{:15} {:9} bytes, deflate {:9}: {:.2} per trip", "sum", sum.0, sum.1, sum.1 as f64 / tt.trips.len() as f64);
}
