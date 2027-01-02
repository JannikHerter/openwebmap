//! The list of a country's postcodes: a search for one finds the middle of the houses that have it, or of its area.

use std::collections::BTreeMap;

use crate::country;
use crate::evidence::middle;
use crate::geo::Spot;
use crate::thing::{Shape, Tags, Thing, area_postcode, uses};

/// Of one postcode: how many objects state it, and the sum of their places.
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
struct Sum {
    count: u64,
    x: u64,
    y: u64,
}

/// Which postcodes there are, by country. Counted in whole numbers, so that pieces of the map can be put together in any
/// order, and an edit can be taken out and put in again, with the same result as counting everything anew.
#[derive(Clone, PartialEq, Eq, Default, Debug)]
pub struct Postcodes(BTreeMap<(String, String), Sum>);

impl Postcodes {
    /// Counts an object in the country it is in, if it states a postcode that can be one there.
    pub fn add(&mut self, thing: &Thing, country: &str) {
        let Some((key, at)) = stated(thing, country) else { return };
        let sum = self.0.entry(key).or_default();
        *sum = Sum { count: sum.count + 1, x: sum.x + u64::from(at.x), y: sum.y + u64::from(at.y) };
    }

    /// Takes out an object as it was when it was added.
    pub fn remove(&mut self, thing: &Thing, country: &str) {
        let Some((key, at)) = stated(thing, country) else { return };
        let Some(sum) = self.0.get_mut(&key) else { return };
        if sum.count <= 1 {
            self.0.remove(&key);
        } else {
            *sum = Sum { count: sum.count - 1, x: sum.x - u64::from(at.x), y: sum.y - u64::from(at.y) };
        }
    }

    /// Puts another piece's in.
    pub fn merge(&mut self, other: Postcodes) {
        for (key, more) in other.0 {
            let sum = self.0.entry(key).or_default();
            *sum = Sum { count: sum.count + more.count, x: sum.x + more.x, y: sum.y + more.y };
        }
    }

    /// Country, postcode and its middle, sorted. Ask `Evidence::ask` about [`place`] there for the town and what is around.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &str, Spot)> {
        let middle = |s: &Sum| Spot { x: (s.x / s.count) as u32, y: (s.y / s.count) as u32 };
        self.0.iter().map(move |((country, code), s)| (&**country, &**code, middle(s)))
    }
}

/// A postcode as an object that can be asked about.
pub fn place(postcode: &str, at: Spot) -> Thing {
    let tags = Tags::new([("place", "postcode"), ("postal_code", postcode)]);
    Thing { id: crate::thing::Id::Node(0), tags, shape: Shape::Point(at) }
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
    use crate::thing::Id;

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
        all.add(&area(("postal_code", "6984"), Shape::Area(vec![corners.to_vec()])), "be");
        all.add(&area(("name", "Hotton"), Shape::Area(vec![corners.to_vec()])), "be");
        // an outline with a gap is no area
        all.add(&area(("postal_code", "9932"), Shape::Lines(vec![corners[..3].to_vec()])), "be");
        assert_eq!(all.iter().collect::<Vec<_>>(), [("be", "6984", Spot { x: 20, y: 10 })]);
    }

    #[test]
    fn pieces_and_edits_give_the_same_list() {
        let houses = [house(10, "4790"), house(20, "4790"), house(90, "1111"), house(50, "see website")];
        let mut all = Postcodes::default();
        houses.iter().for_each(|h| all.add(h, "lu"));
        let list: Vec<_> = all.iter().collect();
        assert_eq!(list, [("lu", "1111", Spot { x: 90, y: 10 }), ("lu", "4790", Spot { x: 15, y: 10 })]);

        let (mut one, mut two) = (Postcodes::default(), Postcodes::default());
        houses[..1].iter().for_each(|h| one.add(h, "lu"));
        houses[1..].iter().for_each(|h| two.add(h, "lu"));
        two.merge(one);
        assert_eq!(two, all);

        let moved = house(70, "4790");
        all.remove(&houses[0], "lu");
        all.add(&moved, "lu");
        all.remove(&moved, "lu");
        all.add(&houses[0], "lu");
        assert_eq!(two, all);
        all.remove(&houses[2], "lu");
        assert_eq!(all.iter().count(), 1);
    }
}
