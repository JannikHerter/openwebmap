//! The list of a country's postcodes: a search for one finds the middle of the houses that have it, or of its area, and the
//! town most of them are in.
//!
//! [`Postcodes`] counts in memory. Whoever keeps the counts elsewhere keeps for each postcode how many objects have it, the
//! sums of their x and y ([`counted`]), and how many have which [`Home::of`]. The middle is the sums divided by the number,
//! rounded down, and [`answer`] says the rest.

use std::cmp::Reverse;
use std::collections::BTreeMap;

use crate::answer::{Answer, Kind, Named};
use crate::country::{self, Role};
use crate::evidence::middle;
use crate::geo::Spot;
use crate::names::key;
use crate::thing::{Id, Shape, Thing, area_postcode, uses};

/// Of one postcode: how many objects have it, the sum of their places, and how many are where.
#[derive(Clone, PartialEq, Eq, Default, Debug)]
struct Sum {
    count: u64,
    x: u64,
    y: u64,
    homes: BTreeMap<Home, u64>,
}

/// The town of an answer, and the municipality and the larger places around it.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub struct Home {
    pub town: Option<Named>,
    pub parts: Vec<(Role, Named)>,
}

impl Home {
    pub fn of(answer: &Answer) -> Home {
        let large = answer.parts.iter().filter(|(role, _)| *role <= Role::Municipality);
        // (a place that some write differently is still one)
        let place = answer.town_place.map(Named::Object);
        Home { town: place.or(answer.town.as_ref().map(|t| t.0.clone())), parts: large.cloned().collect() }
    }

    /// The places that can have one postcode for all in them: the town, and the municipality if that is another place.
    pub fn places(&self) -> Vec<Named> {
        let mut places: Vec<Named> = self.town.iter().cloned().collect();
        let municipality = self.parts.iter().find(|p| p.0 == Role::Municipality);
        places.extend(municipality.map(|p| p.1.clone()).filter(|m| Some(m) != self.town.as_ref()));
        places
    }
}

/// Which postcodes there are, by country. Counted in whole numbers, so that pieces of the map can be put together in any
/// order, and an edit can be taken out and put in again, with the same result as counting everything anew.
#[derive(Clone, PartialEq, Eq, Default, Debug)]
pub struct Postcodes(BTreeMap<(String, String), Sum>);

impl Postcodes {
    /// Counts an object with its answer, if it has a postcode.
    pub fn add(&mut self, thing: &Thing, answer: &Answer) {
        let Some((code, at)) = counted(thing, answer) else { return };
        let sum = self.0.entry((answer.country.clone(), code)).or_default();
        (sum.count, sum.x, sum.y) = (sum.count + 1, sum.x + u64::from(at.x), sum.y + u64::from(at.y));
        *sum.homes.entry(Home::of(answer)).or_default() += 1;
    }

    /// Takes out an object as it was when it was added, with the answer it had then. So after an edit not only what was edited
    /// has to be taken out and put in, but every object whose answer is another one now.
    pub fn remove(&mut self, thing: &Thing, answer: &Answer) {
        let Some((code, at)) = counted(thing, answer) else { return };
        let key = (answer.country.clone(), code);
        let Some(sum) = self.0.get_mut(&key) else { return };
        let home = Home::of(answer);
        debug_assert!(sum.homes.contains_key(&home), "never added: {home:?}");
        if sum.count <= 1 {
            self.0.remove(&key);
            return;
        }
        (sum.count, sum.x, sum.y) = (sum.count - 1, sum.x - u64::from(at.x), sum.y - u64::from(at.y));
        match sum.homes.get_mut(&home) {
            Some(n) if *n > 1 => *n -= 1,
            _ => drop(sum.homes.remove(&home)),
        }
    }

    /// Puts another piece's in.
    pub fn merge(&mut self, other: Postcodes) {
        for (key, more) in other.0 {
            let sum = self.0.entry(key).or_default();
            (sum.count, sum.x, sum.y) = (sum.count + more.count, sum.x + more.x, sum.y + more.y);
            for (home, n) in more.homes {
                *sum.homes.entry(home).or_default() += n;
            }
        }
    }

    /// The postcode of every town and municipality that has one, for [`fill`].
    pub fn of_towns(&self) -> Towns {
        let mut towns: BTreeMap<(String, Named), BTreeMap<&str, u64>> = BTreeMap::new();
        for ((country, code), sum) in &self.0 {
            for (home, n) in &sum.homes {
                for place in home.places() {
                    *towns.entry((country.clone(), place)).or_default().entry(code).or_default() += n;
                }
            }
        }
        towns.into_iter().filter_map(|(town, codes)| Some((town, town_code(&codes)?.to_string()))).collect()
    }

    /// All of them by country and postcode: the middle of the objects that have it, and the answer for the postcode itself.
    /// It has the town most of them are in, and of the places around only the municipality and larger ones: a postcode is
    /// seldom that of one village. (Not what `Evidence::ask` says at the middle, which can be in the next municipality.)
    ///
    /// `name`: that of a town. Houses near its point have that as their town, those far away its border, and some only a text:
    /// towns of one name are one. It isn't counted that way in [`Postcodes::add`], because a name can change without the
    /// houses' answers. So read a postcode again after a change of its counts, and of the name of a town that is in them.
    pub fn iter<'a>(&self, name: impl Fn(Id) -> Option<&'a str>) -> impl Iterator<Item = (Spot, Answer)> {
        self.0.iter().map(move |((country, code), sum)| {
            let at = Spot { x: (sum.x / sum.count) as u32, y: (sum.y / sum.count) as u32 };
            (at, answer(country, code, &sum.homes, &name))
        })
    }
}

/// The postcode of each town and municipality where nearly everybody has the same, by country and one of [`Home::places`].
pub type Towns = BTreeMap<(String, Named), String>;

/// The postcode that at least 9 of 10 objects of a town have, given how many have which.
pub fn town_code<'a>(codes: &BTreeMap<&'a str, u64>) -> Option<&'a str> {
    let (code, most) = codes.iter().max_by_key(|(code, n)| (**n, Reverse(**code)))?;
    (most * 10 >= codes.values().sum::<u64>() * 9).then_some(*code)
}

/// Gives a house or a road that has no postcode, because nobody near it says one, the postcode of its town, or else of its municipality.
///
/// That is no part of [`crate::evidence::Evidence::ask`], since a town's houses can be far away: an answer there depends only on what is near.
/// So whoever keeps answers fills them at the end, and after an edit those of every place whose [`town_code`] is another one now. What is
/// filled in here isn't [`counted`].
pub fn fill(answer: &mut Answer, towns: &Towns) {
    let Some(code) = lacks(answer).iter().find_map(|place| towns.get(place)) else { return };
    answer.postcode = Some((code.clone(), "town's"));
}

/// Of which places [`fill`] would give an answer the postcode, as keys of [`Towns`]: of the first that has one. None for an answer that
/// has a postcode, and for a village or a lake: only a house or a road can lack one.
pub fn lacks(answer: &Answer) -> Vec<(String, Named)> {
    if answer.postcode.is_some() || !matches!(answer.kind, Kind::House | Kind::Street) {
        return Vec::new();
    }
    Home::of(answer).places().into_iter().map(|place| (answer.country.clone(), place)).collect()
}

/// The answer for a postcode with houses here and there, as [`Postcodes::iter`] gives it.
pub fn answer<'a>(
    country: &str,
    postcode: &str,
    homes: &BTreeMap<Home, u64>,
    name: impl Fn(Id) -> Option<&'a str>,
) -> Answer {
    let home = most(homes, name);
    Answer {
        country: country.to_string(),
        postcode: Some((postcode.to_string(), "own")),
        town: home.town.map(|t| (t, "most houses")),
        parts: home.parts,
        ..Answer::default()
    }
}

/// Where most objects are: first the town, however it is written, then what is around most of those in it.
fn most<'a>(homes: &BTreeMap<Home, u64>, name: impl Fn(Id) -> Option<&'a str>) -> Home {
    let place = |home: &Home| {
        home.town.as_ref().map(|town| match town {
            Named::Object(id) => name(*id).map(key).ok_or(*id),
            Named::Text(text) => Ok(key(text)),
        })
    };
    // (one whose town nobody knows has no say, if any other has one)
    let counted = || homes.iter().filter(|(_, n)| **n > 0);
    let known = counted().any(|(home, _)| home.town.is_some());
    let homes = || counted().filter(|(home, _)| home.town.is_some() == known);
    let its = first(homes().map(|(home, n)| (place(home), *n))).flatten();
    let there = || homes().filter(|(home, _)| place(home) == its);
    Home {
        town: first(there().map(|(home, n)| (home.town.clone(), *n))).flatten(),
        parts: first(there().map(|(home, n)| (&home.parts, *n))).cloned().unwrap_or_default(),
    }
}

/// What comes most often. Of as many the first in order: of the forms of one town an object before a text.
fn first<T: Ord>(all: impl Iterator<Item = (T, u64)>) -> Option<T> {
    let mut counts = BTreeMap::new();
    for (what, n) in all {
        *counts.entry(what).or_insert(0) += n;
    }
    counts.into_iter().map(|(what, n)| (n, Reverse(what))).max().map(|(_, what)| what.0)
}

/// The postcode that an object with an address states or has from an area around it, or that an area has as its own, and where
/// it is: an area counts as much as one house. (A road's `postal_code` isn't one house's.) Not only what houses state: where
/// areas say the postcode few do, and then a single wrong one moves the middle by kilometres. Nor what an answer has from its
/// neighbours: then a wrong one counts as often as it has silent houses around it.
pub fn counted(thing: &Thing, answer: &Answer) -> Option<(String, Spot)> {
    let area = area_postcode(&thing.tags).filter(|_| matches!(thing.shape, Shape::Area(_)));
    let sure = |why| matches!(why, "own" | "postcode area");
    let its =
        || answer.postcode.as_ref().filter(|p| sure(p.1) && uses(&thing.tags).witness).map(|p| p.0.clone());
    let code = area.map_or_else(its, |code| country::postcode(&answer.country, code.trim()))?;
    Some((code, middle(&thing.shape)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::thing::Tags;

    fn house(x: u32, postcode: &str) -> Thing {
        let tags = Tags::new([("addr:housenumber", "1"), ("addr:postcode", postcode)]);
        Thing { id: Id::Node(x.into()), tags, shape: Shape::Point(Spot { x, y: 10 }) }
    }

    fn within(country: &str, town: Named, municipality: i64) -> Answer {
        let parts = vec![
            (Role::Municipality, Named::Object(Id::Relation(municipality))),
            (Role::Section, Named::Text("Ucimont".into())),
        ];
        Answer { country: country.into(), town: Some((town, "own")), parts, ..Answer::default() }
    }

    /// The answer of a house that states this postcode, in that town.
    fn with(house: &Thing, home: &Answer) -> Answer {
        let code = house.tags.get("addr:postcode").and_then(|p| country::postcode(&home.country, p));
        Answer { postcode: code.map(|c| (c, "own")), ..home.clone() }
    }

    /// One more house that states the postcode.
    fn add(all: &mut Postcodes, postcode: &str, home: &Answer) {
        all.add(&house(10, postcode), &with(&house(10, postcode), home));
    }

    fn text(town: &str) -> Named {
        Named::Text(town.into())
    }

    fn list(all: &Postcodes) -> Vec<(String, u32)> {
        all.iter(|_| None).map(|(at, a)| (a.postcode.unwrap().0, at.x)).collect()
    }

    #[test]
    fn a_house_that_nobody_near_knows_has_its_towns_postcode() {
        let (village, city) = (Named::Object(Id::Node(1)), Named::Object(Id::Node(2)));
        let mut all = Postcodes::default();
        for n in 0..20 {
            // (one in the village has a typo, the city has two)
            add(&mut all, if n == 0 { "6831" } else { "6830" }, &within("be", village.clone(), 8));
            add(&mut all, if n < 10 { "1000" } else { "1020" }, &within("be", city.clone(), 9));
        }
        let towns = all.of_towns();
        let filled = |answer: Answer| {
            let mut answer = answer;
            fill(&mut answer, &towns);
            answer.postcode.map(|p| p.0)
        };
        let of = |country, town, id| Answer { kind: Kind::House, ..within(country, town, id) };
        let silent = of("be", village.clone(), 8);
        assert_eq!(filled(silent.clone()).as_deref(), Some("6830"));
        let municipality = Named::Object(Id::Relation(8));
        assert_eq!(lacks(&silent), [("be".into(), village.clone()), ("be".into(), municipality.clone())]);
        assert_eq!(lacks(&Answer { kind: Kind::City, ..silent.clone() }), []);
        assert_eq!(lacks(&with(&house(1, "6840"), &silent)), []);
        // the next village, where nobody says one, has the municipality's
        assert_eq!(filled(of("be", Named::Object(Id::Node(3)), 8)).as_deref(), Some("6830"));
        // (where the municipality is the town it is one place)
        assert_eq!(lacks(&of("be", municipality.clone(), 8)), [("be".into(), municipality)]);
        assert_eq!(filled(of("be", city, 9)), None);
        assert_eq!(filled(of("lu", village, 8)), None);
        assert_eq!(filled(Answer { kind: Kind::City, ..silent.clone() }), None);
        // what it knows itself stays, and what it was given counts for nobody
        assert_eq!(filled(with(&house(1, "6840"), &silent)).as_deref(), Some("6840"));
        let mut given = silent;
        fill(&mut given, &towns);
        let before = all.clone();
        all.add(&house(1, ""), &given);
        assert_eq!(all, before);
    }

    #[test]
    fn an_area_of_its_own_is_enough() {
        let corners = [(0, 0), (40, 0), (40, 20), (0, 20), (0, 0)].map(|(x, y)| Spot { x, y });
        let area = |tag: (&str, &str), shape| Thing {
            id: Id::Relation(1),
            tags: Tags::new([("boundary", "postal_code"), tag]),
            shape,
        };
        let (mut all, hotton) = (Postcodes::default(), within("be", text("Hotton"), 1));
        all.add(&area(("postal_code", "6984"), Shape::Area(vec![corners.to_vec()])), &hotton);
        all.add(&area(("name", "Hotton"), Shape::Area(vec![corners.to_vec()])), &hotton);
        // an outline with a gap is no area
        all.add(&area(("postal_code", "9932"), Shape::Lines(vec![corners[..3].to_vec()])), &hotton);
        assert_eq!(list(&all), [("6984".to_string(), 20)]);
    }

    #[test]
    fn pieces_and_edits_give_the_same_list() {
        let houses = [house(10, "4790"), house(20, "4790"), house(90, "1111"), house(50, "see website")];
        let (esch, belval) = (within("lu", text("Esch"), 1), within("lu", text("Belval"), 2));
        let mut all = Postcodes::default();
        houses.iter().for_each(|h| all.add(h, &with(h, &esch)));
        assert_eq!(list(&all), [("1111".to_string(), 90), ("4790".to_string(), 15)]);

        let (mut one, mut two) = (Postcodes::default(), Postcodes::default());
        houses[..1].iter().for_each(|h| one.add(h, &with(h, &esch)));
        houses[1..].iter().for_each(|h| two.add(h, &with(h, &esch)));
        two.merge(one);
        assert_eq!(two, all);

        let moved = house(70, "4790");
        all.remove(&houses[0], &with(&houses[0], &esch));
        all.add(&moved, &with(&moved, &belval));
        assert_ne!(two, all);
        all.remove(&moved, &with(&moved, &belval));
        all.add(&houses[0], &with(&houses[0], &esch));
        assert_eq!(two, all);
        all.remove(&houses[2], &with(&houses[2], &esch));
        assert_eq!(all.iter(|_| None).count(), 1);
    }

    #[test]
    fn a_house_that_says_no_postcode_counts_with_that_of_an_area() {
        let tags = Tags::new([("addr:housenumber", "3")]);
        let silent = Thing { id: Id::Node(1), tags, shape: Shape::Point(Spot { x: 30, y: 10 }) };
        let home = within("lu", text("Esch"), 1);
        let mut all = Postcodes::default();
        add(&mut all, "4790", &home);
        all.add(&silent, &Answer { postcode: Some(("4790".into(), "postcode area")), ..home.clone() });
        all.add(&silent, &home);
        // (that of a neighbour may be a typo)
        for why in ["same street", "road", "neighbours"] {
            all.add(&silent, &Answer { postcode: Some(("4970".into(), why)), ..home.clone() });
        }
        assert_eq!(list(&all), [("4790".to_string(), 20)]);
    }

    #[test]
    fn a_town_that_some_write_differently_is_one() {
        let mapped = Named::Object(Id::Node(1));
        let written = Answer { town_place: Some(Id::Node(1)), ..within("lu", text("Esch-Uelzecht"), 1) };
        let mut all = Postcodes::default();
        for (n, home) in
            [(3, &written), (3, &within("lu", mapped.clone(), 1)), (4, &within("lu", text("Belval"), 1))]
        {
            (0..n).for_each(|_| add(&mut all, "4790", home));
        }
        assert_eq!(all.iter(|_| Some("Esch-sur-Alzette")).next().unwrap().1.town.unwrap().0, mapped);
    }

    #[test]
    fn its_town_is_that_of_most() {
        let town = |homes: &[(Named, i64)]| {
            let mut all = Postcodes::default();
            homes.iter().for_each(|(town, m)| add(&mut all, "8000", &within("dk", town.clone(), *m)));
            let name = |id| (id == Id::Node(7)).then_some("Aarhus");
            let (_, answer) = all.iter(name).next().unwrap();
            (answer.town.unwrap().0, answer.parts)
        };
        let object = |id| Named::Object(Id::Node(id));
        // with the municipality of that town, and no village
        let (its, parts) = town(&[(object(7), 1), (object(5), 2), (object(5), 2)]);
        assert_eq!((its, parts), (object(5), vec![(Role::Municipality, Named::Object(Id::Relation(2)))]));
        // two spellings are one, and the more frequent is shown
        let spelled = ["Brabrand", "Brabrand", "Århus C", "Århus C", "Aarhus C"].map(|t| (text(t), 1));
        assert_eq!(town(&spelled).0, text("Århus C"));
        // the municipality is that of most in the town, whatever they call it
        let (a, b) = ("Århus C", "Aarhus C");
        let (its, parts) =
            town(&[(a, 1), (a, 1), (b, 1), (b, 1), (b, 2), (b, 2), (b, 2)].map(|t| (text(t.0), t.1)));
        assert_eq!((its, &parts[0].1), (text("Aarhus C"), &Named::Object(Id::Relation(1))));
        // as many of both: always the same one
        assert_eq!(town(&[(object(7), 1), (object(5), 2)]).0, town(&[(object(5), 2), (object(7), 1)]).0);
        // the town as an object and as a text is one, against another with more than either
        let homes = [(object(7), 1), (object(7), 1), (text("Aarhus"), 1), (text("Aarhus"), 1)];
        assert_eq!(
            town(&[&homes[..], &[(object(5), 2), (object(5), 2), (object(5), 2)]].concat()).0,
            object(7)
        );
        // houses whose town nobody knows
        let mut all = Postcodes::default();
        let nowhere = Answer { country: "dk".into(), ..Answer::default() };
        (0..3).for_each(|_| add(&mut all, "8000", &nowhere));
        assert_eq!(all.iter(|_| None).next().unwrap().1.town, None);
        // (nor has one that is counted no more)
        let homes = BTreeMap::from([(Home::of(&nowhere), 3), (Home::of(&within("dk", object(5), 1)), 0)]);
        assert_eq!(answer("dk", "8000", &homes, |_| None).town, None);
        add(&mut all, "8000", &within("dk", object(5), 1));
        assert_eq!(all.iter(|_| None).next().unwrap().1.town.unwrap().0, object(5));
    }
}
