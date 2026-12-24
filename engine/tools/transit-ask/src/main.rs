//! transit-ask <pack> [--warm N]: a JSON question per line on stdin, a JSON answer per line on stdout.
//!
//! Question: `{"from": "<stop id>" | [["<stop id>", minutes on foot], …], "to": …, "time": minutes since 1970 UTC,
//! "when": "after" | "before" | "arrive", "count": 5, "classes": bits, "able": bits}`.
//! Each question starts with nothing loaded. `--warm N` answers it N times more (to count instructions).

use std::collections::HashMap;
use std::fs::File;
use std::io::BufRead;
use std::os::unix::fs::FileExt;

use owm_store::{Dataset, Range, Store, drive, retry};
use owm_transit::{CellBlock, Journey, Live, Query, Timetable, When};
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
    for line in std::io::stdin().lock().lines() {
        let q: Value = serde_json::from_str(&line.expect("a line")).expect("JSON");
        let Some(query) = question(&q, &number) else {
            println!("{}", json!({"error": "unknown stop or bad question"}));
            continue;
        };
        let store = Store::new(64 << 20);
        let timetable = Timetable::new(Dataset(vec![store.open(len, root)]));
        let live = Live::default();
        let ask = || {
            drive(&store, &mut retry(|s| timetable.ask(s, &query, &live)), 8 << 10, read).expect("sound data")
        };
        let (answer, traffic) = ask();
        (0..warm).for_each(|_| assert_eq!(ask().0.journeys, answer.journeys));
        if args.iter().any(|a| a == "--blocks") {
            blocks(&store, &query, &timetable);
        }
        let journeys: Vec<Value> = answer.journeys.iter().map(|j| journey(j, &id)).collect();
        println!(
            "{}",
            json!({"journeys": journeys, "searched": [answer.searched.0, answer.searched.1],
                "bytes": traffic.bytes, "roundTrips": traffic.round_trips, "requests": traffic.requests})
        );
    }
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
        count: q["count"].as_u64().unwrap_or(5) as usize,
        classes: q["classes"].as_u64().map_or(u32::MAX, |c| c as u32),
        able: q["able"].as_u64().unwrap_or(0) as u8,
    })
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
