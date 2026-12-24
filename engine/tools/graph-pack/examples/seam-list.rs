//! The cells more than some km inside a piece's rim that differ from the whole's, and the roads in them that do.
//!   seam-list <whole.pack> <its root> <piece.pack> <its root> <west,south,east,north of the piece> <km>

use graph_pack::pack::Reader;
use owm_graph::search::Blocks;
use owm_store::cell;
use std::collections::BTreeSet;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let files = [1, 3].map(|i| std::fs::File::open(&args[i]).unwrap());
    let maps = files.each_ref().map(|f| unsafe { memmap2::Mmap::map(f).unwrap() });
    let [whole, piece] = [0, 1].map(|i| {
        Reader::new(&maps[i], args[2 + 2 * i].parse().unwrap()).unwrap_or_else(|_| panic!("no pack"))
    });
    let b: Vec<f64> = args[5].split(',').map(|v| v.parse().unwrap()).collect();
    let far: f64 = args[6].parse().unwrap();
    let there: BTreeSet<u64> = piece.keys("roads").unwrap_or_default().into_iter().collect();
    for key in whole.keys("roads").unwrap_or_default() {
        let (x, y, level) = cell::place(key);
        let size = f64::from(1 << level.min(30));
        let lon = |x: u32| f64::from(x) / size * 360.0 - 180.0;
        let lat =
            |y: u32| (std::f64::consts::PI * (1.0 - 2.0 * f64::from(y) / size)).sinh().atan().to_degrees();
        let across = lat(y).to_radians().cos();
        let sides =
            [(lon(x) - b[0]) * across, (b[2] - lon(x + 1)) * across, lat(y + 1) - b[1], b[3] - lat(y)];
        let km = sides.into_iter().fold(f64::MAX, f64::min) * 111.2;
        if km < far || !there.contains(&key) {
            continue;
        }
        let raw = |r: &Reader| r.stored("roads", key).ok().flatten().unwrap().to_vec();
        if raw(&whole) == raw(&piece) {
            continue;
        }
        let (p, q) = (whole.block(key).ok().unwrap(), piece.block(key).ok().unwrap());
        println!(
            "cell {level}/{x}/{y} {km:.1} km inside, {:.3},{:.3} to {:.3},{:.3}, borders {}",
            lat(y + 1),
            lon(x),
            lat(y),
            lon(x + 1),
            if p.border == q.border { "same" } else { "differ" }
        );
        if p.edges.len() != q.edges.len() {
            println!("  other number of roads");
            continue;
        }
        for (a, c) in p.edges.iter().zip(&q.edges) {
            let same =
                (a.length, a.density, a.not_thru, a.rare, a.up, a.down, a.grade, a.curvature, a.heading)
                    == (
                        c.length,
                        c.density,
                        c.not_thru,
                        c.rare,
                        c.up,
                        c.down,
                        c.grade,
                        c.curvature,
                        c.heading,
                    );
            if !same {
                println!("  {a:?}\n  {c:?}\n   {:?}", whole.d.way(&p, a.way));
            }
        }
    }
}
