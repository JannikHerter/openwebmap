//! transit-ask <pack> [--warm N]: a JSON question per line on stdin, a JSON answer per line on stdout.
//!
//! Question: `{"from": "<stop id>" | [["<stop id>", minutes on foot], …], "to": …, "time": minutes since 1970 UTC,
//! "when": "after" | "before" | "arrive", "count": 5, "classes": bits, "able": bits}`.
//! `"details": true` adds names and all stops of the rides. `{"board": ["<stop id>", …], "time": …, "minutes": 60}`: what leaves there.
//! `{"near": [lat, lon], "metres": 500}`: stops with service around a place.
//! `--live <file>`: news to take into account if they fit the question's `now` (ms since 1970). Each question starts with nothing loaded. `--warm N` answers it N times more (to count instructions).

use std::collections::HashMap;
use std::fs::File;
use std::io::BufRead;
use std::os::unix::fs::FileExt;

use owm_store::{Dataset, Range, Store, drive, retry};
use owm_transit::{CellBlock, Departure, Journey, Live, Near, Query, Timetable, TripView, When};
use serde_json::{Value, json};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let path = &args[1];
    let warm = args
        .iter()
        .position(|a| a == "--warm")
        .map_or(0, |i| args[i + 1].parse::<usize>().expect("a number"));
    let text =
        |end: &str| std::fs::read_to_string(format!("{path}.{end}")).expect("the files beside the pack");
    let root: u64 = text("root").trim().parse().expect("where the root starts");
    let table = text("stops.tsv");
    let rows = || table.lines().map(|l| l.split('\t').collect::<Vec<_>>());
    let number: HashMap<&str, u32> = rows().map(|r| (r[1], r[0].parse().expect("a number"))).collect();
    let id: HashMap<u32, &str> = number.iter().map(|(id, n)| (*n, *id)).collect();
    let pack = File::open(path).expect("the pack");
    let len = pack.metadata().expect("its size").len();
    let read = |r: Range| {
        let mut b = vec![0; r.len];
        pack.read_exact_at(&mut b, r.offset).ok().map(|_| b)
    };
    let live = args.iter().position(|a| a == "--live").map_or_else(Live::default, |i| {
        Live::read(&std::fs::read(&args[i + 1]).expect("the news")).expect("sound news")
    });
    for line in std::io::stdin().lock().lines() {
        let q: Value = serde_json::from_str(&line.expect("a line")).expect("JSON");
        let store = Store::new(64 << 20);
        let timetable = Timetable::new(Dataset(vec![store.open(len, root)]));
        if let Some(at) = q["near"].as_array() {
            let degrees = |i: usize| (at[i].as_f64().unwrap_or(0.0) * 1e5).round() as i32;
            let (at, metres) = ((degrees(0), degrees(1)), q["metres"].as_i64().unwrap_or(500) as i32);
            let (found, traffic) =
                drive(&store, &mut retry(|s| timetable.near(s, at, metres)), 8 << 10, read)
                    .expect("sound data");
            let row = |n: &Near| {
                json!({"stop": id.get(&n.number), "station": id.get(&n.stop.station), "name": n.stop.name,
                    "platform": n.stop.platform, "lat": n.stop.lat as f64 / 1e5, "lon": n.stop.lon as f64 / 1e5,
                    "classes": n.stop.classes, "metres": n.metres})
            };
            println!(
                "{}",
                json!({"stops": found.iter().map(row).collect::<Vec<_>>(), "bytes": traffic.bytes,
                    "roundTrips": traffic.round_trips})
            );
            continue;
        }
        if let Some(stops) = q["board"].as_array() {
            let now = q["now"].as_u64().unwrap_or(0);
            let stops: Vec<u32> = stops.iter().filter_map(|s| number.get(s.as_str()?).copied()).collect();
            let (from, minutes) =
                (q["time"].as_i64().unwrap_or(0) as i32, q["minutes"].as_i64().unwrap_or(60));
            let (found, traffic) = drive(
                &store,
                &mut retry(|s| {
                    let list = timetable.board(s, &live, now, &stops, from, minutes as i32)?;
                    let trips: Vec<_> = list.iter().map(|d| (d.line, d.trip, d.day)).collect();
                    let rides = timetable.rides(s, &live, now, &trips)?;
                    Ok(list.into_iter().zip(rides).collect::<Vec<_>>())
                }),
                8 << 10,
                read,
            )
            .expect("sound data");
            let row = |(d, v): &(Departure, TripView)| {
                let mut out = view(v, &id, Some((d.pos, d.pos)));
                out["planned"] = json!(d.planned);
                out["expected"] = json!(d.expected);
                out["cancelled"] = json!(d.cancelled);
                out
            };
            println!(
                "{}",
                json!({"departures": found.iter().map(row).collect::<Vec<_>>(), "bytes": traffic.bytes,
                    "roundTrips": traffic.round_trips})
            );
            continue;
        }
        let Some(query) = question(&q, &number) else {
            println!("{}", json!({"error": "unknown stop or bad question"}));
            continue;
        };
        let ask = || {
            drive(&store, &mut retry(|s| timetable.ask(s, &query, &live)), 8 << 10, read).expect("sound data")
        };
        let (answer, traffic) = ask();
        (0..warm).for_each(|_| assert_eq!(ask().0.journeys, answer.journeys));
        if let Some(legs) = q["why"].as_array() {
            why(&store, &query, &timetable, legs, &number, path);
        }
        if args.iter().any(|a| a == "--blocks") {
            blocks(&store, &query, &timetable);
        }
        let mut journeys: Vec<Value> = answer.journeys.iter().map(|j| journey(j, &id)).collect();
        let mut more = json!({});
        if q["details"].as_bool() == Some(true) {
            let legs: Vec<_> = answer.journeys.iter().flat_map(|j| &j.legs).collect();
            let trips: Vec<_> = legs.iter().map(|l| (l.line, l.trip, l.day)).collect();
            let (rides, traffic) =
                drive(&store, &mut retry(|s| timetable.rides(s, &live, query.now, &trips)), 8 << 10, read)
                    .expect("sound data");
            let mut views = legs.iter().zip(&rides).map(|(l, r)| view(r, &id, Some((l.from.1, l.to.1))));
            for leg in journeys.iter_mut().flat_map(|j| j["legs"].as_array_mut().expect("legs")) {
                leg["ride"] = views.next().expect("one per leg");
            }
            more = json!({"bytes": traffic.bytes, "roundTrips": traffic.round_trips});
        }
        println!(
            "{}",
            json!({"journeys": journeys, "searched": [answer.searched.0, answer.searched.1],
                "bytes": traffic.bytes, "roundTrips": traffic.round_trips, "requests": traffic.requests, "details": more,
                "release": answer.release, "news": answer.news})
        );
    }
}

/// Whether the question's blocks have the rides of a journey, `[[trip id, from, to], …]`: a missing one wasn't thought to be needed.
fn why(
    store: &Store,
    query: &Query,
    timetable: &Timetable,
    legs: &[Value],
    number: &HashMap<&str, u32>,
    path: &str,
) {
    let blocks = loaded(store, query, timetable);
    let trips = std::fs::read_to_string(format!("{path}.trips.tsv")).expect("the files beside the pack");
    for leg in legs {
        let [id, from, to] = [0, 1, 2].map(|i| leg[i].as_str().unwrap_or(""));
        let mut known = false;
        for row in trips.lines().map(|l| l.split('\t').collect::<Vec<_>>()).filter(|r| r[2] == id) {
            known = true;
            let line: u32 = row[0].parse().expect("a number");
            let there = |stop: &str, bit: u8| -> Vec<String> {
                let stop = number.get(stop);
                let mut out = Vec::new();
                for (k, b) in &blocks {
                    let columns = b.lines.iter().filter(|l| l.number == line).flat_map(|l| &l.columns);
                    for c in columns.filter(|c| Some(&b.stops[c.stop as usize]) == stop) {
                        let what = if c.flags & bit != 0 { "" } else { " not needed" };
                        out.push(format!("level {} pos {}{what}", k >> 32, c.pos));
                    }
                }
                out
            };
            eprintln!("{id} line {line} on at {from}: {:?}, off at {to}: {:?}", there(from, 1), there(to, 2));
        }
        if !known {
            eprintln!("{id}: no such trip");
        }
    }
}

fn loaded(store: &Store, query: &Query, timetable: &Timetable) -> Vec<(u64, CellBlock)> {
    store.begin();
    let ends: Vec<u32> = query.from.iter().chain(&query.to).map(|e| e.0).collect();
    let cells: Vec<u32> = timetable.stops(store, &ends).expect("loaded").iter().map(|s| s.cell).collect();
    let depth = timetable.days(store).expect("loaded").depth;
    let data = Dataset(vec![owm_store::PackId(0)]);
    let one = |k: u64| store.block(&data, owm_transit::CELLS, k).expect("loaded");
    let keys = owm_transit::keys(depth, &cells).into_iter();
    keys.filter_map(|k| Some((k, CellBlock::read(&one(k)?, |_| true).expect("sound data")))).collect()
}

/// What each block of the question holds, on stderr.
fn blocks(store: &Store, query: &Query, timetable: &Timetable) {
    store.begin();
    let ends: Vec<u32> = query.from.iter().chain(&query.to).map(|e| e.0).collect();
    let mut cells: Vec<u32> = timetable.stops(store, &ends).expect("loaded").iter().map(|s| s.cell).collect();
    cells.dedup();
    let depth = timetable.days(store).expect("loaded").depth;
    for k in owm_transit::keys(depth, &cells) {
        let Some(b) =
            store.block(&Dataset(vec![owm_store::PackId(0)]), owm_transit::CELLS, k).expect("loaded")
        else {
            continue;
        };
        let c = CellBlock::read(&b, |_| true).expect("sound data");
        let sum = |f: fn(&owm_transit::Line) -> usize| c.lines.iter().map(f).sum::<usize>();
        eprintln!(
            "level {} cell {}: {} bytes unpacked, {} stops, {} walks, {} lines, {} places, {} times, {} trips",
            k >> 32,
            k as u32,
            b.len(),
            c.stops.len(),
            c.walks.len(),
            c.lines.len(),
            sum(|l| l.columns.len()),
            sum(|l| l.profiles.0.len()),
            sum(|l| l.trips.len())
        );
    }
}

fn question(q: &Value, number: &HashMap<&str, u32>) -> Option<Query> {
    let ends = |v: &Value| -> Option<Vec<(u32, u16)>> {
        if let Some(id) = v.as_str() {
            return Some(vec![(*number.get(id)?, 0)]);
        }
        v.as_array()?.iter().map(|e| Some((*number.get(e[0].as_str()?)?, e[1].as_u64()? as u16))).collect()
    };
    let time = q["time"].as_i64()? as i32;
    Some(Query {
        from: ends(&q["from"])?,
        to: ends(&q["to"])?,
        when: match q["when"].as_str() {
            Some("before") => When::Before(time),
            Some("arrive") => When::ArriveBy(time),
            _ => When::After(time),
        },
        now: q["now"].as_u64().unwrap_or(0),
        count: q["count"].as_u64().unwrap_or(5) as usize,
        classes: q["classes"].as_u64().map_or(u32::MAX, |c| c as u32),
        able: q["able"].as_u64().unwrap_or(0) as u8,
    })
}

/// Names and calls of a trip, from one place in its line's stops to another.
fn view(v: &TripView, id: &HashMap<u32, &str>, only: Option<(u16, u16)>) -> Value {
    let (from, to) = only.unwrap_or((0, u16::MAX));
    let (from, to) = (from as usize, (to as usize + 1).min(v.calls.len()));
    let part = v.parts.iter().rev().find(|p| p.0.pos as usize <= from).unwrap_or(&v.parts[0]);
    let [name, agency, color, text_color, sign, short] = &part.1;
    let calls: Vec<Value> = v.calls[from..to]
        .iter()
        .map(|c| {
            json!({"stop": id.get(&c.stop), "planned": c.planned, "expected": c.expected, "skipped": c.skipped,
                "platform": c.platform})
        })
        .collect();
    json!({"name": name, "agency": agency, "color": color, "textColor": text_color, "sign": sign, "short": short,
        "class": part.0.class, "cancelled": v.cancelled, "news": v.news, "calls": calls})
}

fn journey(j: &Journey, id: &HashMap<u32, &str>) -> Value {
    let legs: Vec<Value> = (j.legs.iter())
        .map(|l| {
            json!({"line": l.line, "trip": l.trip, "day": l.day, "from": id[&l.from.0], "to": id[&l.to.0],
                "departure": l.departure, "arrival": l.arrival})
        })
        .collect();
    json!({"departure": j.departure, "arrival": j.arrival, "legs": legs})
}
