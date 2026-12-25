//! The places of postcodes: in the middle of the houses that have one, and of its area if that is on the map.
//!
//! Kept as sums in whole numbers, so that a house can be taken out again, and the order never matters.

use owm_address::geo::{Bounds, Spot, units};
use owm_address::postcodes::Postcodes;
use owm_address::thing::{Shape, Tags, Thing};
use owm_living::cell::World;
use owm_living::model::Pos;

/// Country and postcode.
pub type Key = (String, String);

/// Where a postcode is stated: at a house, or for a whole area.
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

/// The postcode an object says it has, if it can be one in its country, and where.
pub fn stated(thing: &Thing, country: &str) -> Option<(Key, Place)> {
    let mut one = Postcodes::default();
    one.add(thing, country);
    let area = thing.bounds().filter(|_| is_area(&thing.tags) && matches!(thing.shape, Shape::Area(_)));
    let size = area.map_or([0; 2], |b| [b.max.x - b.min.x, b.max.y - b.min.y]);
    one.iter().next().map(|(country, code, at)| ((country.into(), code.into()), Place { at, size }))
}

/// The houses of a postcode: their number, and the sums of their positions and of the squares of those.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct Sum {
    pub count: u64,
    pub x: u64,
    pub y: u64,
    pub xx: u128,
    pub yy: u128,
}

impl Sum {
    /// An area counts like one house, with the squares it would have if one stood everywhere in it.
    pub fn add(&mut self, Place { at, size }: Place) {
        let (x, y) = (at.x as u64, at.y as u64);
        let [xx, yy] =
            [(x, size[0]), (y, size[1])].map(|(v, size)| (v as u128).pow(2) + (size as u128).pow(2) / 12);
        self.join(&Sum { count: 1, x, y, xx, yy });
    }

    /// Takes one out. If it was added to another sum, that is right once the two are joined.
    pub fn remove(&mut self, place: Place) {
        let mut one = Sum::default();
        one.add(place);
        self.join(&Sum {
            count: one.count.wrapping_neg(),
            x: one.x.wrapping_neg(),
            y: one.y.wrapping_neg(),
            xx: one.xx.wrapping_neg(),
            yy: one.yy.wrapping_neg(),
        });
    }

    pub fn join(&mut self, other: &Sum) {
        for (sum, more) in [(&mut self.count, other.count), (&mut self.x, other.x), (&mut self.y, other.y)] {
            *sum = sum.wrapping_add(more);
        }
        (self.xx, self.yy) = (self.xx.wrapping_add(other.xx), self.yy.wrapping_add(other.yy));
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

    #[test]
    fn a_house_can_be_taken_out_again() {
        let at = |x: u32, y: u32| Spot { x: 2_200_000_000 + x, y: 1_400_000_000 + y };
        let house = |x, y| Place { at: at(x, y), size: [0; 2] };
        let mut sum = Sum::default();
        [house(0, 0), house(200_000, 0), house(200_000, 90_000), house(0, 90_000)]
            .into_iter()
            .for_each(|p| sum.add(p));
        assert_eq!(sum.middle(), Some(at(100_000, 45_000)));
        let b = sum.bounds().unwrap();
        assert_eq!(
            (b.min, b.max.x - b.min.x),
            (Spot { x: at(0, 0).x - 100_000, y: at(0, 0).y - 45_000 }, 400_000)
        );
        let before = sum;
        let area = Place { at: at(7, 9), size: [3000, 70] };
        sum.add(area);
        sum.remove(area);
        assert_eq!(sum, before);
        assert_eq!(Sum::default().middle(), None);
    }

    #[test]
    fn one_house_has_a_box_too() {
        let mut sum = Sum::default();
        let at = Spot { x: 2_200_000_000, y: 1_400_000_000 };
        sum.add(Place { at, size: [0; 2] });
        let b = sum.bounds().unwrap();
        assert!(b.max.x - b.min.x > 10_000 && b.max.y > b.min.y);
        let (a, c) = (position(b.min), position(b.max));
        assert!(a.lon < c.lon && a.lat > c.lat);
        // and an area of its own about the size it has
        let mut sum = Sum::default();
        sum.add(Place { at, size: [600_000, 400_000] });
        let b = sum.bounds().unwrap();
        assert_eq!([(b.max.x - b.min.x) / 10_000, (b.max.y - b.min.y) / 10_000], [69, 46]);
    }
}
