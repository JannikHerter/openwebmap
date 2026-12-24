//! transit-build <gtfs folder> <out.pack> <first day, YYYYMMDD> <days> <depth> <days whose needs count, like 2,6,7>
//!
//! Beside the pack: `.root` (where its root starts), `.stops.tsv` and `.trips.tsv` with what the numbers in it are in the
//! timetable, for the server that translates realtime data, and for tests.

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

use transit_build::live::Live;
use transit_build::net::Net;
use transit_build::pack::{Need, write};
use transit_build::{cache, partition, ranks, walks};

/// Minutes to add to local time for UTC. TODO: per agency and day.
const UTC: i32 = -60;

fn main() -> std::io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [gtfs, out, first, count, depth, ranked] = &args[..] else {
        eprintln!("transit-build <gtfs folder> <out.pack> <first day> <days> <depth> <days whose needs count>");
        std::process::exit(2);
    };
    let number = |s: &str| s.parse::<u32>().expect("a number");
    let (first, count, depth) = (number(first), number(count), number(depth));
    let tt = cache::load(Path::new(gtfs), first, count, UTC);
    let walks = walks::links(&tt, 100.0);
    let days: Vec<i32> = ranked.split(',').map(|d| number(d) as i32).collect();
    let nets: Vec<Net> = days.iter().map(|d| Net::new(&tt, *d, &walks, &Live::default())).collect();
    let cells = partition::cut(&tt, &nets[0], depth);
    let ranks: Vec<_> = (days.iter().zip(&nets))
        .map(|(d, net)| {
            let file = Path::new(gtfs).join(format!("ranks-{first}-{count}-{depth}-{d}.bin"));
            ranks::kept(&file, || ranks::compute(net, &cells, depth, 300..1560, 2))
        })
        .collect();
    let need = Need::new(&tt, &nets.iter().zip(&ranks).collect::<Vec<_>>());
    let file = BufWriter::new(File::create(out)?);
    let (built, numbers) = write(file, &tt, &nets[0], &cells, &need, count, UTC)?;
    std::fs::write(format!("{out}.root"), built.root.to_string())?;
    let mut stops = BufWriter::new(File::create(format!("{out}.stops.tsv"))?);
    for (s, n) in tt.stops.iter().zip(&numbers.stop) {
        writeln!(stops, "{n}\t{}\t{}", s.id, s.name)?;
    }
    let mut trips = BufWriter::new(File::create(format!("{out}.trips.tsv"))?);
    for (p, line) in numbers.line.iter().enumerate() {
        for (i, t) in numbers.trips[p].iter().enumerate() {
            writeln!(trips, "{line}\t{i}\t{}", tt.trip_ids[tt.trips[*t as usize].id as usize])?;
        }
    }
    println!("{out}: {} bytes, root {}", built.len, built.len - built.root);
    Ok(())
}
