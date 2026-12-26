//! Writes the file of what is different right now: closed roads, measured speeds, and what they do to a hierarchy.
//!   route-live <folder> <known.txt> <file> [--vehicle name] [--cell states] [--kb size] [--fast states]
//!     [--more thousandths]
//! With the options the folder's hierarchy was built with. `--more`: shortcuts whose cost changes by less stay as they
//! are.
//!   route-live --valhalla <valhalla_tiles.tar> <west,south,east,north> <traffic.tar> <folder> <known.txt>
//! makes the list from the file Valhalla reads, for a folder made from the same tiles and box (see `speeds.rs`).
//!   route-live --invent <share> <folder> <known.txt>
//! makes one up, to try it: that share of the main roads is slow, and some roads are closed.

use owm_route::vehicle::Vehicle;
use owm_store::retry;
use route_build::packs::Files;
use route_build::speeds;
use route_build::tree::{Options, live::live};

fn graph(folder: &str) -> Files {
    Files::graph(&format!("{folder}/graph.pack"))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    // before the speeds are read
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    if args[1] == "--valhalla" {
        let bbox: Vec<f64> = args[3].split(',').map(|v| v.parse().unwrap()).collect();
        let now = speeds::traffic(&args[4]);
        let known = speeds::of_valhalla(&args[2], bbox.try_into().unwrap(), &now, &args[5]);
        println!("{} of {} roads are here", known.len(), now.len());
        std::fs::write(&args[6], speeds::write(at, &mut graph(&args[5]), &known)).unwrap();
        return;
    }
    if args[1] == "--invent" {
        let files = &mut graph(&args[3]);
        let known = speeds::invent(files, args[2].parse().unwrap());
        std::fs::write(&args[4], speeds::write(at, files, &known)).unwrap();
        return;
    }
    let option = |name: &str| args.iter().position(|a| a == name).map(|i| args[i + 1].clone());
    let number = |name: &str, default: usize| option(name).map_or(default, |v| v.parse().unwrap());
    let o = Options::default();
    let o = Options {
        vehicle: option("--vehicle").map_or(o.vehicle, |v| Vehicle::named(&v).expect("a vehicle")),
        cell: number("--cell", o.cell as usize) as u32,
        kb: number("--kb", o.kb as usize) as f32,
        fast: number("--fast", o.fast as usize) as u32,
        ..o
    };
    let (at, about, known) =
        speeds::read(&std::fs::read_to_string(&args[2]).unwrap()).expect("a list of roads");
    let mut files = graph(&args[1]);
    let data = files.data.clone();
    let here = files.ask(&mut retry(move |s| data.graph_crc(s))).unwrap().0;
    assert_eq!(about, here, "a list of another graph's roads");
    std::fs::write(&args[3], live(&args[1], &o, &known, number("--more", 50) as u32, at)).unwrap();
}
