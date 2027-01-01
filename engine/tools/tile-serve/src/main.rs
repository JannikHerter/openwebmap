//! Map and terrain tiles by name, from ordinary archives and from our packed ones, which the apps can't read:
//!   tile-serve serve <address:port> <layer>=<file>... [--origin <url>] [--threads n] [--gzip n]
//!                    [--webp <quality>,<method> | --png <level>] [--keep <folder>,<MB>]
//!   tile-serve measure <file> [<archive whose tiles to take>] [<tiles per zoom>]
//!   tile-serve replay <file> <list>          unpacks the tiles of a list, lines of "zoom/x/y"
//! An experiment: nothing uses it yet.

mod http;
mod layer;
mod measure;
mod png;
mod shelf;

use layer::{Effort, Image, Layer, Layers};
use openwebmap_tiles::convert::Result;
use std::path::Path;

const USAGE: &str =
    "usage: tile-serve serve <address:port> <layer>=<file>... [--origin <url>] [--threads <n>]
                        [--gzip <1-12>] [--webp <quality>,<method> | --png <1-12>] [--keep <folder>,<MB>]
       tile-serve measure <file> [<archive whose tiles to take> [<tiles per zoom>]]
       tile-serve replay <file> <list of zoom/x/y>";

fn main() {
    if let Err(e) = run() {
        eprintln!("tile-serve: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match &args[..] {
        ["measure", file, rest @ ..] if rest.len() < 3 => {
            let layer = Layer::open(Path::new(file))?;
            let from = Layer::open(Path::new(rest.first().unwrap_or(file)))?;
            let most = rest.get(1).map_or(Ok(100), |n| n.parse().map_err(|_| USAGE))?;
            measure::measure(&layer, &from.worker().all()?, most)
        }
        ["replay", file, list] => {
            let places: Option<Vec<_>> = std::fs::read_to_string(list)?
                .lines()
                .map(|l| {
                    let mut parts = l.split('/');
                    let (z, x, y) = (parts.next()?.parse().ok()?, parts.next()?, parts.next()?);
                    Some((z, x.parse().ok()?, y.parse().ok()?))
                })
                .collect();
            measure::replay(&Layer::open(Path::new(file))?, &places.ok_or("not a list of zoom/x/y")?)
        }
        ["serve", listen, rest @ ..] => {
            let effort = Effort { gzip: 1, image: Image::Png { level: 4 } };
            let (listen, origin) = (listen.to_string(), format!("http://{listen}"));
            let mut options = http::Options { listen, origin, threads: 2, effort, shelf: None };
            let mut layers = Layers::new();
            let mut rest = rest.iter();
            while let Some(&arg) = rest.next() {
                if let Some((name, file)) = arg.split_once('=').filter(|_| !arg.starts_with("--")) {
                    let layer = Layer::open(Path::new(file))?;
                    eprintln!("{name}: build {}, zoom {} to {}", layer.build, layer.zooms.0, layer.zooms.1);
                    layers.insert(name.to_string(), layer);
                    continue;
                }
                let value = rest.next().ok_or(USAGE)?;
                let number = |v: &str| v.parse::<u8>().map_err(|_| USAGE);
                match arg {
                    "--origin" => options.origin = value.trim_end_matches('/').to_string(),
                    "--threads" => options.threads = number(value)?.into(),
                    "--gzip" => options.effort.gzip = number(value)?,
                    "--png" => options.effort.image = Image::Png { level: number(value)? },
                    // finished terrain tiles, up to this size
                    "--keep" => {
                        let (folder, limit) = value.rsplit_once(',').ok_or(USAGE)?;
                        let limit = limit.parse::<u64>().map_err(|_| USAGE)? << 20;
                        options.shelf = Some(shelf::Shelf::open(Path::new(folder), limit)?);
                    }
                    "--webp" => {
                        let (quality, method) = value.split_once(',').ok_or(USAGE)?;
                        options.effort.image =
                            Image::WebP { quality: number(quality)?, method: number(method)? };
                    }
                    _ => return Err(USAGE.into()),
                }
            }
            http::serve(&layers, &options)
        }
        _ => Err(USAGE.into()),
    }
}
