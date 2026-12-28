//! Writes the packs `graph` and `hierarchy.<vehicle>` of a part of a Valhalla graph, and `manifest.json` next to them.
//! From a pack of `graph-pack` (`<file>.pack`) it takes all roads: the box is only noted in the manifest, and `--name`,
//! `--block` and `--limits` are that program's. The folder's own `graph.pack` stays as it is: for another vehicle.
//!   route-build <valhalla_tiles.tar | graph.pack> <west,south,east,north> <folder> [--name release] [--block junctions]
//!     [--cell states] [--kb size of a search block] [--fast states] [--part junctions] [--limits]
//!     [--vehicle name] [--tiles valhalla_tiles.tar]
//! `--vehicle`: `car`, or `bike-city` and so on ([`Vehicle::NAMES`]).
//! `--tiles`: what the pack was made from, noted for `route-live` and for comparing with a server that has the same
//! (with `--block`, if it wasn't made with 1024).
//! `--part`: works on parts of so many junctions, one after the other, which takes less memory.
//! `--limits`: driving speeds follow the tagged speed limit. The order is kept in the folder for the next time.

use graph_pack::{convert, order, valhalla};
use owm_route::vehicle::Vehicle;
use route_build::{graph, speeds, tree};
use std::fs::File;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let option = |name: &str| args.iter().position(|a| a == name).map(|i| args[i + 1].clone());
    let number = |name: &str, default: usize| option(name).map_or(default, |v| v.parse().unwrap());
    let bbox: Vec<f64> = args[2].split(',').map(|v| v.parse().unwrap()).collect();
    let folder = &args[3];
    let notes = |text: String| format!("\"box\":[{}]{text}", args[2]);
    // with these two the roads of a block can be found in Valhalla's files again
    let made =
        |tiles: &File, block: usize| format!(",\"tiles\":{},\"block\":{block}", speeds::written(tiles));
    std::fs::create_dir_all(folder).unwrap();
    if args[1].ends_with(".pack") {
        let has = |o: &str| args.iter().any(|a| a == o);
        let late = ["--name", "--limits"].into_iter().find(|o| has(o));
        let late = late.or(Some("--block").filter(|o| has(o) && !has("--tiles")));
        assert!(late.is_none(), "{} is for graph-pack: this graph is finished", late.unwrap());
        let made = option("--tiles").map(|t| made(&File::open(t).unwrap(), number("--block", 1024)));
        graph::copy(&args[1], folder, &notes(made.unwrap_or_default()));
    } else {
        let file = File::open(&args[1]).unwrap();
        // the file isn't written while this runs
        let map = unsafe { memmap2::Mmap::map(&file).unwrap() };
        let a = valhalla::Archive::new(&map);
        let mut g = valhalla::Graph::read(&a, bbox.try_into().unwrap());
        if args.iter().any(|a| a == "--limits") {
            convert::use_limits(&a, &mut g);
        }
        println!("{} junctions, {} directed roads", g.nodes.len(), g.edges.len());
        let block = number("--block", 1024);
        let o = order::order(&g, block);
        let c = convert::Converter::new(&a, &g, &o, 4096);
        let more = convert::More::new(&a, &g);
        let source = graph::Source {
            d: &c.d,
            count: c.blocks(),
            block: &|b| c.block(b),
            shapes: &|b, x| c.shapes(&a, b, x, &mut Default::default()),
            guide: &|b, x| c.guide(&a, &more, b, x).to_bytes(),
        };
        graph::write(&source, folder, &option("--name").unwrap_or("try".into()), &notes(made(&file, block)));
    }
    let o = tree::Options::default();
    tree::write(
        folder,
        &tree::Options {
            vehicle: option("--vehicle").map_or(o.vehicle, |v| Vehicle::named(&v).expect("a vehicle")),
            cell: number("--cell", o.cell as usize) as u32,
            kb: number("--kb", o.kb as usize) as f32,
            fast: number("--fast", o.fast as usize) as u32,
            part: number("--part", o.part),
        },
    );
}
