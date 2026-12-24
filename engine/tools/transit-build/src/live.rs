//! What a day really was like: delays, skipped stops and cancelled trips laid over the timetable.

use std::collections::HashMap;

use crate::Dice;
use owm_transit::{CellBlock, Change, Step};

use crate::model::{Timetable, day_number};
use crate::pack::Numbers;

/// One trip on one day as it runs: times in minutes of its service day (UTC) and flags per stop.
pub struct Run {
    pub times: Vec<(i32, i32)>,
    pub flags: Box<[u8]>,
}

/// `None`: cancelled. By trip and day of the timetable.
#[derive(Default)]
pub struct Live(pub HashMap<(u32, i32), Option<Run>>);

fn planned(tt: &Timetable, trip: u32, day: i32) -> Run {
    let t = &tt.trips[trip as usize];
    let start = tt.start(t, day);
    Run {
        times: tt.profiles[t.profile as usize]
            .iter()
            .map(|(a, d)| (start + *a as i32, start + *d as i32))
            .collect(),
        flags: tt.patterns[t.pattern as usize].flags.clone(),
    }
}

impl Run {
    /// Nobody drives back in time.
    fn settle(&mut self) {
        let mut now = i32::MIN;
        for (a, d) in &mut self.times {
            *a = (*a).max(now);
            *d = (*d).max(*a);
            now = *d;
        }
    }
}

impl Live {
    /// The lines of `scripts/rt.py`.
    pub fn read(tt: &Timetable, text: &str) -> Live {
        let ids: HashMap<&str, u32> = tt
            .trips
            .iter()
            .enumerate()
            .map(|(i, t)| (tt.trip_ids[t.id as usize].as_str(), i as u32))
            .collect();
        let mut live = Live::default();
        let (mut unknown, mut strange) = (0, 0);
        for line in text.lines() {
            let f: Vec<&str> = line.split('\t').collect();
            let Some(trip) = ids.get(f[0]) else {
                unknown += 1;
                continue;
            };
            let day = (day_number(f[1].parse().unwrap()) - tt.first_day) as i32;
            if f[2] == "3" {
                live.0.insert((*trip, day), None);
                continue;
            }
            let mut run = planned(tt, *trip, day);
            let stops = &tt.patterns[tt.trips[*trip as usize].pattern as usize].stops;
            let (mut at, mut late) = (0, 0);
            for u in f[3].split(';').filter(|u| !u.is_empty()) {
                let u: Vec<&str> = u.split(',').collect();
                let is = |i: usize| i < stops.len() && tt.stops[stops[i] as usize].id == u[1];
                let guess = u[0].parse::<usize>().unwrap_or(0).wrapping_sub(1);
                let Some(i) = (if is(guess) { Some(guess) } else { (at..stops.len()).find(|i| is(*i)) })
                else {
                    strange += 1;
                    continue;
                };
                // what was said about the stop before holds up to here
                for t in &mut run.times[at..i.max(at)] {
                    *t = (t.0 + late, t.1 + late);
                }
                let minutes = |s: &str| s.parse::<i32>().ok().map(|s| s.div_euclid(60));
                let a = minutes(u[2]).unwrap_or(late);
                late = minutes(u[3]).unwrap_or(a);
                if i >= at {
                    run.times[i] = (run.times[i].0 + a, run.times[i].1 + late);
                    at = i + 1;
                }
                if u[6] == "1" {
                    run.flags[i] = 0;
                }
            }
            for t in &mut run.times[at..] {
                *t = (t.0 + late, t.1 + late);
            }
            run.settle();
            live.0.insert((*trip, day), Some(run));
        }
        eprintln!("{} trips with news, {unknown} unknown, {strange} stops not found", live.0.len());
        live
    }

    /// A made-up bad day: `share` percent of the trips late, `mean` minutes on average, 2 percent cancelled.
    pub fn storm(tt: &Timetable, share: usize, mean: f64) -> Live {
        let mut dice = Dice(99);
        let mut live = Live::default();
        for (i, t) in tt.trips.iter().enumerate() {
            for day in (0..4).filter(|d| t.days >> d & 1 == 1) {
                let throw = dice.below(100);
                if throw < 2 {
                    live.0.insert((i as u32, day), None);
                } else if throw < 2 + share {
                    let late =
                        (-mean * ((dice.below(1 << 20) + 1) as f64 / (1 << 20) as f64).ln()).min(120.0);
                    let mut run = planned(tt, i as u32, day);
                    let from = dice.below(run.times.len());
                    // builds up over five stops
                    for (k, x) in run.times[from..].iter_mut().enumerate() {
                        let l = (late * (k as f64 / 5.0).min(1.0)) as i32;
                        *x = (x.0 + l, x.1 + l);
                    }
                    live.0.insert((i as u32, day), Some(run));
                }
            }
        }
        live
    }
}

impl Live {
    /// The file for the devices: what is different from the plan, trip by trip.
    pub fn frame(&self, tt: &Timetable, numbers: &Numbers) -> owm_transit::Live {
        let mut place = vec![0; tt.trips.len()];
        for trips in &numbers.trips {
            trips.iter().enumerate().for_each(|(i, t)| place[*t as usize] = i as u32);
        }
        let mut changes = Vec::new();
        for ((trip, day), run) in &self.0 {
            // a day that isn't in the timetable any more
            let Ok(day) = u8::try_from(*day) else { continue };
            let pattern = tt.trips[*trip as usize].pattern;
            let mut steps = Vec::new();
            if let Some(run) = run {
                let plan = planned(tt, *trip, day as i32);
                let mut late = 0;
                for (i, (now, then)) in run.times.iter().zip(&plan.times).enumerate() {
                    let (a, d) = (now.0 - then.0, now.1 - then.1);
                    let skipped = run.flags[i] == 0 && plan.flags[i] != 0;
                    if (a, d) != (late, late) || skipped {
                        steps.push(Step { pos: i as u16, arrival: a as i16, departure: d as i16, skipped });
                        late = d;
                    }
                }
                if steps.is_empty() {
                    continue;
                }
            }
            changes.push(Change {
                line: numbers.line[pattern as usize],
                trip: place[*trip as usize],
                day,
                steps,
            });
        }
        owm_transit::Live::new(changes, CellBlock { walk_first: vec![0], ..Default::default() })
    }
}
