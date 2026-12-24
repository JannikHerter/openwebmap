//! The rules: from what is known around an object to its address.

use std::cell::OnceCell;
use std::collections::HashMap;

use crate::country::{self, Role};
use crate::evidence::{Area, Evidence, PART, RoadUse, Settlement, Size, Witness, Word, middle};
use crate::geo::{Bounds, Spot, distance2, inside, lines_distance2, metres_per_unit, units};
use crate::names::key;
use crate::thing::{Id, Shape, Tags, Thing, uses};

/// Something with a name: the object that carries it, or only the text somebody wrote.
#[derive(Clone, PartialEq, Eq, Debug)]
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
    pub postcode: Option<(String, Why)>,
    /// The town as people write it on a letter.
    pub town: Option<(Named, Why)>,
    /// The larger and smaller places around it, large to small.
    pub parts: Vec<(Role, Named)>,
}

/// Distances in metres that the rules use. Where each comes from: `docs/address-rules.md`.
#[derive(Clone, Debug)]
pub struct Rules {
    /// How many witnesses are asked.
    pub asked: usize,
    /// How much a metre to the road counts, compared to a metre to a house that names it.
    pub road_weight: f64,
    /// Paths for bicycles and on foot are streets of an address less often: they count as this much farther.
    pub path_farther: f64,
    /// How much of the distance to its centre counts for a house the object is in.
    pub inside_share: f64,
}

impl Default for Rules {
    fn default() -> Rules {
        Rules { asked: 5, road_weight: 0.6, path_farther: 5.0, inside_share: 0.0 }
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

fn split_numbers(written: &str) -> Vec<String> {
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

/// The role of a settlement in a larger one.
fn smaller(size: Size) -> Option<Role> {
    match size {
        Size::City | Size::Town => None,
        Size::Village | Size::Hamlet | Size::Suburb => Some(Role::Suburb),
        Size::Quarter | Size::Neighbourhood => Some(Role::Neighbourhood),
    }
}

/// What the rules find out about one object before they decide.
struct Case<'a> {
    e: &'a Evidence,
    rules: &'a Rules,
    thing: &'a Thing,
    at: Spot,
    metres: f64,
    country: String,
    is_road: bool,
    /// The witnesses within [`STEPS`] of it, each step only when it is asked for: those that share a building
    /// with it, then all others, nearest first.
    near: [OnceCell<Vec<(f64, &'a Witness)>>; 3],
}

/// Metres. Most questions are answered by the first houses around.
const STEPS: [f64; 3] = [60.0, 200.0, 500.0];

impl Evidence {
    /// The address of an object. `home` is the country if no border says (an extract without its country's).
    pub fn ask(&self, rules: &Rules, thing: &Thing, home: &str) -> Option<Answer> {
        let at = middle(&thing.shape)?;
        let around = self.around(at);
        let country = self.country(&around).map_or(home.to_string(), String::from);
        let is_road = uses(&thing.tags).road && !matches!(thing.shape, Shape::Point(_));
        let metres = metres_per_unit(at);
        let case = Case { e: self, rules, thing, at, metres, country, is_road, near: Default::default() };
        let parts = self.parts(&case.country, &around);
        let mut answer = Answer { country: case.country.clone(), ..Answer::default() };
        let street_keys = if is_road {
            thing.tags.iter().filter(|(k, _)| crate::evidence::is_name(k)).map(|(_, v)| key(v)).collect()
        } else {
            answer.street = case.street();
            answer.street.iter().map(|s| key(&s.0.name)).collect::<Vec<_>>()
        };
        let street_keys: Vec<Word> = street_keys.iter().filter_map(|k| self.words.find(k)).collect();
        answer.postcode = case.postcode(&street_keys, &around);
        let town = case.town(&street_keys, &parts);
        let part = case.part(&street_keys);
        case.places(&mut answer, town, part, &parts);
        answer.numbers = numbers(&thing.tags);
        if let (true, Some(house)) = (answer.numbers.is_empty(), case.house_around(&street_keys)) {
            answer.numbers = house.number.map_or(Vec::new(), |n| split_numbers(self.words.text(n)));
        }
        answer.kind = case.kind(&answer, &parts);
        Some(answer)
    }
}

impl<'a> Case<'a> {
    fn near(&self, step: usize) -> &[(f64, &'a Witness)] {
        self.near[step].get_or_init(|| self.witnesses(STEPS[step]))
    }

    /// The witnesses that can speak for the object; for a road, by their distance to its line.
    fn witnesses(&self, reach: f64) -> Vec<(f64, &'a Witness)> {
        if let (true, Shape::Lines(lines)) = (self.is_road, &self.thing.shape) {
            let long = lines.iter().flatten().map(|p| distance2(*p, self.at)).fold(0.0, f64::max).sqrt()
                * self.metres;
            let mut near: Vec<(f64, &Witness)> = self
                .e
                .witnesses_near(self.at, reach + long.min(5000.0), 1.0)
                .into_iter()
                .map(|(_, w)| (lines_distance2(w.at, lines).sqrt() * self.metres, w))
                .filter(|w| w.0 <= reach)
                .collect();
            near.sort_by(|a, b| a.0.total_cmp(&b.0));
            return near;
        }
        let mut near = self.e.witnesses_near(self.at, reach, self.rules.inside_share);
        near.iter_mut().for_each(|w| w.0 *= self.metres);
        near.retain(|w| w.1.id != self.thing.id);
        // an entrance or a shop with an address inside this building speaks for all of it
        if let Shape::Area(rings) = &self.thing.shape {
            for w in &mut near {
                if inside(rings, w.1.at) {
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

    /// The smallest outline around the object that has a number on its street.
    fn house_around(&self, street: &[Word]) -> Option<&'a Witness> {
        if self.is_road || uses(&self.thing.tags).settlement {
            return None;
        }
        let around = self.near(0).iter().map(|(_, w)| *w).filter(|w| {
            w.number.is_some()
                && w.street_key.or(w.place_key).is_some_and(|s| street.contains(&s))
                && w.bounds.has(self.at)
                && inside(&w.rings, self.at)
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

    /// Of all streets nearby the one with the best evidence: a house that names it close by, and the road itself.
    fn likely_street(&self, step: usize, reach: f64) -> Option<(Street, Why)> {
        struct Candidate {
            key: Word,
            name: Word,
            house: f64,
            road: f64,
            id: Option<Id>,
        }
        let mut all: Vec<Candidate> = Vec::new();
        for (d, w) in self.near(step) {
            let Some(name) = w.street.or(w.place) else { continue };
            let Some(key) = w.street_key.or(w.place_key) else { continue };
            // sorted by distance: the first is the nearest
            if !all.iter().any(|c| c.key == key) {
                all.push(Candidate { key, name, house: *d, road: reach, id: None });
            }
        }
        for (d, r) in self.e.roads_near(self.at, reach) {
            let metres = d * self.metres;
            let far = match self.e.road_use(r) {
                RoadUse::Street => metres,
                RoadUse::Path => metres * self.rules.path_farther,
                RoadUse::Never => continue,
            };
            let mut known = false;
            for c in all.iter_mut().filter(|c| r.keys.contains(&c.key)) {
                known = true;
                if far < c.road {
                    (c.road, c.id) = (far, Some(r.id));
                }
            }
            if !known {
                all.push(Candidate {
                    key: r.key,
                    name: r.name,
                    house: reach,
                    road: far.min(reach),
                    id: Some(r.id),
                });
            }
        }
        let cost = |c: &Candidate| c.house + self.rules.road_weight * c.road;
        let best = all.iter().min_by(|a, b| cost(a).total_cmp(&cost(b)))?;
        let why = match (best.house < reach, best.road < reach) {
            (true, true) => "house and road",
            (true, false) => "house",
            _ => "road",
        };
        Some((Street { name: self.e.words.text(best.name).to_string(), road: best.id }, why))
    }

    /// The road with this name that is nearest.
    fn named_road(&self, name: &str) -> Street {
        let road = self.e.words.find(&key(name)).and_then(|k| {
            STEPS.iter().find_map(|reach| {
                let near = self.e.roads_near(self.at, *reach);
                near.into_iter().find(|(_, r)| r.keys.contains(&k)).map(|(_, r)| r.id)
            })
        });
        Street { name: name.to_string(), road }
    }

    /// As many witnesses as there are to ask, from as near as they can be found, and what most of them say.
    fn poll(&self, may: impl Fn(&Witness) -> bool, says: impl Fn(&Witness) -> Option<Word>) -> Option<Word> {
        let mut found = Vec::new();
        for step in 0..STEPS.len() {
            let near = self.near(step).iter().filter(|(_, w)| may(w));
            found = near.filter_map(|(d, w)| Some((*d, says(w)?))).take(self.rules.asked).collect();
            if found.len() == self.rules.asked {
                break;
            }
        }
        vote(found.into_iter(), |w| self.e.words.text(w))
    }

    fn on_street(&self, street: &[Word], says: impl Fn(&Witness) -> Option<Word>) -> Option<Word> {
        let on_street = |w: &Witness| w.street_key.is_some_and(|k| street.contains(&k));
        if street.is_empty() { None } else { self.poll(on_street, says) }
    }

    fn neighbours(&self, says: impl Fn(&Witness) -> Option<Word>) -> Option<Word> {
        self.poll(|_| true, says)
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
        if let Some(own) = self.own(&["addr:postcode", "postal_code"]).and_then(valid) {
            return Some((own, "own"));
        }
        let says = |w: &Witness| w.postcode.filter(|p| word(*p).is_some());
        if let Some(code) = self.on_street(street, says) {
            return Some((word(code)?, "same street"));
        }
        if let Some(code) = around.iter().find_map(|a| word(a.postcode?)) {
            return Some((code, "postcode area"));
        }
        if let Some(code) = self.road_postcode(street).and_then(word) {
            return Some((code, "road"));
        }
        self.neighbours(says).and_then(word).map(|p| (p, "neighbours"))
    }

    /// The part of the town, as addresses here name it.
    fn part(&self, street: &[Word]) -> Option<String> {
        if let Some(own) = self.own(&PART) {
            return Some(own.to_string());
        }
        let part = self.on_street(street, |w| w.part).or_else(|| self.neighbours(|w| w.part))?;
        Some(self.e.words.text(part).to_string())
    }

    /// The town as it is written in addresses here.
    fn town(&self, street: &[Word], borders: &[(Role, &Area)]) -> Option<(String, Why)> {
        if let Some(own) = self.own(&["addr:city", "addr:town", "addr:village", "addr:hamlet"]) {
            return Some((own.to_string(), "own"));
        }
        let text = |w: Word| self.e.words.text(w).to_string();
        // (somebody else's town only if there is a place with this name: "Praha 5 - Radotín" isn't one)
        let says = |w: &Witness| w.town.filter(|t| self.is_place(*t, borders));
        if let Some(town) = self.on_street(street, says) {
            return Some((text(town), "same street"));
        }
        self.neighbours(says).map(|t| (text(t), "neighbours"))
    }

    fn is_place(&self, name: Word, borders: &[(Role, &Area)]) -> bool {
        let key = self.e.words.find(&key(self.e.words.text(name)));
        key.is_some_and(|k| {
            borders.iter().any(|(_, a)| a.keys.contains(&k)) || self.settlement(k, 15_000.0).is_some()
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
        let municipality = borders.iter().rfind(|(r, _)| *r == Role::Municipality).map(|(_, a)| *a);
        let ring = |s: &Settlement| municipality.is_none_or(|m| inside(&m.rings, s.at));
        match town {
            Some((name, why)) => {
                let k = self.e.words.find(&key(&name));
                // the settlement of this name, or the municipality or section
                let settlement = k.and_then(|k| self.settlement(k, 15_000.0));
                let border = k.and_then(|k| borders.iter().rfind(|(_, a)| a.keys.contains(&k)));
                let named = match (settlement, border) {
                    (Some(s), _) => Named::Object(s.id),
                    (None, Some((_, a))) => Named::Object(a.id),
                    (None, None) => Named::Text(name),
                };
                answer.town = Some((named, why));
            }
            None => {
                let whole = |s: &Settlement| s.size <= Size::Hamlet && ring(s);
                if let Some(s) = self.nearest_settlement(whole) {
                    answer.town = Some((Named::Object(s.id), "nearest settlement"));
                } else if let Some(m) = municipality {
                    answer.town = Some((Named::Object(m.id), "municipality"));
                }
            }
        }
        // parts of a town that have an outline with the object in it
        let mut inner: Vec<&Settlement> =
            self.e.settlements_near(self.at, 0.0).into_iter().map(|s| s.1).collect();
        inner.sort_by_key(|s| (s.size, s.id));
        let mut found: Vec<(Role, Named)> =
            inner.into_iter().filter_map(|s| Some((smaller(s.size)?, Named::Object(s.id)))).collect();
        // the one the houses name
        let known = |k: Word| borders.iter().any(|(_, a)| a.keys.contains(&k));
        if let Some(name) = part {
            let k = self.e.words.find(&key(&name));
            let settlement = k.and_then(|k| self.settlement(k, 15_000.0)).filter(|s| ring(s));
            match settlement {
                Some(s) => found.push((smaller(s.size).unwrap_or(Role::Suburb), Named::Object(s.id))),
                None if k.is_none_or(|k| !known(k)) => found.push((Role::Suburb, Named::Text(name))),
                None => {}
            }
        }
        // or the nearest, in a town. A village that people wrote as the town is small enough
        let small = |id: &Id| {
            let named = self.e.settlements.binary_search_by_key(id, |s| s.id);
            named.is_ok_and(|n| self.e.settlements[n].size > Size::Town)
        };
        if found.is_empty()
            && !matches!(&answer.town, Some((Named::Object(id), _)) if small(id))
            && let Some(s) = self.nearest_settlement(ring)
        {
            found.push((smaller(s.size).unwrap_or(Role::Suburb), Named::Object(s.id)));
        }
        let town = answer.town.as_ref().map(|t| t.0.clone());
        for (role, name) in found {
            if Some(&name) != town.as_ref() && !answer.parts.iter().any(|p| p.1 == name) {
                answer.parts.push((role, name));
            }
        }
        answer.parts.sort_by_key(|p| p.0);
    }

    /// What the object is. A settlement is a city if it is large or gives its municipality the name, else a district
    /// of it; borders have the role of their level.
    fn kind(&self, answer: &Answer, borders: &[(Role, &Area)]) -> Kind {
        let tags = &self.thing.tags;
        if self.is_road {
            return Kind::Street;
        }
        if let Some(level) =
            tags.get("admin_level").filter(|_| tags.get("boundary") == Some("administrative"))
        {
            return match level.parse().ok().and_then(|l| country::role(&self.country, l)) {
                Some(Role::Country) => Kind::Country,
                Some(Role::State) => Kind::State,
                Some(Role::County) => Kind::County,
                Some(Role::Municipality | Role::Town) => Kind::City,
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
            Some("suburb" | "borough" | "quarter") => return Kind::District,
            Some("hamlet" | "isolated_dwelling" | "farm" | "neighbourhood" | "locality") => {
                return Kind::Locality;
            }
            Some("county" | "district") => return Kind::County,
            Some("state" | "province" | "region") => return Kind::State,
            Some("country") => return Kind::Country,
            _ => {}
        }
        let nature = ["natural", "waterway", "landuse", "boundary", "geological"];
        let house = !answer.numbers.is_empty() || tags.get("building").is_some();
        if !house && nature.iter().any(|k| tags.get(k).is_some()) { Kind::Other } else { Kind::House }
    }

    /// The nearest settlement with this name.
    fn settlement(&self, name: Word, metres: f64) -> Option<&'a Settlement> {
        let reach = units(self.at, metres);
        let all = self.e.by_name.get(&name)?.iter().map(|n| &self.e.settlements[*n as usize]);
        let near = all.map(|s| (distance2(s.at, self.at), s)).filter(|s| s.0 <= reach * reach);
        near.min_by(|a, b| a.0.total_cmp(&b.0)).map(|s| s.1)
    }

    /// The village or town this is probably in: the nearest, a large one counting as nearer.
    fn nearest_settlement(&self, allowed: impl Fn(&Settlement) -> bool) -> Option<&'a Settlement> {
        let near = self.e.settlements_near(self.at, 15_000.0).into_iter();
        let weighed = near.filter(|(_, s)| allowed(s)).filter_map(|(d, s)| {
            let radius = match s.size {
                Size::City => 6.0,
                Size::Town => 3.0,
                Size::Village => 1.5,
                Size::Suburb => 1.5,
                Size::Quarter => 0.8,
                Size::Hamlet | Size::Neighbourhood => 0.5,
            };
            Some((d / radius, s))
        });
        weighed.min_by(|a, b| a.0.total_cmp(&b.0)).map(|s| s.1)
    }
}

/// How often each text appears, for the numbers in the documentation.
pub type Counts = HashMap<Why, u64>;
