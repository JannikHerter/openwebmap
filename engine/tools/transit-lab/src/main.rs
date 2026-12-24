mod blocks;
mod bounds;
mod cache;
mod count;
mod csv;
mod live;
mod model;
mod net;
mod partition;
mod ranks;
mod size;
mod walks;

use std::path::Path;
use std::time::Instant;

use live::Live;
use model::Timetable;
use net::{All, Net, Search};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let clock = Instant::now();
    let tt = cache::load(Path::new(&args[2]), given("FIRST", 20270103), given("DAYS", 60), -60);
    eprintln!("loaded in {:.1?}", clock.elapsed());
    match args[1].as_str() {
        "stats" => {
            stats(&tt);
            size::whole(&tt)
        }
        "exact" => exact(&tt, args[3].parse().unwrap()),
        "bounds" => bounded(&tt, args[3].parse().unwrap(), args[4].parse().unwrap()),
        "ask" => ask(&tt),
        "blocks" => blocks(&tt, args[3].parse().unwrap(), &args[4]),
        "late" => late(&tt, args[3].parse().unwrap(), args[4].parse().unwrap(), args[5].parse().unwrap(), &args[6]),
        "ranks" => ranked(&tt, args[3].parse().unwrap(), args[4].parse().unwrap(), args[5].parse().unwrap()),
        _ => panic!("unknown command"),
    }
}

fn given(name: &str, otherwise: u32) -> u32 {
    std::env::var(name).map_or(otherwise, |v| v.parse().unwrap())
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
    let net = Net::new(tt, 2, &walks::links(tt, 100.0), &Live::default());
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
    let net = Net::new(tt, 2, &walks::links(tt, 100.0), &Live::default());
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
    let net = Net::new(tt, 2, &walks::links(tt, 100.0), &Live::default());
    let mut s = Search::new(&net);
    for (kind, a, b) in questions(tt, &net, 60) {
        let f = s.run(&All, &[(a, 0)], &[(b, 0)], 420, 900);
        let list: Vec<String> =
            f.iter().filter(|f| f.dep < 540).map(|f| format!("{},{},{}", f.dep, f.arr, f.rides)).collect();
        println!("{kind}\t{}\t{}\t{}", tt.stops[a as usize].id, tt.stops[b as usize].id, list.join(";"));
    }
}

fn bounded(tt: &Timetable, depth: u32, each: usize) {
    let net = Net::new(tt, 2, &walks::links(tt, 100.0), &Live::default());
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

/// How well the ranks of the plan answer on a day with delays. `news`: a file of `scripts/rt.py`, or `storm`.
fn late(tt: &Timetable, depth: u32, levels: u32, each: usize, news: &str) {
    let walks = walks::links(tt, 100.0);
    let plan = Net::new(tt, 1, &walks, &Live::default());
    let cells = partition::cut(tt, &plan, depth);
    let file = std::env::var("KEEP").expect("KEEP: where to keep the ranks");
    let ranks = ranks::kept(Path::new(&file), || ranks::compute(&plan, &cells, levels, 300..1560, 2));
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
    let truth: Vec<_> = asked.iter().map(|(_, a, b)| day(s.run(&All, &[(*a, 0)], &[(*b, 0)], window.0, window.1))).collect();
    let mut s = Search::new(&plan);
    let changed = asked.iter().zip(&truth).filter(|((_, a, b), t)| day(s.run(&All, &[(*a, 0)], &[(*b, 0)], window.0, window.1)) != **t).count();
    println!("{changed} of {} answers are not those of the plan", asked.len());
    let fresh = std::env::var("FRESH").is_ok().then(|| ranks::compute(&net, &cells, levels, 300..1560, 2));
    for (name, wide) in [("plan's ranks", 0), ("1 trip wider", 1), ("2 trips wider", 2), ("4 trips wider", 4), ("whole line", 10_000), ("fresh ranks", 0)] {
        let carried = match (name, &fresh) {
            ("fresh ranks", None) => continue,
            ("fresh ranks", Some(f)) => ranks::Ranks { board: f.board.clone(), alight: f.alight.clone() },
            _ => ranks::carry(&plan, &ranks::widen(&plan, &ranks, wide), &net),
        };
        let mut by = [(0usize, 0usize, 0usize, 0i64, 0f64, 0usize); 3];
        for ((kind, a, b), truth) in asked.iter().zip(&truth) {
            let through = ranks::Through { net: &net, cells: &cells, ranks: &carried, ends: vec![*a, *b], levels };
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
        for (kind, (wrong, all, lost, minutes, m, times)) in ["2-15 km", "30-100 km", "over 100 km"].iter().zip(by) {
            println!("{name:13} {kind:12} {wrong:3} of {each} answers differ, {lost:3} of {all:4} journeys worse, by {:5.1} min; {:6.1} M instructions, {} times", minutes as f64 / lost.max(1) as f64, m / 1e6 / each as f64, times / each);
        }
    }
}

/// Size of the blocks and of what a question loads. `days`: the days of the timetable whose needs count, like `2,6,7`.
fn blocks(tt: &Timetable, depth: u32, days: &str) {
    let walks = walks::links(tt, 100.0);
    let days: Vec<i32> = days.split(',').map(|d| d.parse().unwrap()).collect();
    let nets: Vec<Net> = days.iter().map(|d| Net::new(tt, *d, &walks, &Live::default())).collect();
    let cells = partition::cut(tt, &nets[0], depth);
    let file = std::env::var("KEEP").expect("KEEP: where to keep the ranks");
    let ranks: Vec<_> = days
        .iter()
        .zip(&nets)
        .map(|(d, net)| ranks::kept(Path::new(&format!("{file}-{depth}-{d}.bin")), || ranks::compute(net, &cells, depth, 300..1560, 2)))
        .collect();
    let all = nets.iter().zip(&ranks).collect::<Vec<_>>();
    let mut by_day = vec![all.clone()];
    by_day.extend(all.iter().map(|d| vec![*d]));
    for (i, used) in by_day.iter().enumerate() {
        let need = blocks::Need::new(tt, used);
        let rows: usize = need.0.iter().flatten().map(|n| n.len()).sum();
        let share = |k: u8| 100.0 * need.0.iter().flatten().flatten().filter(|n| n.0.max(n.1) >= k).count() as f64 / rows as f64;
        let unknown = tt.trips.iter().filter(|t| need.0[t.pattern as usize].is_none()).count();
        println!("day {}: needed stops of lines per level {:.1?} %, {unknown} of {} trips on lines without ranks", if i == 0 { "all" } else { &"      "[..1] }, (1..=depth as u8).map(share).collect::<Vec<_>>(), tt.trips.len());
        if i > 0 {
            continue;
        }
        let clock = Instant::now();
        let b = blocks::encode(tt, &nets[0], &cells, &need);
        let mut levels = vec![(0, 0, 0); depth as usize + 1];
        for ((k, _), n) in &b.size {
            let l = &mut levels[*k as usize];
            *l = (l.0 + 1, l.1 + n, l.2.max(*n));
        }
        println!("{} blocks, {} bytes in {:.1?}; columns {:?}", b.size.len(), b.size.values().sum::<usize>(), clock.elapsed(), b.columns);
        println!("per level (blocks, bytes, biggest): {levels:?}");
        let mut by = vec![Vec::new(); 3];
        for (kind, a, z) in questions(tt, &nets[0], 300) {
            by[kind].push(b.load(&cells, &[a, z]));
        }
        for (kind, mut b) in ["2-15 km", "30-100 km", "over 100 km"].iter().zip(by) {
            b.sort_unstable_by_key(|x| x.1);
            println!("{kind:12} {:.1} blocks, p50 {} KB, p95 {} KB", b.iter().map(|x| x.0).sum::<usize>() as f64 / b.len() as f64, b[b.len() / 2].1 / 1000, b[b.len() * 95 / 100].1 / 1000);
        }
    }
}
