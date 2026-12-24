//! owm-places: makes the dump that the geocoder's index is built from, out of OSM.

mod changes;
mod compute;
mod dump;
mod extract;
mod importance;
mod middle;
mod records;
mod score;
mod tags;

use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use serde_json::Value;

const USAGE: &str =
    "owm-places compute [--views <qrank.csv>] <country> <dump.jsonl> <osm.pbf> [<changes.osc.gz> …]
owm-places changes <dump before> <dump.jsonl> <changes.jsonl>
owm-places score <our dump> <dump.jsonl> <differences.tsv>";

fn read(path: &str, mut each: impl FnMut(Value) -> io::Result<()>) -> io::Result<()> {
    for line in BufReader::with_capacity(1 << 20, File::open(path)?).lines() {
        each(serde_json::from_str(&line?)?)?;
    }
    Ok(())
}

/// Writes a file that is there whole or not at all.
fn write(
    path: &str,
    fill: impl FnOnce(&mut dyn FnMut(Value) -> io::Result<()>) -> io::Result<()>,
) -> io::Result<()> {
    let part = format!("{path}.part");
    let mut out = BufWriter::with_capacity(1 << 20, File::create(&part)?);
    fill(&mut |v| {
        serde_json::to_writer(&mut out, &v)?;
        out.write_all(b"\n")
    })?;
    out.into_inner().map_err(|e| e.into_error())?.sync_all()?;
    std::fs::rename(part, path)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(|a| &**a).collect();
    let (views, args) = match &args[..] {
        ["compute", "--views", file, rest @ ..] => (*file, [&["compute"], rest].concat()),
        all => ("/dev/null", all.to_vec()),
    };
    let done = match &args[..] {
        ["compute", home, out, pbf, changes @ ..] => (|| {
            let changes: Vec<PathBuf> = changes.iter().map(PathBuf::from).collect();
            let region = extract::Region::read(Path::new(pbf), &changes)?;
            let views = BufReader::with_capacity(1 << 20, File::open(views)?);
            write(out, |each| compute::run(&region, home, views, each))
        })(),
        ["changes", before, after, out] => (|| {
            let (mut old, mut new) = (changes::Sums::default(), changes::Sums::default());
            read(before, |l| Ok(old.add(&l)))?;
            read(after, |l| Ok(new.add(&l)))?;
            write(out, |each| new.since(&old).into_iter().try_for_each(each))
        })(),
        ["score", ours, dump, differences] => (|| {
            let mut score = score::Score::default();
            read(ours, |l| Ok(score.add(&l)))?;
            let out = BufWriter::new(File::create(differences)?);
            score.run(|each| read(dump, each), out)
        })(),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
