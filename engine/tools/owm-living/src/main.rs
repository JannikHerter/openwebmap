use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use owm_living::base::Base;
use owm_living::build::build;
use owm_living::draw::MAX_ZOOM;
use owm_living::follow::{Follow, Source, next_file, open_base, take, take_minutes};
use owm_living::kv::{Section, TilesFrom};
use owm_living::model::Object;
use owm_living::osc;
use owm_living::region::Region;
use owm_living::store::{Store, compare, different_objects};
use owm_living::tile::TileId;
use owm_living::{far, places, pmtiles, tiles};

const USAGE: &str = "owm-living: OSM as a store that takes OSM's changes

  build <file.osm.pbf> <store> [<MB>]      a new store (more memory for sorting: a little faster)
  apply <store> <sequence.osc.gz>…         take the change files that follow, in this order, one version each
  fork <store> <new store> <sequence>      a second store that starts as the first one: for the planet's minutely changes, with
                                           the sequence of the last one the first store has for sure
  minutes <store> <region.poly> <n> <sequence.osc.gz>…
                                           take the planet's minutely change files that follow, n at a time
  follow <folder> <region.poly> <daily url> [once]
                                           keep <folder>/live up to date with OSM. <folder>/base is a store of the region,
                                           its daily files are at the url (Geofabrik's `…-updates`)
  tiles <store> [<base.pmtiles> [<zoom>]]  draw the map's tiles (from this zoom on), with the ocean and the landcover
                                           out of <base>; `apply` keeps them up to date from then on
  tile <store> <z> <x> <y> <file.mvt>      write one tile to a file
  export <store> <file.pmtiles> <w,s,e,n>  all tiles as an archive, in the bounds also those with only ocean and
                                           landcover
  compare <store> <store>                  are they equal, byte by byte?
  info <store>                             what is in it";

/// What a build holds in memory before it writes, in bytes.
const MEMORY: usize = 512 << 20;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = match args[..] {
        ["build", pbf, dir] => run_build(pbf, dir, MEMORY),
        ["build", pbf, dir, mb] => run_build(pbf, dir, mb.parse().unwrap_or(512).max(16) << 20),
        ["apply", dir, ref files @ ..] if !files.is_empty() => run_apply(dir, files),
        ["fork", dir, new, sequence] => run_fork(dir, new, sequence),
        ["minutes", dir, region, n, ref files @ ..] if !files.is_empty() => {
            run_minutes(dir, region, n, files)
        }
        ["follow", dir, region, daily] => run_follow(dir, region, daily, false),
        ["follow", dir, region, daily, "once"] => run_follow(dir, region, daily, true),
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

fn run_build(pbf: &str, dir: &str, memory: usize) -> io::Result<bool> {
    let start = Instant::now();
    let mut store = Store { kv: build(Path::new(pbf), Path::new(dir), memory)? };
    places::build(&mut store)?;
    store.kv.commit()?;
    println!("built in {:.1} s", start.elapsed().as_secs_f64());
    info(dir)
}

fn run_apply(dir: &str, files: &[&str]) -> io::Result<bool> {
    let mut store = Store::open(Path::new(dir))?;
    let base = open_base(&store)?;
    for file in files {
        let start = Instant::now();
        let sequence = next_file(Path::new(file), store.kv.sequence)?;
        let changes = osc::read(Path::new(file))?;
        let taken = take(&mut store, base.as_ref(), changes, sequence)?;
        println!("{file}: {taken}, {} ms", start.elapsed().as_millis());
    }
    Ok(true)
}

fn run_fork(dir: &str, new: &str, sequence: &str) -> io::Result<bool> {
    let sequence = sequence.parse().map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
    Store::open(Path::new(dir))?.kv.fork(Path::new(new), sequence)?;
    info(new)
}

fn run_minutes(dir: &str, region: &str, n: &str, files: &[&str]) -> io::Result<bool> {
    let region = Region::parse(&std::fs::read_to_string(region)?)?;
    let mut store = Store::open(Path::new(dir))?;
    let base = open_base(&store)?;
    let files: Vec<PathBuf> = files.iter().map(PathBuf::from).collect();
    for files in files.chunks(n.parse().unwrap_or(1).max(1)) {
        let start = Instant::now();
        let taken = take_minutes(&mut store, base.as_ref(), &region, files)?;
        println!("{}: {taken}, {} ms", store.kv.sequence, start.elapsed().as_millis());
    }
    Ok(true)
}

/// Asks once a minute, and for a new day once an hour. A failure (no network) is said, and tried again.
fn run_follow(dir: &str, region: &str, daily: &str, once: bool) -> io::Result<bool> {
    let region = Region::parse(&std::fs::read_to_string(region)?)?;
    let now = || SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let say = |what: String| println!("{} {what}", now());
    let follow = Follow {
        dir: Path::new(dir),
        region: &region,
        daily,
        minutely: "https://planet.openstreetmap.org/replication/minute",
        source: &Curl,
        say: &say,
    };
    let mut next_day = 0;
    loop {
        let start = now();
        if start >= next_day {
            // the minutes go on without it
            match follow.days() {
                Ok(()) => next_day = start + 3600,
                Err(e) if once => return Err(e),
                Err(e) => say(format!("no new day, again in a minute: {e}")),
            }
        }
        match follow.minutes() {
            Ok(state) => say(format!("has all changes up to {} ({})", state.time, state.sequence)),
            Err(e) if once => return Err(e),
            Err(e) => say(format!("no new minutes, again in a minute: {e}")),
        }
        if once {
            return Ok(true);
        }
        std::thread::sleep(Duration::from_secs(60u64.saturating_sub(now().saturating_sub(start)).max(5)));
    }
}

/// The program `curl`: a client with TLS in here would be larger than all the rest.
struct Curl;

impl Source for Curl {
    fn get(&self, url: &str) -> io::Result<Vec<u8>> {
        let args = ["-fsSL", "--retry", "3", "--max-time", "120", "-A", "osm-replication-client", "--", url];
        let out = Command::new("curl").args(args).output()?;
        if !out.status.success() {
            return Err(io::Error::other(String::from_utf8_lossy(&out.stderr).trim().to_owned() + " " + url));
        }
        Ok(out.stdout)
    }
}

fn run_tiles(dir: &str, base: Option<&str>, min_zoom: u8) -> io::Result<bool> {
    let start = Instant::now();
    let mut store = Store::open(Path::new(dir))?;
    let path = base;
    let base = path.map(|path| Base::open(Path::new(path))).transpose()?;
    let path = path.map(std::fs::canonicalize).transpose()?.map(|path| path.to_string_lossy().into_owned());
    let from = path.zip(base.as_ref()).map(|(path, base)| (base.fingerprint, path));
    store.kv.tiles = Some(TilesFrom { format: tiles::FORMAT, first_zoom: min_zoom, base: from });
    // trial only: PART=outer, then PART=near on the same store
    let part = std::env::var("PART").unwrap_or_default();
    if part != "near" {
        for section in [Section::Tiles, Section::Far] {
            for old in store.kv.numbers(section, 0, u64::MAX) {
                store.kv.put((section, old), Vec::new())?;
            }
        }
        far::build(&mut store, tiles::context(), MEMORY)?;
        println!("the map from far away: {:.1} s", start.elapsed().as_secs_f64());
    }
    let all = [min_zoom..=far::NEAR - 1, min_zoom.max(far::NEAR)..=MAX_ZOOM];
    for zooms in match part.as_str() { "outer" => &all[..1], "near" => &all[1..], _ => &all[..] } {
        let start = Instant::now();
        let drawn = tiles::build(&mut store, base.as_ref(), zooms.clone(), MEMORY)?;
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
    let store = Store::open(Path::new(dir))?;
    let size = pmtiles::export(&store, open_base(&store)?.as_ref(), Path::new(file), bounds)?;
    println!("{:.1} MB", size as f64 / 1e6);
    Ok(true)
}

fn run_compare(a: &str, b: &str) -> io::Result<bool> {
    let (a, b) = (Store::open(Path::new(a))?, Store::open(Path::new(b))?);
    if a.kv.sequence != b.kv.sequence {
        println!("not the same data: sequence {} and {}", a.kv.sequence, b.kv.sequence);
    }
    let result = compare(&a, &b)?;
    println!("{} blocks, {} differ", result.blocks, result.different.len());
    for key in result.different.iter().take(20) {
        println!("  {key:?}");
    }
    let objects = different_objects(&a, &b, &result.different)?;
    println!("{} objects differ", objects.len());
    for [a, b] in objects.iter().take(50) {
        let what = |o: &Option<Object>| o.as_ref().map_or("not there".into(), |o| format!("{o:?}"));
        println!("  {}\n  {}\n", what(a), what(b));
    }
    Ok(result.different.is_empty() && a.kv.sequence == b.kv.sequence)
}

fn info(dir: &str) -> io::Result<bool> {
    let store = Store::open(Path::new(dir))?;
    for (section, (blocks, bytes)) in store.kv.sizes() {
        println!("{section:?}: {blocks} blocks, {:.1} MB", bytes as f64 / 1e6);
    }
    println!("sequence {}", store.kv.sequence);
    Ok(true)
}
