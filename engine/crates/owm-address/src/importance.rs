//! How important a place is, from 0 to 1: how many people want to know about it.
//!
//! The measure is how often its Wikipedia and Wikivoyage articles are read in a year. Most places have no article: their
//! number is guessed from their population or their kind, and no article makes it smaller than that guess.

use crate::thing::Tags;

/// The importance of an object. `views`: what its Wikidata item has in QRank (https://qrank.wmcloud.org, CC0).
pub fn importance(tags: &Tags, views: Option<u64>) -> f64 {
    let views = (views.unwrap_or(0) as f64).min(if is_business(tags) { BUSINESS } else { f64::MAX });
    let views = views.max(from_population(tags)).max(from_kind(tags));
    // ten times the readers is an eighth more: 10 is 0, a hundred million 0.875
    let share = ((libm::log10(views.max(1.0)) - 1.0) / 8.0).clamp(0.0, 1.0);
    // (four digits are more than the guess is good for, and make a small file)
    (share * 10_000.0).round() / 10_000.0
}

/// The article of a shop, an office or a restaurant is mostly the one of its chain or company, so not all of its readers
/// look for this place. **Assumed**: as many as for a small town at most.
const BUSINESS: f64 = 5_000.0;

fn is_business(tags: &Tags) -> bool {
    let shop = tags.get("shop").is_some_and(|v| !matches!(v, "mall" | "department_store"));
    let served = ["restaurant", "fast_food", "cafe", "bar", "pub", "bank", "fuel", "pharmacy", "car_rental"];
    shop || tags.get("office") == Some("company") || tags.get("amenity").is_some_and(|v| served.contains(&v))
}

/// Views grow with the 0.6th power of the population: 1.71 + 0.605 × log10(population), over 1,648 places with both in
/// ten regions of six countries (correlation 0.76). A place whose article nobody linked has probably fewer than most
/// with one: a quarter, which 9 of 10 have at least.
fn from_population(tags: &Tags) -> f64 {
    let people = tags.get("place").and(tags.get("population")).and_then(|p| p.parse::<f64>().ok());
    people
        .filter(|p| *p >= 1.0)
        .map_or(0.0, |p| 0.25 * libm::pow(10.0, 1.71 + 0.605 * libm::log10(p).min(7.5)))
}

/// What 9 of 10 objects of a kind have at least, of those with an article in the same ten regions. Kinds that aren't
/// here are looked for by name only, or near where one is: they have none.
const KINDS: [(&str, &str, f64); 26] = [
    ("place", "city", 200_000.0),
    ("place", "town", 8_000.0),
    ("place", "borough", 1_500.0),
    ("place", "suburb", 1_200.0),
    ("place", "municipality", 1_200.0),
    ("place", "quarter", 400.0),
    ("place", "village", 340.0),
    ("place", "isolated_dwelling", 70.0),
    ("place", "farm", 60.0),
    ("place", "locality", 60.0),
    ("place", "hamlet", 45.0),
    ("place", "neighbourhood", 35.0),
    ("aeroway", "aerodrome", 280.0),
    ("leisure", "stadium", 490.0),
    ("leisure", "nature_reserve", 50.0),
    ("amenity", "hospital", 110.0),
    ("amenity", "university", 60.0),
    ("amenity", "theatre", 70.0),
    ("shop", "mall", 65.0),
    ("tourism", "alpine_hut", 330.0),
    ("historic", "castle", 40.0),
    ("railway", "station", 30.0),
    ("natural", "valley", 30.0),
    ("waterway", "river", 700.0),
    ("waterway", "stream", 30.0),
    ("natural", "peak", 15.0),
];

/// The same for borders, by their level: country, state, county, municipality.
const BORDERS: [(&str, f64); 6] =
    [("2", 1_000_000.0), ("4", 15_000.0), ("6", 800.0), ("7", 2_600.0), ("8", 2_300.0), ("9", 590.0)];

/// Streets between a house and a hamlet. **Assumed**: only a few have an article, and those are the famous ones.
const STREET: f64 = 25.0;

fn from_kind(tags: &Tags) -> f64 {
    let kinds = KINDS.iter().filter(|(key, value, _)| tags.get(key) == Some(value)).map(|k| k.2);
    let level = tags.get("admin_level").filter(|_| tags.get("boundary") == Some("administrative"));
    let border = BORDERS.iter().find(|b| Some(b.0) == level).map(|b| b.1);
    let street = crate::thing::uses(tags).road.then_some(STREET);
    kinds.chain(border).chain(street).fold(0.0, f64::max)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(tags: &[(&str, &str)], views: Option<u64>) -> f64 {
        importance(&Tags::new(tags.iter().copied()), views)
    }

    #[test]
    fn from_large_to_small() {
        let falling = [
            of(&[("boundary", "administrative"), ("admin_level", "2")], Some(4_600_000)),
            of(&[("place", "city")], Some(727_000)),
            of(&[("place", "town"), ("population", "12000")], None),
            of(&[("place", "village"), ("population", "4000")], None),
            of(&[("place", "village"), ("population", "300")], None),
            of(&[("place", "hamlet")], None),
            of(&[("highway", "residential"), ("name", "Hauptstraße")], None),
            of(&[("building", "yes")], None),
        ];
        assert!(falling.windows(2).all(|w| w[0] > w[1]), "{falling:?}");
        assert_eq!(falling[7], 0.0);
    }

    #[test]
    fn an_article_only_adds() {
        let sight = [("tourism", "attraction")];
        assert!(of(&sight, Some(1_700_000)) > of(&[("place", "town")], None));
        assert!(of(&[("shop", "supermarket")], Some(540_000)) < of(&[("shop", "mall")], Some(540_000)));
        assert_eq!(of(&[("place", "village")], Some(0)), of(&[("place", "village")], None));
        assert_eq!(
            of(&[("place", "village"), ("population", "ca. 300")], None),
            of(&[("place", "village")], None)
        );
    }
}
