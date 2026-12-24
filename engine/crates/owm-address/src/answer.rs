//! The rules: from what is known around an object to its address.

use std::cell::OnceCell;
use std::collections::HashMap;

use crate::country::{self, Role};
use crate::evidence::{Area, Evidence, Settlement, Size, Witness, Word, middle};
use crate::geo::{Spot, distance2, inside, line_distance2, metres_per_unit, units};
use crate::names::key;
use crate::thing::{Id, Shape, Thing, uses};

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

#[derive(Clone, PartialEq, Eq, Default, Debug)]
pub struct Answer {
    pub country: String,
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
    /// How much farther away than a house's street another street has to be to be believed less.
    pub house_ahead: f64,
    /// How much of the distance to its centre counts for a house the object is in.
    pub inside_share: f64,
}

impl Default for Rules {
    fn default() -> Rules {
        Rules { asked: 5, house_ahead: 10.0, inside_share: 0.0 }
    }
}

/// The value most witnesses give, the near ones counting more. Same weight: the one that sorts first.
fn vote<T: Ord + Copy>(votes: impl Iterator<Item = (f64, T)>) -> Option<T> {
    let mut sums: Vec<(T, f64)> = Vec::new();
    for (metres, value) in votes {
        let weight = 1.0 / (metres + 10.0);
        match sums.iter_mut().find(|s| s.0 == value) {
            Some(s) => s.1 += weight,
            None => sums.push((value, weight)),
        }
    }
    sums.into_iter().max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0))).map(|s| s.0)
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
        let town = case.town(&street_keys);
        case.places(&mut answer, town, &parts);
        Some(answer)
    }
}

impl<'a> Case<'a> {
    fn near(&self, step: usize) -> &[(f64, &'a Witness)] {
        self.near[step].get_or_init(|| self.witnesses(STEPS[step]))
    }

    /// The witnesses that can speak for the object; for a road, by their distance to its line.
    fn witnesses(&self, reach: f64) -> Vec<(f64, &'a Witness)> {
        if let (true, Shape::Line(line)) = (self.is_road, &self.thing.shape) {
            let long = line.iter().map(|p| distance2(*p, self.at)).fold(0.0, f64::max).sqrt() * self.metres;
            let mut near: Vec<(f64, &Witness)> = self
                .e
                .witnesses_near(self.at, reach + long.min(5000.0), 1.0)
                .into_iter()
                .map(|(_, w)| (line_distance2(w.at, line).sqrt() * self.metres, w))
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
        let says = |w: &Witness| w.street.or(w.place);
        let house = (0..STEPS.len()).find_map(|s| self.near(s).iter().find_map(|(d, w)| Some((*d, says(w)?))));
        if let Some((0.0, name)) = house {
            return Some((self.named_road(&text(name)), "same building"));
        }
        // a house number without a street is one of its place (villages without street names), not of the next road
        let road = STEPS.iter().find_map(|reach| self.e.roads_near(self.at, *reach).into_iter().next());
        let road = road.map(|(d, r)| (d * self.metres, r));
        match (house, road) {
            (Some((d, name)), Some((near, _))) if d < near + self.rules.house_ahead => {
                Some((self.named_road(&text(name)), "neighbour"))
            }
            (_, Some((_, r))) => Some((Street { name: text(r.name), road: Some(r.id) }, "nearest road")),
            (Some((_, name)), None) => Some((self.named_road(&text(name)), "neighbour")),
            (None, None) => None,
        }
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

    /// What the witnesses on the same street say; and if there are none, those next to the object.
    fn asked(&self, street: &[Word], says: impl Fn(&Witness) -> Option<Word>) -> Option<(Word, Why)> {
        let said = |(d, w): &(f64, &Witness)| Some((*d, says(w)?));
        let on_street = |w: &Witness| w.street_key.is_some_and(|k| street.contains(&k));
        // as many as there are to ask, from as near as they can be found
        let first = |same_street: bool, steps: usize| {
            let mut found = Vec::new();
            for step in 0..steps {
                let near = self.near(step).iter().filter(|(_, w)| !same_street || on_street(w));
                found = near.filter_map(said).take(self.rules.asked).collect();
                if found.len() == self.rules.asked {
                    break;
                }
            }
            vote(found.into_iter())
        };
        if !street.is_empty() {
            if let Some(value) = first(true, 3) {
                return Some((value, "same street"));
            }
        }
        first(false, 2).map(|v| (v, "neighbours"))
    }

    fn postcode(&self, street: &[Word], around: &[&Area]) -> Option<(String, Why)> {
        let valid = |text: &str| country::postcode(&self.country, text);
        let word = |w: Word| valid(self.e.words.text(w));
        if let Some(own) = self.own(&["addr:postcode", "postal_code"]).and_then(valid) {
            return Some((own, "own"));
        }
        let asked = self.asked(street, |w| w.postcode.filter(|p| word(*p).is_some()));
        if let Some((code, why)) = asked {
            return Some((word(code)?, why));
        }
        around.iter().find_map(|a| word(a.postcode?)).map(|p| (p, "postcode area"))
    }

    /// The town as it is written in addresses here.
    fn town(&self, street: &[Word]) -> Option<(String, Why)> {
        if let Some(own) = self.own(&["addr:city", "addr:town", "addr:village", "addr:hamlet"]) {
            return Some((own.to_string(), "own"));
        }
        self.asked(street, |w| w.town).map(|(w, why)| (self.e.words.text(w).to_string(), why))
    }

    /// Fills in the town and the places around, given what people write as the town.
    fn places(&self, answer: &mut Answer, town: Option<(String, Why)>, borders: &[(Role, &'a Area)]) {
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
                if let Some(s) = self.nearest_settlement(ring) {
                    answer.town = Some((Named::Object(s.id), "nearest settlement"));
                } else if let Some(m) = municipality {
                    answer.town = Some((Named::Object(m.id), "municipality"));
                }
            }
        }
        // parts of a town that have an outline with the object in it
        let mut inner: Vec<&Settlement> = self.e.settlements_near(self.at, 0.0).into_iter().map(|s| s.1).collect();
        inner.sort_by_key(|s| (s.size, s.id));
        for s in inner {
            let role = match s.size {
                Size::Suburb => Role::Suburb,
                Size::Quarter | Size::Neighbourhood => Role::Neighbourhood,
                _ => continue,
            };
            answer.parts.push((role, Named::Object(s.id)));
        }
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
                Size::Hamlet => 0.5,
                _ => return None,
            };
            Some((d / radius, s))
        });
        weighed.min_by(|a, b| a.0.total_cmp(&b.0)).map(|s| s.1)
    }
}

/// How often each text appears, for the numbers in the documentation.
pub type Counts = HashMap<Why, u64>;
