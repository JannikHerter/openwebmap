//! transit-build <out.pack> <first day, YYYYMMDD> <days> <depth> <days whose needs count> <GTFS folder>…
//!
//! Working out what people need who only pass through takes longest, so it is done for a few days, counted from the first one:
//! `1,2,3/12,15,17+2` = the next days themselves, for questions about them, and these with a Tuesday, a Friday and a Sunday of a usual week for all others;
//! then two more days, each the one on which most trips run of lines that ran on none so far, for just those lines (a new timetable in February).
//!
//! A folder's name is its feed's; `KEEP="nl ch"` names the feeds whose copy of a train wins. Beside the pack: `.root` (where
//! its root starts), `.stops.tsv`, `.trips.tsv` and `.routes.tsv` with what the numbers in it are in the timetable, for the server that
//! translates realtime data, for tests, and `.basis`: `OLD=<yesterday's .basis>` makes a pack that differs from yesterday's only where the
//! timetable does. Days `old`: yesterday's needs are enough (`1,2,3/old`).

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::time::Instant;

use owm_transit::ON_THE_WAY;
use transit_build::basis::Basis;
use transit_build::model::{Route, Timetable};
use transit_build::net::Net;
use transit_build::pack::{Need, Numbers, write};
use transit_build::{cache, curve_order, duplicates, partition, ranks, walks};

fn main() -> std::io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [out, first, count, depth, ranked, folders @ ..] = &args[..] else {
        eprintln!(
            "transit-build <out.pack> <first day> <days> <depth> <days whose needs count> <GTFS folder>…"
        );
        std::process::exit(2);
    };
    let clock = Instant::now();
    let step = |what: &str| eprintln!("{:6.1} s  {what}", clock.elapsed().as_secs_f64());
    let number = |s: &str| s.parse::<u32>().expect("a number");
    let (first, count, depth) = (number(first), number(count), number(depth));
    let feeds = folders.iter().map(|f| {
        let name = Path::new(f).file_name().expect("a folder").to_string_lossy().into_owned();
        let tt = cache::load(Path::new(f), first, count);
        step(&format!(
            "{name}: {} stops, {} trips, {} joined ones",
            tt.stops.len(),
            tt.trips.len(),
            tt.parts.iter().filter(|p| p.pos == 0).count()
        ));
        (name, tt)
    });
    let mut tt = Timetable::join(feeds.collect());
    let keep: Vec<String> =
        std::env::var("KEEP").unwrap_or_default().split_whitespace().map(String::from).collect();
    step(&format!("{} trips twice in one feed", duplicates::twice(&mut tt)));
    let twice = duplicates::merge(&mut tt, &keep);
    let longest = tt.patterns.iter().map(|p| p.stops.len()).max().unwrap_or(0);
    step(&format!("{twice} trips in two feeds; the longest one has {longest} stops"));
    let walks = walks::links(&tt, 100.0);
    step(&format!("{} walks", walks.1.len()));
    let old = std::env::var("OLD").map_or_else(|_| Ok(Basis::default()), |f| Basis::read(Path::new(&f)))?;
    let numbers = Numbers::new(&tt, &old);
    let cells = if old.stops.is_empty() {
        partition::cut(&tt, &walks, depth)
    } else {
        old.cells(&tt, &curve_order(&tt))
    };
    let depth = cells.depth;
    let cut = |l: u32| {
        walks.1.iter().filter(|w| cells.leaf[w.0 as usize] >> l != cells.leaf[w.1 as usize] >> l).count()
    };
    step(&format!("cells; walks cut per level {:?}", (0..=depth).map(cut).collect::<Vec<_>>()));
    if ranked == "none" {
        return Ok(());
    }
    let (next, usual) = ranked.split_once('/').unwrap_or(("", ranked));
    let list = |days: &str| -> Vec<i32> {
        days.split(',').filter(|d| !d.is_empty() && *d != "old").map(|d| number(d) as i32).collect()
    };
    let (usual, more) = usual.split_once('+').map_or((usual, 0), |(u, n)| (u, number(n)));
    let (next, usual) = (list(next), list(usual));
    let of = |d: &i32| {
        Need::kept(Path::new(&format!("{out}.{d}.needs")), &tt, &walks, &cells, || {
            let net = Net::new(&tt, *d, &walks);
            step(&format!("day {d}: {} lines, {} times", net.lines.len(), net.times.len()));
            let threads = std::env::var("THREADS").map_or(2, |t| t.parse().expect("a number"));
            Need::new(&tt, &[(&net, &ranks::compute(&net, &cells, depth, ranks::DAY, threads))])
        })
    };
    let file = BufWriter::new(File::create(out)?);
    let mut need = Need::any(usual.iter().map(of).collect());
    need.0.resize(tt.patterns.len(), None);
    for _ in 0..more {
        let Some(day) = need.missing(&tt) else { break };
        need = need.or(&of(&day));
    }
    let mut soon = next
        .iter()
        .max()
        .map(|last| (Need::any(next.iter().map(of).collect()).or(&need), *last as u32 + 1 + ON_THE_WAY));
    if let Some((soon, _)) = &mut soon {
        soon.share(&tt, &old, &numbers, &cells);
    }
    // The next days count for all others too: who leaves on the last of them reads the blocks for those, and it may be a holiday. But
    // only after the guesses: for a line that ran just on a holiday, what others at the station have says more than that day.
    let new = need.0.iter().filter(|n| n.is_none()).count();
    let from = need.share(&tt, &old, &numbers, &cells);
    need = Need::any([need].into_iter().chain(next.iter().map(of)).collect());
    need.share(&tt, &old, &numbers, &cells);
    step(&format!(
        "{new} of {} patterns ran on none of the days; stops of theirs from the same hop, station hop, station, class in the cell, cell, nowhere: {from:?}",
        need.0.len()
    ));
    let built = write(file, &tt, &walks, &cells, &need, soon.as_ref().map(|s| (&s.0, s.1)), &numbers)?;
    numbers.basis(&tt, &cells, &need).write(Path::new(&format!("{out}.basis")))?;
    std::fs::write(format!("{out}.root"), built.root.to_string())?;
    let mut stops = BufWriter::new(File::create(format!("{out}.stops.tsv"))?);
    // the last columns: how many patterns stop there (none at a station: they do at its platforms), and how many that take bikes
    let mut bikes = vec![0; tt.patterns.len()];
    tt.trips.iter().for_each(|t| bikes[t.pattern as usize] |= t.able >> 1 & 1);
    let mut served = vec![(0, 0); tt.stops.len()];
    for (p, bikes) in tt.patterns.iter().zip(bikes) {
        for s in &p.stops {
            served[*s as usize].0 += 1;
            served[*s as usize].1 += bikes as u32;
        }
    }
    let clean = |t: &str| t.replace(['\t', '\n', '\r'], " ");
    for ((s, n), served) in tt.stops.iter().zip(&numbers.stop).zip(served) {
        writeln!(stops, "{n}\t{}\t{}\t{}\t{}", s.id, clean(&s.name), served.0, served.1)?;
    }
    let mut trips = BufWriter::new(File::create(format!("{out}.trips.tsv"))?);
    for (p, line) in numbers.line.iter().enumerate() {
        for (i, t) in numbers.trips[p].iter().enumerate() {
            let parts = &tt.parts[tt.parts.partition_point(|p| p.trip < *t)..];
            let parts = parts.iter().take_while(|p| p.trip == *t).map(|p| (p.id, p.pos));
            let one = parts.clone().next().is_none().then_some((tt.trips[*t as usize].id, 0));
            for (id, pos) in parts.chain(one) {
                writeln!(trips, "{line}\t{i}\t{}\t{pos}", tt.trip_ids[id as usize])?;
            }
        }
    }
    let mut routes = BufWriter::new(File::create(format!("{out}.routes.tsv"))?);
    for r in &tt.routes {
        let Route { id, name, agency, color, text_color, class, zone } = r;
        writeln!(routes, "{id}\t{class}\t{zone}\t{}\t{}\t{color}\t{text_color}", clean(name), clean(agency))?;
    }
    step(&format!("{out}: {} bytes, root {}", built.len, built.len - built.root));
    Ok(())
}
