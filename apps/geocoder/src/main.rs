//! OpenWebMap geocoder: a Photon-compatible search server on a tantivy index.
//!
//!   zstd -dc a.jsonl.zst b.jsonl.zst | geocoder build --out DIR [--tmp DIR] [--mem-mb 2048]
//!       [--threads 2] [--languages de,nl,en,fr] [--extra-tags name,opening_hours,...]
//!       [--names FILE]   (names for churches OSM has none for; names.rs)
//!       [--facilities FILE]   (facilities and access tags from OSM; facilities.rs)
//!   geocoder serve --index DIR [--listen 0.0.0.0:2322] [--workers N] [--deadline-ms 1500] [--log-slow-ms 1000]
//!       [--venues FILE]   (venue outlines for /inside; default: venues.geojsonl next to the index)
//!       [--keep-mb N]     (keep up to N MB of the index that searches use in memory; keep.rs)
//!   geocoder limits [--listen 0.0.0.0:2324] [--route 3000/100] [--search 2400/80] [--tiles 10000/200] [--packs 10000/200]
//!       (what one client may ask of the gateway: points at once / per second; limits.rs)
//!   geocoder health [127.0.0.1:2322]                (exit 0 if /status answers)
//!   geocoder query --index DIR 'q=Berlin&lang=de'      (one /api request, for debugging)
//!   geocoder reverse --index DIR 'lat=52.5&lon=13.4'
//!   geocoder conflate --index DIR [--threads N] < addresses.jsonl > extra.jsonl
//!       (address registers → house numbers OSM lacks, as dump lines for `build`; conflate.rs)
//!   geocoder inside --index DIR [--venues FILE] 'lat=52.36&lon=4.885&osm=W29989787'
//!   geocoder brand --index DIR 'q=ikea&lat=48.2&lon=9.5'  (one /brand request)
//!   geocoder along --index DIR 'line=…&osm_tag=amenity:fuel'  (one /along request)
//!   geocoder stats --index DIR   (where the text index's bytes are: postings per field and term length)

use std::io::{self, BufReader};
use std::path::PathBuf;
use std::sync::Arc;

use openwebmap_geocoder::{build, conflate, engine, keep, limits, offline, server, venues};

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn list(s: Option<String>, default: &str) -> Vec<String> {
    s.unwrap_or_else(|| default.to_string())
        .split(',')
        .map(|x| x.trim().to_string())
        .filter(|x| !x.is_empty())
        .collect()
}

fn health(addr: &str) -> io::Result<()> {
    use std::io::{Read, Write};
    let mut s = std::net::TcpStream::connect(addr)?;
    s.set_read_timeout(Some(std::time::Duration::from_secs(3)))?;
    s.write_all(b"GET /status HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
    let mut buf = String::new();
    s.read_to_string(&mut buf)?;
    if buf.starts_with("HTTP/1.1 200") {
        Ok(())
    } else {
        Err(io::Error::other(buf.lines().next().unwrap_or("").to_string()))
    }
}

/// The venue outlines (--venues, else venues.geojsonl next to the index directory). Without
/// them the server runs as before and /inside finds nothing.
fn load_venues(args: &[String], index: &std::path::Path) -> venues::Venues {
    let path = arg(args, "--venues").map(PathBuf::from).unwrap_or_else(|| {
        index.parent().unwrap_or(std::path::Path::new(".")).join("venues.geojsonl")
    });
    let t = std::time::Instant::now();
    match venues::Venues::load(&path) {
        Ok(v) => {
            eprintln!("{} venues from {} in {:.1} s", v.len(), path.display(), t.elapsed().as_secs_f64());
            v
        }
        Err(e) => {
            eprintln!("no venues ({}: {e}): /inside finds nothing", path.display());
            venues::Venues::default()
        }
    }
}

fn usage() -> ! {
    eprintln!(
        "usage:\n  geocoder build --out DIR [--tmp DIR] [--mem-mb N] [--threads N] [--languages de,nl,en,fr] [--place-languages es,tr] [--extra-tags a,b] [--names FILE] [--facilities FILE] [--max-bad-ratio 0.001] < dump.jsonl\n  geocoder serve --index DIR [--listen ADDR] [--workers N] [--deadline-ms N] [--log-slow-ms N] [--venues FILE] [--keep-mb N]\n  geocoder limits [--listen ADDR] [--route BURST/PER_SECOND] [--search …] [--tiles …] [--packs …]\n  geocoder health [ADDR]\n  geocoder query|reverse|inside|brand|along --index DIR [--venues FILE] 'QUERYSTRING'\n  geocoder offline --index DIR --bbox W,S,E,N --region ID --out FILE.sqlite\n  geocoder conflate --index DIR [--threads N] < addresses.jsonl > extra.jsonl\n  geocoder stats --index DIR"
    );
    std::process::exit(2)
}

fn main() -> io::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let Some(cmd) = args.get(1) else { usage() };
    match cmd.as_str() {
        "build" => {
            let out = PathBuf::from(arg(&args, "--out").unwrap_or_else(|| usage()));
            let opts = build::Options {
                tmp: arg(&args, "--tmp").map(PathBuf::from).unwrap_or_else(|| out.join("tmp")),
                out,
                mem_mb: arg(&args, "--mem-mb").and_then(|s| s.parse().ok()).unwrap_or(2048),
                threads: arg(&args, "--threads").and_then(|s| s.parse().ok()).unwrap_or(2),
                languages: list(arg(&args, "--languages"), "de,nl,en,fr"),
                place_languages: list(arg(&args, "--place-languages"), ""),
                extra_tags: list(arg(&args, "--extra-tags"), ""),
                max_bad_ratio: arg(&args, "--max-bad-ratio").and_then(|s| s.parse().ok()).unwrap_or(0.001),
                names: arg(&args, "--names").map(PathBuf::from),
                facilities: arg(&args, "--facilities").map(PathBuf::from),
            };
            let stdin = io::stdin();
            build::build(stdin.lock(), &opts)?;
            let _ = std::fs::remove_dir_all(&opts.tmp);
            Ok(())
        }
        "serve" => {
            let dir = PathBuf::from(arg(&args, "--index").unwrap_or_else(|| usage()));
            if !dir.join("meta.json").is_file() {
                eprintln!(
                    "error: no geocoder index in {} (meta.json missing). Build it with scripts/data/import-geocoder.sh",
                    dir.display()
                );
                std::process::exit(1);
            }
            let engine = match engine::Engine::open(&dir) {
                Ok(mut e) => {
                    e.venues = load_venues(&args, &dir);
                    Arc::new(e)
                }
                Err(e) => {
                    eprintln!("error: cannot open the index in {}: {e}", dir.display());
                    std::process::exit(1);
                }
            };
            let listen = arg(&args, "--listen").unwrap_or_else(|| "0.0.0.0:2322".into());
            let mut limits = server::Limits::default();
            let num = |name: &str| arg(&args, name).and_then(|s| s.parse::<u64>().ok());
            if let Some(v) = num("--log-slow-ms") {
                limits.log_slow_ms = v as u128;
            }
            if let Some(v) = num("--workers") {
                limits.workers = v.max(1) as usize;
            }
            if let Some(v) = num("--deadline-ms") {
                limits.deadline = std::time::Duration::from_millis(v);
            }
            if let Some(mb) = num("--keep-mb").filter(|&mb| mb > 0) {
                match keep::start(&dir, mb << 20) {
                    Ok(()) => eprintln!("keeping up to {mb} MB of the index in memory"),
                    Err(e) => eprintln!("the index's pages aren't kept in memory (ulimit memlock?): {e}"),
                }
            }
            server::serve(engine, &listen, limits)
        }
        "limits" => {
            let mut amounts = limits::AMOUNTS;
            for (a, name) in amounts.iter_mut().zip(["--route", "--search", "--tiles", "--packs"]) {
                if let Some(text) = arg(&args, name) {
                    *a = limits::amount(&text).unwrap_or_else(|| usage());
                }
            }
            let private_too = std::env::var("RATE_LIMIT_PRIVATE_CLIENTS").as_deref() != Ok("0");
            let listen = arg(&args, "--listen").unwrap_or_else(|| "0.0.0.0:2324".into());
            limits::serve(limits::Limiter::new(amounts, private_too), &listen)
        }
        "health" => {
            // for the container health check: GET /status on the given address
            let addr = args.get(2).cloned().unwrap_or_else(|| "127.0.0.1:2322".into());
            match health(&addr) {
                Ok(()) => Ok(()),
                Err(e) => {
                    eprintln!("unhealthy: {e}");
                    std::process::exit(1);
                }
            }
        }
        "query" | "reverse" | "inside" | "brand" | "along" => {
            let dir = PathBuf::from(arg(&args, "--index").unwrap_or_else(|| usage()));
            let q = args.last().cloned().unwrap_or_default();
            let mut engine = engine::Engine::open(&dir)?;
            if cmd == "inside" {
                engine.venues = load_venues(&args, &dir);
            }
            let t = std::time::Instant::now();
            let out = match cmd.as_str() {
                "query" => server::handle_search(&engine, &q),
                "reverse" => server::handle_reverse(&engine, &q),
                "brand" => server::handle_brand(&engine, &q),
                "along" => server::handle_along(&engine, &q),
                _ => server::handle_inside(&engine, &q),
            };
            eprintln!("{:.1} ms", t.elapsed().as_secs_f64() * 1000.0);
            match out {
                Ok(s) => println!("{s}"),
                Err(e) => {
                    eprintln!("error: {e}");
                    std::process::exit(1);
                }
            }
            Ok(())
        }
        "conflate" => {
            let dir = PathBuf::from(arg(&args, "--index").unwrap_or_else(|| usage()));
            let threads = arg(&args, "--threads").and_then(|s| s.parse().ok()).unwrap_or(2);
            let engine = engine::Engine::open(&dir)?;
            let t = std::time::Instant::now();
            let stdin = io::stdin();
            let stdout = io::stdout();
            let out = io::BufWriter::with_capacity(1 << 20, stdout.lock());
            let st = conflate::run(&engine, BufReader::with_capacity(1 << 20, stdin.lock()), out, threads)?;
            eprintln!("conflate: {st:?} in {:.0} s", t.elapsed().as_secs_f64());
            Ok(())
        }
        "stats" => {
            let dir = PathBuf::from(arg(&args, "--index").unwrap_or_else(|| usage()));
            engine::Engine::open(&dir)?.print_stats()
        }
        "offline" => {
            // an offline region's search index for the Android app (offline.rs)
            let dir = PathBuf::from(arg(&args, "--index").unwrap_or_else(|| usage()));
            let out = PathBuf::from(arg(&args, "--out").unwrap_or_else(|| usage()));
            let bbox: Vec<f64> = arg(&args, "--bbox")
                .unwrap_or_else(|| usage())
                .split(',')
                .map(|v| v.trim().parse::<f64>())
                .collect::<Result<_, _>>()
                .unwrap_or_else(|_| usage());
            let [w, s, e, n] = bbox[..] else { usage() };
            let region = arg(&args, "--region").unwrap_or_default();
            let engine = engine::Engine::open(&dir)?;
            let t = std::time::Instant::now();
            let stats = offline::write(&engine, &out, &offline::Options { bbox: [w, s, e, n], region })?;
            eprintln!("{} documents, {} bytes: {stats:?} in {:.0} s", stats.docs, stats.bytes, t.elapsed().as_secs_f64());
            Ok(())
        }
        _ => usage(),
    }
}
