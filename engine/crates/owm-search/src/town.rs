//! The town typed with an address, when the street there lacks the house number.
//!
//! "Gartenstraße 17 Tübingen": OSM has no number 17 in Tübingen's Gartenstraße, but there is one in
//! Ammerbuch, whose district is called Tübingen too. Every word of the query is in that house's
//! address, so it would come first, and lead to another town. The street in the town typed comes
//! before such houses.

use std::collections::{HashMap, HashSet};

use crate::index::{Answer, Index};
use crate::model::{self, Info, Names};
use crate::rerank;
use crate::search::{Missing, Target, dist_km, near_extent, whole_name};
use crate::text;

/// How well a word of the query is explained by an address.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Level {
    None,
    /// only by its county, state or country
    Wide,
    /// a word of the street, or of its town or a part of the town, starts with it
    Start,
    /// it is one of those words
    Word,
}

/// The words of towns and their quarters (`town_words`), read once each.
#[derive(Default)]
struct Parts(HashMap<u32, HashSet<String>>);

/// `Info.a`: locality, district, city.
const CITY: usize = 2;

impl Parts {
    /// Reads the words of an address's town and quarters.
    fn read(&mut self, e: &dyn Index, missing: &Missing, a: &[u32; 5], typed: &[Vec<String>]) -> Answer<()> {
        for id in a[..=CITY].iter().filter(|id| **id != 0) {
            if !self.0.contains_key(id) {
                if let Some(names) = missing.now(e.part(*id))? {
                    self.0.insert(*id, town_words(&names.unwrap_or_default(), typed));
                }
            }
        }
        Ok(())
    }

    /// The town's words, and those of its quarters.
    fn own(&self, a: &[u32; 5]) -> impl Iterator<Item = &HashSet<String>> {
        a[..=CITY].iter().filter_map(|id| self.0.get(id)).collect::<Vec<_>>().into_iter()
    }

    fn town(&self, a: &[u32; 5]) -> impl Iterator<Item = &HashSet<String>> {
        self.0.get(&a[CITY]).into_iter()
    }
}

fn word_set<'a>(names: impl Iterator<Item = &'a String>) -> HashSet<String> {
    names.flat_map(|n| text::words(n)).collect()
}

fn level<'a>(word: &str, own: impl Iterator<Item = &'a HashSet<String>>) -> Level {
    let mut best = Level::None;
    for words in own {
        if words.contains(word) {
            return Level::Word;
        }
        if words.iter().any(|x| x.starts_with(word)) {
            best = Level::Start;
        }
    }
    best
}

/// The words of a town's names, of those whose first word was typed: "Frankfurt" is Frankfurt am Main, but "Baza"
/// isn't Cortes de Baza.
fn town_words(names: &Names, typed: &[Vec<String>]) -> HashSet<String> {
    let was_typed = |first: &str| typed.iter().flatten().any(|w| first.starts_with(w.as_str()));
    let names = names.values().flat_map(|n| n.split([';', '/'])).flat_map(|n| n.split(" - "));
    let words = names.map(text::words).filter(|n| n.first().is_some_and(|first| was_typed(first)));
    words.flatten().collect()
}

/// A house with the typed number, and how its street and town explain the query's other words.
struct House {
    target: Target,
    street: u32,
    lon: f64,
    lat: f64,
    postcode: Option<String>,
    /// its number as typed (normalized)
    number: String,
    /// how the query was read: `Found.words`
    reading: usize,
    /// the whole name of its street was typed
    whole: bool,
    /// per word of the reading
    levels: Vec<Level>,
}

/// A street without the typed number.
#[derive(Clone, Copy)]
struct Lacks {
    id: u32,
    /// the highest house number it has (0: not known)
    highest: u32,
}

/// What a query with a house number found, as far as the town typed matters.
#[derive(Default)]
pub struct Found {
    /// per reading of the query: its words without the house number and the postcode
    words: Vec<Vec<String>>,
    postcodes: Vec<String>,
    houses: Vec<House>,
    lacks: Vec<Lacks>,
    /// a house has every word in its street's name, typed as a whole, or its town: nothing to do
    there: bool,
    parts: Parts,
}

/// The streets that come before houses in other towns.
#[derive(Default, Debug)]
pub struct Before {
    pub streets: HashSet<u32>,
    pub houses: HashSet<Target>,
}

/// A street to look for in the town typed: no candidate is one.
#[derive(Clone, Debug, PartialEq)]
pub struct Look {
    pub street: Vec<String>,
    pub town: Vec<String>,
    /// the country of the houses found elsewhere
    pub country: String,
}

/// The town of a district is in it or next to it. A namesake farther away is another town.
const DISTRICT_KM: f64 = 150.0;

/// A street mapped with the highest number `highest` doesn't end before the number `typed`. (A
/// village's houses may have the address of the bigger town next to it: number 88 isn't in the
/// town's street that ends at 12.)
fn may_have(highest: u32, typed: &str) -> bool {
    let digits: String = typed.chars().take_while(char::is_ascii_digit).collect();
    let Ok(typed) = digits.parse::<u32>() else { return true };
    highest == 0 || typed <= highest + 20 || typed <= highest + highest / 2
}

impl Found {
    /// `readings`: the query's words without its house number, per way to read it. `postcodes`: the
    /// query's words that are one, and the whole postcodes.
    pub fn new<'a>(
        readings: impl Iterator<Item = &'a Vec<String>>,
        (words, postcodes): (&HashSet<&String>, &[String]),
    ) -> Found {
        let without = |r: &Vec<String>| r.iter().filter(|w| !words.contains(w)).cloned().collect();
        Found { words: readings.map(without).collect(), postcodes: postcodes.to_vec(), ..Default::default() }
    }

    /// A street that has the query's words, but not its house number.
    pub fn lacks(&mut self, id: u32, highest: u32) {
        self.lacks.push(Lacks { id, highest });
    }

    /// A house on a street: its document and details, the words of its name and whether the whole name
    /// was typed. `parts`: the names of the house's own quarter.
    pub fn house(
        &mut self,
        e: &dyn Index,
        missing: &Missing,
        (target, lon, lat, postcode): (Target, f64, f64, Option<String>),
        (reading, number): (usize, &str),
        (street, info, name, whole): (u32, &Info, &HashSet<String>, bool),
        parts: &[Option<Names>],
    ) -> Answer<()> {
        if self.there {
            return Ok(());
        }
        self.parts.read(e, missing, &info.a, &self.words)?;
        let parts: HashSet<String> = parts.iter().flatten().flat_map(|n| town_words(n, &self.words)).collect();
        let own = || self.parts.own(&info.a).chain([name, &parts]);
        let levels: Vec<Level> = self.words[reading].iter().map(|w| level(w, own())).collect();
        self.there = whole && levels.iter().all(|l| *l == Level::Word);
        let postcode = postcode.or_else(|| info.pc.clone());
        let number = number.to_string();
        self.houses.push(House { target, street, lon, lat, postcode, number, reading, whole, levels });
        Ok(())
    }

    /// The streets of the town typed and the houses in other towns that come after them, or the
    /// street to look for. `best`: the house that ranks best.
    pub fn before(
        &mut self,
        e: &dyn Index,
        q: &rerank::Query,
        best: Option<Target>,
    ) -> Answer<(Before, Option<Look>)> {
        let mut out = Before::default();
        if self.there || self.houses.is_empty() {
            return Ok((out, None));
        }
        let has_postcode = |pc: &Option<String>| {
            pc.as_ref().is_some_and(|pc| self.postcodes.contains(&text::norm_postcode(pc)))
        };
        let missing = Missing::default();
        let mut streets = Vec::with_capacity(self.lacks.len());
        for street in &self.lacks {
            let Some(doc) = missing.now(e.doc(street.id))?.flatten() else { continue };
            if doc.flags & model::F_HIDDEN != 0 || doc.flags & model::F_STREET == 0 {
                continue;
            }
            let Some(info) = missing.now(e.info(street.id))?.flatten() else { continue };
            self.parts.read(e, &missing, &info.a, &self.words)?;
            streets.push((*street, doc, info));
        }
        missing.check()?;
        let mut in_town = false;
        // the streets that come before houses, and the houses that are on a street of the town after all
        let (mut pairs, mut on_street) = (Vec::new(), HashSet::new());
        for (street, doc, info) in streets {
            let name = word_set(info.n.values());
            let whole = whole_name(&info.n, &format!(" {} ", q.norm));
            let wide: HashSet<String> = info.r.iter().flat_map(|t| t.split(' ')).map(str::to_string).collect();
            // by the town's name, not by that of a quarter: a hamlet called like a district isn't what
            // the district is named after
            let by_town = |w: &str| level(w, self.parts.town(&info.a).chain([&name]));
            let own = || self.parts.own(&info.a).chain([&name]);
            let explained = |words: &[String]| -> Vec<Level> {
                let one = |w: &String| match level(w, own()) {
                    Level::None if level(w, [&wide].into_iter()) != Level::None => Level::Wide,
                    l => l,
                };
                words.iter().map(one).collect()
            };
            let levels: Vec<Vec<Level>> = self.words.iter().map(|words| explained(words)).collect();
            let (lon, lat) = (model::dec_coord(doc.lon), model::dec_coord(doc.lat));
            for h in &self.houses {
                let (words, levels) = (&self.words[h.reading], &levels[h.reading]);
                let contested: Vec<&String> = (words.iter().zip(levels).zip(&h.levels))
                    .filter(|((_, s), h)| *s > h && **s >= Level::Start)
                    .map(|((w, _), _)| w)
                    .collect();
                // ("Rue de l'Église" in the next town, not "Rue du Champ de l'Église" in this one)
                if contested.is_empty()
                    // (no street typed: "60-264 Poznań" isn't Poznańska 60)
                    || contested.len() == words.len()
                    || h.whole && !whole
                    || levels.iter().zip(&h.levels).any(|(s, h)| s < h || *s == Level::None)
                    || contested.iter().any(|w| by_town(w) == Level::None)
                    // ("Põhja pst 27a" on Põhja puiestee, not Kolde pst in the same town)
                    || contested.iter().all(|w| level(w, self.parts.town(&info.a)) == Level::None)
                {
                    continue;
                }
                let (Some(hdoc), Some(hinfo)) = (e.doc(h.street)?, e.info(h.street)?) else { continue };
                // in the same town
                if info.a[CITY] != 0 && info.a[CITY] == hinfo.a[CITY] {
                    continue;
                }
                // "Thun" is the start of Thunstetten, but the house's district is called just that
                let district = |w: &str| hinfo.r.iter().flat_map(|t| t.split(' ')).any(|x| x == w);
                if contested.iter().any(|w| by_town(w) != Level::Word && district(w)) {
                    continue;
                }
                if hdoc.country != doc.country || dist_km(lon, lat, h.lon, h.lat) > DISTRICT_KM {
                    continue;
                }
                in_town |= whole && levels.iter().all(|l| *l >= Level::Start);
                // the postcode typed is the house's; the street goes on into the house's town
                let mut points = info.pts.iter().map(|p| (p[0] as f64, p[1] as f64)).chain([(lon, lat)]);
                let near = near_extent(info.e, h.lon, h.lat)
                    || points.any(|(x, y)| dist_km(x, y, h.lon, h.lat) < 0.3);
                if near {
                    on_street.insert(h.target);
                }
                if (has_postcode(&h.postcode) && !has_postcode(&info.pc))
                    || !may_have(street.highest, &h.number)
                    || self.district_typed(e, h, &contested, own)?
                {
                    continue;
                }
                pairs.push((street.id, h.target));
            }
        }
        for (street, house) in pairs.into_iter().filter(|(_, house)| !on_street.contains(house)) {
            out.streets.insert(street);
            out.houses.insert(house);
        }
        if in_town {
            return Ok((out, None));
        }
        // a house with the postcode typed is the one meant
        let found = self.houses.iter().any(|h| has_postcode(&h.postcode));
        let best = self.houses.iter().find(|h| Some(h.target) == best && !found);
        Ok((out, best.map(|h| self.look(e, h)).transpose()?.flatten()))
    }

    /// The street to look for: the words that the best house has only by its county or state are the
    /// town, those of its street and town are the street.
    fn look(&self, e: &dyn Index, h: &House) -> Answer<Option<Look>> {
        let (Some(doc), Some(info)) = (e.doc(h.street)?, e.info(h.street)?) else { return Ok(None) };
        let wide: HashSet<&str> = info.r.iter().flat_map(|t| t.split(' ')).collect();
        let mut look = Look { street: vec![], town: vec![], country: e.country(&doc).to_string() };
        for (word, level) in self.words[h.reading].iter().zip(&h.levels) {
            match level {
                Level::Word => look.street.push(word.clone()),
                _ if wide.iter().any(|x| x.starts_with(word.as_str())) => look.town.push(word.clone()),
                _ => {}
            }
        }
        Ok((!look.street.is_empty() && !look.town.is_empty()).then_some(look))
    }

    /// The query has the whole name of the house's county or state ("Landkreis Tübingen", "Uppsala
    /// län"), which is more than the town's.
    fn district_typed<'a, I: Iterator<Item = &'a HashSet<String>>>(
        &self,
        e: &dyn Index,
        h: &House,
        contested: &[&String],
        town: impl Fn() -> I,
    ) -> Answer<bool> {
        let Some(info) = e.info(h.street)? else { return Ok(false) };
        for id in info.a[3..].iter().filter(|id| **id != 0) {
            for name in e.part(*id)?.unwrap_or_default().values() {
                let words: Vec<String> = text::norm_phrase(name).split(' ').map(str::to_string).collect();
                if words.iter().all(|w| self.words[h.reading].contains(w))
                    && contested.iter().any(|w| words.contains(w))
                    && words.iter().any(|w| level(w, town()) != Level::Word)
                {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_town_by_its_first_word() {
        let town = |name: &str, typed: &str| {
            let names = Names::from([("default".to_string(), name.to_string())]);
            town_words(&names, &[text::words(typed)]).contains(&typed.to_lowercase())
        };
        assert!(town("Frankfurt am Main", "Frankfurt") && town("Donostia / San Sebastián", "San"));
        assert!(!town("Cortes de Baza", "Baza") && !town("Nielles-lès-Calais", "Calais"));
    }

    #[test]
    fn numbers_a_street_may_have() {
        assert!(may_have(0, "17") && may_have(16, "17") && may_have(12, "32a") && may_have(200, "290"));
        assert!(!may_have(12, "88") && !may_have(200, "301"));
    }
}
