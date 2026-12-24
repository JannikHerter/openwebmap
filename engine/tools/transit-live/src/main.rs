//! transit-live <pack> <out> <feed>=<file.pb>…: the operators' news as the one file that every device loads.
//!
//! Needs only the pack and the files beside it, so it can run anywhere. `<feed>` is the feed's name in the pack.

mod feed;
mod translate;

use std::collections::HashMap;
use std::fs::File;
use std::os::unix::fs::FileExt;

use owm_store::{Dataset, Range, Stop as Halt, Store, drive, retry};
use owm_transit::{CELLS, CellBlock, LINE_BLOCKS, LineBlock, Live, Timetable, key};
use translate::{Place, Plan, Route, Stop};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [path, out, feeds @ ..] = &args[..] else {
        eprintln!("transit-live <pack> <out> <feed>=<file.pb>…");
        std::process::exit(2);
    };
    let beside = |end: &str| {
        std::fs::read_to_string(format!("{path}.{end}")).unwrap_or_else(|e| panic!("{path}.{end}: {e}"))
    };
    let number = |t: &str| t.trim().parse::<u32>().expect("a number");
    let file = File::open(path).expect("the pack");
    let store = Store::new(16 << 20);
    let id = store.open(file.metadata().expect("its size").len(), number(&beside("root")) as u64);
    let data = Dataset(vec![id]);
    let timetable = Timetable::new(data.clone());
    let read = |r: Range| {
        let mut b = vec![0; r.len];
        file.read_exact_at(&mut b, r.offset).ok().map(|_| b)
    };
    let block = |section: &str, key: u64| {
        drive(&store, &mut retry(|s: &Store| s.block(&data, section, key)), 0, read).and_then(|a| a.0)
    };
    fn whole<T>(
        store: &Store,
        read: impl Fn(Range) -> Option<Vec<u8>>,
        f: impl Fn(&Store) -> Result<T, Halt>,
    ) -> T {
        drive(store, &mut retry(f), 1 << 16, read).expect("a sound pack").0
    }
    let days = whole(&store, read, |s| timetable.days(s));

    let table = beside("stops.tsv");
    let rows: Vec<Vec<&str>> = table.lines().map(|l| l.split('\t').collect()).collect();
    let numbers: Vec<u32> = rows.iter().map(|r| number(r[0])).collect();
    let about = whole(&store, read, |s| timetable.stops(s, &numbers));
    let cells: HashMap<u32, u32> = numbers.iter().zip(&about).map(|(n, s)| (*n, s.cell)).collect();
    let stops = rows.iter().zip(numbers.iter().zip(&about)).map(|(r, (n, s))| {
        (r[1].to_string(), Stop { number: *n, platform: s.platform.clone(), station: s.station })
    });
    let table = beside("trips.tsv");
    let mut trips: HashMap<String, Vec<Place>> = HashMap::new();
    for l in table.lines() {
        let r: Vec<&str> = l.split('\t').collect();
        let place = Place { line: number(r[0]), trip: number(r[1]), pos: number(r[3]) as u16 };
        trips.entry(r[2].into()).or_default().push(place);
    }
    let table = beside("routes.tsv");
    let routes = table.lines().map(|l| l.split('\t').collect::<Vec<_>>()).map(|r| {
        let [name, agency, color, text_color] = [3, 4, 5, 6].map(|i| r[i].to_string());
        let route =
            Route { class: number(r[1]) as u8, zone: number(r[2]) as u8, name, agency, color, text_color };
        (r[0].to_string(), route)
    });
    let routes: HashMap<String, Route> = routes.collect();
    let zone = |feed: &str| {
        let start = format!("{feed}_");
        let of = |own: bool| routes.iter().find(|(id, _)| !own || id.starts_with(&start)).map(|r| r.1.zone);
        of(true).or(of(false)).unwrap_or(0)
    };
    let plan = Plan {
        zones: feeds.iter().filter_map(|f| f.split_once('=')).map(|(f, _)| (f.into(), zone(f))).collect(),
        stops: stops.collect(),
        stations: numbers.iter().zip(&about).map(|(n, s)| (*n, s.station)).collect(),
        trips,
        routes,
        lines: Box::new(|b| LineBlock::read(&block(LINE_BLOCKS, b as u64)?)),
        around: Box::new(|stop| {
            let known = || {
                let b = CellBlock::read(&block(CELLS, key(0, *cells.get(&stop)?))?, |_| false)?;
                let i = b.stops.binary_search(&stop).ok()?;
                Some((b.change[i], b.walks_from(i).to_vec()))
            };
            known().unwrap_or((2, Vec::new()))
        }),
        days,
    };

    let mut made = 0;
    let mut news: Vec<(String, Vec<feed::TripUpdate>)> = Vec::new();
    for f in feeds {
        let (name, file) = f.split_once('=').expect("<feed>=<file.pb>");
        let (when, trips) = feed::read(&std::fs::read(file).unwrap_or_else(|e| panic!("{file}: {e}")));
        made = made.max(when * 1000);
        news.push((name.into(), trips));
    }
    let (live, tally) = plan.news(&news, made);
    let bytes = live.write();
    assert_eq!(Live::read(&bytes).as_ref(), Some(&live), "comes back as written");
    std::fs::write(out, &bytes).expect("room for the news");
    println!("{out}: {} bytes, made {made}, {tally:?}", bytes.len());
}
