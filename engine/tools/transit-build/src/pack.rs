//! Writes the pack: one block per cell and level with what people need who only pass through.

use std::collections::{BTreeMap, HashMap};
use std::hash::{Hash, Hasher};
use std::io::{self, Write};
use std::path::Path;

use owm_store::{Built, Codec, Kind, PackWriter};
use owm_transit::stops::{self, STOPS};
use owm_transit::{
    AROUND, CELLS, CellBlock, Column, Days, INFO, LINE_BLOCKS, LINES, Line, LineBlock, Part, Profiles, SOON,
    STOP_BLOCKS, Walk, key,
};

use crate::basis::{Basis, Numbering, places};
use crate::curve_order;
use crate::model::{self, NONE, Numbered, Pattern, Timetable};
use crate::net::Net;
use crate::partition::Cells;
use crate::ranks::Ranks;
use crate::walks::Walks;

/// Highest level on which getting on / off is needed, per pattern and stop, over all its trips and the days given.
/// `None`: runs on none of those days, see `share`.
pub struct Need(pub Vec<Option<Levels>>);

/// Per stop: getting on, getting off.
type Levels = Box<[(u8, u8)]>;

type Key<'a> = (&'a [u32], &'a [u8], u32);

impl Need {
    pub fn new(tt: &Timetable, days: &[(&Net, &Ranks)]) -> Need {
        let mut need: HashMap<Key, Box<[(u8, u8)]>> = HashMap::new();
        for (net, ranks) in days {
            for l in &net.lines {
                let of =
                    need.entry(like(tt, l.pattern)).or_insert_with(|| vec![(0, 0); l.len as usize].into());
                for (i, n) in of.iter_mut().enumerate() {
                    let e = (l.times + i as u32 * l.trips) as usize;
                    let most = |v: &[u8]| v[e..e + l.trips as usize].iter().copied().max().unwrap_or(0);
                    *n = (n.0.max(most(&ranks.board)), n.1.max(most(&ranks.alight)));
                }
            }
        }
        Need((0..tt.patterns.len() as u32).map(|p| need.get(&like(tt, p)).cloned()).collect())
    }

    /// What `make` says, or what it said the last time about the same: precomputing a day takes longest of all.
    pub fn kept(
        file: &Path,
        tt: &Timetable,
        walks: &Walks,
        cells: &Cells,
        make: impl FnOnce() -> Need,
    ) -> Need {
        let about = about(tt, walks, cells).to_le_bytes();
        let bytes = std::fs::read(file).unwrap_or_default();
        if let Some(mut rest) = bytes.strip_prefix(&about) {
            let mut take = |n: usize| {
                let (a, b) = rest.split_at(n);
                rest = b;
                a
            };
            let one = |p: &Pattern| {
                let known = take(1)[0] == 1;
                known.then(|| take(2 * p.stops.len()).chunks(2).map(|c| (c[0], c[1])).collect())
            };
            return Need(tt.patterns.iter().map(one).collect());
        }
        let need = make();
        let mut out = about.to_vec();
        for n in &need.0 {
            out.push(n.is_some() as u8);
            out.extend(n.iter().flatten().flat_map(|n| [n.0, n.1]));
        }
        std::fs::write(file, out).expect("room for the needs");
        need
    }

    /// The day on which most trips run of lines that this knows nothing of.
    pub fn missing(&self, tt: &Timetable) -> Option<i32> {
        let mut trips = [0u32; 64];
        for t in tt.trips.iter().filter(|t| self.0[t.pattern as usize].is_none()) {
            (0..64).filter(|d| t.days >> d & 1 == 1).for_each(|d| trips[d] += 1);
        }
        // who leaves on the last days would still be on the way when the timetable ends
        let days = 0..tt.zones[0].len().saturating_sub(2);
        days.filter(|d| trips[*d] > 0).max_by_key(|d| (trips[*d], std::cmp::Reverse(*d))).map(|d| d as i32)
    }

    /// With what `other` says of lines this one knows nothing of.
    pub fn or(mut self, other: &Need) -> Need {
        self.0.resize(other.0.len(), None);
        self.0.iter_mut().zip(&other.0).filter(|n| n.0.is_none()).for_each(|(n, o)| n.clone_from(o));
        self
    }

    /// What is needed on any of the days.
    pub fn any(days: Vec<Need>) -> Need {
        let both = |a: Option<Levels>, b: Option<Levels>| match (a, b) {
            (Some(a), Some(b)) => Some(a.iter().zip(&b).map(|(a, b)| (a.0.max(b.0), a.1.max(b.1))).collect()),
            (a, b) => a.or(b),
        };
        let all =
            days.into_iter().reduce(|a, b| Need(a.0.into_iter().zip(b.0).map(|(a, b)| both(a, b)).collect()));
        all.unwrap_or(Need(Vec::new()))
    }

    /// A need belongs to the way between two stops, not to the line that happened to be the best there on the days looked at: each line gets
    /// what others need on the same hop. A line that ran on none of the days (a holiday's or a building site's variant mostly differs in a few
    /// stops) also gets it from the same hop between stations, else from others of its class at the station, in the leaf cell, from
    /// anything there, else counts as needed everywhere. Says how many stops of such lines got theirs from which of the six.
    ///
    /// `old`: the last build's lines, whose needs count too.
    pub fn share(&mut self, tt: &Timetable, old: &Basis, numbers: &Numbers, cells: &Cells) -> [usize; 6] {
        let station =
            |s: u32| if tt.stops[s as usize].parent == NONE { s } else { tt.stops[s as usize].parent };
        let class = |p: &Pattern| tt.routes.get(p.route as usize).map_or(NONE, |r| r.class as u32);
        // getting on: this stop and the next, getting off: the one before and this one; at last the station and the class
        let names = |p: &Pattern, i: usize, on: bool| {
            let to = if on { p.stops.get(i + 1) } else { i.checked_sub(1).map(|i| &p.stops[i]) };
            let (s, to) = (p.stops[i], to.copied().unwrap_or(NONE));
            let far = if to == NONE { NONE } else { station(to) };
            let leaf = cells.leaf[s as usize];
            [
                (0u8, on, s, to),
                (1, on, station(s), far),
                (2, on, station(s), class(p)),
                (3, on, leaf, class(p)),
                (4, on, leaf, NONE),
            ]
        };
        let (stops, routes) = (places(&numbers.stop), places(&numbers.route));
        let now = |places: &[u32], n: u32| places.get(n as usize).copied().unwrap_or(NONE);
        let before = old.lines.iter().map(|l| {
            let (route, at, flags) = &l.kind;
            let stops: Box<[u32]> = at.iter().map(|s| now(&stops, *s)).collect();
            (Pattern { stops, flags: flags.clone().into(), route: now(&routes, *route) }, &l.need[..])
        });
        let mut most: HashMap<(u8, bool, u32, u32), u8> = HashMap::new();
        let today =
            tt.patterns.iter().zip(&self.0).filter_map(|(p, need)| Some((p.clone(), need.as_deref()?)));
        for (p, need) in today.chain(before) {
            for (i, n) in need.iter().enumerate().filter(|(i, _)| p.stops[*i] != NONE) {
                for (on, n) in [(true, n.0), (false, n.1)] {
                    for name in names(&p, i, on) {
                        let e = most.entry(name).or_default();
                        *e = n.max(*e);
                    }
                }
            }
        }
        let mut from = [0; 6];
        for (p, need) in tt.patterns.iter().zip(&mut self.0) {
            if let Some(need) = need {
                for (i, n) in need.iter_mut().enumerate() {
                    let of = |on: bool| most.get(&names(p, i, on)[0]).copied().unwrap_or(0);
                    *n = (n.0.max(of(true)), n.1.max(of(false)));
                }
                continue;
            }
            let mut one = |i: usize, on: bool| {
                let known =
                    names(p, i, on).iter().enumerate().find_map(|(k, name)| Some((k, *most.get(name)?)));
                let (k, n) = known.unwrap_or((5, u8::MAX));
                from[k] += 1;
                n
            };
            *need = Some((0..p.stops.len()).map(|i| (one(i, true), one(i, false))).collect());
        }
        from
    }
}

/// Tells apart what needs were worked out for.
fn about(tt: &Timetable, walks: &Walks, cells: &Cells) -> u64 {
    let mut hash = std::hash::DefaultHasher::new();
    (tt.first_day, &tt.zones, &tt.profiles, walks, &cells.leaf, cells.depth).hash(&mut hash);
    tt.patterns.iter().enumerate().for_each(|(p, _)| like(tt, p as u32).hash(&mut hash));
    tt.trips.iter().for_each(|t| (t.pattern, t.profile, t.start, t.days).hash(&mut hash));
    hash.finish()
}

/// Whether people get on (bit 0) and off (bit 1) at a stop of a line. Few feeds say that nobody gets on at the last one.
fn flags(p: &Pattern, i: usize) -> u8 {
    p.flags[i] & ((i + 1 < p.stops.len()) as u8 | ((i > 0) as u8) << 1)
}

/// Patterns that are one line for the search.
fn like(tt: &Timetable, pattern: u32) -> Key<'_> {
    let p = &tt.patterns[pattern as usize];
    (&p.stops, &p.flags, tt.routes[p.route as usize].class as u32)
}

/// What the numbers in the pack mean.
pub struct Numbers {
    /// stop of the timetable → number in the pack
    pub stop: Vec<u32>,
    /// pattern → line
    pub line: Vec<u32>,
    /// trips of each pattern in the line's order
    pub trips: Vec<Vec<u32>>,
    pub route: Vec<u32>,
    /// set of days of each trip
    pub set: Vec<u32>,
    /// what the sets mean, by number
    pub sets: Vec<u64>,
}

impl Numbers {
    /// `old`: what is in there too keeps its number.
    pub fn new(tt: &Timetable, old: &Basis) -> Numbers {
        let curve = curve_order(tt);
        let numbered = |old: &mut dyn FnMut(usize) -> u32, order: &[u32]| {
            let mut out = vec![0; order.len()];
            order.iter().for_each(|i| out[*i as usize] = old(*i as usize));
            out
        };
        let mut known = Numbering::new(old.stops.iter().map(|s| (&s.0[..], s.1)));
        let stop = numbered(&mut |i| known.of(&&tt.stops[i].id[..]), &places(&curve));
        let mut known = Numbering::new(old.routes.iter().map(|r| (&r.0[..], r.1)));
        let route = numbered(
            &mut |i| known.of(&&tt.routes[i].id[..]),
            &(0..tt.routes.len() as u32).collect::<Vec<_>>(),
        );
        let mut order: Vec<u32> = (0..tt.patterns.len() as u32).collect();
        order.sort_by_key(|p| {
            let p = &tt.patterns[*p as usize];
            (route[p.route as usize], p.stops.iter().map(|s| stop[*s as usize]).collect::<Vec<_>>(), &p.flags)
        });
        let mut known = Numbering::new(old.lines.iter().map(|l| (l.kind.clone(), l.number)));
        let line = numbered(&mut |i| known.of(&kind(&tt.patterns[i], &stop, &route)), &order);
        let mut trips: Vec<Vec<u32>> = vec![Vec::new(); tt.patterns.len()];
        for (i, t) in tt.trips.iter().enumerate() {
            trips[t.pattern as usize].push(i as u32);
        }
        let mut use_of: HashMap<u64, u32> = HashMap::new();
        tt.trips.iter().for_each(|t| *use_of.entry(t.days).or_default() += 1);
        let set_no =
            old.sets(tt.first_day, tt.zones[0].len() as u32, &use_of.into_iter().collect::<Vec<_>>());
        let mut sets = vec![0; set_no.values().max().map_or(0, |m| *m as usize + 1)];
        set_no.iter().for_each(|(s, n)| sets[*n as usize] = *s);
        let set: Vec<u32> = tt.trips.iter().map(|t| set_no[&t.days]).collect();
        for v in &mut trips {
            v.sort_by_key(|i| {
                let t = &tt.trips[*i as usize];
                (t.start, &tt.profiles[t.profile as usize], set[*i as usize], &tt.trip_ids[t.id as usize])
            });
        }
        Numbers { stop, line, trips, route, set, sets }
    }

    /// The same only for packs in which every stop, line and trip has the same number.
    pub fn release(&self, tt: &Timetable) -> u64 {
        // FNV-1a over what the numbers mean
        let mut hash = 0xcbf2_9ce4_8422_2325u64;
        let mut add = |b: &[u8]| {
            b.iter().for_each(|b| hash = (hash ^ *b as u64).wrapping_mul(0x100_0000_01b3));
        };
        add(&tt.first_day.to_le_bytes());
        for s in places(&self.stop) {
            add(tt.stops.get(s as usize).map_or("", |s| &s.id).as_bytes());
            add(&[0]);
        }
        for p in places(&self.line).into_iter().filter(|p| *p != NONE) {
            add(&self.line[p as usize].to_le_bytes());
            tt.patterns[p as usize].stops.iter().for_each(|s| add(&self.stop[*s as usize].to_le_bytes()));
            for t in &self.trips[p as usize] {
                add(tt.trip_ids[tt.trips[*t as usize].id as usize].as_bytes());
                add(&[0]);
            }
        }
        hash
    }

    /// For the next build.
    pub fn basis(&self, tt: &Timetable, cells: &Cells, need: &Need) -> Basis {
        let line = |(p, pat): (usize, &Pattern)| crate::basis::Line {
            number: self.line[p],
            kind: kind(pat, &self.stop, &self.route),
            need: need.0[p]
                .as_deref()
                .map_or_else(|| vec![(u8::MAX, u8::MAX); pat.stops.len()], <[_]>::to_vec),
        };
        Basis {
            first_day: tt.first_day,
            depth: cells.depth,
            stops: tt
                .stops
                .iter()
                .enumerate()
                .map(|(i, s)| (s.id.clone(), self.stop[i], cells.leaf[i]))
                .collect(),
            routes: tt.routes.iter().zip(&self.route).map(|(r, n)| (r.id.clone(), *n)).collect(),
            lines: tt.patterns.iter().enumerate().map(line).collect(),
            sets: self.sets.clone(),
        }
    }
}

fn kind(p: &Pattern, stop: &[u32], route: &[u32]) -> crate::basis::Kind {
    (route[p.route as usize], p.stops.iter().map(|s| stop[*s as usize]).collect(), p.flags.to_vec())
}

/// `soon`: what is needed on the next days, and how many days from the first one on questions about them may touch.
pub fn write<W: Write>(
    out: W,
    tt: &Timetable,
    walks: &Walks,
    cells: &Cells,
    need: &Need,
    soon: Option<(&Need, u32)>,
    numbers: &Numbers,
) -> io::Result<Built> {
    let mut pack = PackWriter::new(out);
    pack.section(INFO, 1, Kind::Dense, Codec::Deflate);
    let days = Days {
        first: tt.first_day as i32,
        count: tt.zones[0].len() as u32,
        depth: cells.depth,
        soon: soon.map_or(0, |s| s.1.min(tt.zones[0].len() as u32)),
        release: numbers.release(tt),
        zones: tt.zones.clone(),
        sets: numbers.sets.clone(),
    };
    pack.block(0, &days.write())?;

    let mut classes = vec![0u32; tt.stops.len()];
    for p in &tt.patterns {
        p.stops.iter().for_each(|s| classes[*s as usize] |= 1 << tt.routes[p.route as usize].class.min(31));
    }
    let mut patches: BTreeMap<u64, Vec<stops::Patch>> = BTreeMap::new();
    pack.section(STOP_BLOCKS, 1, Kind::Dense, Codec::Deflate);
    for (b, part) in places(&numbers.stop).chunks(STOPS as usize).enumerate() {
        let list = part.iter().map(|s| {
            // a stop that is gone leaves its number
            if *s == NONE {
                return stops::Stop::default();
            }
            let stop = &tt.stops[*s as usize];
            stops::Stop {
                name: stop.name.clone(),
                platform: stop.platform.clone(),
                lat: (stop.lat * 1e5).round() as i32,
                lon: (stop.lon * 1e5).round() as i32,
                cell: cells.leaf[*s as usize],
                station: numbers.stop[if stop.parent == NONE { *s } else { stop.parent } as usize],
                classes: classes[*s as usize],
            }
        });
        let list: Vec<_> = list.collect();
        stops::patches(b as u32, &list).for_each(|(s, p)| patches.entry(s).or_default().push(p));
        pack.block(b as u64, &stops::write(&list))?;
    }
    pack.section(AROUND, 1, Kind::Keyed, Codec::Deflate);
    for (square, patches) in patches {
        pack.block(square, &stops::write_patches(&patches))?;
    }

    pack.section(LINE_BLOCKS, 1, Kind::Dense, Codec::Deflate);
    let mut parts_of: HashMap<u32, Vec<&model::Part>> = HashMap::new();
    tt.parts.iter().for_each(|p| parts_of.entry(p.trip).or_default().push(p));
    for (b, patterns) in places(&numbers.line).chunks(LINES as usize).enumerate() {
        pack.block(b as u64, &lines(tt, walks, numbers, &parts_of, patterns).write())?;
    }

    // platforms without planned trips: an extra train may use them, and then the walks from there matter
    let mut idle: HashMap<u64, Vec<u32>> = HashMap::new();
    for (from, _, _) in &walks.2 {
        let list = idle.entry(key(0, cells.leaf[*from as usize])).or_default();
        if list.last() != Some(from) {
            list.push(*from);
        }
    }
    for (section, need) in [(CELLS, need)].into_iter().chain(soon.map(|s| (SOON, s.0))) {
        pack.section(section, 1, Kind::Keyed, Codec::Deflate);
        for (key, mut parts) in contents(tt, cells, need, numbers) {
            parts.sort_unstable_by_key(|p| p.0);
            let idle = idle.get(&key).map_or(&[][..], |i| i);
            let mut block = block(tt, walks, numbers, &parts, idle);
            if section == SOON {
                block = block.only(|set| days.set(set) & ((1 << days.soon) - 1) != 0, key >> 32 == 0);
            }
            if !block.stops.is_empty() {
                pack.block(key, &block.write())?;
            }
        }
    }
    pack.finish()
}

/// What is needed in each cell on each level.
fn contents(tt: &Timetable, cells: &Cells, need: &Need, numbers: &Numbers) -> BTreeMap<u64, Vec<Piece>> {
    let mut out: BTreeMap<u64, Vec<Piece>> = BTreeMap::new();
    for (p, pat) in tt.patterns.iter().enumerate() {
        let need = need.0[p].as_deref();
        for level in 0..=cells.depth {
            let mut at: BTreeMap<u32, Vec<(u16, u8)>> = BTreeMap::new();
            for (i, s) in pat.stops.iter().enumerate() {
                // a line that ran on none of the days looked at may be needed anywhere
                let n = need.map_or((u8::MAX, u8::MAX), |n| n[i]);
                let needed = (n.0 as u32 >= level) as u8 | ((n.1 as u32 >= level) as u8) << 1;
                let needed = flags(pat, i) & needed;
                if needed != 0 {
                    let cell = cells.leaf[*s as usize] >> level.saturating_sub(1);
                    at.entry(cell).or_default().push((i as u16, needed));
                }
            }
            for (cell, columns) in at {
                out.entry(key(level, cell)).or_default().push((numbers.line[p], p as u32, columns));
            }
        }
    }
    out
}

/// Line, its pattern, and its stops there with what is needed at each.
type Piece = (u32, u32, Vec<(u16, u8)>);

/// These patterns with all their stops and what their trips are called.
fn lines(
    tt: &Timetable,
    walks: &Walks,
    numbers: &Numbers,
    parts_of: &HashMap<u32, Vec<&model::Part>>,
    patterns: &[u32],
) -> LineBlock {
    let there = patterns.iter().filter(|p| **p != NONE);
    let all = |p: &u32| {
        let pattern = &tt.patterns[*p as usize];
        let all = (0..pattern.stops.len()).map(|i| (i as u16, flags(pattern, i)));
        (numbers.line[*p as usize], *p, all.collect())
    };
    let parts: Vec<Piece> = there.map(all).collect();
    let mut lines = block(tt, walks, numbers, &parts, &[]);
    // only the way: walks are in the cells
    lines.walks.clear();
    lines.walk_first.fill(0);
    let mut texts = Numbered::default();
    texts.of(String::new());
    let mut labels = Numbered::default();
    let mut label = |trip: u32| {
        let t = &tt.trips[trip as usize];
        let mut part = |pos: u32, route: u32, sign: u32| {
            let r = &tt.routes[route as usize];
            let (sign, short) =
                tt.texts.get(sign as usize).and_then(|t| t.split_once('\n')).unwrap_or_default();
            let mut text = |t: &str| texts.of(t.to_string());
            Part {
                pos: pos as u16,
                class: r.class,
                name: text(&r.name),
                agency: text(&r.agency),
                color: text(&r.color),
                text_color: text(&r.text_color),
                sign: text(sign),
                short: text(short),
            }
        };
        let parts = match parts_of.get(&trip) {
            Some(parts) => parts.iter().map(|p| part(p.pos, p.route, p.sign)).collect(),
            None => vec![part(0, tt.patterns[t.pattern as usize].route, t.sign)],
        };
        labels.of(parts)
    };
    let of_trip = parts
        .iter()
        .map(|(_, p, _)| numbers.trips[*p as usize].iter().map(|t| label(*t)).collect())
        .collect();
    LineBlock { lines, texts: texts.list(), labels: labels.list(), of_trip }
}

fn block(tt: &Timetable, walks: &Walks, numbers: &Numbers, parts: &[Piece], more_stops: &[u32]) -> CellBlock {
    let stop_of = |p: u32, i: u16| tt.patterns[p as usize].stops[i as usize];
    let mut stops: Vec<u32> = parts.iter().flat_map(|(_, p, c)| c.iter().map(|c| stop_of(*p, c.0))).collect();
    stops.extend(more_stops);
    stops.sort_unstable_by_key(|s| numbers.stop[*s as usize]);
    stops.dedup();
    let place: HashMap<u32, u32> = stops.iter().enumerate().map(|(i, s)| (*s, i as u32)).collect();
    let mut out = CellBlock { walk_first: vec![0], ..Default::default() };
    for s in &stops {
        out.stops.push(numbers.stop[*s as usize]);
        out.change.push(walks.0[*s as usize].max(0) as u16);
        let from_here = |walks: &'_ [(u32, u32, i16)]| {
            let first = walks.partition_point(|w| w.0 < *s);
            walks[first..].iter().take_while(|w| w.0 == *s).copied().collect::<Vec<_>>()
        };
        let mut list: Vec<Walk> = [from_here(&walks.1), from_here(&walks.2)]
            .concat()
            .iter()
            .map(|w| Walk { to: numbers.stop[w.1 as usize], minutes: w.2 as u16 })
            .collect();
        list.sort_unstable_by_key(|w| w.to);
        out.walks.extend(list);
        out.walk_first.push(out.walks.len() as u32);
    }
    for (line, p, columns) in parts {
        let pattern = &tt.patterns[*p as usize];
        let mut rows: HashMap<Vec<(i16, i16)>, u32> = HashMap::new();
        let mut profiles = Profiles::default();
        let trips = numbers.trips[*p as usize].iter().map(|i| {
            let t = &tt.trips[*i as usize];
            let full = &tt.profiles[t.profile as usize];
            let base = full[columns[0].0 as usize].0;
            let row: Vec<(i16, i16)> =
                columns.iter().map(|c| full[c.0 as usize]).map(|(a, d)| (a - base, d - base)).collect();
            let next = rows.len() as u32;
            let profile = *rows.entry(row).or_insert_with_key(|row| {
                profiles.0.extend_from_slice(row);
                next
            });
            (t.start + base as i32, profile, numbers.set[*i as usize], t.able)
        });
        let trips: Vec<_> = trips.collect();
        let route = &tt.routes[pattern.route as usize];
        let columns =
            columns.iter().map(|(i, flags)| Column { stop: place[&stop_of(*p, *i)], pos: *i, flags: *flags });
        let mut one = Line::new(
            *line,
            numbers.route[pattern.route as usize],
            route.class,
            route.zone.try_into().expect("fewer than 256 time zones"),
            columns.collect(),
            profiles,
        );
        for (number, (start, profile, days, able)) in trips.into_iter().enumerate() {
            one.push(number as u32, start, profile, days, able);
        }
        out.lines.push(one);
    }
    out
}
