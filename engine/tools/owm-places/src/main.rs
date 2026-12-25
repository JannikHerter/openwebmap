//! owm-places: makes the dump that the geocoder's index is built from, out of OSM.

mod changes;
mod compute;
mod dump;
mod extract;
mod importance;
mod living;
mod middle;
mod objects;
mod postcodes;
mod records;
mod score;
mod tags;

/// For a trial: what is in use, and the most that was, as the program sees it (not what the system gave it).
pub mod counted {
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
    pub static LIVE: AtomicUsize = AtomicUsize::new(0);
    pub static PEAK: AtomicUsize = AtomicUsize::new(0);
    pub struct Counted;
    unsafe impl GlobalAlloc for Counted {
        unsafe fn alloc(&self, l: Layout) -> *mut u8 {
            PEAK.fetch_max(LIVE.fetch_add(l.size(), Relaxed) + l.size(), Relaxed);
            unsafe { System.alloc(l) }
        }
        unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
            LIVE.fetch_sub(l.size(), Relaxed);
            unsafe { System.dealloc(p, l) }
        }
    }
    #[global_allocator]
    static ALL: Counted = Counted;
    pub fn say() -> String {
        format!("live {} MB, most {} MB", LIVE.load(Relaxed) >> 20, PEAK.load(Relaxed) >> 20)
    }
}

use std::cell::RefCell;
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use owm_living::apply::Delta;
use owm_living::follow::{Part, follow, open_base, remove, take_with};
use owm_living::store::{Store, compare};
use serde_json::Value;

const USAGE: &str =
    "owm-places compute [--views <qrank.csv>] <country> <dump.jsonl> <osm.pbf> [<changes.osc.gz> …]
owm-places records [--views <qrank.csv>] <store> [<records.jsonl or -> [<time>]]
                                                            the same inside a store of owm-living: `apply` keeps them up to date
owm-places apply <store> <changes.osc.gz>…                  takes the region's daily files into the store
owm-places follow <folder> <region.poly> <daily url> [once] keeps <folder>/live up to date with OSM: `owm-living follow`, with records
owm-places since <mark> <store> <changes.jsonl>             which records changed since <mark>, and sets it anew. It is a fork
                                                            of the store, so it takes no space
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

/// Writes a file that is there whole or not at all.
fn write(
    path: &str,
    fill: impl FnOnce(&mut dyn FnMut(Value) -> io::Result<()>) -> io::Result<()>,
) -> io::Result<()> {
    let part = format!("{path}.part");
    let mut out = BufWriter::with_capacity(1 << 20, File::create(&part)?);
    fill(&mut |v| dump::write(&v, &mut out))?;
    out.into_inner().map_err(|e| e.into_error())?.sync_all()?;
    std::fs::rename(part, path)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(|a| &**a).collect();
    let (views, args) = match &args[..] {
        [what @ ("compute" | "records"), "--views", file, rest @ ..] => {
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
            write(out, |each| compute::run(&region, home, views, each))
        })(),
        ["records", dir, out @ ..] if out.len() <= 2 => (|| {
            let mut store = Store::open(Path::new(dir))?;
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
        ["apply", dir, files @ ..] if !files.is_empty() => (|| {
            let mut store = Store::open(Path::new(dir))?;
            let base = open_base(&store)?;
            for file in files {
                let start = std::time::Instant::now();
                let changes = owm_living::osc::read(Path::new(file))?;
                let sequence = store.kv.sequence + 1;
                let taken = take_with(&mut store, base.as_ref(), changes, sequence, Some(&update))?;
                println!("{file}: {taken}, {} ms", start.elapsed().as_millis());
            }
            Ok(())
        })(),
        // (for a trial: the planet's minutes, one by one)
        ["minutes", dir, region, files @ ..] => (|| {
            let mut store = Store::open(Path::new(dir))?;
            let region = owm_living::region::Region::parse(&std::fs::read_to_string(region)?)?;
            for file in files {
                let start = std::time::Instant::now();
                let taken = owm_living::follow::take_minutes(
                    &mut store,
                    None,
                    &region,
                    &[PathBuf::from(file)],
                    Some(&update),
                )?;
                eprintln!("STEP\t{file}");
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
        ["since", mark, dir, out] => (|| {
            // the store can go on meanwhile: what is compared is what the next mark has
            let (next, mut store) = (PathBuf::from(format!("{mark}.new")), Store::open(Path::new(dir))?);
            remove(&next)?;
            let sequence = store.kv.sequence;
            let now = Store { kv: store.kv.fork(&next, sequence)? };
            drop(store);
            let changes = living::since(&Store::open(Path::new(mark))?, &now)?;
            write(out, |each| changes.iter().try_for_each(|(id, sides)| each(living::json(id, sides)?)))?;
            remove(Path::new(mark))?;
            std::fs::rename(next, mark)
        })(),
        ["check", dir, new] => (|| {
            let mut store = Store::open(Path::new(dir))?;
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
