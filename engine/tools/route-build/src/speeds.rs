//! What is known about roads right now, as text: when it was known (UTC in milliseconds) and which graph it is about
//! ([`owm_route::data::Data::graph_crc`]), then a line for each road with the block's key, the road's number in it,
//! and the speed in km/h or `closed`. Nobody writes that yet, so this makes it from the file that our traffic service
//! writes for Valhalla.

use crate::packs::{self, Files};
use crate::util::Rng;
use graph_pack::{order, valhalla};
use owm_route::cost::{Live, PARTS};
use owm_route::states::BlockKey;
use owm_route::vehicle::Mode;
use owm_store::retry;
use std::collections::HashMap;
use std::fmt::Write;

pub type Known = Vec<(BlockKey, u32, Live)>;

/// When, about which graph, and what.
pub fn read(text: &str) -> Option<(u64, u32, Known)> {
    let line = |l: &str| {
        let mut words = l.split(' ');
        let (key, road, speed) = (words.next()?.parse().ok()?, words.next()?.parse().ok()?, words.next()?);
        Some((key, road, if speed == "closed" { Live::Closed } else { Live::kmh(speed.parse().ok()?) }))
    };
    let (head, roads) = text.split_once('\n')?;
    let (at, graph) = head.split_once(' ')?;
    Some((at.parse().ok()?, graph.parse().ok()?, roads.lines().map(line).collect::<Option<_>>()?))
}

pub fn write(at: u64, files: &mut Files, known: &Known) -> String {
    let data = files.data.clone();
    let graph = files.ask(&mut retry(move |s| data.graph_crc(s))).unwrap().0;
    let mut out = format!("{at} {graph}\n");
    for (key, road, live) in known {
        let _ = match live {
            Live::Closed => writeln!(out, "{key} {road} closed"),
            Live::Speed(s) => writeln!(out, "{key} {road} {}", s / PARTS),
            Live::Unknown => Ok(()),
        };
    }
    out
}

/// A road of Valhalla's: its tile and its number there.
pub type Place = (u32, u32);

/// Valhalla's `traffic.tar`, which has to be made for these tiles.
pub fn traffic(path: &str, tiles: &str) -> HashMap<Place, Live> {
    let tiles = std::fs::File::open(tiles).unwrap();
    let tiles = unsafe { memmap2::Mmap::map(&tiles).unwrap() };
    let tiles = valhalla::Archive::new(&tiles);
    let file = std::fs::File::open(path).unwrap();
    // (the traffic service writes into it: what is read is as true as a moment later)
    let map = unsafe { memmap2::Mmap::map(&file).unwrap() };
    let mut out = HashMap::new();
    let mut p = 0;
    while p + 512 <= map.len() && map[p] != 0 {
        let f = &map[p + 124..p + 136];
        let size = if f[0] & 0x80 != 0 {
            f[4..].iter().fold(0usize, |a, &b| a << 8 | b as usize)
        } else {
            let digits = f.iter().filter(|c| (b'0'..=b'7').contains(c));
            digits.fold(0usize, |a, &c| a * 8 + (c - b'0') as usize)
        };
        let name = map[p..p + 100].split(|&c| c == 0).next().unwrap();
        if size > 32 && name.ends_with(b".gph") {
            let d = &map[p + 512..p + 512 + size];
            let tile = valhalla::u64_at(d, 0) as u32 & 0x1ff_ffff;
            let roads = valhalla::u64_at(d, 16) as u32 as usize;
            assert!(tiles.tiles.get(&tile).is_some_and(|t| t.edges == roads), "traffic of other tiles");
            for (i, w) in d[32..].as_chunks::<8>().0.iter().enumerate() {
                let w = u64::from_le_bytes(*w);
                // the speed of the whole road, in steps of 2 km/h, and how far its first part goes
                if w >> 28 & 0xff != 0 && w & 0x7f != 127 {
                    let live = match (w & 0x7f) as u32 * 2 {
                        0 => Live::Closed,
                        s => Live::kmh(s),
                    };
                    out.insert((tile, i as u32), live);
                }
            }
        }
        p += 512 + size.div_ceil(512) * 512;
    }
    out
}

/// When a `valhalla_tiles.tar` was written, in seconds: Valhalla's name for it too (`tileset_last_modified`).
pub fn written(tiles: &std::fs::File) -> u64 {
    let at = tiles.metadata().unwrap().modified().unwrap();
    at.duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()
}

/// Of the roads in a folder's graph, which has to be made from the same `valhalla_tiles.tar` and box.
pub fn of_valhalla(tiles: &str, bbox: [f64; 4], now: &HashMap<Place, Live>, folder: &str) -> Known {
    let file = std::fs::File::open(tiles).unwrap();
    let manifest = std::fs::read_to_string(format!("{folder}/manifest.json")).unwrap();
    let of = |name| packs::number(&manifest, name);
    assert_eq!(of("tiles"), Some(written(&file)), "a graph made from other tiles");
    // the file isn't written while this runs
    let map = unsafe { memmap2::Mmap::map(&file).unwrap() };
    let g = valhalla::Graph::read(&valhalla::Archive::new(&map), bbox);
    let o = order::order(&g, of("block").unwrap() as usize);
    let mut files = Files::graph(&format!("{folder}/graph.pack"));
    let mut blocks = files.keys().into_iter();
    // the roads left in the block
    let mut left = (0, 0, Vec::new());
    let mut out = Vec::new();
    for e in o.nodes.iter().flat_map(|&n| {
        let n = &g.nodes[n as usize];
        n.first..n.first + n.count
    }) {
        while left.1 == left.2.len() {
            let key = blocks.next().expect("a graph made from other tiles");
            let data = files.data.clone();
            let block = files.ask(&mut retry(move |s| data.block(s, key))).unwrap().0;
            left = (key, 0, block.edges.iter().map(|e| e.length).collect());
        }
        let e = &g.edges[e as usize];
        assert_eq!(left.2[left.1], valhalla::length(&e.w) as u32, "another road");
        if let Some(&live) = now.get(&(e.tile, e.index)) {
            out.push((left.0, left.1 as u32, live));
        }
        left.1 += 1;
    }
    assert!(left.1 == left.2.len() && blocks.next().is_none(), "a graph made from other tiles");
    out
}

/// Jams and closed roads that nobody reported, to try things with: that share of the main roads is slow, block by block,
/// and a fiftieth of it of all roads is closed.
pub fn invent(files: &mut Files, share: f64) -> Known {
    let mut rng = Rng(5);
    let mut out = Vec::new();
    for key in files.keys() {
        let data = files.data.clone();
        let (block, d) =
            files.ask(&mut retry(move |s| Ok((data.block(s, key)?, data.shared(s)?.0)))).unwrap().0;
        let slow = (rng.f() < share).then(|| 0.2 + 0.6 * rng.f());
        for road in 0..block.edges.len() as u32 {
            let lane = Mode::Car.lane(&d, &block, road);
            if rng.f() < share / 50.0 {
                out.push((key, road, Live::Closed));
            } else if let Some(slow) = slow.filter(|_| lane.class <= 3) {
                out.push((key, road, Live::kmh((f64::from(lane.speed) * slow) as u32)));
            }
        }
    }
    out
}
