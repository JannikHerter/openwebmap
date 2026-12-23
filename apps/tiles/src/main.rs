//! `owm-tiles`: rewrites a downloaded PMTiles archive tile by tile into a smaller one.
//! One subcommand per archive; the reading, writing and resuming is shared (`convert.rs`).

mod convert;
mod pmtiles;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result: convert::Result<()> = match args.first().map(String::as_str) {
        _ => Err("usage: owm-tiles <command> <in.pmtiles> <out.pmtiles> [options]".into()),
    };
    if let Err(e) = result {
        eprintln!("owm-tiles: {e}");
        std::process::exit(1);
    }
}
