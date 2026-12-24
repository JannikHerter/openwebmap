//! Questions to `owm-transit` over a pack that is read by byte ranges, against the exact search on the whole timetable.

use std::fs::File;
use std::os::unix::fs::FileExt;
use std::path::Path;

use owm_store::{Dataset, Range, Store, drive, retry};
use owm_transit as ot;
use transit_build::basis::Basis;
use transit_build::live::Live;
use transit_build::model::Timetable;
use transit_build::net::{All, Net, Search};
use transit_build::pack::{Need, Numbers, write};
use transit_build::{partition, ranks, walks};

use crate::{count, questions};

/// `days`: the days whose needs count. Asked is the first one, or `ASK`. `NEWS`: delays, a file of `scripts/rt.py` or `storm`.
pub fn run(tt: &Timetable, depth: u32, days: &str, each: usize) {
    let walks = walks::links(tt, 100.0);
    let days: Vec<i32> = days.split(',').map(|d| d.parse().unwrap()).collect();
    let nets: Vec<Net> = days.iter().map(|d| Net::new(tt, *d, &walks, &Live::default())).collect();
    let cells = partition::cut(tt, &walks, depth);
    let keep = std::env::var("KEEP").expect("KEEP: where to keep the ranks");
    let name = |d: &i32| format!("{keep}-{depth}-{d}.bin");
    let ranks: Vec<_> = days
        .iter()
        .zip(&nets)
        .map(|(d, net)| {
            ranks::kept(Path::new(&name(d)), || ranks::compute(net, &cells, depth, ranks::DAY, 2))
        })
        .collect();
    let mut need = Need::new(tt, &nets.iter().zip(&ranks).collect::<Vec<_>>());
    let numbers = Numbers::new(tt, &Basis::default());
    let ran: Vec<bool> = need.0.iter().map(|n| n.is_some()).collect();
    println!(
        "needs of lines that ran on none of the days: {:?}",
        need.share(tt, &Basis::default(), &numbers, &cells)
    );
    let file = format!("{keep}.pack");
    let out = std::io::BufWriter::new(File::create(&file).unwrap());
    let built = write(out, tt, &walks, &cells, &need, &numbers).unwrap();
    println!("{file}: {} bytes, root {}", built.len, built.len - built.root);

    let news = match std::env::var("NEWS") {
        Ok(kind) if kind == "storm" => Live::storm(tt, 30, 8.0),
        Ok(file) => Live::read(tt, &std::fs::read_to_string(file).unwrap()),
        Err(_) => Live::default(),
    };
    let asked = crate::given("ASK", days[0] as u32) as i32;
    let net = Net::new(tt, asked, &walks, &news);
    let known = |t: &&transit_build::model::Trip| ran[t.pattern as usize] || t.days >> asked & 1 == 0;
    println!(
        "day {asked}: {} trips of that day on lines that run on no day with ranks",
        tt.trips.len() - tt.trips.iter().filter(known).count()
    );
    let live = news.frame(tt, &numbers);
    let bytes = live.write();
    assert_eq!(ot::Live::read(&bytes).as_ref(), Some(&live));
    println!(
        "delays: {} trips, {} bytes, deflated {}",
        news.0.len(),
        bytes.len(),
        miniz_oxide::deflate::compress_to_vec(&bytes, 9).len()
    );

    let pack = File::open(&file).unwrap();
    let read = |r: Range| {
        let mut b = vec![0; r.len];
        pack.read_exact_at(&mut b, r.offset).ok().map(|_| b)
    };
    let counter = count::Instructions::start().expect("perf counters");
    let mut exact = Search::new(&net);
    let base = (tt.first_day as i32 + asked) * 1440;
    let from = crate::given("FROM", 420) as i32;
    let mut wrong = 0;
    let mut by = [[0f64; 6]; 3];
    for (kind, a, b) in questions(tt, &net, each) {
        // cold: nothing loaded yet
        let store = Store::new(64 << 20);
        let timetable = ot::Timetable::new(Dataset(vec![store.open(built.len, built.root)]));
        let query = ot::Query {
            from: vec![(numbers.stop[a as usize], 0)],
            to: vec![(numbers.stop[b as usize], 0)],
            when: ot::When::After(base + from),
            now: 0,
            count: 5,
            classes: u32::MAX,
            able: 0,
        };
        let ask = || {
            drive(&store, &mut retry(|s| timetable.ask(s, &query, &live)), 8 << 10, read).expect("an answer")
        };
        let start = counter.now();
        let (answer, traffic) = ask();
        let cold = counter.now();
        let (again, _) = ask();
        let warm = counter.now();
        assert_eq!(answer.journeys, again.journeys);
        // four hours of departures at most: the exact search over a whole day takes seconds
        let last = (answer.searched.1 - base).min(from + 239) as i16;
        let truth = exact.run(&All, &[(a, 0)], &[(b, 0)], from as i16, last);
        let until = (from + 1440) as i16;
        let ours = answer
            .journeys
            .iter()
            .map(|j| ((j.departure - base) as i16, (j.arrival - base) as i16, j.legs.len() as u8));
        let all: Vec<_> = ours.filter(|j| j.1 < until).collect();
        // one that leaves after these hours may be better than the last ones in them
        let beaten = |j: &(i16, i16, u8)| all.iter().any(|k| k.0 > last && k.1 <= j.1 && k.2 <= j.2);
        let ours: Vec<_> = all.iter().filter(|j| j.0 <= last).copied().collect();
        let theirs: Vec<_> =
            truth.iter().map(|f| (f.dep, f.arr, f.rides)).filter(|j| j.1 < until && !beaten(j)).collect();
        if ours != theirs {
            wrong += 1;
            if wrong < 6 {
                println!("different: {a} -> {b}\n  {ours:?}\n  {theirs:?}");
            }
        }
        if std::env::var("TELL").is_ok() {
            println!(
                "kind {kind}: warm {:.0} M, {} journeys, searched {} min, {:?}",
                (warm - cold) as f64 / 1e6,
                answer.journeys.len(),
                answer.searched.1 - answer.searched.0 + 1,
                answer.work
            );
            tell(&store, &query, base, &counter);
        }
        let new = [
            traffic.bytes as f64 / 1e3,
            traffic.round_trips as f64,
            traffic.requests as f64,
            (cold - start) as f64 / 1e6,
            (warm - cold) as f64 / 1e6,
            answer.journeys.len() as f64,
        ];
        by[kind].iter_mut().zip(new).for_each(|(a, b)| *a += b);
    }
    println!("{wrong} of {} answers differ", 3 * each);
    for (kind, b) in ["2-15 km", "30-100 km", "over 100 km"].iter().zip(by) {
        let [kb, trips, requests, cold, warm, found] = b.map(|x| x / each as f64);
        println!(
            "{kind:12} {found:4.1} journeys; cold {kb:5.0} KB in {trips:.1} round trips ({requests:.0} requests), {cold:5.1} M instructions; warm {warm:5.1} M"
        );
    }
}

/// Where the instructions of a warm question go.
fn tell(store: &Store, query: &ot::Query, base: i32, counter: &count::Instructions) {
    let data = Dataset(vec![owm_store::PackId(0)]);
    let timetable = ot::Timetable::new(data.clone());
    store.begin();
    let days = timetable.days(store).unwrap();
    let t0 = counter.now();
    let stops = timetable.stops(store, &[query.from[0].0, query.to[0].0]).unwrap();
    let t1 = counter.now();
    let keys = ot::keys(days.depth, &[stops[0].cell, stops[1].cell]);
    let blocks: Vec<_> = keys
        .iter()
        .filter_map(|k| store.block(&data, ot::CELLS, *k).unwrap())
        .map(|b| std::sync::Arc::new(ot::CellBlock::read(&b, |s| days.set(s) >> 1 & 7 != 0).unwrap()))
        .collect();
    let t2 = counter.now();
    let trips: usize = blocks.iter().flat_map(|b| &b.lines).map(|l| l.trips.len()).sum();
    print!(
        "stops {:.1}, blocks {:.1} ({} lines, {trips} trips)",
        (t1 - t0) as f64 / 1e6,
        (t2 - t1) as f64 / 1e6,
        blocks.iter().map(|b| b.lines.len()).sum::<usize>()
    );
    for hours in [3, 12, 24] {
        let t = counter.now();
        let window = ot::Window { from: base + 420, to: base + 420 + hours * 60, classes: u32::MAX, able: 0 };
        let net = ot::Net::new(&blocks, &ot::Live::default(), &days, &window);
        let t3 = counter.now();
        let mut search = ot::Search::new(&net);
        let ends = [query.from[0].0, query.to[0].0].map(|s| [(net.stop(s).unwrap(), 0)]);
        let t4 = counter.now();
        let found = search.run(&ends[0], &ends[1], 0, 59, (hours * 60) as i16);
        let t5 = counter.now();
        print!(
            "; {hours} h: net {:.1} ({} chains, {} places), new {:.1}, search {:.1} {:?} found {}",
            (t3 - t) as f64 / 1e6,
            net.chains.len(),
            net.places.len(),
            (t4 - t3) as f64 / 1e6,
            (t5 - t4) as f64 / 1e6,
            search.work,
            found.len()
        );
    }
    println!();
}
