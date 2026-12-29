//! `owm-tiles`: rewrites a downloaded PMTiles archive tile by tile into a smaller one.
//! One subcommand per archive; the reading, writing and resuming is shared (`convert.rs`).

use openwebmap_tiles::pmtiles::{Reader, parse_areas};
use openwebmap_tiles::{convert, leave_out, slim, terrain};
use std::path::Path;

const USAGE: &str = "usage: owm-tiles slim <in.pmtiles> <out.pmtiles> <threads> <keep.json>
       owm-tiles slim <url> <out.pmtiles> <threads> <keep.json> <west,south,east,north>[;…]
       owm-tiles terrain <in.pmtiles> <out.pmtiles> [threads [<west,south,east,north>[;…]]]
Before the command, --coarse-outside=<zoom>:<west,south,east,north>[;…] leaves the deeper tiles out
that touch none of these areas. The areas after terrain's threads are what the archive was cut to: only noted.";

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
    let coarse = args.first().and_then(|a| a.strip_prefix("--coarse-outside="));
    let rule = coarse.map(leave_out::Rule::parse).transpose()?;
    let rule = rule.as_ref();
    match args[usize::from(coarse.is_some())..] {
        ["slim", input, output, ref n, keep, ref area @ ..] => {
            let reader = match area {
                [] => Reader::open(Path::new(input))?,
                [areas] => Reader::open_remote(input, &parse_areas(areas).map_err(|_| USAGE)?)?,
                _ => return Err(USAGE.into()),
            };
            slim::run(&reader, Path::new(output), threads(Some(n))?, Path::new(keep), rule)
        }
        ["terrain", input, output, ref rest @ ..] if rest.len() < 3 => {
            let boxes = rest.get(1).copied();
            if let Some(boxes) = boxes {
                parse_areas(boxes).map_err(|_| USAGE)?;
            }
            terrain::run(Path::new(input), Path::new(output), threads(rest.first())?, rule, boxes)
        }
        _ => Err(USAGE.into()),
    }
}
