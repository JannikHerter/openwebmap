//! Makes a pack of heights from GLO-30 and Mapterhorn's terrain tiles, and checks it against them.
//!   height-pack train <out.tables> <inputs>
//!   height-pack build <out.pack> --tables <file> <inputs>
//!   height-pack check <in.pack> <inputs>
//! Inputs:
//!   --tiles <planet.pmtiles>            Mapterhorn's archive, or an extract of it up to zoom 12
//!   --box <west,south,east,north>       all tiles of zoom 8 that it touches
//!   --glo <folder>                      files of GLO-30 and the bucket's tileList.txt (not for `check`)
//!   --national <list>                   the tiles from finer models, as lines of "zoom/x/y exact" or "zoom/x/y
//!                                       steps" (default: none, all land is GLO-30's)
//!   --threads <n>
//! `check` fails if a height is further off than how it is stored explains. `build` checks its pack too, before it gets
//! its name.

use height_pack::glo::Glo;
use height_pack::plan::{How, National, Plan};
use height_pack::published::{Area, Published};
use height_pack::{build, check, read_tables, train};
use openwebmap_tiles::convert::Result;
use owm_heights::tables;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

const USAGE: &str = "usage: height-pack train <out.tables> <inputs>
       height-pack build <out.pack> --tables <file> <inputs>
       height-pack check <in.pack> <inputs>
inputs: --tiles <planet.pmtiles> --box <west,south,east,north> --glo <folder> [--national <list>] [--threads <n>]";

fn main() {
    if let Err(e) = run() {
        eprintln!("height-pack: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [command, file, options @ ..] = &args[..] else { return Err(USAGE.into()) };
    let known: &[&str] = match &command[..] {
        "train" => &["--tiles", "--box", "--glo", "--national", "--threads"],
        "build" => &["--tiles", "--box", "--glo", "--national", "--threads", "--tables"],
        "check" => &["--tiles", "--box", "--national", "--threads"],
        _ => return Err(USAGE.into()),
    };
    let mut given: HashMap<&str, &str> = HashMap::new();
    for option in options.chunks(2) {
        let [name, value] = option else { return Err(USAGE.into()) };
        if !known.contains(&&name[..]) || given.insert(name, value).is_some() {
            return Err(format!("{name}: not an option of {command}, or there twice\n{USAGE}").into());
        }
    }
    let option = |name: &str| given.get(name).copied();
    let need = |name: &str| option(name).ok_or_else(|| format!("{name} is missing\n{USAGE}"));
    let threads = match option("--threads") {
        Some(n) => n.parse().ok().filter(|n| *n > 0).ok_or(USAGE)?,
        None => std::thread::available_parallelism().map_or(1, usize::from),
    };
    let file = Path::new(file);

    // everything that can be wrong first: the work takes hours
    let area = Area::parse(need("--box")?)?;
    let national = match option("--national") {
        Some(path) => National::parse(&std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?)?,
        None => National::default(),
    };
    let glo = if command == "check" { None } else { Some(Glo::open(Path::new(need("--glo")?))?) };
    let tables = if command == "build" { read_tables(Path::new(need("--tables")?))? } else { vec![] };
    let published = Published::open(Path::new(need("--tiles")?), area)?;
    let plan = Plan::new(&published, &national)?;
    let of = |how: How| plan.0.iter().filter(|c| c.pixels.is_some_and(|p| p.1 == how)).count();
    println!(
        "{} cells (tiles of zoom 11) with land: {} with samples of GLO-30, {} with exact national pixels, {} with \
         national pixels in steps",
        plan.0.len(),
        plan.0.iter().filter(|c| c.samples.is_some()).count(),
        of(How::Exact),
        of(How::Steps)
    );

    let Some(glo) = glo else { return say_check(check::check(file, &published, &plan, threads)?, file) };
    if command == "train" && file.exists() {
        read_tables(file).map_err(|e| format!("won't replace what isn't tables: {e}"))?;
    }
    plan.need_samples(&published, &glo)?;
    if command == "train" {
        let (tables, cells) = train::train(&published, &glo, &plan, threads)?;
        // (complete or not there)
        let mut part = PathBuf::from(file);
        part.as_mut_os_string().push(".part");
        std::fs::write(&part, tables::to_bytes(&tables)).map_err(|e| format!("{}: {e}", part.display()))?;
        std::fs::rename(&part, file)?;
        println!("tables from {cells:?} cells: samples, national in steps and exact, tiles of zooms 1 to 10");
        return Ok(());
    }
    let (sizes, rows) = build::build(&published, &glo, &plan, &tables, file, threads)?;
    for size in sizes {
        println!("{:8} {:8} blocks {:14} bytes", size.name, size.blocks, size.bytes);
    }
    println!("{:8} {:30} bytes", "all", std::fs::metadata(file)?.len());
    say_check(rows, file)
}

fn say_check(rows: check::Rows, pack: &Path) -> Result<()> {
    println!("metres that heights are off from the published tiles:");
    println!("zoom  heights                    tiles  published bytes    mean    99 %     max");
    for ((kind, z), row) in &rows {
        println!(
            "{z:4}  {:22} {:9} {:16} {:7.3} {:7.2} {:7.2}",
            kind.name(),
            row.tiles,
            row.bytes,
            row.mean(),
            row.share(0.99),
            row.most()
        );
    }
    let published: u64 = rows.iter().filter(|((kind, _), _)| !kind.is_second()).map(|(_, r)| r.bytes).sum();
    let bytes = std::fs::metadata(pack)?.len();
    println!("{published} bytes published, {bytes} in the pack: {:.4}", bytes as f64 / published as f64);
    match &check::broken(&rows)[..] {
        [] => Ok(()),
        broken => Err(broken.join("\n").into()),
    }
}
