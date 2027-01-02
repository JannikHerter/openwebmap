//! Re-encodes the vector tiles of an archive, and checks that none is lost.
//!   map-pack train <in.pmtiles> <folder for the tables>
//!   map-pack pack <in.pmtiles> <out.pmtiles> [--tables <file>]... [--threads n]
//!   map-pack check <in.pmtiles> <out.pmtiles> [--threads n]
//! `pack` trains tables with the archive's own tiles if it gets none.

use map_pack::tables::TableFile;
use map_pack::{check, open_mvt, pack, tables};
use openwebmap_tiles::convert::Result;
use openwebmap_tiles::pmtiles::Reader;
use std::path::Path;

const USAGE: &str = "usage: map-pack train <in.pmtiles> <folder>
       map-pack pack <in.pmtiles> <out.pmtiles> [--tables <file>]... [--threads n]
       map-pack check <in.pmtiles> <out.pmtiles> [--threads n]";

fn main() {
    if let Err(e) = run() {
        eprintln!("map-pack: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [command, input, output, options @ ..] = &args[..] else { return Err(USAGE.into()) };
    let (input, output) = (Path::new(input), Path::new(output));
    let mut threads = std::thread::available_parallelism().map_or(1, usize::from);
    let mut files = vec![];
    for option in options.chunks(2) {
        match option {
            [name, n] if name == "--threads" && command != "train" => {
                threads = n.parse().map_err(|_| USAGE)?
            }
            [name, file] if name == "--tables" && command == "pack" => {
                files.push(TableFile::read(Path::new(file))?);
            }
            _ => return Err(USAGE.into()),
        }
    }
    let reader = open_mvt(input)?;
    match &command[..] {
        "train" => {
            std::fs::create_dir_all(output)?;
            tables::train(&reader)?.iter().try_for_each(|f| f.write(output))
        }
        "pack" => {
            if files.is_empty() {
                files = tables::train(&reader)?;
            }
            for (why, n) in pack(&reader, output, &files, threads)? {
                println!("{n} tiles stay as they are: {why}");
            }
            Ok(())
        }
        "check" => {
            let (tiles, zooms) = check::check(&reader, output, threads)?;
            println!(
                "zoom   compared   bytes before    after  ratio   ms to decode: median    90 %  slowest"
            );
            let (mut before, mut after) = (0, 0);
            for (z, mut zoom) in zooms {
                zoom.times.sort_unstable();
                let n = zoom.times.len();
                let ms = |k: usize| zoom.times[k.min(n - 1)].as_secs_f64() * 1e3;
                println!(
                    "{z:4} {n:10} {:14} {:8} {:6.3} {:22.3} {:7.3} {:8.3}",
                    zoom.before,
                    zoom.after,
                    zoom.after as f64 / zoom.before as f64,
                    ms(n / 2),
                    ms(n * 9 / 10),
                    ms(n - 1)
                );
                before += zoom.before;
                after += zoom.after;
            }
            println!(
                "all {tiles} tiles are the same; {before} -> {after} bytes, {:.3}",
                after as f64 / before as f64
            );
            let tables: u64 =
                tables::beside(output, &Reader::open(output)?)?.iter().map(tables::TableFile::size).sum();
            let [before, after] = [input, output].map(|path| std::fs::metadata(path).map(|m| m.len()));
            let (before, after) = (before?, after? + tables);
            println!(
                "with directories and {tables} bytes of tables: {before} -> {after} bytes, {:.3}",
                after as f64 / before as f64
            );
            Ok(())
        }
        _ => Err(USAGE.into()),
    }
}
