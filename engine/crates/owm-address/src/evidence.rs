//! What OSM says about addresses, sorted by place: borders, settlements, roads and the objects that state their own
//! address.

use std::collections::{HashMap, HashSet};

use crate::answer::STREET_NUMBER;
use crate::country::{self, Role};
use crate::geo::{Bounds, Grid, Outline, Spot, distance2, inside, lines_distance2, units};
use crate::names::key;
use crate::thing::{Group, Id, Shape, Tags, Thing, area_postcode, uses};

/// A text by its number; equal numbers are equal texts.
pub type Word = u32;

#[derive(Default)]
pub struct Words {
    numbers: HashMap<Box<str>, Word>,
    texts: Vec<Box<str>>,
}

impl Words {
    fn number(&mut self, text: &str) -> Word {
        if let Some(n) = self.numbers.get(text) {
            return *n;
        }
        let n = self.texts.len() as Word;
        self.texts.push(text.into());
        self.numbers.insert(text.into(), n);
        n
    }

    pub fn find(&self, text: &str) -> Option<Word> {
        self.numbers.get(text).copied()
    }

    pub fn text(&self, n: Word) -> &str {
        self.texts.get(n as usize).map_or("", |t| t)
    }
}

/// A border.
pub struct Area {
    pub id: Id,
    outline: Outline,
    bounds: Bounds,
    pub middle: Spot,
    pub level: u8,
    pub name: Option<Word>,
    /// The keys of `name` alone, without and with its suffix: Vienna's `name:pl` "Wiedeń" is the name of its 4th district.
    pub called: [Option<Word>; 2],
    /// The value of a postcode's area.
    pub postcode: Option<Word>,
    /// Keys of all its names.
    pub keys: Vec<Word>,
    /// Keys of those that are shown, in any language: "Katastralgemeinde Kamegg", not its `official_name` "Kamegg".
    pub shown: Vec<Word>,
    pub country: Option<Box<str>>,
    /// The country that a state or province is in.
    pub state_of: Option<Box<str>>,
}

/// How large a kind of settlement is (https://wiki.openstreetmap.org/wiki/Key:place).
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub enum Size {
    City,
    Town,
    Village,
    Hamlet,
    Suburb,
    Quarter,
    Neighbourhood,
}

pub struct Settlement {
    pub id: Id,
    pub at: Spot,
    bounds: Bounds,
    pub rings: Vec<Vec<Spot>>,
    pub size: Size,
    /// A farm or a house on its own: as small as a hamlet, but only that.
    pub farm: bool,
    /// As those of an [`Area`].
    pub called: [Option<Word>; 2],
    pub keys: Vec<Word>,
    pub shown: Vec<Word>,
}

pub struct Road {
    pub id: Id,
    pub lines: Vec<Vec<Spot>>,
    pub class: Word,
    pub name: Word,
    pub key: Word,
    /// The names of its two sides where a border runs along it
    /// (https://wiki.openstreetmap.org/wiki/Multilingual_names#Combination_with_name:left_and_name:right).
    /// Left and right, each as written and its key.
    pub sides: Option<[(Word, Word); 2]>,
    /// Of all its names, `key` too.
    pub keys: Vec<Word>,
    pub postcode: Option<Word>,
}

/// An object that says something about its own address. All texts as written, `None` where it says nothing.
pub struct Witness {
    pub id: Id,
    pub at: Spot,
    /// The outline, for a building: what is in it has its address.
    pub rings: Vec<Vec<Spot>>,
    pub bounds: Bounds,
    pub number: Option<Word>,
    /// The one that no other house on the street has.
    pub street_number: Option<Word>,
    pub street: Option<Word>,
    pub street_key: Option<Word>,
    /// The place that takes the street's part where streets have no names (`addr:place`).
    pub place: Option<Word>,
    pub place_key: Option<Word>,
    pub town: Option<Word>,
    /// Whether that is only `addr:village` or `addr:hamlet`: no town of the post.
    pub village_only: bool,
    /// The part of the town or municipality.
    pub part: Option<Word>,
    pub postcode: Option<Word>,
}

/// What an object can say about its address besides its number and street.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Fact {
    Postcode,
    Town,
    Part,
}

impl Witness {
    pub fn says(&self, fact: Fact) -> Option<Word> {
        match fact {
            Fact::Postcode => self.postcode,
            Fact::Town => self.town,
            Fact::Part => self.part,
        }
    }
}

#[derive(Default)]
pub struct Evidence {
    pub words: Words,
    pub areas: Vec<Area>,
    pub settlements: Vec<Settlement>,
    pub roads: Vec<Road>,
    pub witnesses: Vec<Witness>,
    /// Keys of a settlement's names to the settlements.
    pub by_name: HashMap<Word, Vec<u32>>,
    /// Members of `associatedStreet` relations to the street's name.
    pub grouped: HashMap<Id, Word>,
    /// The borders around every square of the map that has something in it and that no border runs through.
    squares: HashMap<(u32, u32), Vec<u32>>,
    /// The squares that a border runs through, only while the evidence is put together.
    crossed: HashSet<(u32, u32)>,
    area_grid: Grid,
    settlement_grid: Grid,
    road_grid: Grid,
    witness_grid: Grid,
    /// Only those that say something about a [`Fact`]: in many countries they are few.
    fact_grids: [Grid; 3],
}

/// The tags for a part of a town (https://wiki.openstreetmap.org/wiki/Key:addr:*). In Czechia `addr:place` is one next to
/// `addr:street`, elsewhere it is the village or hamlet of a house without a street: a part of its municipality too.
const PART: [&str; 5] = ["addr:suburb", "addr:quarter", "addr:neighbourhood", "addr:hamlet", "addr:place"];

/// The tags for the town: of the post, then what people write where there is none.
pub(crate) const TOWN: [&str; 4] = ["addr:city", "addr:town", "addr:village", "addr:hamlet"];

/// The part of a town that an object names itself. (`addr:village` is the town if there is no other, else a part: in Slovenia
/// it stands beside the post's town, https://wiki.openstreetmap.org/wiki/Slovenia_Address_and_Building_Import)
pub fn part(tags: &Tags) -> Option<&str> {
    let village =
        || tags.first(&["addr:village"]).filter(|_| tags.first(&["addr:city", "addr:town"]).is_some());
    tags.first(&PART).or_else(village)
}

/// The size of [`Evidence::squares`]: 2^17 units, about 800 m in Europe.
const SQUARE: u32 = 17;

fn square(p: Spot) -> (u32, u32) {
    (p.x >> SQUARE, p.y >> SQUARE)
}

/// Notes the squares an edge runs through, and some beside it.
fn cross(a: Spot, b: Spot, squares: &mut HashSet<(u32, u32)>) {
    let (min, max) = (
        square(Spot { x: a.x.min(b.x), y: a.y.min(b.y) }),
        square(Spot { x: a.x.max(b.x), y: a.y.max(b.y) }),
    );
    if max.0 - min.0 > 2 && max.1 - min.1 > 2 {
        // one long edge, by mistake or in the desert, has few squares in its bounds that it touches
        let half = Spot { x: a.x.midpoint(b.x), y: a.y.midpoint(b.y) };
        cross(a, half, squares);
        cross(half, b, squares);
    } else {
        // (one more on each side: a half is rounded)
        let wide = |from: u32, to: u32| from.saturating_sub(1)..=to + 1;
        squares.extend(wide(min.0, max.0).flat_map(|x| wide(min.1, max.1).map(move |y| (x, y))));
    }
}

/// Whether two are called the same: "Bernau" + "bei Berlin" is "Bernau bei Berlin", and is "Bernau".
pub(crate) fn same_name(a: &[Option<Word>; 2], b: &[Option<Word>; 2]) -> bool {
    a.iter().flatten().any(|k| b.contains(&Some(*k)))
}

/// Tags with a name of a place or road: the local one, those in other languages, and other names in use.
pub fn is_name(tag: &str) -> bool {
    matches!(tag, "name" | "alt_name" | "official_name" | "short_name" | "loc_name" | "old_name")
        || tag.strip_prefix("name:").is_some_and(|l| {
            let l = l.strip_prefix("left:").or(l.strip_prefix("right:")).unwrap_or(l);
            l.len() <= 3 || l == "left" || l == "right"
        })
}

/// The names in one text: the whole, and what `;` divides. Where two languages are official, a road's name has both:
/// "Rue Neuve - Nieuwstraat" (https://wiki.openstreetmap.org/wiki/Multilingual_names).
pub fn spellings(name: &str) -> impl Iterator<Item = &str> {
    [name].into_iter().chain(
        name.split(';')
            .flat_map(|n| n.split(" - "))
            .flat_map(|n| n.split(" / "))
            .filter(move |n| n.len() < name.len()),
    )
}

/// A point that stands for a shape, always within its bounds: the middle of a line along the way, the centre of gravity of an
/// area if it lies inside, else the middle of its widest piece at that height, else (an outline that crosses itself) a corner.
pub fn middle(shape: &Shape) -> Option<Spot> {
    match shape {
        Shape::Point(p) => Some(*p),
        // of several, the longest
        Shape::Lines(lines) => {
            let long = |l: &Vec<Spot>| l.windows(2).map(|w| distance2(w[0], w[1]).sqrt()).sum::<f64>();
            let line = lines.iter().rev().max_by(|a, b| long(a).total_cmp(&long(b)))?;
            let length = |w: &[Spot]| distance2(w[0], w[1]).sqrt();
            let half = line.windows(2).map(length).sum::<f64>() / 2.0;
            let mut gone = 0.0;
            for w in line.windows(2) {
                let l = length(w);
                if gone + l >= half && l > 0.0 {
                    let t = (half - gone) / l;
                    let at = |a: u32, b: u32| (f64::from(a) + t * (f64::from(b) - f64::from(a))) as u32;
                    return Some(Spot { x: at(w[0].x, w[1].x), y: at(w[0].y, w[1].y) });
                }
                gone += l;
            }
            line.first().copied()
        }
        Shape::Area(rings) => {
            let area = |ring: &Vec<Spot>| {
                let o = ring[0];
                let d = |s: Spot| (f64::from(s.x) - f64::from(o.x), f64::from(s.y) - f64::from(o.y));
                ring.windows(2).fold((0.0, 0.0, 0.0), |(a, x, y), w| {
                    let (p, q) = (d(w[0]), d(w[1]));
                    let cross = p.0 * q.1 - q.0 * p.1;
                    (a + cross, x + (p.0 + q.0) * cross, y + (p.1 + q.1) * cross)
                })
            };
            let largest = rings
                .iter()
                .filter(|r| r.len() > 3)
                .map(|r| (r, area(r)))
                .max_by(|a, b| a.1.0.abs().total_cmp(&b.1.0.abs()))?;
            let (ring, (a, x, y)) = largest;
            if a == 0.0 {
                return ring.first().copied();
            }
            let centre = Spot {
                x: (f64::from(ring[0].x) + x / (3.0 * a)) as u32,
                y: (f64::from(ring[0].y) + y / (3.0 * a)) as u32,
            };
            if inside(rings, centre) {
                Some(centre)
            } else {
                across(rings, centre.y).or(ring.first().copied())
            }
        }
    }
}

/// Where an object is asked about, and measured from: its [`middle`]. For the outline of a border or settlement rounded to about 50 m
/// (in Europe), or to a 64th of its size if that is more: when somebody moves a corner of it by some metres, everything that was
/// measured from there stays as it was.
pub fn centre(thing: &Thing) -> Option<Spot> {
    let (middle, u) = (middle(&thing.shape)?, uses(&thing.tags));
    let (Shape::Area(rings), true) = (&thing.shape, u.area || u.settlement) else { return Some(middle) };
    let step =
        Bounds::of(rings.iter().flatten()).map_or(0, |b| b.size() / 64).max(1 << 13).isolate_highest_one();
    let round = |v: u32| v.saturating_add(step / 2) / step * step;
    let rounded = Spot { x: round(middle.x), y: round(middle.y) };
    Some(if inside(rings, rounded) { rounded } else { middle })
}

/// The middle of the widest piece of an area along a horizontal line.
fn across(rings: &[Vec<Spot>], y: u32) -> Option<Spot> {
    let mut cuts: Vec<f64> = Vec::new();
    for w in rings.iter().flat_map(|r| r.windows(2)) {
        if (w[0].y > y) != (w[1].y > y) {
            let t = (f64::from(y) - f64::from(w[0].y)) / (f64::from(w[1].y) - f64::from(w[0].y));
            cuts.push(f64::from(w[0].x) + t * (f64::from(w[1].x) - f64::from(w[0].x)));
        }
    }
    cuts.sort_by(f64::total_cmp);
    let widest = cuts.as_chunks::<2>().0.iter().max_by(|a, b| (a[1] - a[0]).total_cmp(&(b[1] - b[0])))?;
    Some(Spot { x: ((widest[0] + widest[1]) / 2.0) as u32, y })
}

/// Whether houses have their address on a road of this kind. Measured on what houses in OSM name as their street
/// (`address-lab roads`).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum RoadUse {
    Street,
    /// Seldom: cycle ways, footpaths, steps.
    Path,
    /// Not once: motorways, corridors in buildings.
    Never,
}

pub(crate) fn is_farm(tags: &Tags) -> bool {
    matches!(tags.get("place"), Some("farm" | "isolated_dwelling"))
}

/// The kind of settlement, of a value of `place`. `None`: a square, a farm's field, an island.
pub(crate) fn size(place: &str) -> Option<Size> {
    Some(match place {
        "city" => Size::City,
        "town" => Size::Town,
        "village" => Size::Village,
        "hamlet" | "isolated_dwelling" | "farm" => Size::Hamlet,
        "suburb" | "borough" => Size::Suburb,
        "quarter" => Size::Quarter,
        "neighbourhood" => Size::Neighbourhood,
        _ => return None,
    })
}

impl Evidence {
    pub fn new<'a>(things: impl IntoIterator<Item = &'a Thing>, groups: &[Group]) -> Evidence {
        let mut e = Evidence::default();
        let mut groups: Vec<&Group> = groups.iter().collect();
        groups.sort_by_key(|g| g.id);
        for g in groups {
            let Some(name) = g.tags.first(&["name", "addr:street"]) else { continue };
            let name = e.words.number(name);
            for (id, role) in &g.members {
                if matches!(&**role, "house" | "address" | "") {
                    e.grouped.entry(*id).or_insert(name);
                }
            }
        }
        for t in things {
            let u = uses(&t.tags);
            if u.area {
                e.add_area(t);
            }
            if u.settlement {
                e.add_settlement(t);
            }
            if u.road {
                e.add_road(t);
            }
            if u.witness {
                e.add_witness(t);
            }
        }
        e.sort();
        e
    }

    /// The order the objects came in must not matter.
    fn sort(&mut self) {
        self.areas.sort_by_key(|a| a.id);
        self.settlements.sort_by_key(|s| s.id);
        self.roads.sort_by_key(|r| r.id);
        self.witnesses.sort_by_key(|w| w.id);
        for (n, a) in self.areas.iter().enumerate() {
            self.area_grid.add(a.bounds, n as u32);
        }
        for (n, s) in self.settlements.iter().enumerate() {
            self.settlement_grid.add(s.bounds, n as u32);
            for k in &s.keys {
                self.by_name.entry(*k).or_default().push(n as u32);
            }
        }
        for (n, r) in self.roads.iter().enumerate() {
            // piece by piece, or a long road would be near everything
            for piece in r.lines.iter().flat_map(|l| l.windows(2)) {
                if let Some(b) = Bounds::of(piece) {
                    self.road_grid.add(b, n as u32);
                }
            }
        }
        for (n, w) in self.witnesses.iter().enumerate() {
            self.witness_grid.add(w.bounds, n as u32);
            for fact in [Fact::Postcode, Fact::Town, Fact::Part] {
                if w.says(fact).is_some() {
                    self.fact_grids[fact as usize].add(w.bounds, n as u32);
                }
            }
        }
        let grids =
            [&mut self.area_grid, &mut self.settlement_grid, &mut self.road_grid, &mut self.witness_grid];
        for grid in grids.into_iter().chain(&mut self.fact_grids) {
            grid.close();
        }
        self.fill_squares();
    }

    /// Most points are far from any border: what is around them is found once per square.
    fn fill_squares(&mut self) {
        let crossed = std::mem::take(&mut self.crossed);
        let mut squares = HashMap::new();
        let spots = self
            .witnesses
            .iter()
            .map(|w| w.at)
            .chain(self.roads.iter().filter_map(|r| r.lines.first()?.first().copied()));
        for p in spots {
            let s = square(p);
            if !crossed.contains(&s) && !squares.contains_key(&s) {
                squares.insert(s, self.areas_at(p));
            }
        }
        self.squares = squares;
    }

    pub fn is_in(&self, p: Spot, area: &Area) -> bool {
        match self.squares.get(&square(p)) {
            Some(around) => around.iter().any(|n| self.areas[*n as usize].id == area.id),
            None => area.bounds.has(p) && area.outline.has(p),
        }
    }

    pub fn settlement(&self, id: Id) -> Option<&Settlement> {
        self.settlements.binary_search_by_key(&id, |s| s.id).ok().map(|n| &self.settlements[n])
    }

    /// The numbers of the borders around a point, the largest first.
    fn areas_at(&self, p: Spot) -> Vec<u32> {
        if let Some(known) = self.squares.get(&square(p)) {
            return known.clone();
        }
        let mut around = self.area_grid.near(p, 0.0);
        around.retain(|n| {
            let a = &self.areas[*n as usize];
            a.bounds.has(p) && a.outline.has(p)
        });
        around.sort_by_key(|n| (self.areas[*n as usize].level, *n));
        around
    }

    /// The keys of `name` and of [`Tags::full_name`].
    fn called(&mut self, tags: &Tags) -> [Option<Word>; 2] {
        let name = tags.first(&["name"]).map(key);
        [name, tags.full_name().map(|n| key(&n))]
            .map(|k| k.filter(|k| !k.is_empty()).map(|k| self.words.number(&k)))
    }

    /// Keys of all names of a place or road, and of those a map shows: `name` and its languages, whole ("Zlín - centrum" isn't
    /// "Zlín").
    fn keys(&mut self, tags: &Tags) -> [Vec<Word>; 2] {
        let names =
            |shown: bool| tags.iter().filter(move |(k, _)| is_name(k) && (!shown || k.starts_with("name")));
        // (a road's suffix isn't a part of its name: "NW" in the US)
        let full = || tags.full_name().filter(|_| tags.get("highway").is_none()).map(|n| key(&n));
        let all: Vec<String> = names(false).flat_map(|(_, v)| spellings(v)).map(key).chain(full()).collect();
        let shown: Vec<String> = names(true).map(|(_, v)| key(v)).chain(full()).collect();
        [all, shown].map(|names| {
            let names = names.iter().filter(|k| !k.is_empty());
            let mut keys: Vec<Word> = names.map(|k| self.words.number(k)).collect();
            keys.sort_unstable();
            keys.dedup();
            keys
        })
    }

    fn add_area(&mut self, t: &Thing) {
        let Shape::Area(rings) = &t.shape else { return };
        let Some(bounds) = Bounds::of(rings.iter().flatten()) else { return };
        let Some(middle) = centre(t) else { return };
        let postal = t.tags.get("boundary") == Some("postal_code");
        let level = t.tags.get("admin_level").and_then(|l| l.parse().ok()).unwrap_or(0);
        if !postal && !(2..=11).contains(&level) {
            return;
        }
        for edge in rings.iter().flat_map(|r| r.windows(2)) {
            cross(edge[0], edge[1], &mut self.crossed);
        }
        let postcode = area_postcode(&t.tags).map(|p| self.words.number(p));
        let country = t.tags.first(&["ISO3166-1:alpha2", "ISO3166-1"]).filter(|_| level == 2 && !postal);
        let state = t.tags.get("ISO3166-2").filter(|_| !postal).and_then(|code| code.split_once('-'));
        let state_of =
            state.map(|s| s.0).filter(|c| c.len() == 2 && c.bytes().all(|b| b.is_ascii_alphabetic()));
        let name = t.tags.first(&["name"]).map(|n| self.words.number(n));
        let called = self.called(&t.tags);
        let [keys, shown] = self.keys(&t.tags);
        self.areas.push(Area {
            name,
            called,
            id: t.id,
            outline: Outline::new(rings),
            bounds,
            middle,
            level: if postal { 0 } else { level },
            postcode,
            keys,
            shown,
            country: country.map(|c| c.to_lowercase().into()),
            state_of: state_of.map(|c| c.to_lowercase().into()),
        });
    }

    fn add_settlement(&mut self, t: &Thing) {
        let Some(size) = t.tags.get("place").and_then(size) else { return };
        let Some(at) = centre(t) else { return };
        let rings = if let Shape::Area(rings) = &t.shape { rings.clone() } else { Vec::new() };
        let called = self.called(&t.tags);
        let [keys, shown] = self.keys(&t.tags);
        let bounds = Bounds::of(rings.iter().flatten().chain([&at])).unwrap_or(Bounds { min: at, max: at });
        let farm = is_farm(&t.tags);
        self.settlements.push(Settlement { id: t.id, at, bounds, rings, size, farm, called, keys, shown });
    }

    fn add_road(&mut self, t: &Thing) {
        let (Shape::Lines(lines) | Shape::Area(lines)) = &t.shape else { return };
        let lines = lines.clone();
        let Some(name) = t.tags.first(&["name"]) else { return };
        let own = key(name);
        if own.is_empty() {
            return;
        }
        let class = self.words.number(t.tags.get("highway").unwrap_or(""));
        let (name, key) = (self.words.number(name), self.words.number(&own));
        let [keys, _] = self.keys(&t.tags);
        let postcode = t.tags.first(&["postal_code", "addr:postcode"]).map(|p| self.words.number(p));
        let sides = t.tags.get("name:left").zip(t.tags.get("name:right"));
        let sides = sides
            .map(|(l, r)| [l, r].map(|n| (self.words.number(n), self.words.number(&crate::names::key(n)))));
        self.roads.push(Road { id: t.id, lines, class, name, key, sides, keys, postcode });
    }

    fn add_witness(&mut self, t: &Thing) {
        let Some(at) = centre(t) else { return };
        let mut word = |keys: &[&str]| t.tags.first(keys).map(|v| self.words.number(v));
        let number = word(&["addr:housenumber", "addr:conscriptionnumber", "addr:streetnumber"]);
        let street_number = word(&STREET_NUMBER);
        let street = word(&["addr:street"]);
        let place = word(&["addr:place"]);
        let town = word(&TOWN);
        let village_only = t.tags.first(&TOWN[..2]).is_none();
        let postcode = word(&["addr:postcode"]);
        let part = part(&t.tags).map(|p| self.words.number(p));
        // a house in a street's relation needs no `addr:street`
        let street = street.or(self.grouped.get(&t.id).copied());
        let street_key = street.map(|s| key(self.words.text(s))).map(|k| self.words.number(&k));
        let place_key = t.tags.first(&["addr:place"]).map(|s| self.words.number(&key(s)));
        let rings = match &t.shape {
            // a town hall's address isn't the one of the whole town
            Shape::Area(rings) => rings.clone(),
            _ => Vec::new(),
        };
        let bounds = Bounds::of(rings.iter().flatten().chain([&at])).unwrap_or(Bounds { min: at, max: at });
        self.witnesses.push(Witness {
            id: t.id,
            at,
            rings,
            bounds,
            number,
            street_number,
            street,
            street_key,
            place,
            place_key,
            town,
            village_only,
            part,
            postcode,
        });
    }

    /// The borders around a point, the largest first.
    pub fn around(&self, p: Spot) -> Vec<&Area> {
        self.areas_at(p).into_iter().map(|n| &self.areas[n as usize]).collect()
    }

    /// The witnesses within `metres`, nearest first, by the distance to their outline if they have one: 0 inside. With
    /// a `fact`, only those that say something about it. (The distance is in units.)
    pub fn witnesses_near(&self, p: Spot, metres: f64, fact: Option<Fact>) -> Vec<(f64, &Witness)> {
        let (reach, close) = (units(p, metres), units(p, 200.0).powi(2));
        let grid = fact.map_or(&self.witness_grid, |f| &self.fact_grids[f as usize]);
        self.nearest(grid.near(p, reach).into_iter().map(|n| &self.witnesses[n as usize]), reach, |w| {
            let centre = distance2(p, w.at);
            if w.bounds.has(p) && inside(&w.rings, p) {
                0.0
            } else if w.rings.is_empty() || centre > close {
                // (how far it is to an outline only matters close by)
                centre
            } else {
                lines_distance2(p, &w.rings).min(centre)
            }
        })
    }

    pub fn roads_near(&self, p: Spot, metres: f64) -> Vec<(f64, &Road)> {
        let reach = units(p, metres);
        self.nearest(self.road_grid.near(p, reach).into_iter().map(|n| &self.roads[n as usize]), reach, |r| {
            lines_distance2(p, &r.lines)
        })
    }

    pub fn road_use(&self, road: &Road) -> RoadUse {
        match self.words.text(road.class) {
            "motorway" | "motorway_link" | "corridor" | "crossing" | "raceway" | "bridleway" => {
                RoadUse::Never
            }
            "cycleway" | "footway" | "path" | "steps" | "track" => RoadUse::Path,
            _ => RoadUse::Street,
        }
    }

    /// The settlements whose centre is within `metres`, and those whose area has `p` in it, at distance 0.
    pub fn settlements_near(&self, p: Spot, metres: f64) -> Vec<(f64, &Settlement)> {
        let reach = units(p, metres);
        let near = self.settlement_grid.near(p, reach).into_iter().map(|n| &self.settlements[n as usize]);
        self.nearest(near, reach, |s| {
            if s.bounds.has(p) && inside(&s.rings, p) { 0.0 } else { distance2(p, s.at) }
        })
    }

    /// Distances in units, not squared, nearest first; the same distance: by the order of the objects.
    fn nearest<'a, T>(
        &self,
        all: impl Iterator<Item = &'a T>,
        reach: f64,
        distance2: impl Fn(&T) -> f64,
    ) -> Vec<(f64, &'a T)> {
        let mut near: Vec<(f64, &T)> =
            all.map(|t| (distance2(t), t)).filter(|(d, _)| *d <= reach * reach).collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        for n in &mut near {
            n.0 = n.0.sqrt();
        }
        near
    }

    /// How often the nearest road of a kind is the street that a house beside it names: (right, all) per value of
    /// `highway`. Shows which kinds of road give addresses.
    pub fn road_kinds(&self) -> std::collections::BTreeMap<&str, (u64, u64)> {
        let mut kinds = std::collections::BTreeMap::new();
        for w in self.witnesses.iter().step_by(1 + self.witnesses.len() / 200_000) {
            let Some(street) = w.street_key else { continue };
            let near = self.roads_near(w.at, 60.0);
            // the nearest one of each kind
            let mut seen = Vec::new();
            for (_, r) in &near {
                if seen.contains(&r.class) {
                    continue;
                }
                seen.push(r.class);
                let k = kinds.entry(self.words.text(r.class)).or_insert((0, 0));
                k.1 += 1;
                k.0 += u64::from(r.keys.contains(&street));
            }
        }
        kinds
    }

    /// The country a point is in, by its border. Without one (a file seldom has all of a country with land overseas) by the code of its
    /// state or province: "NL-UT" is in the Netherlands (https://wiki.openstreetmap.org/wiki/Key:ISO3166-2).
    pub fn country(&self, around: &[&Area]) -> Option<Box<str>> {
        let state = || around.iter().find_map(|a| a.state_of.clone());
        around.iter().find_map(|a| a.country.clone()).or_else(state)
    }

    /// The borders that are part of an address, with their role.
    pub fn parts<'a>(&self, country: &str, around: &[&'a Area]) -> Vec<(Role, &'a Area)> {
        let mut parts: Vec<(Role, &Area)> = around
            .iter()
            .filter(|a| a.postcode.is_none())
            .filter_map(|a| Some((country::role(country, a.level)?, *a)))
            .collect();
        parts.sort_by_key(|p| p.0);
        parts
    }
}
