//! Re-encodes the vector tiles of a PMTiles archive with [`owm_map`]. The new archive is a PMTiles archive too, with
//! tiles of type 0 ("other") that aren't compressed again. Its metadata says how to read them:
//!
//! ```json
//! "openwebmap:tiles": {
//!   "format": "owm-map 2",
//!   "tables": [{ "minzoom": 0, "maxzoom": 12, "file": "z0-12.<hash>.tables" }, …]
//! }
//! ```
//!
//! The tables are files beside the archive.
//!
//! **Nothing reads it yet, and a server can't unpack it unnoticed for the apps of today.** They read the archive's
//! directory and ask for byte ranges; an unpacked tile has another length than the directory says, and Android keeps the
//! ranges and the header. So a version of the apps has to come first that asks for a tile by its name (zoom/x/y), which
//! a server can answer from any archive, or that reads this one with `owm_map`. Until the older versions are gone they
//! need an ordinary archive.

pub mod check;
pub mod compare;
pub mod tables;

use openwebmap_tiles::convert::{self, Job, Result};
use openwebmap_tiles::pmtiles::{Reader, gunzip};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;
use tables::TableFile;

const FORMAT: &str = "owm-map 2";
const METADATA: &str = "openwebmap:tiles";
/// In the header: not compressed, of a type that PMTiles doesn't know.
pub const TILES: [u8; 2] = [1, 0];
const GZIPPED_MVT: [u8; 2] = [2, 1];

/// Opens an archive with ordinary vector tiles.
pub fn open_mvt(path: &Path) -> Result<Reader> {
    let reader = Reader::open(path)?;
    if reader.header().0[98..100] != GZIPPED_MVT {
        return Err(format!("{}: not gzipped vector tiles", path.display()).into());
    }
    Ok(reader)
}

/// Writes the archive `output` and, beside it, the tables. Returns why tiles were kept as they are, and how many.
/// Goes on where it was if it was stopped.
pub fn pack(
    reader: &Reader,
    output: &Path,
    files: &[TableFile],
    threads: usize,
) -> Result<BTreeMap<&'static str, u64>> {
    let mut metadata: Value = serde_json::from_slice(&reader.metadata()?)?;
    let list = files.iter().map(|f| json!({ "minzoom": f.zooms.0, "maxzoom": f.zooms.1, "file": f.name }));
    metadata[METADATA] = json!({ "format": FORMAT, "tables": list.collect::<Vec<_>>() });
    let names: Vec<&str> = files.iter().map(|f| &f.name[..]).collect();
    let recipe = format!("{FORMAT}, {}", names.join(", "));
    let kept = Mutex::new(BTreeMap::new());
    for f in files {
        f.write(output.parent().unwrap_or(Path::new("")))?;
    }
    let metadata = serde_json::to_vec(&metadata)?;
    let job = Job { output, metadata, recipe: &recipe, tiles: Some(TILES), threads, leave_out: None };
    convert::run(&job, reader, |z, _, _, stored| {
        let mvt = gunzip(stored)?;
        let file = tables::of_zoom(files, z)?;
        Ok(owm_map::encode(&file.tables, &mvt).unwrap_or_else(|why| {
            *kept.lock().unwrap().entry(why).or_default() += 1;
            owm_map::plain(&mvt)
        }))
    })?;
    Ok(kept.into_inner().unwrap())
}

/// CPU time of this thread: the clock on the wall says little on a busy machine.
pub fn cpu() -> std::time::Duration {
    let mut t = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut t) };
    std::time::Duration::new(t.tv_sec as u64, t.tv_nsec as u32)
}
