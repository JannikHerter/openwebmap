mod bounds;
mod cache;
mod count;
mod csv;
mod model;
mod net;
mod partition;
mod ranks;
mod size;
mod walks;

use std::path::Path;
use std::time::Instant;

use model::Timetable;
use net::{All, Net, Search};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let clock = Instant::now();
    let tt = cache::load(Path::new(&args[2]), 20270103, 60, -60);
    eprintln!("loaded in {:.1?}", clock.elapsed());
    match args[1].as_str() {
        "stats" => {
            stats(&tt);
            size::whole(&tt)
        }
        "exact" => exact(&tt, args[3].parse().unwrap()),
        "bounds" => bounded(&tt, args[3].parse().unwrap(), args[4].parse().unwrap()),
        "ask" => ask(&tt),
        "ranks" => ranked(&tt, args[3].parse().unwrap(), args[4].parse().unwrap(), args[5].parse().unwrap()),
        _ => panic!("unknown command"),
    }
}

/// Small random numbers that are the same in every run.
pub struct Dice(pub u64);
impl Dice {
    pub fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 16) as usize % n
    }
}

/// Pairs of served stops by distance: city, regional, long.
pub fn questions(tt: &Timetable, net: &Net, each: usize) -> Vec<(usize, u32, u32)> {
    let mut dice = Dice(4711);
    let served: Vec<u32> = (0..tt.stops.len() as u32).filter(|s| net.lines_at(*s).len() > 0).collect();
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
    let net = Net::new(tt, 2, &walks::links(tt, 100.0));
    println!("{} lines with {} stops, {} times, {:.1?}", net.lines.len(), net.stops.len(), net.times.len(), clock.elapsed());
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
        println!("{kind:12} {:4.1} journeys, {:4.1} departures, {:9.0} stops; M instructions: mean {:.1}, p50 {:.1}, p95 {:.1}",
            mean(|b| b.3 as f64), mean(|b| b.2 as f64), mean(|b| b.1 as f64), mean(|b| b.0 as f64) / 1e6,
            b[n / 2].0 as f64 / 1e6, b[n * 95 / 100].0 as f64 / 1e6);
    }
}

fn stats(tt: &Timetable) {
    let events: usize = tt.trips.iter().map(|t| tt.patterns[t.pattern as usize].stops.len()).sum();
    let rows: usize = tt.patterns.iter().map(|p| p.stops.len()).sum();
    let prof: usize = tt.profiles.iter().map(|p| p.len()).sum();
    println!("stops {} routes {} patterns {} ({rows} stops) profiles {} ({prof} stops) trips {} ({events} events)",
        tt.stops.len(), tt.routes.len(), tt.patterns.len(), tt.profiles.len(), tt.trips.len());
}

fn ranked(tt: &Timetable, depth: u32, levels: u32, each: usize) {
    let net = Net::new(tt, 2, &walks::links(tt, 100.0));
    let clock = Instant::now();
    let cells = partition::cut(tt, &net, depth);
    let cross = (0..=depth).map(|l| {
        let c = |s: u32| cells.leaf[s as usize] >> l;
        net.lines.iter().map(|x| net.stops[x.first as usize..(x.first + x.len) as usize].windows(2).filter(|w| c(w[0]) != c(w[1])).count()).sum::<usize>()
    });
    println!("{} lines with {} stops, {} times, cells in {:.1?}, crossings per level {:?}", net.lines.len(), net.stops.len(), net.times.len(), clock.elapsed(), cross.collect::<Vec<_>>());
    let cut_walks = (0..=depth).map(|l| (0..net.n_stops() as u32).map(|s| net.walks_from(s).iter().filter(|w| cells.leaf[s as usize] >> l != cells.leaf[w.0 as usize] >> l).count()).sum::<usize>());
    println!("walks cut per level {:?}", cut_walks.collect::<Vec<_>>());
    let ranks = ranks::compute(&net, &cells, levels, 300..1560, 2);
    let mut s = Search::new(&net);
    let counter = count::Instructions::start().expect("perf counters");
    let mut by = vec![[(0f64, net::Work::default(), 0usize); 2]; 3];
    let mut sizes = [[0usize; 4]; 3];
    let mut wrong = 0;
    for (kind, a, b) in questions(tt, &net, each) {
        let through = ranks::Through { net: &net, cells: &cells, ranks: &ranks, ends: vec![a, b], levels };
        let (small, marked) = ranks::part(&through);
        let size = &mut sizes[kind];
        size[0] += small.lines.len();
        size[1] += small.stops.len();
        size[2] += small.times.len();
        size[3] += marked.board.iter().zip(&marked.alight).filter(|x| (*x.0, *x.1) != (0, 0)).count();
        let mut quick = Search::new(&small);
        let mut answers = Vec::new();
        for i in 0..2 {
            quick.work = Default::default();
            s.work = Default::default();
            let before = counter.now();
            let f = match i {
                0 => s.run(&All, &[(a, 0)], &[(b, 0)], 420, 540),
                _ => quick.run(&ranks::Marked(&marked), &[(a, 0)], &[(b, 0)], 420, 540),
            };
            let (b, w) = (&mut by[kind][i], if i == 0 { s.work } else { quick.work });
            b.0 += (counter.now() - before) as f64;
            b.1.lines += w.lines;
            b.1.stops += w.stops;
            b.1.lookups += w.lookups;
            b.1.labels += w.labels;
            b.2 += f.len();
            answers.push(f);
        }
        // compared up to the time the ranks were made for
        let day = |f: &[net::Found]| f.iter().filter(|f| f.arr < 1560).copied().collect::<Vec<_>>();
        if day(&answers[0]) != day(&answers[1]) {
            wrong += 1;
            if wrong < 4 {
                println!("different: {a} -> {b}\n  {:?}\n  {:?}", answers[0], answers[1]);
            }
        }
    }
    println!("{wrong} of {} answers differ", 3 * each);
    for (kind, (b, size)) in ["2-15 km", "30-100 km", "over 100 km"].iter().zip(by.into_iter().zip(sizes)) {
        let [lines, stops, times, events] = size.map(|x| x / each);
        println!("{kind:12} loads {lines} lines with {stops} stops, {times} times, {events} of them needed");
        for (name, (m, w, found)) in ["exact", "ranks"].iter().zip(b) {
            let per = |x: u64| x / each as u64;
            println!("{kind:12} {name:6} {found:4} journeys, per question: {:6.1} M instructions {:6} lines {:8} stops {:7} lookups {:6} labels", m / 1e6 / each as f64, per(w.lines), per(w.stops), per(w.lookups), per(w.labels));
        }
    }
}

/// Questions with our answers, for `scripts/compare.py` to ask MOTIS: stop ids, then departure, arrival (minutes UTC)
/// and rides of each journey that leaves from 7:00 to 9:00 UTC.
fn ask(tt: &Timetable) {
    let net = Net::new(tt, 2, &walks::links(tt, 100.0));
    let mut s = Search::new(&net);
    for (kind, a, b) in questions(tt, &net, 60) {
        let f = s.run(&All, &[(a, 0)], &[(b, 0)], 420, 900);
        let list: Vec<String> =
            f.iter().filter(|f| f.dep < 540).map(|f| format!("{},{},{}", f.dep, f.arr, f.rides)).collect();
        println!("{kind}\t{}\t{}\t{}", tt.stops[a as usize].id, tt.stops[b as usize].id, list.join(";"));
    }
}

fn bounded(tt: &Timetable, depth: u32, each: usize) {
    let net = Net::new(tt, 2, &walks::links(tt, 100.0));
    let cells = partition::cut(tt, &net, depth);
    let hops = bounds::hops(&net, 400..1700);
    println!("{} hops, {} cells", hops.0.len(), 1 << depth);
    let mut s = Search::new(&net);
    let names = ["exact", "compass", "compass, 10 min late"];
    let mut by = [[(net::Work::default(), 0usize, 0usize); 3]; 3];
    let mut table_time = 0.0;
    for (kind, a, b) in questions(tt, &net, each) {
        s.work = Default::default();
        let f = s.run(&All, &[(a, 0)], &[(b, 0)], 420, 540);
        let mut runs = vec![(f.clone(), s.work)];
        for late in [0] {
            let target = cells.leaf[b as usize];
            let clock = Instant::now();
            let table = bounds::towards(&net, &hops, &cells, target, late);
            table_time += clock.elapsed().as_secs_f64();
            s.work = Default::default();
            let g = s.run(&bounds::Compass { cells: &cells, target, table: &table }, &[(a, 0)], &[(b, 0)], 420, 540);
            if f != g {
                println!("different: {a} -> {b}\n  {f:?}\n  {g:?}");
            }
            runs.push((g, s.work));
        }
        for (i, (f, w)) in runs.iter().enumerate() {
            let b = &mut by[kind][i];
            b.0.lines += w.lines;
            b.0.stops += w.stops;
            b.0.lookups += w.lookups;
            b.0.labels += w.labels;
            b.0.departures += w.departures;
            b.0.first += w.first;
            b.1 += f.len();
        }
    }
    println!("{:.3} s per table", table_time / (3 * each) as f64);
    for (kind, b) in ["2-15 km", "30-100 km", "over 100 km"].iter().zip(by) {
        for (name, (w, found, _)) in names.iter().zip(b).take(2) {
            let per = |x: u64| x / each as u64;
            println!("{kind:12} {name:22} {found:4} journeys, per question: {:3} departures {:6} lines {:8} stops ({:8} for the first) {:7} lookups {:6} labels", per(w.departures), per(w.lines), per(w.stops), per(w.first), per(w.lookups), per(w.labels));
        }
    }
}
