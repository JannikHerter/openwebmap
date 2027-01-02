//! Reads a packed archive back and compares every tile with the one it was made of.

use crate::{compare, cpu, tables};
use openwebmap_tiles::convert::Result;
use openwebmap_tiles::pmtiles::{Entry, Reader, gunzip, zoom_of, zoom_start, zxy};
use owm_map::Decoder;
use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

/// Of the tiles of a zoom.
#[derive(Default)]
pub struct Zoom {
    /// Bytes stored, those of equal tiles once.
    pub before: u64,
    pub after: u64,
    /// CPU time to decode each.
    pub times: Vec<Duration>,
}

/// Goes through both archives side by side. A tile that only one of them has is an error.
struct Pairs<I> {
    entries: [I; 2],
    left: [Option<Entry>; 2],
    /// Where the bytes end that were met so far.
    ends: [u64; 2],
    /// Bytes met again: by their places and the zoom. (Not all: a planet has 137 million.)
    again: HashSet<(u64, u64, u8)>,
    tiles: u64,
}

/// Two entries with the same tiles, and whether their bytes are met for the first time.
type Pair = [(Entry, bool); 2];

impl<I: Iterator<Item = Result<Entry>>> Pairs<I> {
    /// The next pair to compare.
    fn next(&mut self) -> Result<Option<Pair>> {
        loop {
            for (entries, left) in self.entries.iter_mut().zip(&mut self.left) {
                if left.is_none() {
                    *left = entries.next().transpose()?;
                }
            }
            let (a, b) = match self.left {
                [Some(a), Some(b)] if a.tile_id == b.tile_id => (a, b),
                [None, None] => return Ok(None),
                left => {
                    let id = left.into_iter().flatten().map(|e| e.tile_id).min().unwrap_or(0);
                    return Err(format!("only one archive has the tile {:?}", zxy(id)).into());
                }
            };
            // the tiles that both runs have, within a zoom
            let zoom = zoom_of(a.tile_id);
            let run = u64::from(a.run_length.min(b.run_length)).min(zoom_start(zoom + 1) - a.tile_id);
            self.tiles += run;
            self.left = [a, b].map(|e| {
                let run_length = e.run_length - run as u32;
                (run_length > 0).then_some(Entry { tile_id: e.tile_id + run, run_length, ..e })
            });
            let mut k = 0;
            let pair = [a, b].map(|e| {
                let new = e.offset >= self.ends[k];
                self.ends[k] = self.ends[k].max(e.offset + u64::from(e.length));
                k += 1;
                (e, new)
            });
            if pair[0].1 || self.again.insert((a.offset, b.offset, zoom)) {
                return Ok(Some(pair));
            }
        }
    }
}

/// Returns how many tiles the archives have, and what the comparison saw per zoom.
pub fn check(source: &Reader, packed: &Path, threads: usize) -> Result<(u64, BTreeMap<u8, Zoom>)> {
    let reader = Reader::open(packed)?;
    let files = tables::beside(packed, &reader)?;
    let entries = [source.entries(), reader.entries()];
    let pairs = Mutex::new(Pairs { entries, left: [None; 2], ends: [0; 2], again: HashSet::new(), tiles: 0 });
    let zooms = Mutex::new(BTreeMap::<u8, Zoom>::new());
    let work = || -> Result<()> {
        let mut decoders = files.iter().map(|f| (f.zooms, Decoder::new(&f.tables))).collect::<Vec<_>>();
        loop {
            // (the lock is free again before the work begins)
            let next = pairs.lock().unwrap().next()?;
            let Some([(a, new), (b, new_after)]) = next else { return Ok(()) };
            let (z, x, y) = zxy(a.tile_id);
            let at = |e: String| format!("tile {z}/{x}/{y}: {e}");
            let decoder = decoders.iter_mut().find(|d| (d.0.0..=d.0.1).contains(&z));
            let decoder = &mut decoder.ok_or_else(|| at("no tables".into()))?.1;
            let mvt = gunzip(&source.read(&a)?)?;
            let bytes = reader.read(&b)?;
            let start = cpu();
            let back = decoder.decode(&bytes).map_err(|e| at(e.into()))?;
            let time = cpu() - start;
            compare::same(&mvt, &back).map_err(at)?;
            let mut zooms = zooms.lock().unwrap();
            let zoom = zooms.entry(z).or_default();
            zoom.before += if new { a.length.into() } else { 0 };
            zoom.after += if new_after { b.length.into() } else { 0 };
            zoom.times.push(time);
        }
    };
    std::thread::scope(|s| {
        let workers: Vec<_> = (0..threads.max(1)).map(|_| s.spawn(work)).collect();
        // (one that finds a difference ends alone, the others still finish)
        workers.into_iter().try_for_each(|w| w.join().map_err(|_| "a comparison crashed")?)
    })?;
    Ok((pairs.into_inner().unwrap().tiles, zooms.into_inner().unwrap()))
}
