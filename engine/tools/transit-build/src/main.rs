//! transit-build <out.pack> <first day, YYYYMMDD> <days> <depth> <days whose needs count, like 2,6,7> <GTFS folder>…
//!
//! A folder's name is its feed's; `KEEP="nl ch"` names the feeds whose copy of a train wins. Beside the pack: `.root` (where
//! its root starts), `.stops.tsv` and `.trips.tsv` with what the numbers in it are in the timetable, for the server that
//! translates realtime data, and for tests.

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::time::Instant;

use transit_build::live::Live;
use transit_build::model::Timetable;
use transit_build::net::Net;
use transit_build::pack::{Need, write};
use transit_build::{cache, duplicates, partition, ranks, walks};

fn main() -> std::io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [out, first, count, depth, ranked, folders @ ..] = &args[..] else {
        eprintln!("transit-build <out.pack> <first day> <days> <depth> <days whose needs count> <GTFS folder>…");
        std::process::exit(2);
    };
    let clock = Instant::now();
    let step = |what: &str| eprintln!("{:6.1} s  {what}", clock.elapsed().as_secs_f64());
    let number = |s: &str| s.parse::<u32>().expect("a number");
    let (first, count, depth) = (number(first), number(count), number(depth));
    let feeds = folders.iter().map(|f| {
        let name = Path::new(f).file_name().expect("a folder").to_string_lossy().into_owned();
        let tt = cache::load(Path::new(f), first, count);
        step(&format!("{name}: {} stops, {} trips, {} joined ones", tt.stops.len(), tt.trips.len(), tt.parts.iter().filter(|p| p.pos == 0).count()));
        (name, tt)
    });
    let mut tt = Timetable::join(feeds.collect());
    let keep: Vec<String> = std::env::var("KEEP").unwrap_or_default().split_whitespace().map(String::from).collect();
    let twice = duplicates::merge(&mut tt, &keep);
    step(&format!("{twice} trips in two feeds"));
    let walks = walks::links(&tt, 100.0);
    step(&format!("{} walks", walks.1.len()));
    let cells = partition::cut(&tt, &walks, depth);
    let cut = |l: u32| walks.1.iter().filter(|w| cells.leaf[w.0 as usize] >> l != cells.leaf[w.1 as usize] >> l).count();
    step(&format!("cells; walks cut per level {:?}", (0..=depth).map(cut).collect::<Vec<_>>()));
    if ranked == "none" {
        return Ok(());
    }
    let days: Vec<i32> = ranked.split(',').map(|d| number(d) as i32).collect();
    let mut needs = Vec::new();
    for d in &days {
        needs.push(Need::kept(Path::new(&format!("{out}.{d}.needs")), &tt, || {
            let net = Net::new(&tt, *d, &walks, &Live::default());
            step(&format!("day {d}: {} lines, {} times", net.lines.len(), net.times.len()));
            let threads = std::env::var("THREADS").map_or(2, |t| t.parse().expect("a number"));
            Need::new(&tt, &[(&net, &ranks::compute(&net, &cells, depth, ranks::DAY, threads))])
        }));
    }
    let file = BufWriter::new(File::create(out)?);
    let mut need = Need::any(needs);
    if !need.0.is_empty() {
        let new = need.0.iter().filter(|n| n.is_none()).count();
        println!("{new} of {} patterns ran on none of the days; stops of theirs from the same hop, station hop, station, nowhere: {:?}", need.0.len(), need.guess(&tt));
    }
    let (built, numbers) = write(file, &tt, &walks, &cells, &need)?;
    std::fs::write(format!("{out}.root"), built.root.to_string())?;
    let mut stops = BufWriter::new(File::create(format!("{out}.stops.tsv"))?);
    // the last column: whether anything stops there (at a station it is at its platforms)
    let mut served = vec![false; tt.stops.len()];
    tt.patterns.iter().flat_map(|p| p.stops.iter()).for_each(|s| served[*s as usize] = true);
    for ((s, n), served) in tt.stops.iter().zip(&numbers.stop).zip(served) {
        writeln!(stops, "{n}\t{}\t{}\t{}", s.id, s.name, served as u8)?;
    }
    let mut trips = BufWriter::new(File::create(format!("{out}.trips.tsv"))?);
    for (p, line) in numbers.line.iter().enumerate() {
        for (i, t) in numbers.trips[p].iter().enumerate() {
            writeln!(trips, "{line}\t{i}\t{}", tt.trip_ids[tt.trips[*t as usize].id as usize])?;
        }
    }
    step(&format!("{out}: {} bytes, root {}", built.len, built.len - built.root));
    Ok(())
}
