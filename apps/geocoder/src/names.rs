//! Names for OSM objects that have none, from other sources (docs/data-sources/worship-names.md):
//! `geocoder build --names FILE`, JSON lines by scripts/data/worship-names.ts.
//!
//! An unnamed object of the dump gets its name. Most aren't in the dump, though: Nominatim
//! leaves out what has neither a name nor an address. Those become places of their own, with
//! the town, district … of the nearest place in the dump.

use std::collections::HashMap;
use std::io;
use std::sync::Mutex;

use serde::Deserialize;

use crate::dump::Place;
use crate::search::dist_km;

#[derive(Deserialize)]
struct Named {
    osm: String,
    name: String,
    lon: f64,
    lat: f64,
    /// OSM's `wikidata=*`
    wikidata: Option<String>,
}

/// What the dump has for a named object.
#[derive(Default)]
struct Found {
    in_dump: bool,
    /// the nearest place with a town: its distance and position in the dump (of two equally
    /// near ones the first, whatever order the parser threads finish in), and the place
    nearest: Option<((f64, u64, usize), Place)>,
}

/// Width of a cell in degrees: a place with a town is looked for in the object's cell and the
/// eight around it (at least 1.4 km each way, at most about 5 km).
const CELL: f64 = 0.02;

fn cell(lon: f64, lat: f64) -> (i32, i32) {
    ((lon / CELL).floor() as i32, (lat / CELL).floor() as i32)
}

#[derive(Default)]
pub struct Names {
    list: Vec<(Named, Mutex<Found>)>,
    by_osm: HashMap<String, usize>,
    /// the objects in and around each cell
    near: HashMap<(i32, i32), Vec<usize>>,
}

impl Names {
    pub fn parse(json_lines: &str) -> io::Result<Names> {
        let mut names = Names::default();
        for line in json_lines.lines().filter(|l| !l.is_empty()) {
            let n: Named = serde_json::from_str(line)?;
            let i = names.list.len();
            let (x, y) = cell(n.lon, n.lat);
            for (dx, dy) in (-1..=1).flat_map(|dx| (-1..=1).map(move |dy| (dx, dy))) {
                names.near.entry((x + dx, y + dy)).or_default().push(i);
            }
            names.by_osm.insert(n.osm.clone(), i);
            names.list.push((n, Mutex::default()));
        }
        Ok(names)
    }

    pub fn len(&self) -> usize {
        self.list.len()
    }

    /// Names a place of the dump if it has no name, and notes it for the objects near it.
    /// `line` and `item`: where it is in the dump.
    pub fn visit(&self, p: &mut Place, line: u64, item: usize) {
        if self.list.is_empty() {
            return;
        }
        if let Some((n, found)) = self.by_osm.get(&p.osm).map(|&i| &self.list[i]) {
            found.lock().unwrap().in_dump = true;
            // (one with only an old name or a house's name has none either)
            if !p.names.contains_key("default") {
                p.names.insert("default".into(), n.name.clone());
            }
        }
        if p.parts[3].is_none() {
            return;
        }
        for &i in self.near.get(&cell(p.lon, p.lat)).into_iter().flatten() {
            let (n, found) = &self.list[i];
            let rank = (dist_km(n.lon, n.lat, p.lon, p.lat), line, item);
            let mut found = found.lock().unwrap();
            if !found.in_dump && found.nearest.as_ref().is_none_or(|(best, _)| rank < *best) {
                found.nearest = Some((rank, p.clone()));
            }
        }
    }

    /// The objects the dump doesn't have, as places. (One without a town near it stays out.)
    pub fn missing(self) -> impl Iterator<Item = Place> {
        self.list.into_iter().filter_map(|(n, found)| {
            let found = found.into_inner().unwrap();
            let near = found.nearest.filter(|_| !found.in_dump)?.1;
            let mut parts = near.parts;
            parts[0] = None; // not the neighbour's street
            Some(Place {
                osm: n.osm,
                key: "amenity".into(),
                value: "place_of_worship".into(),
                kind: "house".into(),
                names: [("default".to_string(), n.name)].into(),
                parts,
                context: near.context,
                postcode: near.postcode,
                country: near.country,
                lon: n.lon,
                lat: n.lat,
                extra: n.wikidata.map(|q| ("wikidata".to_string(), q)).into_iter().collect(),
                categories: vec!["osm.amenity.place_of_worship".into()],
                ..Default::default()
            })
        })
    }
}
