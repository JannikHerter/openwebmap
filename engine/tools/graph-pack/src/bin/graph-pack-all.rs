//! Makes one pack of a whole Valhalla graph, however large: area by area, with one set of tables, in the memory of
//! a few areas.
//!   graph-pack-all <valhalla_tiles.tar> <out.pack> [--name release] [--limits] [--no-check] [--box west,south,east,north] [--threads 4]
//!     [--block junctions: 1024] [--ways in the table: 4096] [--area junctions: 200000] [--train every n-th area: 1]
//!     [--tables other.pack --root where its root starts]
//! `--tables`: with those of another pack, so that equal cells have equal bytes in both.
//! `<out.pack>.shapes` and `.guide` are there while it runs. The check reads every cell back from the pack and
//! compares it with Valhalla's records, and follows each road from one area into another and back.

use graph_pack::area::{Plan, each};
use graph_pack::convert::{Converter, Kinds, More, use_limits};
use graph_pack::pack::{self, Checked, Reader, Trained};
use graph_pack::valhalla::Archive;
use owm_graph::rans::Counter;
use owm_store::PackWriter;
use std::fs::File;
use std::io::{self, BufWriter};
use std::time::Instant;

fn main() -> io::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let option = |name: &str| args.iter().position(|a| a == name).map(|i| args[i + 1].as_str());
    let has = |name: &str| args.iter().any(|a| a == name);
    let number = |name: &str, default: usize| option(name).map_or(default, |v| v.parse().unwrap());
    let threads = number("--threads", 4);
    let start = Instant::now();
    let done = |what: &str| println!("{:7.1} s  {what}", start.elapsed().as_secs_f64());

    // what can fail at once does so before the long work
    let file = File::open(&args[1]).unwrap_or_else(|e| panic!("{}: {e}", args[1]));
    let others = option("--tables").map(|path| {
        let bytes = std::fs::read(path).unwrap_or_else(|e| panic!("{path}: {e}"));
        let root = option("--root").expect("--root").parse().unwrap();
        let pack = Reader::new(&bytes, root);
        pack.unwrap_or_else(|_| panic!("{path}: no pack of this version with its root at {root}"))
            .into_tables()
    });
    let out = File::create_new(&args[2]).unwrap_or_else(|e| panic!("{}: {e}", args[2]));
    let spill = ["shapes", "guide"].map(|x| format!("{}.{x}", args[2]));
    let waiting = spill.each_ref().map(|path| {
        let file = File::options().read(true).write(true).create(true).truncate(true).open(path);
        file.unwrap_or_else(|e| panic!("{path}: {e}"))
    });

    let map = unsafe { memmap2::Mmap::map(&file)? };
    let a = Archive::new(&map);
    let bbox = option("--box")
        .map(|b| b.split(',').map(|v| v.parse().unwrap()).collect::<Vec<f64>>().try_into().unwrap());
    let plan = Plan::new(&a, bbox, number("--block", 1024), number("--area", 200_000), threads);
    let areas = plan.areas.len();
    done(&format!("{} junctions, {} cells in {areas} areas", plan.junctions, plan.cells.len()));
    let read = |k: usize| {
        let (mut g, o) = plan.read(&a, k);
        if has("--limits") {
            use_limits(&a, &mut g);
        }
        (g, o)
    };

    let mut kinds = Kinds::default();
    let (mut edges, mut shortcuts, mut cut_off) = (0, 0, 0);
    let mut oddities: Vec<(&str, usize)> = Vec::new();
    let look = |k: usize| {
        let (g, o) = read(k);
        let c = Converter::with(&a, &g, &o, Default::default());
        (c.kinds(&a), g.own_edges().len(), g.shortcuts, c.cut_off, g.oddities.clone())
    };
    each(areas, threads, look, |x| {
        kinds.add(x.0);
        edges += x.1;
        shortcuts += x.2;
        cut_off += x.3;
        oddities.resize(x.4.len(), ("", 0));
        oddities.iter_mut().zip(x.4).for_each(|(sum, x)| *sum = (x.0, sum.1 + x.1));
    });
    let d = kinds.dictionary(number("--ways", 4096));
    done(&format!(
        "{edges} directed edges, without {shortcuts} shortcuts; {} kinds of ways",
        kinds.ways.len()
    ));
    if let Some((others, _)) = &others {
        let foreign = kinds.foreign(others);
        assert!(foreign.is_empty(), "the tables don't have these countries or states: {foreign:?}");
    }
    drop(kinds);
    for (what, n) in oddities.iter().filter(|x| x.1 > 0) {
        println!("           {what}: {n} (with neighbours)");
    }
    println!("           turn restrictions that reach beyond the graph: {cut_off}");

    let (d, t) = match others {
        Some(others) => others,
        None => {
            let step = number("--train", 1);
            let mut counters: Option<[Counter; 2]> = None;
            let count = |k: usize| {
                let (g, o) = read(k * step);
                pack::count(&a, &Converter::with(&a, &g, &o, d.clone()))
            };
            each(areas.div_ceil(step), threads, count, |x| match &mut counters {
                Some(sum) => sum.iter_mut().zip(&x).for_each(|(sum, x)| sum.add(x)),
                None => counters = Some(x),
            });
            let mut counters = counters.expect("a graph with roads");
            d.count(&mut counters[0]);
            (d, Trained::from(counters))
        }
    };
    done("tables");

    let mut out = PackWriter::new(BufWriter::with_capacity(1 << 20, out));
    let encode = |k: usize| -> io::Result<Vec<pack::Cell>> {
        let (g, o) = read(k);
        let more = More::new(&a, &g);
        pack::cells(&a, &Converter::with(&a, &g, &o, d.clone()), &more, &t).collect()
    };
    let (mut roads, mut shapes) = (0, 0);
    let built = std::thread::scope(|scope| {
        let (send, receive) = std::sync::mpsc::sync_channel(threads);
        scope.spawn(move || each(areas, threads, encode, |x| _ = send.send(x)));
        let cells = receive.into_iter().flat_map(|x| match x {
            Ok(cells) => cells.into_iter().map(Ok).collect(),
            Err(e) => vec![Err(e)],
        });
        let cells = cells.inspect(|x| {
            roads += x.as_ref().map_or(0, |x| x.roads.len());
            shapes += x.as_ref().map_or(0, |x| x.shapes.len());
        });
        pack::write(&mut out, &d, &t, option("--name").unwrap_or("try"), cells, waiting)?;
        out.finish()
    })?;
    spill.iter().try_for_each(std::fs::remove_file)?;
    done(&format!("{}: {} B, root at {}, id {:032x}", args[2], built.len, built.root, built.id));
    let per = |n: u64| n as f64 / edges as f64;
    let rest = built.len - (roads + shapes) as u64;
    println!(
        "           bytes per directed edge: roads {:.3}, shapes {:.3}, guide with tables and directories {:.3}, all {:.3}",
        per(roads as u64),
        per(shapes as u64),
        per(rest),
        per(built.len)
    );
    if has("--no-check") {
        return Ok(());
    }

    let file = File::open(&args[2])?;
    let bytes = unsafe { memmap2::Mmap::map(&file)? };
    let check = |k: usize| -> Result<(Checked, usize), String> {
        let (g, o) = read(k);
        let store = Reader::new(&bytes, built.root).map_err(|_| "no pack")?;
        let c = Converter::with(&a, &g, &o, d.clone());
        let more = More::new(&a, &g);
        let (mut sum, mut crossings) = (Checked::default(), 0);
        for b in 0..c.blocks() {
            sum += store.check(&a, &c, &more, b)?;
            crossings += store.check_crossings(c.key(b), |key| o.keys.binary_search(&key).is_err())?;
        }
        Ok((sum, crossings))
    };
    let (mut sum, mut crossings) = (Checked::default(), 0);
    each(areas, threads, check, |x| {
        let x = x.unwrap_or_else(|e| panic!("{e}"));
        sum += x.0;
        crossings += x.1;
    });
<<<<<<< HEAD
    done("every bit of every road and junction is the same, read back from the pack");
=======
    done("every bit of every road and junction but their positions is the same, read back from the pack");
    println!("           {}", sum.moved.report());
>>>>>>> t3/search-small-tables
    println!(
        "           directed edges from one area into another, followed there and back: {crossings}; that lead to no cell: {}",
        sum.nowhere
    );
    println!(
        "           junctions with turns that the rules don't give: {}; a cell unpacked: {} B on average",
        sum.odd_turns,
        sum.memory / plan.cells.len()
    );
    Ok(())
}
