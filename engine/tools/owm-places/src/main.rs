//! owm-places: makes the dump that the geocoder's index is built from, out of OSM.

mod changes;
mod compute;
mod dump;
mod extract;
mod importance;
mod living;
mod mark;
mod middle;
mod objects;
mod postcodes;
mod records;
mod score;
mod shares;
mod tags;

use std::cell::RefCell;
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use owm_living::apply::Delta;
use owm_living::follow::{Part, follow, next_file, open_base, take_with};
use owm_living::kv::Section;
use owm_living::store::{Store, compare};
use serde_json::Value;

use crate::mark::Mark;

const USAGE: &str =
    "owm-places compute [--views <qrank.csv>] <country> <dump.jsonl> <osm.pbf> [<changes.osc.gz> …]
owm-places records [--views <qrank.csv>] <store> [<records.jsonl or -> [<time>]]
                                                            the same inside a store of owm-living: `apply` keeps them up to date
owm-places prepare [--views <qrank.csv>] <store>            for a large store, what `records` does on several machines: this once,
owm-places share <n>/<of> <store> <file>                    this on each of them, with a copy of the prepared store,
owm-places join <store> <files…>                            and then this once, with the files of all
owm-places apply <store> <changes.osc.gz>…                  takes the region's daily files into the store
owm-places follow <folder> <region.poly> <daily url> [once] keeps <folder>/live up to date with OSM: `owm-living follow`, with records
owm-places mark <mark> <store>                              remembers in the folder <mark> how the store is now. It shares the
                                                            store's files, so it takes no space
owm-places since <mark> <store> <changes.jsonl>             which records changed since then, and sets the mark anew
owm-places check <store> <new store>                        makes the records anew in a fork: are they the same?
owm-places changes <dump before> <dump.jsonl> <changes.jsonl>
owm-places score <our dump> <dump.jsonl> <differences.tsv>";

const SETTINGS: living::Settings = living::Settings { home: "" };

fn read(path: &str, mut each: impl FnMut(Value) -> io::Result<()>) -> io::Result<()> {
    for line in BufReader::with_capacity(1 << 20, File::open(path)?).lines() {
        each(serde_json::from_str(&line?)?)?;
    }
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(|a| &**a).collect();
    let (views, args) = match &args[..] {
        [what @ ("compute" | "records" | "prepare"), "--views", file, rest @ ..] => {
            (Some(*file), [&[*what], rest].concat())
        }
        all => (None, all.to_vec()),
    };
    let touched = RefCell::new(living::Touched::default());
    let update = |store: &mut Store, delta: &Delta, part: Part| {
        living::update(store, delta, part, &mut touched.borrow_mut(), &SETTINGS)
    };
    let done = match &args[..] {
        ["compute", home, out, pbf, changes @ ..] => (|| {
            let changes: Vec<PathBuf> = changes.iter().map(PathBuf::from).collect();
            let region = extract::Region::read(Path::new(pbf), &changes)?;
            let views = BufReader::with_capacity(1 << 20, File::open(views.unwrap_or("/dev/null"))?);
            dump::whole(Path::new(out), |each| compute::run(&region, home, views, each))
        })(),
        ["records", dir, out @ ..] if out.len() <= 2 => (|| {
            let mut store = open(dir)?;
            if let Some(file) = views {
                importance::keep(&mut store, BufReader::with_capacity(1 << 20, File::open(file)?))?;
            }
            if store.kv.records != Some(living::VERSION) {
                living::build(&mut store, &SETTINGS)?;
                store.kv.commit()?;
            }
            let time = out.get(1).unwrap_or(&"");
            out.iter().take(1).try_for_each(|out| {
                if *out == "-" {
                    let mut out = BufWriter::with_capacity(1 << 20, io::stdout());
                    living::export(&store, time, &mut out)?;
                    return out.flush();
                }
                let part = format!("{out}.part");
                let mut file = BufWriter::with_capacity(1 << 20, File::create(&part)?);
                living::export(&store, time, &mut file)?;
                file.into_inner().map_err(|e| e.into_error())?.sync_all()?;
                std::fs::rename(part, out)
            })
        })(),
        ["prepare", dir] => (|| {
            let mut store = open(dir)?;
            if let Some(file) = views {
                importance::keep(&mut store, BufReader::with_capacity(1 << 20, File::open(file)?))?;
            }
            living::prepare(&mut store)?;
            store.kv.commit()?;
            Ok(())
        })(),
        ["share", which, dir, out] => (|| {
            let numbers = which.split_once('/').and_then(|(n, of)| Some((n.parse().ok()?, of.parse().ok()?)));
            let (n, of) = numbers.ok_or_else(|| io::Error::other(format!("{which} isn't a share like 1/8")))?;
            let mut out = BufWriter::with_capacity(1 << 20, File::create(out)?);
            shares::share(&open(dir)?, &SETTINGS, n, of, &mut out)?;
            out.into_inner().map_err(|e| e.into_error())?.sync_all()
        })(),
        ["join", dir, files @ ..] if !files.is_empty() => (|| {
            let mut store = open(dir)?;
            let open = |file: &&str| Ok(BufReader::with_capacity(1 << 20, File::open(file)?));
            shares::join(&mut store, files.iter().map(open).collect::<io::Result<_>>()?)?;
            store.kv.commit()?;
            Ok(())
        })(),
        ["apply", dir, files @ ..] if !files.is_empty() => (|| {
            let mut store = open(dir)?;
            let base = open_base(&store)?;
            for file in files {
                let start = std::time::Instant::now();
                let sequence = next_file(Path::new(file), store.kv.sequence)?;
                let changes = owm_living::osc::read(Path::new(file))?;
                let taken = take_with(&mut store, base.as_ref(), changes, sequence, Some(&update))?;
                println!("{file}: {taken}, {} ms", start.elapsed().as_millis());
            }
            Ok(())
        })(),
        ["follow", dir, region, daily] => {
            follow(Path::new(dir), Path::new(region), daily, false, Some(&update))
        }
        ["follow", dir, region, daily, "once"] => {
            follow(Path::new(dir), Path::new(region), daily, true, Some(&update))
        }
        ["mark", mark, dir] => (|| {
            let mut store = open(dir)?;
            living::complete(&store)?;
            let mark = Mark::create(Path::new(mark))?;
            let now = mark.now(&mut store)?;
            mark.keep(now)
        })(),
        ["since", mark, dir, out] => {
            Mark::open(Path::new(mark)).and_then(|mark| mark.since(Path::new(dir), Path::new(out))).map(|before| {
                if before {
                    println!("the changes of a run that was stopped: ask again for those after them");
                }
            })
        }
        ["check", dir, new] => (|| {
            let mut store = open(dir)?;
            let sequence = store.kv.sequence;
            let mut fresh = Store { kv: store.kv.fork(Path::new(new), sequence)? };
            living::build(&mut fresh, &SETTINGS)?;
            let differ = compare(&store, &fresh)?;
            println!("{} blocks, {} differ", differ.blocks, differ.different.len());
            if differ.different.is_empty() {
                Ok(())
            } else {
                Err(io::Error::other(format!("{:?}", differ.different)))
            }
        })(),
        ["changes", before, after, out] => (|| {
            let (mut old, mut new) = (changes::Sums::default(), changes::Sums::default());
            read(before, |l| Ok(old.add(&l)))?;
            read(after, |l| Ok(new.add(&l)))?;
            dump::whole(Path::new(out), |each| new.since(&old).into_iter().try_for_each(each))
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

/// A store with data. `Store::open` makes a new one of a folder that has none, and from a mistyped path came records of nothing.
fn open(dir: &str) -> io::Result<Store> {
    let store = Store::open(Path::new(dir))?;
    if store.kv.numbers(Section::Objects, 0, u64::MAX).is_empty() {
        return Err(io::Error::new(io::ErrorKind::NotFound, format!("{dir}: no store with OSM's data")));
    }
    Ok(store)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_without_a_store_is_an_error() {
        let dir = std::env::temp_dir().join(format!("owm-places-none-{}", std::process::id()));
        for _ in 0..2 {
            assert_eq!(open(dir.to_str().unwrap()).err().map(|e| e.kind()), Some(io::ErrorKind::NotFound));
            // and one that is there, with other files
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("region.poly"), "x").unwrap();
        }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "nothing was made there");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_day_is_taken_once_and_none_is_left_out() {
        let next = |file: &str, sequence| next_file(Path::new(file), sequence).ok();
        assert_eq!(next("days/4928.osc.gz", 4927), Some(4928));
        for wrong in ["4927.osc.gz", "927.osc.gz", "4929.osc.gz", "28.osc.gz", "928.osc.gz", "day.osc.gz"] {
            assert_eq!(next(wrong, 4927), None, "{wrong}");
        }
        // as on the server: the folders have the other digits
        let day = |a, b, c| next(&format!("minute/{a}/{b}/{c}.osc.gz"), 7_430_858);
        assert_eq!((day("007", "430", "859"), day("007", "429", "859")), (Some(7_430_859), None));
        assert_eq!((next("004/928.osc.gz", 4927), next("005/000.osc.gz", 4999)), (Some(4928), Some(5000)));
        // without all of them it could be another one: 928 is also the end of 3928, and 430/859 that of 6,430,859
        assert_eq!((next("928.osc.gz", 3927), next("430/859.osc.gz", 7_430_858)), (None, None));
        assert_eq!(next("1.osc.gz", 0), None, "the store doesn't know its day");
    }
}
