//! `owm-tiles`: rewrites a downloaded PMTiles archive tile by tile into a smaller one.
//! One subcommand per archive; the reading, writing and resuming is shared (`convert.rs`).

mod convert;
mod filter;
mod mvt;
mod pmtiles;
mod slim;
mod terrain;

use std::path::Path;

const USAGE: &str = "usage: owm-tiles slim <in.pmtiles> <out.pmtiles> <threads> <keep.json>
       owm-tiles terrain <in.pmtiles> <out.pmtiles> [threads]";

fn main() {
    if let Err(e) = run() {
        eprintln!("owm-tiles: {e}");
        std::process::exit(1);
    }
}

fn run() -> convert::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let threads = |n: Option<&&str>| match n {
        Some(n) => n.parse().map_err(|_| USAGE),
        None => Ok(std::thread::available_parallelism().map_or(1, usize::from)),
    };
    match &args[..] {
        ["slim", input, output, n, keep] => {
            slim::run(Path::new(input), Path::new(output), threads(Some(n))?, Path::new(keep))
        }
        ["terrain", input, output, rest @ ..] if rest.len() < 2 => {
            terrain::run(Path::new(input), Path::new(output), threads(rest.first())?)
        }
        _ => Err(USAGE.into()),
    }
}
