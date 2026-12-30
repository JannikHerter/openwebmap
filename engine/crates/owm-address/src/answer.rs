//! The rules: from what is known around an object to its address.

use std::cell::OnceCell;

use crate::country::{self, Counted, Role, Town};
use crate::evidence::{
    self, Area, Evidence, Fact, Road, RoadUse, Settlement, Size, TOWN, Witness, Word, centre, is_farm,
    same_name, spellings,
};
use crate::geo::{
    Bounds, Spot, covers, distance2, inside, is_left, length, lines_distance2, metres_per_unit, units,
};
use crate::names::{abbreviates, alike, extends, key, numbered, one_word_more, titled};
use crate::reach::{ALONG, CITY, FAR, SEAT};
use crate::thing::{Id, Shape, Tags, Thing, area_postcode, uses};

/// Something with a name: the object that carries it, or only the text somebody wrote.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Named {
    Object(Id),
    Text(String),
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Street {
    pub name: String,
    /// A road with this name near the object, for its name in other languages.
    pub road: Option<Id>,
}

/// The other address of a house on a street, where houses are numbered in their village or part of a town too
/// ([`country::numbers_places`]): "Dvorce 123" for "Hlavní 123/5, Dvorce". Everything else is the same in both.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct InPlace {
    pub numbers: Vec<String>,
    /// It stands where the street would.
    pub place: Named,
    pub why: Why,
}

/// Which rule gave an answer (`docs/address-rules.md`), for finding out why something is wrong.
pub type Why = &'static str;

/// What an object is, in the words of Photon's dumps.
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub enum Kind {
    House,
    Street,
    Locality,
    District,
    City,
    County,
    State,
    Country,
    #[default]
    Other,
}

#[derive(Clone, PartialEq, Eq, Default, Debug)]
pub struct Answer {
    pub kind: Kind,
    pub country: String,
    /// Its house numbers, one row each.
    pub numbers: Vec<String>,
    pub street: Option<(Street, Why)>,
    pub in_place: Option<InPlace>,
    pub postcode: Option<(String, Why)>,
    /// The town as people write it on a letter.
    pub town: Option<(Named, Why)>,
    /// If the town is a text: the place on the map that it means, which shows another name there. "Nykøbing F" is Nykøbing
    /// Falster. It has the translations, and a search should find the address with its name too.
    pub town_place: Option<Id>,
    /// The larger and smaller places around it, large to small.
    pub parts: Vec<(Role, Named)>,
    /// The object is on the map twice, as a town's point and as its border say, and this is the other one. Where every place is
    /// wanted once, as in a search, that one is enough.
    pub same_as: Option<Id>,
    /// Of a border: the settlement it is the border of, which says what kind of place this is and where its centre is.
    pub seat: Option<Id>,
}

/// Distances in metres that the rules use. Where each comes from: `docs/address-rules.md`.
#[derive(Clone, Debug)]
pub struct Rules {
    /// How many witnesses are asked.
    pub asked: usize,
    /// How much a metre to the road counts, compared to a metre to a house that names it.
    pub road_weight: f64,
    /// The same for a house with a number of its own: a shop is in somebody else's house, a house at its own street.
    pub house_road: f64,
    /// What a road costs that no house nearby names, in metres: if no house stands along it, if those that do have only a
    /// number, and if they name other streets.
    pub unknown: f64,
    pub silent: f64,
    pub denied: f64,
    /// What a street gains, in metres, if the houses beside this one have the numbers next to its own (4 between 2 and 6).
    pub next: f64,
    /// What a street costs more, in metres, if another house on it has this one's number already.
    pub taken: f64,
    /// How many houses are asked for that.
    pub along: usize,
    /// How far a settlement reaches, compared to others: from [`Size::City`] to [`Size::Neighbourhood`].
    pub radius: [f64; 7],
    /// Paths for bicycles and on foot are streets of an address less often: they count as this much farther.
    pub path_farther: f64,
}

impl Default for Rules {
    fn default() -> Rules {
        Rules {
            asked: 5,
            road_weight: 0.6,
            house_road: 1.0,
            unknown: 35.0,
            silent: 10.0,
            denied: 50.0,
            next: 15.0,
            taken: 30.0,
            radius: [6.0, 3.0, 1.0, 0.7, 1.5, 0.8, 0.5],
            along: 20,
            path_farther: 5.0,
        }
    }
}

/// The house numbers an object states. Several are divided by `;` or `,`
/// (https://wiki.openstreetmap.org/wiki/Key:addr:housenumber); "5-7" stays one, as people write it so.
pub fn numbers(tags: &Tags) -> Vec<String> {
    let Some(written) = tags.first(&["addr:housenumber", "addr:conscriptionnumber", "addr:streetnumber"])
    else {
        return Vec::new();
    };
    split_numbers(written)
}

/// Those that no other house on the street has. In Czechia and Slovakia "123/5" is number 123 of the village and 5 of the street
/// (https://wiki.openstreetmap.org/wiki/Key:addr:streetnumber).
pub(crate) const STREET_NUMBER: [&str; 2] = ["addr:streetnumber", "addr:housenumber"];

/// The numbers that a house has in its place and not on its street: 123 of "123/5". If it only has one and doesn't say which it
/// is, that is mostly the street's. (A provisional one, "ev.12", is left out: those are counted apart.)
fn place_numbers(tags: &Tags) -> Vec<String> {
    let both = || tags.get("addr:housenumber").filter(|n| n.contains('/'));
    let written = tags.get("addr:conscriptionnumber").or_else(both).unwrap_or("");
    let mut numbers = split_numbers(written);
    numbers.iter_mut().for_each(|n| n.truncate(n.find('/').unwrap_or(n.len())));
    numbers.retain(|n| n.starts_with(|c: char| c.is_ascii_digit()));
    numbers.dedup();
    numbers
}

fn street_numbers(tags: &Tags) -> Vec<String> {
    tags.first(&STREET_NUMBER).map_or(Vec::new(), split_numbers)
}

/// Whether a number is among the written ones: 5A is in "5 a;7".
pub(crate) fn is_one_of(number: &str, written: &str) -> bool {
    let letters =
        |n: &str| n.chars().filter(|c| !c.is_whitespace()).flat_map(char::to_lowercase).collect::<String>();
    let number = letters(number);
    written.split([';', ',']).any(|n| letters(n) == number)
}

/// The number in a house number: 14 of "14a".
fn count(number: &str) -> Option<u32> {
    let digits = number.find(|c: char| !c.is_ascii_digit()).unwrap_or(number.len());
    number[..digits].parse().ok()
}

pub(crate) fn split_numbers(written: &str) -> Vec<String> {
    let mut numbers: Vec<String> = Vec::new();
    for n in written.split([';', ',']).map(str::trim).filter(|n| !n.is_empty()) {
        if !numbers.iter().any(|m| m == n) {
            numbers.push(n.to_string());
        }
    }
    numbers
}

/// The value most witnesses give, the near ones counting more. Same weight: the text that sorts first.
fn vote<'a>(votes: impl Iterator<Item = (f64, Word)>, text: impl Fn(Word) -> &'a str) -> Option<Word> {
    let mut sums: Vec<(Word, f64)> = Vec::new();
    for (metres, value) in votes {
        let weight = 1.0 / (metres + 10.0);
        match sums.iter_mut().find(|s| s.0 == value) {
            Some(s) => s.1 += weight,
            None => sums.push((value, weight)),
        }
    }
    sums.into_iter().max_by(|a, b| a.1.total_cmp(&b.1).then_with(|| text(b.0).cmp(text(a.0)))).map(|s| s.0)
}

/// Whether a witness is on a street, or in the hamlet that a house without a street has instead.
fn on(street: &[Word]) -> impl Fn(&Witness) -> bool {
    move |w| w.street_key.or(w.place_key).is_some_and(|k| street.contains(&k))
}

/// The role of a settlement in a larger one.
fn smaller(size: Size) -> Option<Role> {
    match size {
        Size::City | Size::Town => None,
        Size::Village | Size::Hamlet | Size::Suburb => Some(Role::Suburb),
        Size::Quarter | Size::Neighbourhood => Some(Role::Neighbourhood),
    }
}

/// The witnesses within each of [`STEPS`] and their distance, found when they are asked for.
type Steps<'a> = [OnceCell<Vec<(f64, &'a Witness)>>; 3];

/// What the rules find out about one object before they decide.
struct Case<'a> {
    e: &'a Evidence,
    rules: &'a Rules,
    thing: &'a Thing,
    at: Spot,
    metres: f64,
    country: String,
    custom: Town,
    is_road: bool,
    /// The country's border. Without it, the state or province that says the country is all that is surely in it.
    land: Option<&'a Area>,
    municipality: Option<&'a Area>,
    /// The smallest part of it with a border.
    section: Option<&'a Area>,
    /// The witnesses within [`STEPS`] of it, each step only when it is asked for: those that share a building
    /// with it, then all others, nearest first.
    near: Steps<'a>,
    /// The same for each [`Fact`], of those that say something about it.
    informed: [Steps<'a>; 3],
}

/// The [`Why`] of answers that the object gives itself.
const OWN: [Why; 3] = ["own", "relation", "own place"];

/// Metres. A river or a forest that is longer mostly lies outside the municipality its middle is in.
const LONG: f64 = 10_000.0;

/// Metres. How far apart the walls that a shop and its house share can be drawn.
const WALL: f64 = 1.0;

/// Metres between the middles of two things that can still be one house: a shop or an entrance has its address too.
const SAME_HOUSE: f64 = 20.0;

/// Metres. Most questions are answered by the first houses around.
const STEPS: [f64; 3] = [60.0, 200.0, 500.0];

impl Evidence {
    /// The address of an object. `home` is the country if no border says (an extract without its country's).
    pub fn ask(&self, rules: &Rules, thing: &Thing, home: &str) -> Option<Answer> {
        let at = centre(thing)?;
        let around = self.around(at);
        let country = self.country(&around).map_or(home.to_string(), String::from);
        let is_road = uses(&thing.tags).road && !matches!(thing.shape, Shape::Point(_));
        let metres = metres_per_unit(at);
        let parts = self.parts(&country, &around);
        let last = |role| parts.iter().rfind(|(r, _)| *r == role).map(|(_, a)| *a);
        let country_border = parts.iter().map(|(_, a)| *a).find(|a| a.level == 2);
        let mut case = Case {
            e: self,
            rules,
            thing,
            at,
            metres,
            custom: country::town(&country),
            country,
            is_road,
            land: country_border.or_else(|| parts.iter().map(|(_, a)| *a).find(|a| a.state_of.is_some())),
            municipality: last(Role::Municipality),
            section: last(Role::Section),
            near: Default::default(),
            informed: Default::default(),
        };
        if case.municipality.is_none() {
            // Berlin and Praha are states, Trier is a county: nothing below them is a municipality
            let mut larger = parts.iter().rev().filter(|(role, _)| *role < Role::Municipality);
            case.municipality = larger.find(|(_, a)| case.is_city(a)).map(|(_, a)| *a);
        }
        let mut answer = Answer { country: case.country.clone(), ..Answer::default() };
        let street_keys = if is_road {
            thing.tags.iter().filter(|(k, _)| crate::evidence::is_name(k)).map(|(_, v)| key(v)).collect()
        } else {
            answer.street = case.street();
            answer.street.iter().map(|s| key(&s.0.name)).collect::<Vec<_>>()
        };
        let street_keys: Vec<Word> = street_keys.iter().filter_map(|k| self.words.find(k)).collect();
        answer.postcode = case.postcode(&street_keys, &around);
        let town = case.town(&street_keys, &parts, answer.postcode.as_ref().map(|p| &*p.0));
        let part = case.part(&street_keys);
        case.places(&mut answer, town, part, &parts);
        answer.numbers = numbers(&thing.tags);
        answer.in_place = case.in_place(&answer, &street_keys);
        (answer.same_as, answer.seat) = case.twins(&around);
        answer.kind = case.kind(&answer, &parts);
        case.only_larger(&mut answer, &parts);
        if answer.numbers.is_empty() && answer.kind == Kind::House {
            let house = case.house_around(&street_keys).and_then(|w| w.number);
            answer.numbers = house.map_or(Vec::new(), |n| split_numbers(self.words.text(n)));
        }
        if answer.kind != Kind::House && answer.numbers.is_empty() {
            // a village, a forest or a river isn't on a street, unless somebody says so
            answer.street = answer.street.filter(|(_, why)| OWN.contains(why));
        }
        if matches!(answer.kind, Kind::City | Kind::County | Kind::State | Kind::Country) {
            // a town has more postcodes than the one at its centre
            answer.postcode = answer.postcode.filter(|(_, why)| OWN.contains(why));
        }
        let long = |lines: &[Vec<Spot>]| length(lines) * metres > LONG;
        let has_town = case.is_local_border()
            || matches!(thing.shape, Shape::Area(_)) && area_postcode(&thing.tags).is_some();
        let is_long = || matches!(&thing.shape, Shape::Lines(l) | Shape::Area(l) if long(l));
        if answer.kind == Kind::Other && !has_town && is_long() {
            answer.town = answer.town.filter(|(_, why)| OWN.contains(why) || case.is_city_state(&parts));
            answer.postcode = answer.postcode.filter(|(_, why)| OWN.contains(why));
            answer.parts.retain(|(role, _)| *role < Role::Municipality);
            answer.town_place = answer.town_place.filter(|_| answer.town.is_some());
        }
        Some(answer)
    }
}

impl<'a> Case<'a> {
    fn near(&self, step: usize) -> &[(f64, &'a Witness)] {
        self.near[step].get_or_init(|| self.witnesses(STEPS[step], None))
    }

    fn informed(&self, fact: Fact, step: usize) -> &[(f64, &'a Witness)] {
        self.informed[fact as usize][step].get_or_init(|| self.witnesses(STEPS[step], Some(fact)))
    }

    /// The witnesses that can speak for the object; for a road, by their distance to its line.
    fn witnesses(&self, reach: f64, fact: Option<Fact>) -> Vec<(f64, &'a Witness)> {
        if let (true, Shape::Lines(lines)) = (self.is_road, &self.thing.shape) {
            let long = lines.iter().flatten().map(|p| distance2(*p, self.at)).fold(0.0, f64::max).sqrt()
                * self.metres;
            let mut near: Vec<(f64, &Witness)> = self
                .e
                .witnesses_near(self.at, reach + long.min(ALONG), fact)
                .into_iter()
                .map(|(_, w)| (lines_distance2(w.at, lines).sqrt() * self.metres, w))
                .filter(|w| w.0 <= reach)
                .collect();
            near.sort_by(|a, b| a.0.total_cmp(&b.0));
            return near;
        }
        let mut near = self.e.witnesses_near(self.at, reach, fact);
        near.iter_mut().for_each(|w| w.0 *= self.metres);
        near.retain(|w| w.1.id != self.thing.id);
        // an entrance or a shop with an address inside this building speaks for all of it
        if let (Shape::Area(rings), Some(bounds)) = (&self.thing.shape, self.thing.bounds()) {
            for w in &mut near {
                if bounds.has(w.1.at) && inside(rings, w.1.at) {
                    w.0 = 0.0;
                }
            }
            near.sort_by(|a, b| a.0.total_cmp(&b.0));
        }
        near
    }

    fn own(&self, keys: &[&str]) -> Option<&'a str> {
        self.thing.tags.first(keys)
    }

    /// The smallest outline with all of the object in it that has a number on its street.
    fn house_around(&self, street: &[Word]) -> Option<&'a Witness> {
        if self.is_road || uses(&self.thing.tags).settlement {
            return None;
        }
        let meets = |w: &Witness| self.thing.bounds().is_some_and(|b| b.meets(w.bounds));
        let around = self.near(0).iter().map(|(_, w)| *w).filter(|w| {
            w.number.is_some()
                && w.street_key.or(w.place_key).is_some_and(|s| street.contains(&s))
                && match &self.thing.shape {
                    Shape::Point(p) => w.bounds.has(*p) && inside(&w.rings, *p),
                    Shape::Lines(l) => meets(w) && covers(&w.rings, l, WALL / self.metres),
                    Shape::Area(l) => {
                        meets(w) && inside(&w.rings, self.at) && covers(&w.rings, l, WALL / self.metres)
                    }
                }
        });
        let size = |b: Bounds| u64::from(b.max.x - b.min.x) * u64::from(b.max.y - b.min.y);
        around.min_by_key(|w| (size(w.bounds), w.id))
    }

    fn street(&self) -> Option<(Street, Why)> {
        let text = |w: Word| self.e.words.text(w).to_string();
        if let Some(name) = self.own(&["addr:street"]) {
            return Some((self.named_road(name), "own"));
        }
        if let Some(name) = self.e.grouped.get(&self.thing.id) {
            return Some((self.named_road(&text(*name)), "relation"));
        }
        if let Some(name) = self.own(&["addr:place"]) {
            return Some((Street { name: name.to_string(), road: None }, "own place"));
        }
        STEPS.iter().enumerate().find_map(|(step, reach)| self.likely_street(step, *reach))
    }

    /// Of all streets nearby the one that costs least: metres to the nearest house that names it, and to its road.
    fn likely_street(&self, step: usize, reach: f64) -> Option<(Street, Why)> {
        struct Candidate {
            key: Word,
            name: Word,
            /// `None`: no house names it.
            house: Option<f64>,
            road: Option<(f64, Id)>,
            unnamed: Option<f64>,
            next: bool,
            taken: bool,
        }
        let mut all: Vec<Candidate> = Vec::new();
        for (d, w) in self.near(step) {
            let Some(name) = w.street.or(w.place) else { continue };
            let Some(key) = w.street_key.or(w.place_key) else { continue };
            // sorted by distance: the first is the nearest
            if !all.iter().any(|c| c.key == key) {
                all.push(Candidate {
                    key,
                    name,
                    house: Some(*d),
                    road: None,
                    unnamed: None,
                    next: false,
                    taken: false,
                });
            }
        }
        let on_street = street_numbers(&self.thing.tags);
        let counts: Vec<u32> = on_street.iter().filter_map(|n| count(n)).collect();
        if !counts.is_empty() {
            all.iter_mut().for_each(|c| c.next = self.continues(&counts, c.key));
        }
        let near = self.e.roads_near(self.at, reach);
        let mut roads: Vec<(f64, &Road)> =
            near.into_iter().filter_map(|(d, r)| Some((self.length(d * self.metres, r)?, r))).collect();
        roads.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut opposite = Vec::new();
        for (far, r) in &roads {
            // the name on this side of the road, and the one on the other: the houses there have that
            let sides = r
                .sides
                .map(|[left, right]| if is_left(self.at, &r.lines) { (left, right) } else { (right, left) });
            let across = sides.map(|(here, there)| (here.1, there.1)).filter(|(here, there)| here != there);
            opposite.extend(across.map(|(_, there)| there));
            let mut known = false;
            for c in all.iter_mut().filter(|c| r.keys.contains(&c.key) && across.is_none_or(|s| s.1 != c.key))
            {
                known = true;
                c.road = c.road.or(Some((*far, r.id)));
            }
            if !known {
                let (name, key) = sides.map_or((r.name, r.key), |(here, _)| here);
                all.push(Candidate {
                    key,
                    name,
                    house: None,
                    road: Some((*far, r.id)),
                    unnamed: None,
                    next: false,
                    taken: false,
                });
            }
        }
        // what only the houses across the road have
        all.retain(|c| c.road.is_some() || !opposite.contains(&c.key));
        if !on_street.is_empty() {
            all.iter_mut().for_each(|c| c.taken = self.taken(&on_street, c.key));
        }
        let is_house = !numbers(&self.thing.tags).is_empty();
        let road_weight = if is_house { self.rules.house_road } else { self.rules.road_weight };
        let cost = |c: &Candidate| {
            c.house.or(c.unnamed).unwrap_or(self.rules.silent) - if c.next { self.rules.next } else { 0.0 }
                + if c.taken { self.rules.taken } else { 0.0 }
                + road_weight * c.road.map_or(reach, |r| r.0.min(reach))
        };
        let best = loop {
            let best = all.iter_mut().min_by(|a, b| cost(a).total_cmp(&cost(b)))?;
            if best.house.is_some() || best.unnamed.is_some() {
                break best;
            }
            best.unnamed = Some(self.unnamed(best.key, &roads));
        };
        let why = match (best.house, best.road, best.unnamed) {
            (Some(_), Some(_), _) => "house and road",
            (Some(_), None, _) => "house",
            (None, _, Some(cost)) if cost > self.rules.unknown => "denied road",
            (None, ..) => "road",
        };
        Some((Street { name: self.e.words.text(best.name).to_string(), road: best.road.map(|r| r.1) }, why))
    }

    /// How far a road counts as being. `None` for one that gives no addresses.
    fn length(&self, metres: f64, road: &Road) -> Option<f64> {
        match self.e.road_use(road) {
            RoadUse::Street => Some(metres),
            RoadUse::Path => Some(metres * self.rules.path_farther),
            RoadUse::Never => None,
        }
    }

    /// Whether the houses beside this one that are on `street` have the numbers next to one of its `own`.
    fn continues(&self, own: &[u32], street: Word) -> bool {
        let near = self.near(0).iter().take_while(|(metres, _)| *metres < 40.0);
        let mut on_street = near.filter(|(_, w)| w.street_key.or(w.place_key) == Some(street));
        on_street.any(|(_, w)| {
            let next = |n: u32| own.iter().any(|own| n != *own && n % 2 == own % 2 && n.abs_diff(*own) <= 4);
            w.street_number.is_some_and(|n| {
                split_numbers(self.e.words.text(n)).iter().filter_map(|n| count(n)).any(next)
            })
        })
    }

    /// Whether another house on `street` has one of these numbers. Shops and entrances of the same house have it too, and the
    /// next village can have a street of the same name.
    fn taken(&self, numbers: &[String], street: Word) -> bool {
        let same = |n: Word| numbers.iter().any(|own| is_one_of(own, self.e.words.text(n)));
        let other =
            |far: f64, w: &Witness| far > SAME_HOUSE && !self.is_on_the_wall(w.at) && self.is_here(w.at);
        let named =
            |w: &Witness| w.street_key.or(w.place_key) == Some(street) && w.street_number.is_some_and(same);
        self.near(1).iter().any(|(far, w)| named(w) && other(*far, w))
    }

    /// Entrances are drawn on the outline of their building.
    fn is_on_the_wall(&self, p: Spot) -> bool {
        let Shape::Area(rings) = &self.thing.shape else { return false };
        lines_distance2(p, rings).sqrt() * self.metres <= WALL
    }

    /// What it costs a road that no house names it. That depends on the houses along it, nearer to it than to any other:
    /// some name another street, some have a number and say no street. Where many are silent, the street isn't finished
    /// in OSM.
    fn unnamed(&self, street: Word, roads: &[(f64, &Road)]) -> f64 {
        let on_it = |w: &Witness| {
            let far = |r: &Road| self.length(lines_distance2(w.at, &r.lines).sqrt() * self.metres, r);
            let near = roads.iter().filter_map(|(_, r)| Some((far(r)?, r)));
            let nearest = near.min_by(|a, b| a.0.total_cmp(&b.0)).map(|(_, r)| r);
            nearest.filter(|r| r.keys.contains(&street))
        };
        let own = !numbers(&self.thing.tags).is_empty();
        let (mut others, mut silent) = (0.0, if own { 1.0 } else { 0.0 });
        let first = self.near(0).iter().take(self.rules.along);
        for (w, r) in first.filter_map(|(_, w)| Some((w, on_it(w)?))) {
            match w.street_key.or(w.place_key) {
                // (across the road its other side has another name)
                Some(k) if r.keys.contains(&k) => {}
                Some(_) => others += 1.0,
                None if w.number.is_some() => silent += 1.0,
                None => {}
            }
        }
        if others + silent == 0.0 {
            return self.rules.unknown;
        }
        (others * self.rules.denied + silent * self.rules.silent) / (others + silent)
    }

    /// The road with this name that is nearest.
    fn named_road(&self, name: &str) -> Street {
        // the whole name first, then each of its languages
        let mut keys = spellings(name).filter_map(|n| self.e.words.find(&key(n)));
        let road = keys.find_map(|k| {
            STEPS.iter().find_map(|reach| {
                let near = self.e.roads_near(self.at, *reach);
                near.into_iter().find(|(_, r)| r.keys.contains(&k)).map(|(_, r)| r.id)
            })
        });
        let road = road.or_else(|| {
            let near = self.e.roads_near(self.at, STEPS[1]);
            let text = |r: &Road| self.e.words.text(r.name);
            if let Some((_, r)) = near.iter().find(|(_, r)| alike(name, text(r))) {
                return Some(r.id);
            }
            // (if several have the name and a word more, it doesn't say which)
            let mut longer = near.iter().filter(|(_, r)| one_word_more(name, text(r)));
            let (_, first) = longer.next()?;
            longer.all(|(_, r)| key(text(r)) == key(text(first))).then_some(first.id)
        });
        Street { name: name.to_string(), road }
    }

    /// Whether a point is in the same municipality, and in the same section of it. On a border street the houses across
    /// the road have another town. Where neither has a border here, at least in the same country.
    fn is_here(&self, p: Spot) -> bool {
        self.section.or(self.municipality).or(self.land).is_none_or(|a| self.e.is_in(p, a))
    }

    /// What most houses say about a fact, of those that are `asked`: as many as there are to ask, from as near as they can be
    /// found, of those whose word is `valid`. Only those [`Case::is_here`].
    fn poll(
        &self,
        fact: Fact,
        asked: impl Fn(&Witness) -> bool,
        valid: impl Fn(Word) -> bool,
    ) -> Option<Word> {
        self.poll_in(|p| self.is_here(p), fact, asked, valid)
    }

    fn poll_in(
        &self,
        here: impl Fn(Spot) -> bool,
        fact: Fact,
        asked: impl Fn(&Witness) -> bool,
        valid: impl Fn(Word) -> bool,
    ) -> Option<Word> {
        let mut found = Vec::new();
        // (which part of a town it is changes sooner than the town)
        for step in 0..STEPS.len() - usize::from(fact == Fact::Part) {
            let near = self.informed(fact, step).iter().filter(|(_, w)| asked(w));
            let said = near.filter_map(|(d, w)| Some((*d, w.says(fact).filter(|v| valid(*v))?, w)));
            let near = said.filter(|(.., w)| here(w.at)).map(|(d, word, _)| (d, word));
            found = near.take(self.rules.asked).collect();
            if found.len() == self.rules.asked {
                break;
            }
        }
        vote(found.into_iter(), |w| self.e.words.text(w))
    }

    /// The `postal_code` of the nearest road with this name.
    fn road_postcode(&self, street: &[Word]) -> Option<Word> {
        let near = self.e.roads_near(self.at, STEPS[2]);
        near.into_iter()
            .filter(|(_, r)| r.keys.iter().any(|k| street.contains(k)))
            .find_map(|(_, r)| r.postcode)
    }

    fn postcode(&self, street: &[Word], around: &[&Area]) -> Option<(String, Why)> {
        let valid = |text: &str| country::postcode(&self.country, text);
        let word = |w: Word| valid(self.e.words.text(w));
        let own = self.own(&["addr:postcode", "postal_code"]).or(area_postcode(&self.thing.tags));
        if let Some(own) = own.and_then(valid) {
            return Some((own, "own"));
        }
        if let Some(code) = around.iter().find_map(|a| word(a.postcode?)) {
            return Some((code, "postcode area"));
        }
        let can_be = |w: Word| word(w).is_some();
        if let Some(code) = self.poll(Fact::Postcode, on(street), can_be) {
            return Some((word(code)?, "same street"));
        }
        if let Some(code) = self.road_postcode(street).and_then(word) {
            return Some((code, "road"));
        }
        self.poll(Fact::Postcode, |_| true, can_be).and_then(word).map(|p| (p, "neighbours"))
    }

    /// The part of the town that the object names itself.
    fn own_part(&self) -> Option<&'a str> {
        let village = || self.own(&["addr:village"]).filter(|_| self.custom == Town::Post);
        evidence::part(&self.thing.tags).or_else(village)
    }

    /// The part of the town, as addresses here name it. The section around it ("Praha 12") is no news.
    fn part(&self, street: &[Word]) -> Option<String> {
        if let Some(own) = self.own_part() {
            return Some(own.to_string());
        }
        let is_news = |part: Word| {
            let key = self.e.words.find(&key(self.e.words.text(part)));
            key.is_none_or(|k| !self.section.is_some_and(|a| a.keys.contains(&k)))
        };
        // (a house in a hamlet without street names has the hamlet instead of a street: it speaks for the hamlet only)
        let near = |w: &Witness| w.street.is_some() || w.place.is_none();
        let part =
            self.poll(Fact::Part, on(street), is_news).or_else(|| self.poll(Fact::Part, near, is_news))?;
        Some(self.e.words.text(part).to_string())
    }

    /// See [`InPlace`]. The place is the one it names, else the one that houses near it name. Where nobody does, it is the smallest
    /// one with a border or the town, if the number is there once in all of the municipality.
    fn in_place(&self, answer: &Answer, street_keys: &[Word]) -> Option<InPlace> {
        let (street, why) = answer.street.as_ref()?;
        let counted = country::numbers_places(&self.country)?;
        let numbers = place_numbers(&self.thing.tags);
        if *why == "own place" || numbers.is_empty() {
            return None;
        }
        let (place, why) = if let Some(own) = self.own(&["addr:place"]) {
            (Named::Text(own.to_string()), "own place")
        } else if let Some(part) = self.part(street_keys) {
            (Named::Text(part), "part")
        } else if counted == Counted::InPart {
            return None;
        } else if let Some(section) = self.section {
            (Named::Object(section.id), "section")
        } else {
            (answer.town.clone()?.0, "town")
        };
        // (some write the village as the street too)
        let is_street = matches!(&place, Named::Text(p) if key(p) == key(&street.name));
        (!is_street).then_some(InPlace { numbers, place, why })
    }

    /// The town as it is written in addresses here.
    fn town(
        &self,
        street: &[Word],
        borders: &[(Role, &Area)],
        postcode: Option<&str>,
    ) -> Option<(String, Why)> {
        let municipality = self.municipality.filter(|_| self.custom == Town::Municipality);
        // (the post's town is never the village)
        let keys = if self.custom == Town::Post { 2 } else { 4 };
        if let Some(own) = self.own(&TOWN[..keys]) {
            // ("Praha 5" is a part of the town, and is named as one: there is no village or hamlet with this name)
            let k = self.e.words.find(&key(own));
            let is = |a: Option<&Area>| a.zip(k).is_some_and(|(a, k)| a.keys.contains(&k));
            let is_village =
                || self.section.and_then(|a| self.seat(a)).is_some_and(|s| s.size <= Size::Hamlet);
            if municipality.is_none() || is(municipality) || !is(self.section) || is_village() {
                return Some((own.to_string(), "own"));
            }
        }
        let text = |w: Word| self.e.words.text(w).to_string();
        if let Some(name) = municipality.and_then(|m| m.name) {
            return Some((text(name), "municipality"));
        }
        if self.custom == Town::Post {
            // ("Aarhus C" is on no map)
            let says = |w: &Witness| country::postcode(&self.country, self.e.words.text(w.postcode?));
            let office = postcode.map(|p| country::post_office(&self.country, p));
            let same = |w: &Witness| {
                office.is_none_or(|o| says(w).is_some_and(|s| country::post_office(&self.country, &s) == o))
            };
            // (a house that names none may be on either side)
            let silent = |w: &Witness| w.postcode.is_none();
            let (on, names) = (on(street), |w: &Witness| !w.village_only);
            // (the post doesn't care for municipalities: who has the same postcode has the same town, but not country)
            let of_the_post = |p: Spot| self.land.is_none_or(|a| self.e.is_in(p, a));
            let here = |p: Spot| self.is_here(p);
            let (all, one): (&dyn Fn(Spot) -> bool, &dyn Fn(Spot) -> bool) = (&of_the_post, &here);
            let first = if postcode.is_some() { all } else { one };
            for (here, fits) in [(first, &same as &dyn Fn(&Witness) -> bool), (one, &silent)] {
                if let Some(town) = self.poll_in(here, Fact::Town, |w| names(w) && fits(w) && on(w), |_| true)
                {
                    return Some((text(town), "same street"));
                }
                if let Some(town) = self.poll_in(here, Fact::Town, |w| names(w) && fits(w), |_| true) {
                    return Some((text(town), "neighbours"));
                }
            }
            return None;
        }
        // (somebody else's town only if there is a place with this name: "Praha 5 - Radotín" isn't one)
        let is_place = |town: Word| self.is_place(town, borders);
        if let Some(town) = self.poll(Fact::Town, on(street), is_place) {
            return Some((text(town), "same street"));
        }
        self.poll(Fact::Town, |_| true, is_place).map(|t| (text(t), "neighbours"))
    }

    fn is_place(&self, name: Word, borders: &[(Role, &Area)]) -> bool {
        // (where the villages have borders, a hamlet is never the town, nor is the next village)
        let can_be =
            |s: &Settlement| self.section.is_none() || (s.size <= Size::Village && self.is_here(s.at));
        let key = self.e.words.find(&key(self.e.words.text(name)));
        key.is_some_and(|k| {
            borders.iter().any(|(_, a)| a.keys.contains(&k)) || self.settlement(k, can_be).is_some()
        })
    }

    /// Fills in the town and the places around, given what people write as the town.
    fn places(
        &self,
        answer: &mut Answer,
        town: Option<(String, Why)>,
        part: Option<String>,
        borders: &[(Role, &'a Area)],
    ) {
        for (role, area) in borders.iter().filter(|(r, _)| *r != Role::Country) {
            answer.parts.push((*role, Named::Object(area.id)));
        }
        let ring = |s: &Settlement| self.is_here(s.at);
        let mut vague = false;
        let mut written: Option<&Settlement> = None;
        match town {
            Some((name, why)) => {
                let k = self.e.words.find(&key(&name));
                // the settlement in this municipality or the border that shows this name, then those that have it too;
                // the state or county of a city's name (Salzburg) only if the city isn't there
                let here = |s: &Settlement| self.municipality.is_none_or(|a| self.e.is_in(s.at, a));
                let border = k.and_then(|k| borders.iter().rfind(|(_, a)| a.shown.contains(&k)));
                let larger = |(role, a): &(Role, &Area)| {
                    *role < Role::Municipality && self.municipality.is_none_or(|m| m.id != a.id)
                };
                let settlement = k.and_then(|k| {
                    let other = || self.settlement(k, here).or_else(|| self.settlement(k, |_| true));
                    let shows = self.settlement(k, |s| here(s) && s.shown.contains(&k));
                    shows.or_else(|| if border.is_none_or(larger) { other() } else { None })
                });
                vague = settlement.is_some_and(|s| s.size <= Size::Town)
                    || border.is_some_and(|(role, _)| *role <= Role::Municipality);
                // "Rennweg" in the municipality Rennweg am Katschberg, where the municipality is the town; not "Davos Wiesen"
                // in Davos, which has another settlement of its name (within [`FAR`]). "Praha 4" is a district of the post, whatever has that name
                let whole = self.municipality.filter(|a| {
                    let its_name = a.name.map_or("", |n| self.e.words.text(n));
                    // (no settlement near and no border around has the written name, or only what the municipality is named after)
                    let no_other = match settlement {
                        Some(t) => here(t) && self.seat(a).is_none_or(|s| s.id == t.id),
                        None => border.is_none(),
                    };
                    self.custom == Town::Municipality
                        && (numbered(&name, its_name)
                            || no_other
                                && (extends(&name, its_name)
                                    || abbreviates(&name, its_name)
                                    || titled(&name, its_name)))
                });
                // (the post's town says nothing about the village)
                vague |= whole.is_some() || self.custom == Town::Post;
                // ("Nykøbing F" is Nykøbing Falster on the map: a post's town or a village is shown as people write it)
                let shows = |s: &&Settlement| k.is_some_and(|k| s.shown.contains(&k));
                answer.town_place =
                    settlement.filter(|s| self.custom != Town::Municipality && !shows(s)).map(|s| s.id);
                written = settlement.filter(|_| whole.is_some());
                let named = match (whole, settlement, border) {
                    _ if answer.town_place.is_some() => Named::Text(name),
                    (Some(a), ..) => Named::Object(a.id),
                    (None, Some(s), _) => Named::Object(s.id),
                    (None, None, Some((_, a))) => Named::Object(a.id),
                    (None, None, None) => Named::Text(name),
                };
                answer.town = Some((named, why));
            }
            None => {
                let village = |s: &Settlement| s.size <= Size::Village && ring(s);
                // (a city's district mostly is no town: Estonia's level 9 has villages and Tallinn's districts)
                let is_town =
                    |s: &&Settlement| s.size <= Size::Hamlet || country::district_is_town(&self.country);
                let section = self.section.and_then(|a| self.seat(a)).filter(is_town);
                let section = section.map(|s| (Named::Object(s.id), "section"));
                let nearest =
                    || Some((Named::Object(self.nearest_settlement(village)?.id), "nearest settlement"));
                let municipality = || Some((Named::Object(self.municipality?.id), "municipality"));
                answer.town = section.or_else(nearest).or_else(municipality);
            }
        }
        // parts of a town that have an outline with the object in it
        let mut inner: Vec<&Settlement> =
            self.e.settlements_near(self.at, 0.0).into_iter().map(|s| s.1).collect();
        inner.retain(|s| !borders.iter().any(|(_, a)| a.id == s.id));
        inner.sort_by_key(|s| (s.size, s.id));
        // whether all that is known is a hamlet, or a name that isn't on the map
        let mut hamlet = inner.iter().all(|s| s.size == Size::Hamlet);
        let mut found: Vec<(Role, Named)> =
            inner.into_iter().filter_map(|s| Some((smaller(s.size)?, Named::Object(s.id)))).collect();
        // the village a section is called after: "Sart-lez-Spa" of "Sart"
        let seat = self.section.and_then(|a| self.seat(a));
        hamlet &= seat.is_none_or(|s| s.size == Size::Hamlet);
        // the one the houses name
        let known = |k: Word| {
            borders
                .iter()
                .any(|(role, a)| if *role > Role::Section { &a.shown } else { &a.keys }.contains(&k))
        };
        if let Some(name) = part {
            let k = self.e.words.find(&key(&name));
            let own = self.own_part().is_some();
            if let Some(s) = k.and_then(|k| self.settlement(k, ring)) {
                hamlet &= s.size == Size::Hamlet;
                found.push((smaller(s.size).unwrap_or(Role::Suburb), Named::Object(s.id)));
            } else if k.is_none_or(|k| !known(k) && (own || self.settlement(k, |_| true).is_none())) {
                // (a neighbour can be wrong: not if the only place with this name is in another town)
                found.push((Role::Suburb, Named::Text(name)));
            }
        }
        // "Hohenlepte" is a section with four villages: that somebody names it too says nothing about which of them this is.
        // A section called after a suburb is that suburb
        let old =
            |name: &Named| seat.is_some_and(|s| s.size <= Size::Village && *name == Named::Object(s.id));
        let unknown = found.iter().all(|f| old(&f.1)) && seat.is_none_or(|s| s.size <= Size::Village);
        // and the nearest, where the town is only as exact as the municipality
        if vague {
            let part = borders.iter().rfind(|(r, _)| *r > Role::Municipality).map(|(_, a)| *a);
            let smallest = part.or(self.municipality);
            let here = |s: &Settlement| smallest.is_none_or(|a| s.id != a.id && self.e.is_in(s.at, a));
            // a hamlet belongs to a village, and people write either; if the hamlet is known, the village has to be in the same
            // part of the municipality
            let village = || self.nearest_settlement(|s| s.size <= Size::Village && here(s));
            // (what stands near a farm isn't in it)
            let any = |s: &Settlement| here(s) && !s.farm;
            let nearest = if unknown { self.nearest_settlement(any) } else { None };
            let village = if unknown || (part.is_some() && hamlet) { village() } else { None };
            let near = [village, nearest].into_iter().flatten();
            found.extend(near.map(|s| (smaller(s.size).unwrap_or(Role::Suburb), Named::Object(s.id))));
        }
        found.extend(seat.map(|s| (Role::Suburb, Named::Object(s.id))));
        // "Gmünd", if the town is now Gmünd in Kärnten
        found.extend(written.map(|s| (Role::Suburb, Named::Object(s.id))));
        let town = answer.town.as_ref().map(|t| t.0.clone());
        for (role, name) in found {
            if Some(&name) != town.as_ref() && !answer.parts.iter().any(|p| p.1 == name) {
                answer.parts.push((role, name));
            }
        }
        answer.parts.sort_by_key(|p| p.0);
    }

    /// A place lies only in larger ones: Esch-sur-Alzette isn't in the quarter Brill, though its middle is.
    fn only_larger(&self, answer: &mut Answer, borders: &[(Role, &Area)]) {
        let role = |id| borders.iter().find(|(_, a)| a.id == id).map(|(role, _)| *role);
        let own_role = role(self.thing.id).or_else(|| role(answer.same_as?));
        let smallest = own_role.unwrap_or(match answer.kind {
            Kind::Country => Role::Country,
            Kind::State => Role::State,
            Kind::County => Role::County,
            Kind::City => Role::Section,
            _ => Role::Neighbourhood,
        });
        let size = |id| self.e.settlement(id).map(|s| s.size);
        let own = size(answer.seat.unwrap_or(self.thing.id));
        let is_farm = is_farm(&self.thing.tags);
        answer.parts.retain(|(role, part)| {
            let larger = match part {
                Named::Object(id) if *role > Role::Section && *id != self.thing.id => {
                    own.is_none_or(|own| size(*id).is_none_or(|s| s < own || (is_farm && s == Size::Hamlet)))
                }
                _ => true,
            };
            *role <= smallest && larger
        });
    }

    /// What the object is. A settlement is a city if it is large or gives its municipality the name, else a district
    /// of it. A border is what its seat is, else it has the role of its level.
    fn kind(&self, answer: &Answer, borders: &[(Role, &Area)]) -> Kind {
        let tags = &self.thing.tags;
        if self.is_road {
            return Kind::Street;
        }
        // (one line of a border, "France - Luxembourg", isn't a country)
        let is_border =
            tags.get("boundary") == Some("administrative") && matches!(self.thing.shape, Shape::Area(_));
        if let Some(level) = tags.get("admin_level").filter(|_| is_border) {
            let seat = answer.seat.and_then(|id| self.e.settlement(id)).map(|s| s.size);
            let is_municipality = self.municipality.is_some_and(|a| a.id == self.thing.id);
            match seat {
                Some(size) if size <= Size::Town || is_municipality => return Kind::City,
                Some(Size::Neighbourhood) => return Kind::Locality,
                Some(_) => return Kind::District,
                None => {}
            }
            let level = level.parse().ok();
            return match level.and_then(|l| country::role(&self.country, l)) {
                Some(Role::Country) => Kind::Country,
                Some(Role::State) => Kind::State,
                Some(Role::County) => Kind::County,
                Some(Role::Municipality) => Kind::City,
                Some(Role::Section | Role::Suburb) => Kind::District,
                Some(Role::Neighbourhood) => Kind::Locality,
                None => Kind::Other,
            };
        }
        match tags.get("place") {
            Some("city" | "town") => return Kind::City,
            Some("village" | "municipality") => {
                let own = tags.first(&["name"]).map(key).and_then(|k| self.e.words.find(&k));
                let seat = |(role, a): &(Role, &Area)| {
                    *role == Role::Municipality && own.is_some_and(|k| a.keys.contains(&k))
                };
                return if borders.iter().any(seat) { Kind::City } else { Kind::District };
            }
            Some("hamlet" | "suburb" | "borough" | "quarter") => return Kind::District,
            Some("isolated_dwelling" | "farm" | "neighbourhood" | "locality" | "square") => {
                return Kind::Locality;
            }
            Some("county" | "district") => return Kind::County,
            Some("state" | "province" | "region") => return Kind::State,
            Some("country") => return Kind::Country,
            Some("postcode" | "island" | "islet" | "archipelago") => return Kind::Other,
            _ => {}
        }
        let green = |v| ["park", "garden", "nature_reserve", "common"].contains(&v);
        let leisure = tags.get("leisure").is_some_and(|v| !green(v));
        let visited = ["building", "amenity", "shop", "tourism", "office", "craft", "healthcare", "historic"];
        if !answer.numbers.is_empty() || leisure || visited.iter().any(|k| tags.get(k).is_some()) {
            return Kind::House;
        }
        // grounds where people live or work are places, all others and what is water or land have no address
        let grounds =
            |v| ["residential", "industrial", "commercial", "retail", "allotments", "farmyard"].contains(&v);
        let spot = |v| ["tree", "spring", "cave_entrance", "rock", "stone"].contains(&v);
        match (tags.get("landuse"), tags.get("natural")) {
            (Some(v), _) if grounds(v) => Kind::Locality,
            (Some(_), _) => Kind::Other,
            (_, Some(v)) if !spot(v) => Kind::Other,
            _ if ["leisure", "waterway", "boundary", "geological"].iter().any(|k| tags.get(k).is_some()) => {
                Kind::Other
            }
            _ => Kind::House,
        }
    }

    /// The object that is the same place as this one, and the settlement that this border is the border of.
    fn twins(&self, around: &[&'a Area]) -> (Option<Id>, Option<Id>) {
        let is_border = |a: &Area| {
            let local = a.postcode.is_none() && country::is_local(&self.country, a.level);
            local || (a.level > 2 && self.municipality.is_some_and(|m| m.id == a.id))
        };
        // (largest first)
        let mut borders = around.iter().filter(|a| is_border(a));
        if let Some(own) = borders.clone().find(|a| a.id == self.thing.id) {
            let seat = self.seat_of(own);
            // the larger one has to be able to stand for it: with the same settlement, or as something people write
            let same = |a: &&&Area| {
                a.level < own.level
                    && same_name(&own.called, &a.called)
                    && match seat {
                        // (one a little farther away could have another one that nobody here knows of, see [`SEAT`])
                        Some(s) => {
                            distance2(own.middle, a.middle) <= units(a.middle, SEAT).powi(2)
                                && self.seat_of(a).is_some_and(|its| its.id == s.id)
                        }
                        None => country::role(&self.country, a.level).is_some(),
                    }
            };
            return (borders.find(same).map(|a| a.id), seat.map(|s| s.id));
        }
        if self.e.settlement(self.thing.id).is_none() {
            return (None, None);
        }
        (borders.find(|a| self.seat_of(a).is_some_and(|s| s.id == self.thing.id)).map(|a| a.id), None)
    }

    /// The settlement that is the same place as a border. Whoever asks gets the same.
    fn seat_of(&self, area: &Area) -> Option<&'a Settlement> {
        let named = area.called.iter().flatten().filter_map(|k| self.e.by_name.get(k)).flatten();
        let named = named.map(|n| &self.e.settlements[*n as usize]);
        named.filter(|s| self.can_be_seat(s, area)).min_by_key(|s| (s.size, s.id))
    }

    fn can_be_seat(&self, s: &Settlement, area: &Area) -> bool {
        s.id != area.id
            && same_name(&s.called, &area.called)
            && distance2(s.at, area.middle) <= units(area.middle, SEAT).powi(2)
            && self.e.is_in(s.at, area)
    }

    /// Whether the object is the border of something in a municipality, one that nobody writes in an address included. (Not
    /// one line of a border: that runs between two.)
    fn is_local_border(&self) -> bool {
        let level = self.own(&["admin_level"]).and_then(|l| l.parse().ok());
        self.thing.tags.get("boundary") == Some("administrative")
            && matches!(self.thing.shape, Shape::Area(_))
            && level.is_some_and(|l| country::is_local(&self.country, l))
    }

    /// Whether the municipality is a state or a county itself.
    fn is_city_state(&self, borders: &[(Role, &Area)]) -> bool {
        self.municipality
            .is_some_and(|m| borders.iter().any(|(r, a)| a.id == m.id && *r < Role::Municipality))
    }

    /// Whether a border is the one of a city or town with its name.
    fn is_city(&self, area: &Area) -> bool {
        let named = area.keys.iter().filter_map(|k| self.e.by_name.get(k)).flatten();
        named.map(|n| &self.e.settlements[*n as usize]).any(|s| {
            let reach = match s.size {
                Size::City => CITY,
                Size::Town => FAR,
                _ => return false,
            };
            distance2(s.at, self.at) <= units(self.at, reach).powi(2) && self.e.is_in(s.at, area)
        })
    }

    /// The settlement a border has its name from.
    fn seat(&self, area: &Area) -> Option<&'a Settlement> {
        let inside = |s: &Settlement| s.id != area.id && self.e.is_in(s.at, area);
        let named = area.keys.iter().filter_map(|k| self.settlement(*k, inside));
        named.min_by_key(|s| (s.size, s.id))
    }

    /// The nearest settlement with this name, of those that are allowed.
    fn settlement(&self, name: Word, allowed: impl Fn(&Settlement) -> bool) -> Option<&'a Settlement> {
        let reach = units(self.at, FAR);
        let all = self.e.by_name.get(&name)?.iter().map(|n| &self.e.settlements[*n as usize]);
        let near =
            all.map(|s| (distance2(s.at, self.at), s)).filter(|s| s.0 <= reach * reach && allowed(s.1));
        near.min_by(|a, b| a.0.total_cmp(&b.0)).map(|s| s.1)
    }

    /// The village or town this is probably in: the nearest, a large one counting as nearer.
    fn nearest_settlement(&self, allowed: impl Fn(&Settlement) -> bool) -> Option<&'a Settlement> {
        // a city is found from 6 times as far: after a best one of 400 (metres ÷ radius) nothing beyond 6 × 400 m can win
        [2_500.0, FAR].into_iter().find_map(|reach| {
            let near = self.e.settlements_near(self.at, reach).into_iter().filter(|(_, s)| allowed(s));
            let radius = |s: &Settlement| self.rules.radius[s.size as usize];
            let weighed = near.map(|(d, s)| (d * self.metres / radius(s), s));
            let best = weighed.min_by(|a, b| a.0.total_cmp(&b.0))?;
            (best.0 * self.rules.radius[0] <= reach || reach == FAR).then_some(best.1)
        })
    }
}
