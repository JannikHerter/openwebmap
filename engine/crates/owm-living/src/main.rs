use std::io;
use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use owm_living::apply::apply;
use owm_living::build::build;
use owm_living::osc;
use owm_living::store::{Store, compare};

const USAGE: &str = "owm-living: OSM as a store that takes OSM's changes

  build <file.osm.pbf> <store> [<parts>]   a new store (more parts: slower, less memory)
  apply <store> <changes.osc.gz>…          take change files, in this order, one version each
  compare <store> <store>                  are they equal, byte by byte?
  info <store>                             what is in it";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = match args[..] {
        ["build", pbf, dir] => run_build(pbf, dir, 1),
        ["build", pbf, dir, parts] => run_build(pbf, dir, parts.parse().unwrap_or(1).max(1)),
        ["apply", dir, ref files @ ..] if !files.is_empty() => run_apply(dir, files),
        ["compare", a, b] => run_compare(a, b),
        ["info", dir] => info(dir),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

fn run_build(pbf: &str, dir: &str, parts: usize) -> io::Result<bool> {
    let start = Instant::now();
    build(Path::new(pbf), Path::new(dir), parts)?;
    println!("built in {:.1} s", start.elapsed().as_secs_f64());
    info(dir)
}

fn run_apply(dir: &str, files: &[&str]) -> io::Result<bool> {
    let mut store = Store::open(Path::new(dir))?;
    for file in files {
        let start = Instant::now();
        let changes = osc::read(Path::new(file))?;
        let n = changes.len();
        let delta = apply(&mut store, changes)?;
        let (blocks, bytes) = store.kv.commit()?;
        println!(
            "{file}: {n} changes, {} objects differ, {blocks} blocks, {:.2} MB, {:.0} ms",
            delta.before.len(),
            bytes as f64 / 1e6,
            start.elapsed().as_secs_f64() * 1e3
        );
    }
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
