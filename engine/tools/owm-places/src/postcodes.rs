//! The places of postcodes: in the middle of the houses that have one, and of its area if that is on the map.
//!
//! Kept as sums in whole numbers, so that a house can be taken out again, and the order never matters.

use std::collections::BTreeMap;
use std::collections::btree_map::Entry;

use owm_address::Answer;
use owm_address::Named;
use owm_address::answer::Kind;
use owm_address::geo::{Bounds, Spot, units};
use owm_address::postcodes::Home;
use owm_address::thing::{Shape, Tags, Thing};
use owm_living::cell::World;
use owm_living::model::Pos;

/// Country and postcode.
pub type Key = (String, String);

/// A town as its houses name it, in its country.
pub type Town = (String, Named);

/// The town whose postcode a house or a road gets that has none: those that `owm_address::postcodes::fill` fills. It is done
/// when a record is written out, because the postcode of a town can change with an edit far away.
pub fn silent(answer: &Answer) -> Option<Town> {
    let on_a_letter = matches!(answer.kind, Kind::House | Kind::Street);
    let town = Some(answer).filter(|a| on_a_letter && a.postcode.is_none()).and_then(|a| Home::of(a).town)?;
    Some((answer.country.clone(), town))
}

fn bump<K: Ord>(counts: &mut BTreeMap<K, u64>, key: K, by: u64) {
    match counts.entry(key) {
        Entry::Vacant(e) if by > 0 => drop(e.insert(by)),
        Entry::Occupied(mut e) => {
            *e.get_mut() = e.get().wrapping_add(by);
            if *e.get() == 0 {
                e.remove();
            }
        }
        _ => {}
    }
}

/// What a town's houses say about its postcode. Without those that are zero, and it can be joined as [`Sum`].
#[derive(Clone, Default, PartialEq, Eq, Debug)]
pub struct TownSum {
    /// How many have which.
    pub codes: BTreeMap<String, u64>,
    /// By piece: how many records have none.
    pub silent: BTreeMap<u64, u64>,
}

impl TownSum {
    pub fn has(&mut self, code: &str, by: i64) {
        bump(&mut self.codes, code.to_owned(), by as u64);
    }

    pub fn lacks(&mut self, piece: u64, by: i64) {
        bump(&mut self.silent, piece, by as u64);
    }

    pub fn join(&mut self, other: TownSum) {
        other.codes.into_iter().for_each(|(code, n)| bump(&mut self.codes, code, n));
        other.silent.into_iter().for_each(|(piece, n)| bump(&mut self.silent, piece, n));
    }

    /// The postcode that those without one get.
    pub fn code(&self) -> Option<&str> {
        owm_address::postcodes::town_code(&self.codes.iter().map(|(code, n)| (&**code, *n)).collect())
    }
}

/// Where a postcode is: at a house, or in a whole area.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Place {
    pub at: Spot,
    /// Of the area, east to west and north to south. A house has none.
    pub size: [u32; 2],
}

/// Whether it is an area with a postcode of its own.
pub fn is_area(tags: &Tags) -> bool {
    tags.get("boundary") == Some("postal_code")
}

/// The postcode an object is counted for.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Stated {
    pub key: Key,
    pub place: Place,
    pub home: Home,
}

/// The postcode an object is counted for, where, and in which town: that of an address, whoever says it, and that of an
/// area.
pub fn stated(thing: &Thing, answer: &Answer) -> Option<Stated> {
    let (code, at) = owm_address::postcodes::counted(thing, answer)?;
    let area = thing.bounds().filter(|_| is_area(&thing.tags) && matches!(thing.shape, Shape::Area(_)));
    let size = area.map_or([0; 2], |b| [b.max.x - b.min.x, b.max.y - b.min.y]);
    Some(Stated { key: (answer.country.clone(), code), place: Place { at, size }, home: Home::of(answer) })
}

/// The houses of a postcode: their number, the sums of their positions and of the squares of those, and how many are in
/// which town.
#[derive(Clone, Default, PartialEq, Eq, Debug)]
pub struct Sum {
    pub count: u64,
    pub x: u64,
    pub y: u64,
    pub xx: u128,
    pub yy: u128,
    /// Without those that are zero.
    pub homes: BTreeMap<Home, u64>,
}

impl Sum {
    /// An area counts like one house, with the squares it would have if one stood everywhere in it.
    pub fn add(&mut self, one: &Stated) {
        self.count(one, 1);
    }

    /// Takes one out. If it was added to another sum, that is right once the two are joined.
    pub fn remove(&mut self, one: &Stated) {
        self.count(one, -1);
    }

    fn count(&mut self, Stated { place: Place { at, size }, home, .. }: &Stated, by: i64) {
        let square = |v: u32, size: u32| {
            ((v as u128).pow(2) + (size as u128).pow(2) / 12).wrapping_mul(by as i128 as u128)
        };
        let [count, x, y] = [1, at.x as u64, at.y as u64].map(|v| v.wrapping_mul(by as u64));
        let (xx, yy) = (square(at.x, size[0]), square(at.y, size[1]));
        self.join(&Sum { count, x, y, xx, yy, homes: [(home.clone(), count)].into() });
    }

    pub fn join(&mut self, other: &Sum) {
        for (sum, more) in [(&mut self.count, other.count), (&mut self.x, other.x), (&mut self.y, other.y)] {
            *sum = sum.wrapping_add(more);
        }
        (self.xx, self.yy) = (self.xx.wrapping_add(other.xx), self.yy.wrapping_add(other.yy));
        for (home, more) in &other.homes {
            let sum = self.homes.entry(home.clone()).or_default();
            *sum = sum.wrapping_add(*more);
            if *sum == 0 {
                self.homes.remove(home);
            }
        }
    }

    pub fn middle(&self) -> Option<Spot> {
        (self.count > 0).then(|| Spot { x: (self.x / self.count) as u32, y: (self.y / self.count) as u32 })
    }

    /// A box with most of the houses: twice their standard deviation to each side, and at least 100 m.
    pub fn bounds(&self) -> Option<Bounds> {
        let at = self.middle()?;
        let n = self.count as u128;
        let wide = |sum: u64, squares: u128| {
            let deviation = (n * squares - sum as u128 * sum as u128).isqrt() / n;
            (2 * deviation).max(units(at, 100.0) as u128).min(u32::MAX as u128) as u32
        };
        let (x, y) = (wide(self.x, self.xx), wide(self.y, self.yy));
        Some(Bounds {
            min: Spot { x: at.x.saturating_sub(x), y: at.y.saturating_sub(y) },
            max: Spot { x: at.x.saturating_add(x), y: at.y.saturating_add(y) },
        })
    }
}

pub fn position(at: Spot) -> Pos {
    World { x: at.x, y: at.y }.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use owm_address::Named;

    fn one(at: Spot, size: [u32; 2], town: &str) -> Stated {
        let home = Home { town: Some(Named::Text(town.into())), parts: vec![] };
        Stated { key: Key::default(), place: Place { at, size }, home }
    }

    #[test]
    fn a_house_can_be_taken_out_again() {
        let at = |x: u32, y: u32| Spot { x: 2_200_000_000 + x, y: 1_400_000_000 + y };
        let house = |x, y| one(at(x, y), [0; 2], "Ort");
        let mut sum = Sum::default();
        [house(0, 0), house(200_000, 0), house(200_000, 90_000), house(0, 90_000)]
            .into_iter()
            .for_each(|p| sum.add(&p));
        assert_eq!(sum.middle(), Some(at(100_000, 45_000)));
        let b = sum.bounds().unwrap();
        assert_eq!(
            (b.min, b.max.x - b.min.x),
            (Spot { x: at(0, 0).x - 100_000, y: at(0, 0).y - 45_000 }, 400_000)
        );
        let before = sum.clone();
        let area = one(at(7, 9), [3000, 70], "Dorf");
        sum.add(&area);
        // (as an update does it)
        let mut change = Sum::default();
        change.remove(&area);
        sum.join(&change);
        assert_eq!(sum, before);
        assert_eq!(Sum::default().middle(), None);
    }

    #[test]
    fn one_house_has_a_box_too() {
        let mut sum = Sum::default();
        let at = Spot { x: 2_200_000_000, y: 1_400_000_000 };
        sum.add(&one(at, [0; 2], "Ort"));
        let b = sum.bounds().unwrap();
        assert!(b.max.x - b.min.x > 10_000 && b.max.y > b.min.y);
        let (a, c) = (position(b.min), position(b.max));
        assert!(a.lon < c.lon && a.lat > c.lat);
        // and an area of its own about the size it has
        let mut sum = Sum::default();
        sum.add(&one(at, [600_000, 400_000], "Ort"));
        let b = sum.bounds().unwrap();
        assert_eq!([(b.max.x - b.min.x) / 10_000, (b.max.y - b.min.y) / 10_000], [69, 46]);
    }

    /// [`silent`] says of which town `fill` takes the postcode. Should they ever differ, a house would get a wrong one or none.
    #[test]
    fn the_silent_are_those_that_are_filled() {
        use owm_address::postcodes::{Towns, fill};
        use owm_address::thing::Id;
        let kinds = [
            Kind::House,
            Kind::Street,
            Kind::Locality,
            Kind::District,
            Kind::City,
            Kind::County,
            Kind::State,
            Kind::Country,
            Kind::Other,
        ];
        let (text, place) = (Named::Text("Nykøbing F".into()), Id::Node(1));
        let towns = [("dk", text.clone()), ("dk", Named::Object(place)), ("de", text.clone())];
        // each town has a postcode that no other has
        let towns: Vec<Town> = towns.into_iter().map(|(c, t)| (c.into(), t)).collect();
        let codes: Towns = towns.iter().cloned().zip(["1", "2", "3"].map(String::from)).collect();
        let mut filled = 0;
        for kind in kinds {
            for country in ["dk", "de", "fr"] {
                for (town, town_place) in
                    [(None, None), (Some(text.clone()), None), (Some(text.clone()), Some(place))]
                {
                    for postcode in [None, Some(("9".to_owned(), "own"))] {
                        let before = Answer {
                            kind,
                            country: country.into(),
                            town: town.clone().map(|t| (t, "own")),
                            town_place,
                            postcode,
                            ..Answer::default()
                        };
                        let mut after = before.clone();
                        fill(&mut after, &codes);
                        let given = silent(&before).and_then(|town| codes.get(&town).cloned());
                        filled += given.is_some() as usize;
                        let expected = given.or(before.postcode.map(|p| p.0));
                        assert_eq!(after.postcode.map(|p| p.0), expected, "{kind:?} in {country}");
                    }
                }
            }
        }
        assert_eq!(filled, 2 * 3, "houses and streets: two forms in Denmark, one in Germany");
    }
}
