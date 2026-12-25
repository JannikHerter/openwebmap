//! route-split <folder> <junctions of a part>: how well a graph can be divided.
use route_build::{packs::Files, split::split};
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut files = Files::open(&args[1]);
    let keys = files.keys();
    let s = split(&mut files, &keys, args[2].parse().unwrap(), 2);
    let mut size = vec![0; s.parts];
    s.part.iter().filter(|&&p| p != route_build::split::NOWHERE).for_each(|&p| size[usize::from(p)] += 1);
    println!("parts {size:?}, cuts {:?}", s.cuts.iter().map(Vec::len).collect::<Vec<_>>());
    println!("{} MB at most", route_build::util::rss_mb());
}
