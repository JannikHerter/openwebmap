//! `owm-tiles`: rewrites a downloaded PMTiles archive tile by tile into a smaller one.
//! One subcommand per archive; the reading, writing and resuming is shared (`convert.rs`).

mod convert;
mod filter;
mod mvt;
mod pmtiles;
mod slim;

use std::path::Path;

const USAGE: &str = "usage: owm-tiles slim <in.pmtiles> <out.pmtiles> <threads> <keep.json>";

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
        ["slim", input, output, threads, keep] => {
            let threads = threads.parse().map_err(|_| USAGE)?;
            slim::run(Path::new(input), Path::new(output), threads, Path::new(keep))
        }
        _ => Err(USAGE.into()),
    }
}
