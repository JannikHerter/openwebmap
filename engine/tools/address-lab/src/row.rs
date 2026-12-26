//! An answer as the judge sees it, whoever gave it: Photon's dump or our rules.

use std::collections::HashMap;
use std::io::{self, BufRead};

use owm_address::answer::numbers;
use owm_address::country::Role;
use owm_address::geo::Spot;
use owm_address::thing::{Id, Tags, Thing, uses};
use owm_address::{Answer, Named};
use owm_living::cell::World;
use owm_living::model::Pos;
use serde_json::Value;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Sort {
    /// Has a house number.
    House,
    /// Has a name or a kind, but no number: a shop, a bus stop.
    Poi,
    Street,
    Other,
}

/// The fields of Photon's address, in the order from small to large. "other" holds names without a role.
pub const FIELDS: [&str; 8] =
    ["street", "neighbourhood", "suburb", "city", "county", "state", "other", "district"];
pub const STREET: usize = 0;
pub const CITY: usize = 3;

#[derive(Clone, Debug)]
pub struct Row {
    pub id: String,
    pub sort: Sort,
    pub at: Spot,
    pub country: String,
    pub number: Option<String>,
    pub postcode: Option<String>,
    /// The names of each of [`FIELDS`], in all languages.
    pub parts: [Vec<String>; 8],
    /// The places smaller than a county, one by one: the field, and its names in all languages.
    pub places: Vec<(usize, Vec<String>)>,
}

impl Row {
    /// Everything it says, to sort by.
    pub fn content(&self) -> impl Ord + '_ {
        (&self.number, &self.postcode, &self.parts, &self.country, (self.at.x, self.at.y))
    }
}

/// What the map says an object is. Not what the dump makes of it: that is an answer too. Places, borders, land and water are
/// `Other` and not asked about, nor is a line of `addr:interpolation`.
pub fn sort(tags: &Tags) -> Sort {
    let has = |keys: &[&str]| keys.iter().any(|k| tags.get(k).is_some());
    let green = ["park", "garden", "nature_reserve", "common"];
    if has(&["addr:interpolation"]) {
        Sort::Other
    } else if !numbers(tags).is_empty() {
        Sort::House
    } else if uses(tags).road {
        Sort::Street
    } else if has(&["place", "boundary", "landuse", "natural", "waterway", "geological"])
        || tags.get("leisure").is_some_and(|v| green.contains(&v))
    {
        Sort::Other
    } else {
        Sort::Poi
    }
}

/// The fields of [`Row::places`]: counties and states are often named after a town.
const SMALL: [usize; 5] = [1, 2, CITY, 6, 7];

pub fn spot(lon: f64, lat: f64) -> Spot {
    let w = World::from(Pos { lon: (lon * 1e7).round() as i32, lat: (lat * 1e7).round() as i32 });
    Spot { x: w.x, y: w.y }
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string)
}

/// Reads a dump of Photon (JSON lines), calls `each` with every row that is an OSM object.
pub fn read_dump(from: impl BufRead, mut each: impl FnMut(Row, &Value)) -> io::Result<()> {
    for line in from.lines() {
        let line = line?;
        let line: Value = serde_json::from_str(&line)?;
        if line["type"] != "Place" {
            continue;
        }
        let one = [line["content"].clone()];
        for c in line["content"].as_array().map_or(&one[..], |list| &list[..]) {
            let Some(id) = c["object_id"].as_i64() else { continue };
            let number = text(&c["housenumber"]);
            let sort = match c["address_type"].as_str() {
                Some("street") => Sort::Street,
                Some("house") if number.is_some() => Sort::House,
                Some("house") => Sort::Poi,
                _ => Sort::Other,
            };
            let mut parts: [Vec<String>; 8] = Default::default();
            let mut add = |key: &str, value: &Value| {
                let base = key.split(':').next().unwrap_or(key);
                if let Some(at) = FIELDS.iter().position(|f| *f == base) {
                    match value {
                        Value::Array(list) => parts[at].extend(list.iter().filter_map(text)),
                        value => parts[at].extend(text(value)),
                    }
                }
            };
            for (key, value) in c["address"].as_object().into_iter().flatten() {
                add(key, value);
            }
            // a street's own name is the street of its address
            if sort == Sort::Street {
                for (key, value) in c["name"].as_object().into_iter().flatten() {
                    if key.starts_with("name") || key == "alt_name" {
                        add("street", value);
                    }
                }
            }
            let at = &c["centroid"];
            let (Some(lon), Some(lat)) = (at[0].as_f64(), at[1].as_f64()) else { continue };
            // a field is one place; what "other" has can be several, and the dump gets the benefit of the doubt
            let places =
                SMALL.map(|f| (f, parts[f].clone())).into_iter().filter(|p| !p.1.is_empty()).collect();
            let row = Row {
                id: format!("{}{id}", c["object_type"].as_str().unwrap_or("?")),
                sort,
                at: spot(lon, lat),
                country: text(&c["country_code"]).unwrap_or_default(),
                number,
                postcode: text(&c["postcode"]),
                parts,
                places,
            };
            each(row, c);
        }
    }
    Ok(())
}

/// Our answer in the same form: the names of each object in all languages, as the dump has them. It has no old or short
/// ones, so those don't count here either.
pub fn ours(theirs: &Row, thing: &Thing, answer: &Answer, by_id: &HashMap<Id, &Thing>) -> Row {
    let names = |id: &Id| by_id.get(id).map_or(Vec::new(), |t| shown(&t.tags));
    let named = |n: &Named| match n {
        Named::Object(id) => names(id),
        Named::Text(text) => vec![text.clone()],
    };
    let mut parts: [Vec<String>; 8] = Default::default();
    if theirs.sort == Sort::Street {
        parts[STREET] = names(&thing.id);
    } else if let Some((street, _)) = &answer.street {
        parts[STREET].push(street.name.clone());
        parts[STREET].extend(street.road.iter().flat_map(names));
    }
    let mut places = Vec::new();
    if let Some((town, _)) = &answer.town {
        parts[CITY] = named(town);
        places.push((CITY, named(town)));
    }
    for (role, n) in &answer.parts {
        let field = match role {
            Role::Country => continue,
            Role::State => 5,
            Role::County => 4,
            Role::Municipality | Role::Section => 6,
            Role::Suburb => 2,
            Role::Neighbourhood => 1,
        };
        parts[field].extend(named(n));
        if SMALL.contains(&field) {
            places.push((field, named(n)));
        }
    }
    Row {
        number: answer.numbers.first().cloned(),
        postcode: answer.postcode.as_ref().map(|p| p.0.clone()),
        country: answer.country.clone(),
        parts,
        places,
        ..theirs.clone()
    }
}

/// The names an object is shown with.
pub fn shown(tags: &Tags) -> Vec<String> {
    let names = tags.iter().filter(|(k, _)| is_shown(k)).map(|(_, v)| v.to_string());
    // (of a road the suffix is no part of its name)
    names.chain(tags.full_name().filter(|_| tags.get("highway").is_none())).collect()
}

/// `name` and `name:<language>`.
fn is_shown(tag: &str) -> bool {
    tag == "name" || tag.strip_prefix("name:").is_some_and(|l| l.len() <= 3)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_map_says_what_an_object_is() {
        let is = |tags: &[(&str, &str)]| sort(&Tags::new(tags.iter().copied()));
        assert_eq!(is(&[("place", "farm"), ("name", "Hof"), ("addr:housenumber", "7")]), Sort::House);
        assert_eq!(is(&[("highway", "residential"), ("name", "Weg")]), Sort::Street);
        assert_eq!(is(&[("highway", "bus_stop"), ("name", "Weg")]), Sort::Poi);
        assert_eq!(is(&[("shop", "bakery")]), Sort::Poi);
        assert_eq!(is(&[("natural", "wood"), ("name", "Tann")]), Sort::Other);
        assert_eq!(is(&[("addr:interpolation", "odd"), ("addr:housenumber", "1-9")]), Sort::Other);
    }
}
