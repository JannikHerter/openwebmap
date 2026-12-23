//! `owm-tiles`: rewrites a downloaded PMTiles archive tile by tile into a smaller one.
//! One subcommand per archive; the reading, writing and resuming is shared (`convert.rs`).

mod convert;
mod filter;
mod mvt;
mod pmtiles;
mod remote;
mod slim;

use crate::pmtiles::Reader;
use std::path::Path;

const USAGE: &str = "usage: owm-tiles slim <in.pmtiles> <out.pmtiles> <threads> <keep.json>
       owm-tiles slim <url> <out.pmtiles> <threads> <keep.json> <west,south,east,north>";

fn main() {
    if let Err(e) = run() {
        eprintln!("owm-tiles: {e}");
        std::process::exit(1);
    }
}

fn run() -> convert::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        ["slim", input, output, threads, keep, ref area @ ..] => {
            let threads = threads.parse().map_err(|_| USAGE)?;
            let reader = match area {
                [] => Reader::open(Path::new(input))?,
                [area] => {
                    let area: Vec<f64> = area.split(',').map(str::parse).collect::<Result<_, _>>()?;
                    let area = area.try_into().map_err(|_| USAGE)?;
                    Reader::open_remote(input, area)?
                }
                _ => return Err(USAGE.into()),
            };
            slim::run(&reader, Path::new(output), threads, Path::new(keep))
        }
        _ => Err(USAGE.into()),
    }
}
