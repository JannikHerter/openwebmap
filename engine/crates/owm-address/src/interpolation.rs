//! House numbers that are on the map only as a line from one house to another: `addr:interpolation`
//! (https://wiki.openstreetmap.org/wiki/Addresses#Interpolation).

use std::collections::HashMap;

use crate::answer::split_numbers;
use crate::evidence::{Evidence, Witness, Word};
use crate::geo::{Spot, distance2, metres_per_unit};
use crate::reach::NEAR;
use crate::thing::{Id, Shape, Tags, Thing};

/// Metres. Of the neighbours in Belgium's register 1 in 100 are closer. A line whose houses would be has a wrong number.
const APART: f64 = 3.0;

impl Evidence {
    /// The houses between those at the corners of a line, each as an object that can be asked about; they all have the line's
    /// id. A number that is on the map itself isn't among them.
    ///
    /// What they depend on is felt along the whole line ([`Thing::looks_at`]): when something there changes, ask again.
    pub fn houses_along(&self, line: &Thing) -> Vec<Thing> {
        let mut houses: Vec<(Address, Thing)> = Vec::new();
        // ("potential": all numbers there could be, whether there are houses or not)
        let Some(row) = line.tags.get("addr:interpolation").map(str::trim) else { return Vec::new() };
        let (Shape::Lines(lines) | Shape::Area(lines)) = &line.shape else { return Vec::new() };
        if line.tags.get("addr:inclusion") == Some("potential") {
            return Vec::new();
        }
        for corners in lines {
            // those with a number that doesn't fit into the row, 12b between 12 and 14, are left out
            let ends: Vec<_> =
                corners.iter().enumerate().filter_map(|(n, p)| Some((n, self.end(*p, row)?))).collect();
            for pair in ends.windows(2) {
                let ((from, a), (to, b)) = (&pair[0], &pair[1]);
                self.between(a, b, step(row), &corners[*from..=*to], line.id, &mut houses);
            }
        }
        // (around a yard from 1 to 9 and back: on which side is 3?)
        let mut times: HashMap<_, u32> = HashMap::new();
        for (key, _) in &houses {
            *times.entry(key.clone()).or_default() += 1;
        }
        houses.into_iter().filter(|(key, _)| times[key] == 1).map(|(_, house)| house).collect()
    }

    /// The house at a corner of the line.
    fn end(&self, at: Spot, row: &str) -> Option<End<'_>> {
        let here = self.witnesses_near(at, 1.0, None).into_iter().map(|w| w.1);
        let here = here.filter(|w| w.at == at && matches!(w.id, Id::Node(_)));
        let ends = here.filter_map(|house| {
            let written = self.words.text(house.number?);
            let (number, rank) = rank(row, written)?;
            Some(End { house, number, rank, small: written.ends_with(|c: char| c.is_ascii_lowercase()) })
        });
        ends.min_by_key(|e| e.house.id)
    }

    fn between(
        &self,
        a: &End,
        b: &End,
        step: u32,
        line: &[Spot],
        id: Id,
        houses: &mut Vec<(Address, Thing)>,
    ) {
        let (many, rest) = (a.rank.abs_diff(b.rank) / step, a.rank.abs_diff(b.rank) % step);
        let length: f64 = line.windows(2).map(|w| distance2(w[0], w[1]).sqrt()).sum();
        let apart = length / f64::from(many.max(1));
        if a.number != b.number || rest != 0 || apart * metres_per_unit(line[0]) < APART {
            return;
        }
        let differ = |x: Option<Word>, y: Option<Word>| x.zip(y).is_some_and(|(x, y)| x != y);
        let (a_street, b_street) = (a.house.street_key, b.house.street_key);
        let (a_place, b_place) = (a.house.place_key, b.house.place_key);
        // two streets, two hamlets, or a street and a hamlet: nobody knows where one ends
        if differ(a_street, b_street)
            || (a_street.is_none() || b_street.is_none()) && differ(a_place, b_place)
            || a_street.is_none() && b_street.is_some() && a_place.is_some()
            || b_street.is_none() && a_street.is_some() && b_place.is_some()
        {
            return;
        }
        // what both say, or one of them if the other says nothing; a name spelled in two ways as the first has it
        let said = [
            ("addr:street", a.house.street, b.house.street),
            ("addr:place", a.house.place, b.house.place),
            ("addr:city", a.house.town, b.house.town),
            ("addr:postcode", a.house.postcode, b.house.postcode),
        ];
        let same_name = |key: &str| match key {
            "addr:street" => true,
            "addr:place" => a_place == b_place,
            _ => false,
        };
        let mut tags: Vec<(&str, &str)> = Vec::new();
        for (key, one, other) in said {
            match (one, other) {
                (Some(x), Some(y)) if x != y && !same_name(key) => {}
                (Some(x), _) | (None, Some(x)) => tags.push((key, self.words.text(x))),
                (None, None) => {}
            }
        }
        let (street, place) = (a_street.or(b_street), a_place.or(b_place));
        if street.is_none() && place.is_none() {
            return;
        }
        let same = |w: &Witness| if street.is_some() { w.street_key == street } else { w.place_key == place };
        for n in 1..many {
            let rank = if a.rank < b.rank { a.rank + n * step } else { a.rank - n * step };
            let number = if a.number.is_empty() {
                rank.to_string()
            } else {
                let letter = char::from(b'A' + rank as u8 - 1);
                format!(
                    "{}{}",
                    a.number,
                    if a.small || b.small { letter.to_ascii_lowercase() } else { letter }
                )
            };
            let at = along(line, apart * f64::from(n));
            let mapped =
                |w: &Witness| w.number.is_some_and(|m| split_numbers(self.words.text(m)).contains(&number));
            // (a house that names no street is on this one if it stands where the number would be)
            let here = |far: f64, w: &Witness| w.street.is_none() && w.place.is_none() && far <= apart;
            if self
                .witnesses_near(at, NEAR, None)
                .iter()
                .any(|(far, w)| mapped(w) && (same(w) || here(*far, w)))
            {
                continue;
            }
            let tags = Tags::new(tags.iter().copied().chain([("addr:housenumber", &*number)]));
            let address = (street.is_some(), street.or(place), number);
            houses.push((address, Thing { id, tags, shape: Shape::Point(at) }));
        }
    }
}

/// Is it on a street, the key of that or of the place, and the number.
type Address = (bool, Option<Word>, String);

struct End<'a> {
    house: &'a Witness,
    /// What the numbers of a row have in common: 7 of "7b" if the letters count, else nothing.
    number: &'a str,
    rank: u32,
    small: bool,
}

/// From one number to the next.
fn step(row: &str) -> u32 {
    match row {
        "odd" | "even" => 2,
        _ => row.parse().ok().filter(|n| *n > 0).unwrap_or(1),
    }
}

/// Where a number is in a row, if it can be in one of this kind: 14, or 2 of "7b" (and 0 of "7").
fn rank<'a>(row: &str, number: &'a str) -> Option<(&'a str, u32)> {
    let whole = || number.parse::<u32>().ok().map(|n| ("", n));
    match row {
        "odd" => whole().filter(|n| n.1 % 2 == 1),
        "even" => whole().filter(|n| n.1 % 2 == 0),
        "alphabetic" => {
            let digits = number.trim_end_matches(|c: char| c.is_ascii_alphabetic());
            let rank = match number.as_bytes()[digits.len()..] {
                [] => 0,
                [letter] => u32::from(letter.to_ascii_uppercase() - b'A') + 1,
                _ => return None,
            };
            digits.parse::<u32>().is_ok().then_some((digits, rank))
        }
        "all" => whole(),
        _ => whole().filter(|_| row.parse::<u32>().is_ok_and(|n| n > 0)),
    }
}

/// The point this many units from the start of a line.
fn along(line: &[Spot], mut units: f64) -> Spot {
    for w in line.windows(2) {
        let length = distance2(w[0], w[1]).sqrt();
        if units <= length && length > 0.0 {
            let part = units / length;
            let to = |a: u32, b: u32| (f64::from(a) + part * (f64::from(b) - f64::from(a))) as u32;
            return Spot { x: to(w[0].x, w[1].x), y: to(w[0].y, w[1].y) };
        }
        units -= length;
    }
    line[line.len() - 1]
}
