//! "At this place": the shops, cafés and services inside a venue (a mall, a station, a museum,
//! an airport …), for the place card.
//!
//! The venues' outlines come from the OSM extract (scripts/data/build-venues.sh →
//! data/geocoder/venues.geojsonl, one GeoJSON polygon per line with `@type`, `@id` and a few
//! tags), not from the Photon dumps: those leave out unnamed objects, and the main buildings
//! of Frankfurt, München and Köln Hbf are unnamed `building=train_station` ways whose station
//! is a separate node. The places inside are the index's own documents (their point in the
//! venue's polygon), found through the reverse grid (rev.bin).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{self, BufRead};
use std::path::Path;

use serde_json::Value;

use crate::engine::Engine;
use crate::search::{Hit, Target, past_deadline};
use crate::store;

/// What a venue is, as far as finding its parts and its contents goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Group {
    /// shop=mall, shop=department_store
    Mall,
    /// building=train_station, public_transport=station, railway=station: a station is often
    /// several buildings (München Hbf: six ways), joined into one complex
    Station,
    /// aeroway=aerodrome: its contents are those of its terminals
    Airport,
    /// aeroway=terminal
    Terminal,
    /// museums, zoos, theme parks, hospitals, universities, exhibition and conference centres,
    /// stadiums
    Other,
}

/// The group of an OSM key=value, if such places have contents worth listing.
pub fn group_of(key: &str, value: &str) -> Option<Group> {
    Some(match (key, value) {
        ("shop", "mall" | "department_store") => Group::Mall,
        ("building", "train_station") | ("public_transport", "station") | ("railway", "station") => {
            Group::Station
        }
        ("aeroway", "aerodrome") => Group::Airport,
        ("aeroway", "terminal") => Group::Terminal,
        ("tourism", "museum" | "zoo" | "theme_park")
        | ("amenity", "hospital" | "university" | "exhibition_centre" | "conference_centre")
        | ("leisure", "stadium") => Group::Other,
        _ => return None,
    })
}

/// The group and key=value of a polygon's tags; its main use first (a mall in a station
/// building is a mall).
fn group_of_tags(tags: &serde_json::Map<String, Value>) -> Option<(Group, String)> {
    const ORDER: [&str; 7] = ["shop", "aeroway", "tourism", "amenity", "leisure", "public_transport", "railway"];
    ORDER
        .iter()
        .chain(["building"].iter())
        .find_map(|k| {
            let v = tags.get(*k)?.as_str()?;
            Some((group_of(k, v)?, format!("{k}={v}")))
        })
}

/// A polygon: outer ring first, then its holes; [lon, lat] points.
type Polygon = Vec<Vec<[f64; 2]>>;

#[derive(Debug)]
pub struct Venue {
    /// "N1" / "W2" / "R3"
    pub osm: String,
    pub group: Group,
    /// its main use, "tourism=museum"
    pub kind: String,
    pub name: Option<String>,
    /// [west, south, east, north]
    pub bbox: [f64; 4],
    /// m² (roughly: planar at the venue's latitude), to prefer the smallest containing venue
    pub area: f64,
    polygons: Vec<Polygon>,
    /// each polygon's box: a university's campuses lie far apart, its box spans a region
    boxes: Vec<[f64; 4]>,
}

impl Venue {
    pub fn contains(&self, lon: f64, lat: f64) -> bool {
        self.polygons.iter().zip(&self.boxes).any(|(p, &b)| {
            in_box(b, lon, lat)
                && p.first().is_some_and(|outer| in_ring(lon, lat, outer))
                && !p[1..].iter().any(|h| in_ring(lon, lat, h))
        })
    }
}

fn in_box([w, s, e, n]: [f64; 4], lon: f64, lat: f64) -> bool {
    lon >= w && lon <= e && lat >= s && lat <= n
}

/// Even-odd rule.
fn in_ring(x: f64, y: f64, ring: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let mut j = ring.len().wrapping_sub(1);
    for i in 0..ring.len() {
        let ([xi, yi], [xj, yj]) = (ring[i], ring[j]);
        if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn ring_area(ring: &[[f64; 2]]) -> f64 {
    let Some(first) = ring.first() else { return 0.0 };
    let kx = 111_320.0 * first[1].to_radians().cos();
    let ky = 110_540.0;
    let mut s = 0.0;
    for w in ring.windows(2) {
        s += (w[0][0] * kx) * (w[1][1] * ky) - (w[1][0] * kx) * (w[0][1] * ky);
    }
    s.abs() / 2.0
}

fn parse_ring(v: &Value) -> Option<Vec<[f64; 2]>> {
    v.as_array()?
        .iter()
        .map(|p| {
            let p = p.as_array()?;
            Some([p.first()?.as_f64()?, p.get(1)?.as_f64()?])
        })
        .collect()
}

fn parse_polygon(v: &Value) -> Option<Polygon> {
    v.as_array()?.iter().map(parse_ring).collect()
}

/// One line of venues.geojsonl (osmium export, geojsonseq); None if it isn't a venue polygon.
pub fn parse_venue(line: &str) -> Option<Venue> {
    let f: Value = serde_json::from_str(line.trim_start_matches('\u{1e}')).ok()?;
    let props = f.get("properties")?.as_object()?;
    let t = match props.get("@type")?.as_str()? {
        "node" => "N",
        "way" => "W",
        "relation" => "R",
        _ => return None,
    };
    let osm = format!("{t}{}", props.get("@id")?.as_u64()?);
    let (group, kind) = group_of_tags(props)?;
    let g = f.get("geometry")?;
    let coords = g.get("coordinates")?;
    let mut polygons: Vec<Polygon> = match g.get("type")?.as_str()? {
        "Polygon" => vec![parse_polygon(coords)?],
        "MultiPolygon" => coords.as_array()?.iter().map(parse_polygon).collect::<Option<_>>()?,
        _ => return None,
    };
    polygons.retain(|p| p.first().is_some_and(|outer| !outer.is_empty()));
    if polygons.is_empty() {
        return None;
    }
    let boxes: Vec<[f64; 4]> = polygons
        .iter()
        .map(|p| {
            p[0].iter().fold([f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY], |b, [x, y]| {
                [b[0].min(*x), b[1].min(*y), b[2].max(*x), b[3].max(*y)]
            })
        })
        .collect();
    let bbox = union(&boxes);
    let area = polygons
        .iter()
        .map(|p| p.first().map(|o| ring_area(o)).unwrap_or(0.0) - p[1..].iter().map(|h| ring_area(h)).sum::<f64>())
        .sum();
    let name = props.get("name").and_then(Value::as_str).map(str::to_string);
    Some(Venue { osm, group, kind, name, bbox, area, polygons, boxes })
}

fn union(boxes: &[[f64; 4]]) -> [f64; 4] {
    boxes.iter().fold([f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY], |b, v| {
        [b[0].min(v[0]), b[1].min(v[1]), b[2].max(v[2]), b[3].max(v[3])]
    })
}

/// Grown by about 30 m: station buildings that touch or nearly touch are one station.
const JOIN_DEG: f64 = 0.0003;
/// How far from a station node its buildings may be when none is around it (~90 m).
const NEAR_DEG: f64 = 0.0008;
/// Most parts of one complex, and how far they reach from the venue asked for (degrees, ~1 km).
const MAX_PARTS: usize = 30;
const MAX_REACH_DEG: f64 = 0.012;

/// Latitude bands about 1 km high. Only a coarse filter: longitude and shape still matter.
fn band(lat: f64) -> i32 {
    (lat * 100.0).floor() as i32
}

#[derive(Default)]
pub struct Venues {
    pub list: Vec<Venue>,
    by_osm: HashMap<String, usize>,
    bands: BTreeMap<i32, Vec<usize>>,
    large: Vec<usize>,
}

impl Venues {
    pub fn load(path: &Path) -> io::Result<Venues> {
        let f = std::fs::File::open(path)?;
        let mut v = Venues::default();
        for line in io::BufReader::new(f).lines() {
            if let Some(venue) = parse_venue(&line?) {
                v.push(venue);
            }
        }
        Ok(v)
    }

    pub fn push(&mut self, venue: Venue) {
        // the region's extract joins four countries: border objects come twice
        if self.by_osm.contains_key(&venue.osm) {
            return;
        }
        let id = self.list.len();
        self.by_osm.insert(venue.osm.clone(), id);
        // Include the station fallback even across band boundaries. Keep a single copy of
        // very tall boxes (e.g. universities with campuses in different cities).
        let margin = if venue.group == Group::Station { NEAR_DEG } else { 0.0 };
        let south = band(venue.bbox[1] - margin);
        let north = band(venue.bbox[3] + margin);
        if north.abs_diff(south) > 8 {
            self.large.push(id);
        } else {
            for y in south..=north {
                self.bands.entry(y).or_default().push(id);
            }
        }
        self.list.push(venue);
    }

    fn candidates(&self, south: f64, north: f64, keep: impl Fn(&Venue) -> bool) -> Vec<usize> {
        let mut ids: Vec<_> = self
            .bands
            .range(band(south)..=band(north))
            .flat_map(|(_, ids)| ids)
            .chain(&self.large)
            .copied()
            .filter(|&i| keep(&self.list[i]))
            .collect();
        // A venue can span bands. Restore file order for ties and the MAX_PARTS cutoff.
        ids.sort_unstable();
        ids.dedup();
        ids
    }

    pub fn len(&self) -> usize {
        self.list.len()
    }

    /// The venue of a place (`kind`: its key=value): its own outline if it has one, else (a
    /// venue mapped as a node in its building) the smallest outline of the same kind around its
    /// point. A station node over the tracks, between its buildings (Köln Hbf), has none around
    /// it: then the station buildings near it, nearest first. Empty: no venue.
    pub fn find(&self, osm: Option<&str>, kind: Option<&str>, lon: f64, lat: f64) -> Vec<usize> {
        if let Some(i) = osm.and_then(|o| self.by_osm.get(o)) {
            return vec![*i];
        }
        let Some(kind) = kind else { return Vec::new() };
        let Some(group) = kind.split_once('=').and_then(|(k, v)| group_of(k, v)) else { return Vec::new() };
        let candidates = self.candidates(lat, lat, |v| same_kind(v, group, kind));
        let around = candidates
            .iter()
            .copied()
            .filter(|&i| self.list[i].contains(lon, lat))
            .min_by(|&a, &b| self.list[a].area.total_cmp(&self.list[b].area));
        if let Some(i) = around {
            return vec![i];
        }
        if group != Group::Station {
            return Vec::new();
        }
        let mut near: Vec<(f64, usize)> = candidates
            .into_iter()
            .filter_map(|i| {
                let b = self.list[i].bbox;
                in_box(grow(b, NEAR_DEG), lon, lat).then(|| (box_distance(b, lon, lat), i))
            })
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        near.into_iter().map(|(_, i)| i).take(MAX_PARTS).collect()
    }

    /// The venue and the parts that belong to it: the other buildings of a station, the
    /// terminals of an airport.
    pub fn complex(&self, seed: usize) -> Vec<usize> {
        let s = &self.list[seed];
        match s.group {
            Group::Airport => {
                let terminals: Vec<usize> = self
                    .list
                    .iter()
                    .enumerate()
                    .filter(|(_, v)| v.group == Group::Terminal && s.contains(centre(v)[0], centre(v)[1]))
                    .map(|(i, _)| i)
                    .take(MAX_PARTS)
                    .collect();
                if terminals.is_empty() { vec![seed] } else { terminals }
            }
            Group::Station => {
                let reach = grow(s.bbox, MAX_REACH_DEG);
                let candidates = self.candidates(reach[1], reach[3], |v| {
                    v.group == Group::Station && inside_box(reach, v.bbox)
                });
                let mut parts = vec![seed];
                let mut seen: HashSet<usize> = HashSet::from([seed]);
                let mut i = 0;
                while i < parts.len() && parts.len() < MAX_PARTS {
                    let b = grow(self.list[parts[i]].bbox, JOIN_DEG);
                    for &j in &candidates {
                        if !seen.contains(&j) && overlaps(b, self.list[j].bbox) {
                            seen.insert(j);
                            parts.push(j);
                            if parts.len() == MAX_PARTS {
                                break;
                            }
                        }
                    }
                    i += 1;
                }
                parts
            }
            _ => vec![seed],
        }
    }
}

/// Whether outline `v` is the venue of a node of `group`/`kind` inside it: a station node in
/// any station building, an airport node in its terminal; otherwise only the same key=value (a
/// museum node on a university campus isn't the campus, a department store isn't the mall).
fn same_kind(v: &Venue, group: Group, kind: &str) -> bool {
    match (v.group, group) {
        (Group::Station, Group::Station)
        | (Group::Airport | Group::Terminal, Group::Airport | Group::Terminal) => true,
        _ => v.kind == kind,
    }
}

fn centre(v: &Venue) -> [f64; 2] {
    [(v.bbox[0] + v.bbox[2]) / 2.0, (v.bbox[1] + v.bbox[3]) / 2.0]
}

fn grow(b: [f64; 4], d: f64) -> [f64; 4] {
    let dx = d / b[1].to_radians().cos().max(0.2);
    [b[0] - dx, b[1] - d, b[2] + dx, b[3] + d]
}

/// From a point to a box (degrees, longitude scaled to the latitude); 0 inside.
fn box_distance(b: [f64; 4], lon: f64, lat: f64) -> f64 {
    let k = lat.to_radians().cos();
    let dx = (b[0] - lon).max(lon - b[2]).max(0.0) * k;
    let dy = (b[1] - lat).max(lat - b[3]).max(0.0);
    dx.hypot(dy)
}

fn overlaps(a: [f64; 4], b: [f64; 4]) -> bool {
    a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]
}

fn inside_box(outer: [f64; 4], b: [f64; 4]) -> bool {
    b[0] >= outer[0] && b[1] >= outer[1] && b[2] <= outer[2] && b[3] <= outer[3]
}

/// Keys of the places listed: what someone inside would go to.
const KEYS: [&str; 9] = ["shop", "amenity", "tourism", "leisure", "craft", "office", "healthcare", "club", "historic"];

/// Places of those keys that aren't destinations inside a venue (getting there and away,
/// signs) or that are the venue again in other words.
fn listed(key: &str, value: &str) -> bool {
    KEYS.contains(&key)
        && !matches!(
            (key, value),
            (
                "amenity",
                "parking"
                    | "parking_entrance"
                    | "parking_space"
                    | "bicycle_parking"
                    | "motorcycle_parking"
                    | "bus_station"
                    | "taxi"
                    | "ferry_terminal"
                    | "car_sharing"
                    | "bicycle_rental"
                    | "charging_station"
                    | "grit_bin"
                    | "waste_basket"
                    | "bench"
                    | "shelter"
                    | "clock"
                    | "vending_machine"
                    | "photo_booth"
                    | "post_box"
                    | "telephone"
                    | "drinking_water"
                    | "recycling"
                    | "waste_disposal"
            ) | ("tourism", "information" | "viewpoint")
                | ("leisure", "park" | "garden" | "pitch" | "playground" | "track")
                | ("historic", "building" | "heritage")
        )
}

/// Facilities: listed, but after the shops, cafés and sights someone would go there for.
fn facility(key: &str, value: &str) -> bool {
    matches!(
        (key, value),
        ("amenity", "toilets" | "atm" | "locker" | "luggage_locker" | "lost_property_office" | "police")
            | ("office", _)
    )
}

#[derive(Debug)]
pub struct InsideParams {
    pub lon: f64,
    pub lat: f64,
    /// the place's own OSM id ("W29989787")
    pub osm: Option<String>,
    /// the place's key=value ("railway=station"), for a venue found around its point
    pub kind: Option<String>,
    pub limit: usize,
}

pub const MAX_LIMIT: usize = 200;

/// The venue (its parts) and the places inside it, most important first.
pub struct Inside<'a> {
    pub venue: &'a Venue,
    pub parts: Vec<&'a Venue>,
    /// [west, south, east, north] of all parts (an airport: its terminals, not the airfield)
    pub bbox: [f64; 4],
    pub hits: Vec<Hit>,
}

pub fn inside<'a>(e: &'a Engine, p: &InsideParams) -> Option<Inside<'a>> {
    let v = &e.venues;
    let seeds = v.find(p.osm.as_deref(), p.kind.as_deref(), p.lon, p.lat);
    let &seed = seeds.first()?;
    let mut ids: Vec<usize> = Vec::new();
    for s in &seeds {
        if ids.contains(s) {
            continue;
        }
        for i in v.complex(*s) {
            if !ids.contains(&i) && ids.len() < MAX_PARTS {
                ids.push(i);
            }
        }
    }
    let parts: Vec<&Venue> = ids.into_iter().map(|i| &v.list[i]).collect();
    let venue = &v.list[seed];
    let bbox = union(&parts.iter().map(|v| v.bbox).collect::<Vec<_>>());
    let own: HashSet<&str> = parts.iter().map(|v| v.osm.as_str()).chain(p.osm.as_deref()).collect();
    let venue_name = venue.name.as_deref().map(crate::text::fold);
    let mut ids: Vec<u32> = Vec::new();
    let mut seen: HashSet<u32> = HashSet::new();
    // polygon by polygon: the box of all of them may span a region (a university's campuses)
    for id in parts.iter().flat_map(|v| &v.boxes).flat_map(|b| docs_in_box(e, *b)) {
        if !seen.insert(id) {
            continue;
        }
        let Some(d) = e.doc(id) else { continue };
        if d.flags & (store::F_STREET | store::F_HIDDEN | store::F_POSTCODE) != 0 {
            continue;
        }
        let (k, val) = e.kv(&d);
        if !listed(k, val) {
            continue;
        }
        let (lon, lat) = (store::dec_coord(d.lon), store::dec_coord(d.lat));
        if !parts.iter().any(|v| v.contains(lon, lat)) {
            continue;
        }
        let Some(info) = e.info(&d) else { continue };
        // an unnamed shop is in the index for its address
        if own.contains(info.o.as_str()) || info.n.is_empty() {
            continue;
        }
        // the venue once more (a museum node in the museum's outline)
        if group_of(k, val).is_some()
            && venue_name.is_some()
            && info.n.get("default").map(|n| crate::text::fold(n)) == venue_name
        {
            continue;
        }
        ids.push(id);
        if past_deadline() {
            break;
        }
    }
    // ids are importance ranks: the best known places first, facilities after the rest
    ids.sort_by_cached_key(|id| {
        let fac = e.doc(*id).map(|d| {
            let (k, v) = e.kv(&d);
            facility(k, v)
        });
        (fac.unwrap_or(false), *id)
    });
    ids.truncate(p.limit);
    let hits = ids
        .into_iter()
        .filter_map(|id| {
            let d = e.doc(id)?;
            Some(Hit {
                target: Target::Doc(id),
                score: 0.0,
                lon: store::dec_coord(d.lon),
                lat: store::dec_coord(d.lat),
                debug: None,
            })
        })
        .collect();
    Some(Inside { venue, parts, bbox, hits })
}

/// Most reverse-grid points read for one venue (an airport's terminals hold a few thousand).
const MAX_POINTS: usize = 200_000;

/// Documents with a point in the box (house numbers left out), from the reverse grid.
fn docs_in_box(e: &Engine, [w, s, east, n]: [f64; 4]) -> Vec<u32> {
    let z = store::REV_ZOOM;
    // tile rows grow southwards
    let (x0, y0) = store::tile(w, n, z);
    let (x1, y1) = store::tile(east, s, z);
    let (wi, si, ei, ni) = (store::enc_coord(w), store::enc_coord(s), store::enc_coord(east), store::enc_coord(n));
    let mut out = Vec::new();
    let mut read = 0usize;
    // (each column is one contiguous range in rev.bin, whatever the index's version)
    for x in x0..=x1 {
        for r in e.rev_column(x, y0, y1) {
            if read > MAX_POINTS {
                break;
            }
            read += 1;
            if r.r & store::REV_HN != 0 || r.lon < wi || r.lon > ei || r.lat < si || r.lat > ni {
                continue;
            }
            out.push(r.r);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(id: u64, tags: &str, [w, s, e, n]: [f64; 4]) -> Venue {
        parse_venue(&format!(
            r#"{{"type":"Feature","geometry":{{"type":"MultiPolygon","coordinates":[[[[{w},{s}],[{e},{s}],[{e},{n}],[{w},{n}],[{w},{s}]]]]}},"properties":{{"@type":"way","@id":{id},{tags}}}}}"#
        ))
        .unwrap()
    }

    #[test]
    fn parses_osmium_export_lines() {
        let line = "\u{1e}{\"type\":\"Feature\",\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[[[0,0],[2,0],[2,2],[0,2],[0,0]],[[0.5,0.5],[1,0.5],[1,1],[0.5,1],[0.5,0.5]]]},\"properties\":{\"@type\":\"relation\",\"@id\":7,\"shop\":\"mall\",\"building\":\"retail\",\"name\":\"Alexa\"}}";
        let v = parse_venue(line).unwrap();
        assert_eq!((v.osm.as_str(), v.group, v.name.as_deref()), ("R7", Group::Mall, Some("Alexa")));
        assert_eq!(v.bbox, [0.0, 0.0, 2.0, 2.0]);
        assert!(v.contains(1.5, 1.5));
        // in the hole, outside
        assert!(!v.contains(0.7, 0.7) && !v.contains(2.5, 1.0));
        // two campuses far apart: each polygon has its own box
        let line = r#"{"type":"Feature","geometry":{"type":"MultiPolygon","coordinates":[[[[0,0],[1,0],[1,1],[0,1],[0,0]]],[[[5,5],[6,5],[6,6],[5,6],[5,5]]]]},"properties":{"@type":"relation","@id":8,"amenity":"university"}}"#;
        let v = parse_venue(line).unwrap();
        assert_eq!((v.bbox, v.boxes.len(), v.kind.as_str()), ([0.0, 0.0, 6.0, 6.0], 2, "amenity=university"));
        assert!(v.contains(0.5, 0.5) && v.contains(5.5, 5.5) && !v.contains(3.0, 3.0));
        let mut venues = Venues::default();
        venues.push(v);
        assert_eq!(venues.find(None, Some("amenity=university"), 5.5, 5.5), vec![0]);
        assert!(venues.find(None, Some("amenity=university"), 3.0, 3.0).is_empty());
        // not a venue: a plain building, a point
        assert!(parse_venue(r#"{"type":"Feature","geometry":{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,0]]]},"properties":{"@type":"way","@id":1,"building":"yes"}}"#).is_none());
        assert!(parse_venue(r#"{"type":"Feature","geometry":{"type":"Point","coordinates":[0,0]},"properties":{"@type":"node","@id":1,"shop":"mall"}}"#).is_none());
    }

    #[test]
    fn main_use_decides_the_group() {
        let v = square(1, r#""building":"train_station","shop":"mall""#, [0.0, 0.0, 1.0, 1.0]);
        assert_eq!(v.group, Group::Mall);
        let v = square(2, r#""building":"train_station","public_transport":"station""#, [0.0, 0.0, 1.0, 1.0]);
        assert_eq!(v.group, Group::Station);
    }

    #[test]
    fn a_station_node_finds_its_building_and_the_buildings_next_to_it() {
        let mut v = Venues::default();
        // the main hall, a wing touching it, a station across town, a mall around everything
        v.push(square(1, r#""building":"train_station""#, [6.9580, 50.9425, 6.9600, 50.9435]));
        v.push(square(2, r#""building":"train_station""#, [6.9601, 50.9425, 6.9610, 50.9435]));
        v.push(square(3, r#""building":"train_station""#, [6.9700, 50.9425, 6.9710, 50.9435]));
        v.push(square(4, r#""shop":"mall""#, [6.9500, 50.9400, 6.9800, 50.9500]));
        v.push(square(1, r#""building":"train_station""#, [6.0, 50.0, 6.1, 50.1])); // a repeat
        assert_eq!(v.len(), 4);
        let seed = v.find(Some("N99"), Some("railway=station"), 6.9590, 50.9430)[0];
        assert_eq!(v.list[seed].osm, "W1");
        let mut parts: Vec<&str> = v.complex(seed).iter().map(|i| v.list[*i].osm.as_str()).collect();
        parts.sort();
        assert_eq!(parts, vec!["W1", "W2"]);
        // a museum or a department store node: the mall around it isn't its venue
        assert!(v.find(Some("N5"), Some("tourism=museum"), 6.9590, 50.9430).is_empty());
        assert!(v.find(Some("N6"), Some("shop=department_store"), 6.9590, 50.9430).is_empty());
        assert_eq!(v.find(Some("N7"), Some("shop=mall"), 6.9590, 50.9430), vec![3]);
        // its own outline, whatever it is
        assert_eq!(v.find(Some("W4"), None, 0.0, 0.0), vec![3]);
        // a station node over the tracks between two buildings: both, nearest first; one far
        // from any building: none
        assert_eq!(v.find(None, Some("public_transport=station"), 6.9605, 50.9437), vec![1, 0]);
        assert!(v.find(None, Some("railway=station"), 6.9650, 50.9460).is_empty());
    }

    #[test]
    fn station_candidates_cross_bands_in_file_order() {
        let station = r#""building":"train_station""#;
        let mut v = Venues::default();
        // The first wing is north of the second. Both touch the hall across a band boundary.
        v.push(square(1, station, [5.0, 50.001, 5.001, 50.002]));
        v.push(square(2, station, [5.0, 49.998, 5.001, 49.999]));
        v.push(square(3, station, [5.0, 49.999, 5.001, 50.001]));
        v.push(square(4, station, [5.0, 51.0, 5.001, 51.001]));
        assert_eq!(v.candidates(49.98, 50.02, |_| true), vec![0, 1, 2]);
        assert_eq!(v.complex(2), vec![2, 0, 1]);
    }

    #[test]
    fn station_ties_keep_file_order_at_the_limit() {
        let mut v = Venues::default();
        for i in 0..=MAX_PARTS {
            // The point just north of the building is in the next band.
            v.push(square(i as u64, r#""railway":"station""#, [5.0, 49.999, 5.001, 49.9999]));
        }
        let expected: Vec<_> = (0..MAX_PARTS).collect();
        assert_eq!(v.find(None, Some("railway=station"), 5.0005, 49.9995), vec![0]);
        assert_eq!(v.find(None, Some("railway=station"), 5.0005, 50.0001), expected);
        assert_eq!(v.complex(0), expected);
    }

    #[test]
    fn an_airport_lists_its_terminals() {
        let mut v = Venues::default();
        v.push(square(1, r#""aeroway":"aerodrome""#, [8.5, 50.0, 8.6, 50.1]));
        v.push(square(2, r#""aeroway":"terminal""#, [8.55, 50.05, 8.56, 50.06]));
        v.push(square(3, r#""aeroway":"terminal""#, [9.55, 50.05, 9.56, 50.06]));
        let parts: Vec<&str> = v.complex(0).iter().map(|i| v.list[*i].osm.as_str()).collect();
        assert_eq!(parts, vec!["W2"]);
        // an airport node in its terminal
        assert_eq!(v.find(None, Some("aeroway=aerodrome"), 8.555, 50.055), vec![1]);
    }

    #[test]
    fn lists_destinations_not_infrastructure() {
        assert!(listed("shop", "books") && listed("amenity", "cafe") && listed("tourism", "artwork"));
        assert!(!listed("amenity", "parking") && !listed("tourism", "information"));
        assert!(!listed("amenity", "vending_machine"));
        assert!(listed("amenity", "toilets") && facility("amenity", "toilets") && !facility("shop", "books"));
        assert!(!listed("highway", "footway") && !listed("building", "yes") && !listed("railway", "station"));
    }
}
