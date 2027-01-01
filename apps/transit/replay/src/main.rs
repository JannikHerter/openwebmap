//! See README.md.
//!
//!     transit-replay learn <model> <country> <places|-> <day files…>
//!     transit-replay replay <model> <country> <places|-> <questions per day> <seed> <day files…>   (a day needs the one after it)

mod model;
mod ride;
mod scan;
#[cfg(test)]
mod tests;
mod world;

use model::{Learner, Model};
use scan::{Scan, Sure};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use world::{Options, Places, World, distance};

struct Dice(u64);
impl Dice {
    fn roll(&mut self, n: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) % n as u64) as usize
    }
}

struct Question {
    from: u32,
    to: u32,
    start: i32,
    planned: i32,
    rides: usize,
}

fn questions(w: &World, n: usize, seed: u64, germany: bool) -> Vec<Question> {
    let mut dice = Dice(seed);
    let mut sure = Sure::new(w);
    let mut out = Vec::new();
    let mut single = 0;
    let today = w.order.partition_point(|c| w.calls[*c as usize].dep < world::DAY);
    for _ in 0..n * 100 {
        if out.len() == n {
            break;
        }
        let a = w.order[dice.roll(today)];
        let b = w.order[dice.roll(today)];
        let start = 21_600 + dice.roll(900) as i32 * 60;
        let (from, to) = (w.calls[a as usize].stop, w.calls[b as usize + 1].stop);
        if from == to || w.walks[from as usize].iter().any(|(s, _)| *s == to) {
            continue;
        }
        if !germany {
            let (Some(p), Some(q)) = (w.place[from as usize], w.place[to as usize]) else { continue };
            if !(5_000.0..150_000.0).contains(&distance(p, q)) {
                continue;
            }
        }
        let Some((planned, rides)) = sure.first(from, start, to, false) else { continue };
        let long = planned - start;
        if (germany && !(3600..=21_600).contains(&long)) || long > 28_800 {
            continue;
        }
        // rides without a change are few, and kept apart: a tenth of the questions at most
        if rides < 2 {
            if single * 10 >= n {
                continue;
            }
            single += 1;
        }
        out.push(Question { from, to, start, planned, rides });
    }
    out
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let germany = args[2] == "de";
    let places = if args[3] == "-" { Places::default() } else { Places::load(&args[3]) };
    let options = if germany { Options { default_change: 240, walk_metres: 0.0 } } else { Options { default_change: 120, walk_metres: 400.0 } };
    let threads = std::thread::available_parallelism().map_or(2, usize::from);
    if args[0] == "learn" {
        let total = Mutex::new(Learner::default());
        let next = AtomicUsize::new(0);
        let days = &args[4..];
        std::thread::scope(|s| {
            for _ in 0..threads {
                s.spawn(|| {
                    while let Some(day) = days.get(next.fetch_add(1, Ordering::Relaxed)) {
                        let mut l = Learner::default();
                        l.day(&World::load(day, None, &places, &options));
                        total.lock().expect("lock").merge(&l);
                    }
                });
            }
        });
        total.into_inner().expect("lock").save(&args[1]);
        return;
    }
    let counts = Learner::load(&args[1]);
    let learned = Model::learned(&counts);
    let naive = Model::Point { buffer: 0, tight: 0.02, usual: Vec::new(), wary: None };
    let guess = Model::guessed();
    let mut buffers: Vec<Model> = [(0, 0.02), (120, 0.02), (300, 0.02), (0, 0.1), (0, 0.25), (0, 0.5)].map(|(buffer, tight)| Model::usual(&counts, buffer, tight, false)).into();
    buffers.extend([Model::usual(&counts, 0, 0.02, true), Model::usual(&counts, 0, 0.1, true), Model::borrowed(&counts)]);
    let (n, seed): (usize, u64) = (args[4].parse().expect("number"), args[5].parse().expect("number"));
    println!("day\tquestion\tfrom\tto\tstart\trides\ttimetable\tforesight\ttoday\ttoday_wary\tnaive\tlive\tbuffer2\tbuffer5\troomy1\troomy2\troomy5\twary\twary1\tborrowed\tguess\tstrategy\tp50\tp80\tp90\tp95\tlive_rides\tstrategy_rides\tonce_guess\tonce\tpaper\tasks\tasks30\tasks100\tplain100\tnet_a\tnet_b\tearly100\tnet_early\tunseen");
    for pair in args[6..].windows(2) {
        let begun = std::time::Instant::now();
        let w = World::load(&pair[0], Some(&pair[1]), &places, &options);
        let name = pair[0].rsplit('/').next().and_then(|f| f.split('.').next()).unwrap_or("").to_string();
        let digits: u64 = name.chars().filter(char::is_ascii_digit).collect::<String>().parse().unwrap_or(0);
        let q = questions(&w, n, seed ^ (digits << 20), germany);
        let loaded = begun.elapsed();
        let next = AtomicUsize::new(0);
        let work = Mutex::new((0u64, 0u64));
        std::thread::scope(|s| {
            for _ in 0..threads {
                s.spawn(|| {
                    let (mut scan, mut sure) = (Scan::new(&w), Sure::new(&w));
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        let Some(q) = q.get(i) else { break };
                        if std::env::var("ONLY").is_ok_and(|o| !o.split(',').any(|o| o == i.to_string())) {
                            continue;
                        }
                        if std::env::var_os("COUNT").is_some() {
                            let begun = std::time::Instant::now();
                            scan.plan(scan::Here { now: q.start, stop: q.from, ready: q.start, aboard: None }, q.to, &learned, true, false);
                            let took = begun.elapsed();
                            let (reached, hops, trips) = scan.between();
                            println!("{name}\t{i}\t{}\t{}\t{reached}\t{hops}\t{trips}\t{}", (q.planned - q.start) / 60, q.rides, took.as_micros());
                            continue;
                        }
                        let mut lap = (std::time::Instant::now(), 0, 0);
                        let mut timed = |scan: &Scan, what: &str| {
                            if std::env::var_os("LAPS").is_some() {
                                eprintln!("{i} {what}: {} searches of {} in {:.2?}", scan.scans - lap.1, (scan.looked - lap.2) / (scan.scans - lap.1).max(1), lap.0.elapsed());
                            }
                            lap = (std::time::Instant::now(), scan.scans, scan.looked);
                        };
                        let real = sure.first(q.from, q.start, q.to, true).map_or(ride::GIVE_UP, |r| r.0.min(ride::GIVE_UP));
                        let today = ride::follow(&mut scan, q.from, q.start, q.to, &naive);
                        let today_wary = ride::follow(&mut scan, q.from, q.start, q.to, &buffers[6]);
                        let simple = ride::adaptive(&mut scan, q.from, q.start, q.to, &naive, false);
                        timed(&scan, "today");
                        // (QUICK: `today`, `guess` and `strategy` will do; the others count as never there)
                        let quick = std::env::var_os("QUICK").is_some();
                        let few: Vec<usize> = std::env::var("NET").map_or(Vec::new(), |n| n.split(',').map(|n| n.parse().expect("number")).collect());
                        let skipped = || ride::Trace { arrival: ride::GIVE_UP, ..Default::default() };
                        let live: Vec<_> = buffers.iter().map(|m| if quick { skipped() } else { ride::adaptive(&mut scan, q.from, q.start, q.to, m, false) }).collect();
                        timed(&scan, "live and buffers");
                        let guessed = ride::adaptive(&mut scan, q.from, q.start, q.to, &guess, false);
                        timed(&scan, "guess");
                        let strategy = ride::adaptive(&mut scan, q.from, q.start, q.to, &learned, true);
                        timed(&scan, "strategy");
                        let once_guess = ride::follow(&mut scan, q.from, q.start, q.to, &guess);
                        let once = ride::follow(&mut scan, q.from, q.start, q.to, &learned);
                        let paper = ride::paper(&mut scan, q.from, q.start, q.to, &learned, 0, i32::MAX);
                        // (EARLY: `early100` and `net_early` instead of the others among few trips)
                        let early = std::env::var_os("EARLY").is_some();
                        // (QUICK=2: none of those)
                        let bare = std::env::var("QUICK").is_ok_and(|q| q == "2");
                        let asks = [(0, true, false), (30, true, false), (100, true, false), (100, false, false), (100, false, true)].map(|(n, late, soon)| {
                            if n > 0 && (soon != early || bare) {
                                return skipped();
                            }
                            (scan.late_too, scan.early) = (late, soon);
                            ride::paper(&mut scan, q.from, q.start, q.to, &learned, n, 1200)
                        });
                        timed(&scan, "once and on paper");
                        (scan.late_too, scan.early) = (false, true);
                        let net_early = if early { ride::among(&mut scan, q.from, q.start, q.to, &learned, false, 30) } else { skipped() };
                        (scan.late_too, scan.early) = (true, false);
                        let net = [0, 1].map(|i| few.get(i).map_or_else(skipped, |n| ride::among(&mut scan, q.from, q.start, q.to, &learned, false, *n)));
                        timed(&scan, "among few trips");
                        if std::env::var_os("LAPS").is_some() {
                            let clock = |t: i32| format!("{:02}:{:02}", t / 3600, t / 60 % 60);
                            eprintln!("{i} {} to {} at {}, timetable {}, foresight {}", w.names[q.from as usize], w.names[q.to as usize], clock(q.start), clock(q.planned), clock(real));
                            for (who, t) in [("today", &today), ("live", &live[0]), ("strategy", &strategy), ("once", &once), ("paper", &paper), ("asks", &asks[0]), ("asks30", &asks[1]), ("asks100", &asks[2]), ("plain100", &asks[3]), ("net_a", &net[0]), ("net_b", &net[1]), ("early100", &asks[4]), ("net_early", &net_early)] {
                                eprint!("  {i} {who} {}:", clock(t.arrival));
                                for (on, off) in &t.took {
                                    let (a, b) = (&w.calls[*on as usize], &w.calls[*off as usize]);
                                    eprint!(" [{} {} (planned {}) - {} (planned {}) {}]", w.names[a.stop as usize], clock(a.real_dep), clock(a.dep), clock(b.real_arr.min(360_000)), clock(b.arr), w.names[b.stop as usize]);
                                }
                                eprintln!();
                            }
                        }
                        if live.iter().chain([&today, &today_wary, &simple, &guessed, &strategy, &once_guess, &once, &paper, &asks[0], &asks[1], &asks[2], &asks[3], &asks[4], &net[0], &net[1], &net_early]).any(|t| t.arrival < real) {
                            eprintln!("WRONG: {name} question {i}: somebody was quicker than foresight");
                        }
                        let mut row = format!("{name}\t{i}\t{}\t{}\t{}\t{}\t{}\t{real}\t{}", w.keys[q.from as usize], w.keys[q.to as usize], q.start, q.rides, q.planned, today.arrival);
                        row += &format!("\t{}\t{}", today_wary.arrival, simple.arrival);
                        for a in live.iter().map(|t| t.arrival).chain([guessed.arrival, strategy.arrival]).chain(strategy.by.iter().copied()) {
                            row += &format!("\t{a}");
                        }
                        let unseen = [&today, &guessed, &strategy].iter().any(|t| t.took.iter().any(|ride| w.is_unseen(*ride)));
                        println!("{row}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}", live[0].rides, strategy.rides, once_guess.arrival, once.arrival, paper.arrival, asks[0].arrival, asks[1].arrival, asks[2].arrival, asks[3].arrival, net[0].arrival, net[1].arrival, asks[4].arrival, net_early.arrival, u8::from(unseen));
                    }
                    let mut total = work.lock().expect("lock");
                    total.0 += scan.scans;
                    total.1 += scan.looked;
                });
            }
        });
        let (scans, looked) = *work.lock().expect("lock");
        eprintln!(
            "{name}: {} trips, {} calls, {} not reported, {} odd, {} hops cancelled ({} closed all day), {} questions; loaded in {loaded:.1?}, {scans} searches of {} connections, {:.1?}",
            w.trips.len(), w.calls.len(), w.dropped[0], w.dropped[1], w.cancelled[0], w.cancelled[1], q.len(), looked / scans.max(1), begun.elapsed()
        );
    }
}
