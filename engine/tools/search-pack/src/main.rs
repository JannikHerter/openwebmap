//! The search's static pack: build it from the server's index, ask it, measure it.
//!
//! ```text
//! search-pack build --index DIR --out FILE [--bbox W,S,E,N] [--threads 2] [--area 8000] …
//! search-pack ask --pack FILE '/api?q=…'          one answer, and what it loaded
//! search-pack answer --pack FILE < questions.ndjson > answers.ndjson    (measure.rs: `answers`)
//! search-pack typing --pack FILE --queries FILE [--every 10] [--worst 20] [--ahead]
//! search-pack pasted --pack FILE --queries FILE [--every 10]          only whole queries, nothing loaded
//! search-pack town --pack FILE --queries FILE [--every 100] [--store 24]    five searches in the same town
//! search-pack serve --pack FILE [--listen 127.0.0.1:2333] [--workers 2]
//! ```

#[cfg(feature = "build")]
mod build;
#[cfg(feature = "build")]
mod context;
mod measure;

use std::fs::File;
use std::path::PathBuf;
use std::sync::Arc;

use owm_search::pack::Limits;

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn number<T: std::str::FromStr>(args: &[String], name: &str, default: T) -> T {
    let Some(v) = arg(args, name) else { return default };
    v.parse().unwrap_or_else(|_| {
        eprintln!("{name} {v}: not a number");
        std::process::exit(2)
    })
}

fn limits(args: &[String]) -> Limits {
    let d = Limits::default();
    Limits {
        short_places: number(args, "--short-places", d.short_places),
        near_places: number(args, "--near-places", d.near_places),
        near_areas: number(args, "--near-areas", d.near_areas),
<<<<<<< HEAD
=======
        village_places: number(args, "--village-places", d.village_places),
>>>>>>> t3/search-small-tables
        buckets: number(args, "--buckets", d.buckets),
        like: number(args, "--like", d.like),
        alone: number(args, "--alone", d.alone),
        together: number(args, "--together", d.together),
        anywhere: number(args, "--anywhere", d.anywhere),
        typo_areas: number(args, "--typo-areas", d.typo_areas),
        typo_places: number(args, "--typo-places", d.typo_places),
        meant: number(args, "--meant", d.meant),
        rare: number(args, "--rare", d.rare),
        meant_bytes: number(args, "--meant-bytes", d.meant_bytes),
        meant_areas: number(args, "--meant-areas", d.meant_areas),
        parts: number(args, "--parts", d.parts),
        typing_areas: number(args, "--typing-areas", d.typing_areas),
        named_areas: number(args, "--named-areas", d.named_areas),
<<<<<<< HEAD
=======
        towns: number(args, "--towns", d.towns),
>>>>>>> t3/search-small-tables
        small_town: number(args, "--small-town", d.small_town),
        streets: number(args, "--streets", d.streets),
        near_sheets: number(args, "--near-sheets", d.near_sheets),
        nearest: number(args, "--nearest", d.nearest),
        nearest_of: number(args, "--nearest-of", d.nearest_of),
        work: number(args, "--work", d.work),
<<<<<<< HEAD
=======
        tagged: number(args, "--tagged", d.tagged),
        memory: number(args, "--memory", d.memory),
        shelf: number(args, "--shelf", d.shelf),
>>>>>>> t3/search-small-tables
    }
}

fn main() -> std::io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        #[cfg(feature = "build")]
        Some("build") => {
            let d = build::Options::default();
            let o = build::Options {
                bbox: arg(&args, "--bbox").map(|b| {
                    let v: Vec<f64> = b.split(',').filter_map(|v| v.parse().ok()).collect();
                    v.try_into().expect("--bbox west,south,east,north")
                }),
                threads: number(&args, "--threads", d.threads),
                area: number(&args, "--area", d.area),
                bucket: number(&args, "--bucket", d.bucket),
                common: number(&args, "--common", d.common),
                top: number(&args, "--top", d.top),
                shape: owm_search::pack::tree::write::Shape {
                    node: number(&args, "--node", d.shape.node),
                    flat: number(&args, "--flat", d.shape.flat),
                    leaf: number(&args, "--leaf", d.shape.leaf),
                    part: number(&args, "--part", d.shape.part),
                    word: number(&args, "--word", d.shape.word),
                },
                country: number(&args, "--country", d.country),
                page: number(&args, "--page", d.page),
                kind: number(&args, "--kind", d.kind),
                letters: number(&args, "--letters", d.letters),
<<<<<<< HEAD
=======
                kinds: number(&args, "--kinds", d.kinds),
>>>>>>> t3/search-small-tables
            };
            let index = PathBuf::from(arg(&args, "--index").expect("--index DIR"));
            let out = PathBuf::from(arg(&args, "--out").expect("--out FILE"));
            let report = build::build(&index, &out, &o)?;
<<<<<<< HEAD
=======
            println!("id {:032x}", report.id);
>>>>>>> t3/search-small-tables
            println!("{:<24} {:>12} {:>12}", "section", "unpacked", "stored");
            for (name, raw, stored) in report.sections {
                println!("{name:<24} {raw:>12} {stored:>12}");
            }
            for line in report.notes {
                println!("{line}");
            }
        }
        Some(c @ ("ask" | "answer" | "typing" | "pasted" | "town" | "serve")) => {
            let file = Arc::new(File::open(arg(&args, "--pack").expect("--pack FILE"))?);
            let limits = limits(&args);
            match c {
                "ask" => measure::ask(&file, args.last().expect("a request"), limits)?,
                "answer" => {
                    let out = std::io::BufWriter::new(std::io::stdout().lock());
                    measure::answers(&file, limits, std::io::stdin().lock(), out)?;
                }
                "serve" => {
                    let listen = arg(&args, "--listen").unwrap_or("127.0.0.1:2333".into());
                    let store = number(&args, "--store", 256) << 20;
                    measure::serve(file, &listen, number(&args, "--workers", 2), store, limits)?;
                }
                "pasted" => {
                    let path = PathBuf::from(arg(&args, "--queries").expect("--queries FILE"));
                    let queries = measure::queries(&path, number(&args, "--every", 10))?;
                    measure::pasted(&file, &queries, limits, number(&args, "--worst", 10))?;
                }
                "town" => {
                    let path = PathBuf::from(arg(&args, "--queries").expect("--queries FILE"));
                    measure::town(
                        &file,
                        &measure::queries(&path, 1)?,
                        limits,
                        number(&args, "--every", 100),
                        number(&args, "--store", measure::STORE >> 20) << 20,
                    )?;
                }
                _ => {
                    let path = PathBuf::from(arg(&args, "--queries").expect("--queries FILE"));
                    let queries = measure::queries(&path, number(&args, "--every", 10))?;
                    measure::typing(
                        &file,
                        &queries,
                        limits,
                        number(&args, "--worst", 20),
                        args.iter().any(|a| a == "--ahead"),
                    )?;
                }
            }
        }
        _ => {
            eprintln!("usage: see the top of src/main.rs");
            std::process::exit(2);
        }
    }
    Ok(())
}
