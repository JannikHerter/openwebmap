//! The list of a country's postcodes: a search for one finds the middle of the houses that have it, or of its area.

use std::cmp::Reverse;
use std::collections::BTreeMap;

use crate::country;
use crate::evidence::middle;
use crate::geo::Spot;
use crate::thing::{Id, Shape, Tags, Thing, area_postcode, uses};

/// Of one postcode: how many objects state it, the sum of their places, and how many are in which town.
#[derive(Clone, PartialEq, Eq, Default, Debug)]
struct Sum {
    count: u64,
    x: u64,
    y: u64,
    towns: BTreeMap<String, u64>,
}

/// Which postcodes there are, by country. Counted in whole numbers, so that pieces of the map can be put together in any
/// order, and an edit can be taken out and put in again, with the same result as counting everything anew.
#[derive(Clone, PartialEq, Eq, Default, Debug)]
pub struct Postcodes(BTreeMap<(String, String), Sum>);

/// One of the list.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Postcode<'a> {
    pub country: &'a str,
    pub code: &'a str,
    /// The middle of the objects that state it.
    pub at: Spot,
    /// The town most of them are in, as given to [`Postcodes::add`].
    pub town: Option<&'a str>,
}

impl Postcodes {
    /// Counts an object in the country it is in, if it states a postcode that can be one there. `town`: the name of the town in
    /// its answer, not only what it says itself: often just the houses out in the villages name one.
    pub fn add(&mut self, thing: &Thing, country: &str, town: Option<&str>) {
        let Some((key, at)) = stated(thing, country) else { return };
        let sum = self.0.entry(key).or_default();
        (sum.count, sum.x, sum.y) = (sum.count + 1, sum.x + u64::from(at.x), sum.y + u64::from(at.y));
        if let Some(town) = town {
            *sum.towns.entry(town.to_string()).or_default() += 1;
        }
    }

    /// Takes out an object as it was when it was added, with the same town.
    pub fn remove(&mut self, thing: &Thing, country: &str, town: Option<&str>) {
        let Some((key, at)) = stated(thing, country) else { return };
        let Some(sum) = self.0.get_mut(&key) else { return };
        if sum.count <= 1 {
            self.0.remove(&key);
            return;
        }
        (sum.count, sum.x, sum.y) = (sum.count - 1, sum.x - u64::from(at.x), sum.y - u64::from(at.y));
        let Some(town) = town else { return };
        match sum.towns.get_mut(town) {
            Some(n) if *n > 1 => *n -= 1,
            _ => drop(sum.towns.remove(town)),
        }
    }

    /// Puts another piece's in.
    pub fn merge(&mut self, other: Postcodes) {
        for (key, more) in other.0 {
            let sum = self.0.entry(key).or_default();
            (sum.count, sum.x, sum.y) = (sum.count + more.count, sum.x + more.x, sum.y + more.y);
            for (town, n) in more.towns {
                *sum.towns.entry(town).or_default() += n;
            }
        }
    }

    /// All of them, sorted. Ask `Evidence::ask` about [`Postcode::place`] for the town and what is around.
    pub fn iter(&self) -> impl Iterator<Item = Postcode<'_>> {
        self.0.iter().map(|((country, code), s)| {
            let at = Spot { x: (s.x / s.count) as u32, y: (s.y / s.count) as u32 };
            let town = s.towns.iter().max_by_key(|(name, n)| (**n, Reverse(*name)));
            Postcode { country, code, at, town: town.map(|t| &**t.0) }
        })
    }
}

impl Postcode<'_> {
    /// The postcode as an object that can be asked about.
    pub fn place(&self) -> Thing {
        let tags = [("place", "postcode"), ("postal_code", self.code)];
        let tags = tags.into_iter().chain(self.town.map(|t| ("addr:city", t)));
        Thing { id: Id::Node(0), tags: Tags::new(tags), shape: Shape::Point(self.at) }
    }
}

/// The postcode of an object with an address, or of an area that has its own, and where it is: an area counts as much as one
/// house. (A road's `postal_code` isn't one house's.)
fn stated(thing: &Thing, country: &str) -> Option<((String, String), Spot)> {
    let area = area_postcode(&thing.tags).filter(|_| matches!(thing.shape, Shape::Area(_)));
    let written = area.or(thing.tags.get("addr:postcode").filter(|_| uses(&thing.tags).witness))?;
    let code = country::postcode(country, written.trim())?;
    Some(((country.to_string(), code), middle(&thing.shape)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn house(x: u32, postcode: &str) -> Thing {
        let tags = Tags::new([("addr:housenumber", "1"), ("addr:postcode", postcode)]);
        Thing { id: Id::Node(x.into()), tags, shape: Shape::Point(Spot { x, y: 10 }) }
    }

    #[test]
    fn an_area_of_its_own_is_enough() {
        let corners = [(0, 0), (40, 0), (40, 20), (0, 20), (0, 0)].map(|(x, y)| Spot { x, y });
        let area = |tag: (&str, &str), shape| Thing {
            id: Id::Relation(1),
            tags: Tags::new([("boundary", "postal_code"), tag]),
            shape,
        };
        let mut all = Postcodes::default();
        all.add(&area(("postal_code", "6984"), Shape::Area(vec![corners.to_vec()])), "be", None);
        all.add(&area(("name", "Hotton"), Shape::Area(vec![corners.to_vec()])), "be", None);
        // an outline with a gap is no area
        all.add(&area(("postal_code", "9932"), Shape::Lines(vec![corners[..3].to_vec()])), "be", None);
        let list: Vec<_> = all.iter().map(|p| (p.country, p.code, p.at)).collect();
        assert_eq!(list, [("be", "6984", Spot { x: 20, y: 10 })]);
    }

    #[test]
    fn pieces_and_edits_give_the_same_list() {
        let houses = [house(10, "4790"), house(20, "4790"), house(90, "1111"), house(50, "see website")];
        let mut all = Postcodes::default();
        houses.iter().for_each(|h| all.add(h, "lu", Some("Esch")));
        let list: Vec<_> = all.iter().map(|p| (p.country, p.code, p.at)).collect();
        assert_eq!(list, [("lu", "1111", Spot { x: 90, y: 10 }), ("lu", "4790", Spot { x: 15, y: 10 })]);

        let (mut one, mut two) = (Postcodes::default(), Postcodes::default());
        houses[..1].iter().for_each(|h| one.add(h, "lu", Some("Esch")));
        houses[1..].iter().for_each(|h| two.add(h, "lu", Some("Esch")));
        two.merge(one);
        assert_eq!(two, all);

        let moved = house(70, "4790");
        all.remove(&houses[0], "lu", Some("Esch"));
        all.add(&moved, "lu", Some("Belval"));
        all.remove(&moved, "lu", Some("Belval"));
        all.add(&houses[0], "lu", Some("Esch"));
        assert_eq!(two, all);
        all.remove(&houses[2], "lu", Some("Esch"));
        assert_eq!(all.iter().count(), 1);
    }

    #[test]
    fn its_town_is_that_of_most() {
        let mut all = Postcodes::default();
        let town = |all: &Postcodes| all.iter().next().unwrap().town.map(str::to_string);
        all.add(&house(10, "6830"), "be", None);
        assert_eq!(town(&all), None);
        for name in ["Ucimont", "Bouillon", "Bouillon", "Ucimont"] {
            all.add(&house(10, "6830"), "be", Some(name));
        }
        // as many of both: always the same one
        assert_eq!(town(&all).as_deref(), Some("Bouillon"));
        all.remove(&house(10, "6830"), "be", Some("Bouillon"));
        assert_eq!(town(&all).as_deref(), Some("Ucimont"));
    }
}
