//! owm-places: makes the geocoder's records from OSM. It works in steps with files between them, because which
//! street, town and county a place belongs to is found by a program of its own.

mod changes;
mod compute;
mod extract;
mod records;
mod score;
mod tags;

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use serde_json::Value;

const USAGE: &str = "owm-places extract <places.jsonl> <osm.pbf> [<changes.osc.gz> …]
owm-places compute <country> <records.jsonl> <osm.pbf> [<changes.osc.gz> …]
owm-places records <places.jsonl> <addresses.jsonl> <records.jsonl>
owm-places changes <records before> <records.jsonl> <changes.jsonl>
owm-places score <records.jsonl> <dump.jsonl> <differences.tsv>";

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

fn make_records(places: &str, addresses: &str, out: &str) -> io::Result<()> {
    let (mut all, mut at) = (HashMap::new(), HashMap::new());
    let mut order = vec![];
    read(places, |p| {
        if p["is"] == "place" {
            let p: records::Place = serde_json::from_value(p)?;
            order.push(p.id.clone());
            all.insert(p.id.clone(), p);
        }
        Ok(())
    })?;
    read(addresses, |a| {
        let a: records::Address = serde_json::from_value(a)?;
        at.insert(a.id.clone(), a);
        Ok(())
    })?;
    let maker = records::Maker::new(all, at);
    write(out, |each| order.iter().flat_map(|id| maker.of(id)).try_for_each(each))
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(|a| &**a).collect();
    let done = match &args[..] {
        ["extract", out, pbf, changes @ ..] => {
            let changes: Vec<PathBuf> = changes.iter().map(PathBuf::from).collect();
            let region = extract::Region::read(Path::new(pbf), &changes);
            region.and_then(|r| write(out, |each| extract::run(&r, each)))
        }
        ["compute", home, out, pbf, changes @ ..] => {
            let changes: Vec<PathBuf> = changes.iter().map(PathBuf::from).collect();
            let region = extract::Region::read(Path::new(pbf), &changes);
            region.and_then(|r| write(out, |each| compute::run(&r, home, each)))
        }
        ["records", places, addresses, out] => make_records(places, addresses, out),
        ["changes", before, after, out] => (|| {
            let (mut old, mut new) = (changes::Sums::default(), changes::Sums::default());
            read(before, |r| old.add(&r))?;
            read(after, |r| new.add(&r))?;
            write(out, |each| new.since(&old).into_iter().try_for_each(each))
        })(),
        ["score", records, dump, differences] => (|| {
            let mut ours = vec![];
            read(records, |r| {
                ours.push(r);
                Ok(())
            })?;
            let out = BufWriter::new(File::create(differences)?);
            score::Score::new(ours.into_iter()).run(BufReader::new(File::open(dump)?), out)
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
