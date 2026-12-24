mod count;
mod diff;
mod packs;
mod size;

use std::path::Path;
use std::time::Instant;

use transit_build::live::Live;
use transit_build::model::Timetable;
use transit_build::net::{self, All, Net, Search};
use transit_build::{Dice, cache, partition, ranks, walks};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args[1] == "diff" {
        return diff::run(&args[2], &args[3]);
    }
    let clock = Instant::now();
    let tt = cache::load(Path::new(&args[2]), given("FIRST", 20270103), given("DAYS", 60));
    eprintln!("loaded in {:.1?}", clock.elapsed());
    match args[1].as_str() {
        "stats" => {
            stats(&tt);
            size::whole(&tt)
        }
        "exact" => exact(&tt, args[3].parse().unwrap()),
        "ask" => ask(&tt),
        "pack" => packs::run(&tt, args[3].parse().unwrap(), &args[4], args[5].parse().unwrap()),
        "late" => {
            late(&tt, args[3].parse().unwrap(), args[4].parse().unwrap(), args[5].parse().unwrap(), &args[6])
        }
        _ => panic!("unknown command"),
    }
}

pub fn given(name: &str, otherwise: u32) -> u32 {
    std::env::var(name).map_or(otherwise, |v| v.parse().unwrap())
}

/// Pairs of served stops by distance: city, regional, long.
pub fn questions(tt: &Timetable, net: &Net, each: usize) -> Vec<(usize, u32, u32)> {
    let mut dice = Dice(4711);
    let served: Vec<u32> = (0..tt.stops.len() as u32).filter(|s| !net.lines_at(*s).is_empty()).collect();
    let mut out = Vec::new();
    for (kind, (lo, hi)) in [(2e3, 15e3), (30e3, 100e3), (100e3, 1e6)].into_iter().enumerate() {
        let mut n = 0;
        while n < each {
            let (a, b) = (served[dice.below(served.len())], served[dice.below(served.len())]);
            let at = |s: u32| (tt.stops[s as usize].lat, tt.stops[s as usize].lon);
            if (lo..hi).contains(&walks::metres(at(a), at(b))) {
                out.push((kind, a, b));
                n += 1;
            }
        }
    }
    out
}

fn exact(tt: &Timetable, each: usize) {
    let clock = Instant::now();
    let net = Net::new(tt, 2, &walks::links(tt, 100.0), &Live::default());
    println!(
        "{} lines with {} stops, {} times, {:.1?}",
        net.lines.len(),
        net.stops.len(),
        net.times.len(),
        clock.elapsed()
    );
    let mut s = Search::new(&net);
    let counter = count::Instructions::start().expect("perf counters");
    let mut by = vec![Vec::new(); 3];
    for (kind, a, b) in questions(tt, &net, each) {
        s.work = Default::default();
        let before = counter.now();
        let f = s.run(&All, &[(a, 0)], &[(b, 0)], 420, 540);
        if std::env::var("TELL").is_ok() {
            println!("{kind} {:.1} M {:?}", (counter.now() - before) as f64 / 1e6, s.work);
        }
        by[kind].push((counter.now() - before, s.work.stops, s.work.departures, f.len()));
    }
    for (kind, mut b) in ["2-15 km", "30-100 km", "over 100 km"].iter().zip(by) {
        b.sort_unstable();
        let n = b.len();
        let mean = |f: fn(&(u64, u64, u64, usize)) -> f64| b.iter().map(f).sum::<f64>() / n as f64;
        println!(
            "{kind:12} {:4.1} journeys, {:4.1} departures, {:9.0} stops; M instructions: mean {:.1}, p50 {:.1}, p95 {:.1}",
            mean(|b| b.3 as f64),
            mean(|b| b.2 as f64),
            mean(|b| b.1 as f64),
            mean(|b| b.0 as f64) / 1e6,
            b[n / 2].0 as f64 / 1e6,
            b[n * 95 / 100].0 as f64 / 1e6
        );
    }
}

fn stats(tt: &Timetable) {
    let events: usize = tt.trips.iter().map(|t| tt.patterns[t.pattern as usize].stops.len()).sum();
    let rows: usize = tt.patterns.iter().map(|p| p.stops.len()).sum();
    let prof: usize = tt.profiles.iter().map(|p| p.len()).sum();
    println!(
        "stops {} routes {} patterns {} ({rows} stops) profiles {} ({prof} stops) trips {} ({events} events)",
        tt.stops.len(),
        tt.routes.len(),
        tt.patterns.len(),
        tt.profiles.len(),
        tt.trips.len()
    );
}

/// Questions with our answers, for `scripts/compare.py` to ask MOTIS: stop ids, then departure, arrival (minutes UTC)
/// and rides of each journey that leaves from 7:00 to 9:00 UTC.
fn ask(tt: &Timetable) {
    let net = Net::new(tt, 2, &walks::links(tt, 100.0), &Live::default());
    let mut s = Search::new(&net);
    for (kind, a, b) in questions(tt, &net, 60) {
        let f = s.run(&All, &[(a, 0)], &[(b, 0)], 420, 900);
        let list: Vec<String> =
            f.iter().filter(|f| f.dep < 540).map(|f| format!("{},{},{}", f.dep, f.arr, f.rides)).collect();
        println!("{kind}\t{}\t{}\t{}", tt.stops[a as usize].id, tt.stops[b as usize].id, list.join(";"));
    }
}

/// How well the ranks of the plan answer on a day with delays. `news`: a file of `scripts/rt.py`, or `storm`.
fn late(tt: &Timetable, depth: u32, levels: u32, each: usize, news: &str) {
    let walks = walks::links(tt, 100.0);
    let plan = Net::new(tt, 1, &walks, &Live::default());
    let cells = partition::cut(tt, &walks, depth);
    let file = std::env::var("KEEP").expect("KEEP: where to keep the ranks");
    let ranks = ranks::kept(Path::new(&file), || ranks::compute(&plan, &cells, levels, ranks::DAY, 2));
    let live = match news {
        "storm" => Live::storm(tt, given("SHARE", 30) as usize, given("MEAN", 8) as f64),
        file => Live::read(tt, &std::fs::read_to_string(file).unwrap()),
    };
    let net = Net::new(tt, 1, &walks, &live);
    let counter = count::Instructions::start().expect("perf counters");
    let window = (585, 645);
    let asked = questions(tt, &plan, each);
    let day = |f: Vec<net::Found>| f.into_iter().filter(|f| f.arr < 1560).collect::<Vec<_>>();
    let mut s = Search::new(&net);
    let truth: Vec<_> =
        asked.iter().map(|(_, a, b)| day(s.run(&All, &[(*a, 0)], &[(*b, 0)], window.0, window.1))).collect();
    let mut s = Search::new(&plan);
    let changed = asked
        .iter()
        .zip(&truth)
        .filter(|((_, a, b), t)| day(s.run(&All, &[(*a, 0)], &[(*b, 0)], window.0, window.1)) != **t)
        .count();
    println!("{changed} of {} answers are not those of the plan", asked.len());
    let fresh = std::env::var("FRESH").is_ok().then(|| ranks::compute(&net, &cells, levels, ranks::DAY, 2));
    for (name, wide) in [
        ("plan's ranks", 0),
        ("1 trip wider", 1),
        ("2 trips wider", 2),
        ("4 trips wider", 4),
        ("whole line", 10_000),
        ("fresh ranks", 0),
    ] {
        let carried = match (name, &fresh) {
            ("fresh ranks", None) => continue,
            ("fresh ranks", Some(f)) => ranks::Ranks { board: f.board.clone(), alight: f.alight.clone() },
            _ => ranks::carry(&plan, &ranks::widen(&plan, &ranks, wide), &net),
        };
        let mut by = [(0usize, 0usize, 0usize, 0i64, 0f64, 0usize); 3];
        for ((kind, a, b), truth) in asked.iter().zip(&truth) {
            let through =
                ranks::Through { net: &net, cells: &cells, ranks: &carried, ends: vec![*a, *b], levels };
            let (small, marked) = ranks::part(&through);
            let mut quick = Search::new(&small);
            let before = counter.now();
            let f = day(quick.run(&ranks::Marked(&marked), &[(*a, 0)], &[(*b, 0)], window.0, window.1));
            let by = &mut by[*kind];
            by.4 += (counter.now() - before) as f64;
            by.5 += small.times.len();
            by.0 += (f != *truth) as usize;
            by.1 += truth.len();
            for t in truth {
                // the best that leaves no sooner, with no more rides
                let best = f.iter().filter(|f| f.dep >= t.dep && f.rides <= t.rides).map(|f| f.arr).min();
                if best != Some(t.arr) {
                    by.2 += 1;
                    by.3 += best.map_or(120, |b| (b - t.arr) as i64);
                }
            }
        }
        for (kind, (wrong, all, lost, minutes, m, times)) in
            ["2-15 km", "30-100 km", "over 100 km"].iter().zip(by)
        {
            println!(
                "{name:13} {kind:12} {wrong:3} of {each} answers differ, {lost:3} of {all:4} journeys worse, by {:5.1} min; {:6.1} M instructions, {} times",
                minutes as f64 / lost.max(1) as f64,
                m / 1e6 / each as f64,
                times / each
            );
        }
    }
}
