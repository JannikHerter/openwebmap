use std::io;
use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use owm_living::apply::apply;
use owm_living::base::Base;
use owm_living::build::build;
use owm_living::draw::MAX_ZOOM;
use owm_living::kv::Section;
use owm_living::osc;
use owm_living::store::{Store, compare};
use owm_living::tile::TileId;
use owm_living::{far, places, pmtiles, tiles};

const USAGE: &str = "owm-living: OSM as a store that takes OSM's changes

  build <file.osm.pbf> <store> [<parts>]   a new store (more parts: slower, less memory)
  apply <store> <changes.osc.gz>…          take change files, in this order, one version each
  tiles <store> [<base.pmtiles> [<zoom>]]  draw the map's tiles (from this zoom on), with the ocean and the landcover
                                           out of <base>; `apply` keeps them up to date from then on
  tile <store> <z> <x> <y> <file.mvt>      write one tile to a file
  export <store> <file.pmtiles> <w,s,e,n>  all tiles as an archive
  compare <store> <store>                  are they equal, byte by byte?
  info <store>                             what is in it";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = match args[..] {
        ["build", pbf, dir] => run_build(pbf, dir, 1),
        ["build", pbf, dir, parts] => run_build(pbf, dir, parts.parse().unwrap_or(1).max(1)),
        ["apply", dir, ref files @ ..] if !files.is_empty() => run_apply(dir, files),
        ["tiles", dir] => run_tiles(dir, None, 0),
        ["tiles", dir, base] => run_tiles(dir, Some(base), 0),
        ["tiles", dir, base, z] => run_tiles(dir, Some(base), z.parse().unwrap_or(0)),
        ["tile", dir, z, x, y, file] => run_tile(dir, [z, x, y], file),
        ["export", dir, file, bounds] => run_export(dir, file, bounds),
        ["compare", a, b] => run_compare(a, b),
        ["info", dir] => info(dir),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    if let Some(peak) = peak_memory() {
        println!("at most {peak} MB of memory");
    }
    match result {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

/// Linux only.
fn peak_memory() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let line = status.lines().find_map(|l| l.strip_prefix("VmHWM:"))?;
    Some(line.trim().split(' ').next()?.parse::<u64>().ok()? / 1000)
}

fn run_build(pbf: &str, dir: &str, parts: usize) -> io::Result<bool> {
    let start = Instant::now();
    let mut store = Store { kv: build(Path::new(pbf), Path::new(dir), parts)? };
    places::build(&mut store)?;
    store.kv.commit()?;
    println!("built in {:.1} s", start.elapsed().as_secs_f64());
    info(dir)
}

fn run_apply(dir: &str, files: &[&str]) -> io::Result<bool> {
    let mut store = Store::open(Path::new(dir))?;
    let (base, min_zoom) = (base_of(dir)?, tile_zoom(&store));
    for file in files {
        let start = Instant::now();
        let changes = osc::read(Path::new(file))?;
        let n = changes.len();
        let read = start.elapsed();
        let delta = apply(&mut store, changes)?;
        places::update(&mut store, &delta)?;
        let applied = start.elapsed();
        let drawn = match min_zoom {
            Some(z) => tiles::update(&mut store, base.as_ref(), &delta, z)?,
            None => Default::default(),
        };
        let tiled = start.elapsed();
        store.kv.sequence += 1;
        let (blocks, bytes) = store.kv.commit()?;
        println!(
            "{file}: {n} changes, {} objects differ, {} drawn again, {} tiles drawn, {} differ, {blocks} blocks, {:.2} MB, ms: {} read, {} apply, {} tiles, {} commit",
            delta.before.len(),
            drawn.objects,
            drawn.tiles,
            drawn.changed,
            bytes as f64 / 1e6,
            read.as_millis(),
            (applied - read).as_millis(),
            (tiled - applied).as_millis(),
            (start.elapsed() - tiled).as_millis()
        );
    }
    Ok(true)
}

/// The first zoom a store has tiles for, if it has any.
fn tile_zoom(store: &Store) -> Option<u8> {
    let first = store.kv.keys().into_iter().find(|k| k.0 == Section::Tiles)?;
    Some(TileId::from_number(first.1).z)
}

/// The store remembers its base: an update with another one would mix the two.
fn base_of(dir: &str) -> io::Result<Option<Base>> {
    match std::fs::read_to_string(Path::new(dir).join("base")) {
        Ok(path) => Base::open(Path::new(path.trim())).map(Some),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn run_tiles(dir: &str, base: Option<&str>, min_zoom: u8) -> io::Result<bool> {
    let start = Instant::now();
    let mut store = Store::open(Path::new(dir))?;
    if let Some(base) = base {
        std::fs::write(Path::new(dir).join("base"), base)?;
    }
    let base = base_of(dir)?;
    far::build(&mut store, tiles::context())?;
    println!("the map from far away: {:.1} s", start.elapsed().as_secs_f64());
    for zooms in [min_zoom..=far::NEAR - 1, min_zoom.max(far::NEAR)..=MAX_ZOOM] {
        let start = Instant::now();
        let drawn = tiles::build(&mut store, base.as_ref(), zooms.clone())?;
        let time = start.elapsed().as_secs_f64();
        println!("zooms {zooms:?}: {} tiles, {} with content, {time:.1} s", drawn.tiles, drawn.changed);
    }
    store.kv.commit()?;
    println!("all tiles drawn in {:.1} s", start.elapsed().as_secs_f64());
    info(dir)
}

fn run_tile(dir: &str, zxy: [&str; 3], file: &str) -> io::Result<bool> {
    let number = |s: &str| s.parse::<u32>().map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e));
    let tile = TileId { z: number(zxy[0])? as u8, x: number(zxy[1])?, y: number(zxy[2])? };
    let Some(data) = tiles::read(&Store::open(Path::new(dir))?, tile)? else { return Ok(false) };
    std::fs::write(file, data)?;
    Ok(true)
}

fn run_export(dir: &str, file: &str, bounds: &str) -> io::Result<bool> {
    let wrong = || io::Error::new(io::ErrorKind::InvalidInput, "the bounds are west,south,east,north");
    let bounds: Vec<f64> = bounds.split(',').filter_map(|v| v.parse().ok()).collect();
    let bounds = bounds.try_into().map_err(|_| wrong())?;
    let size = pmtiles::export(&Store::open(Path::new(dir))?, Path::new(file), bounds)?;
    println!("{:.1} MB", size as f64 / 1e6);
    Ok(true)
}

fn run_compare(a: &str, b: &str) -> io::Result<bool> {
    let (a, b) = (Store::open(Path::new(a))?, Store::open(Path::new(b))?);
    let result = compare(&a, &b)?;
    println!("{} blocks, {} differ", result.blocks, result.different.len());
    for key in result.different.iter().take(20) {
        println!("  {key:?}");
    }
    Ok(result.different.is_empty())
}

fn info(dir: &str) -> io::Result<bool> {
    let store = Store::open(Path::new(dir))?;
    for (section, (blocks, bytes)) in store.kv.sizes() {
        println!("{section:?}: {blocks} blocks, {:.1} MB", bytes as f64 / 1e6);
    }
    println!("sequence {}", store.kv.sequence);
    Ok(true)
}
