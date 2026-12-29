//! The town typed with an address, when the street there lacks the house number.
//!
//! "Gartenstraße 17 Tübingen": OSM has no number 17 in Tübingen's Gartenstraße, but there is one in
//! Ammerbuch, whose district is called Tübingen too. Every word of the query is in that house's
//! address, so it would come first, and lead to another town. The street in the town typed comes
//! before such houses.

use std::collections::{HashMap, HashSet};

use crate::index::{Answer, Index};
use crate::model::{self, Info, Names};
use crate::search::{Missing, Target, dist_km, near_extent, others, whole_name};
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
    // (the 8 of "3 Maja 8" isn't the start of the postcode 804)
    let number = word.bytes().all(|b| b.is_ascii_digit());
    for words in own {
        if words.contains(word) {
            return Level::Word;
        }
        if !number && words.iter().any(|x| x.starts_with(word)) {
            best = Level::Start;
        }
    }
    best
}

/// A street's names without its former ones, which nobody sees.
fn today(names: &Names) -> Names {
    names.iter().filter(|(k, _)| *k != "old").map(|(k, n)| (k.clone(), n.clone())).collect()
}

/// No short word like an article.
fn long(word: &str) -> bool {
    word.chars().count() > 3
}

/// Per name, its words that weren't typed, of those that `count`.
fn besides(
    names: &Names,
    typed: &[String],
    same: &[(String, Vec<String>)],
    count: fn(&str) -> bool,
) -> Vec<Vec<String>> {
    let typed = |x: &str| typed.iter().any(|w| w == x || others(same, w).iter().any(|o| o == x));
    let words = |n: &str| -> Vec<String> {
        let n = text::norm_phrase(n);
        n.split(' ').filter(|x| count(x) && !typed(x)).map(str::to_string).collect()
    };
    names.values().flat_map(|n| n.split(';')).flat_map(|n| n.split(" - ")).map(words).collect()
}

/// One of the street's names was typed as a whole, "Hauptstrasse" also as "Hauptstr.": "Wyssbach 9" is a house
/// in the hamlet of Wyssbach, not in Wyssbachstrasse.
pub fn street_typed(names: &Names, typed: &[String], same: &[(String, Vec<String>)]) -> bool {
    let written_out = typed.iter().filter(|w| w.ends_with("str")).map(|w| format!("{w}asse"));
    let typed: Vec<String> = typed.iter().cloned().chain(written_out).collect();
    // ("Straße 89" has more than its first word)
    let count = |x: &str| long(x) || x.starts_with(|c: char| c.is_ascii_digit());
    besides(&today(names), &typed, same, count).iter().any(Vec::is_empty)
}

/// The street's town, quarter or postcode was typed too, not only its name and perhaps the country: "Hoofdstraat
/// Haren", but not "Rue Haute France". A word of the name typed says nothing about the town.
pub fn town_typed(
    e: &dyn Index,
    missing: &Missing,
    info: &Info,
    typed: &[String],
    same: &[(String, Vec<String>)],
) -> Answer<bool> {
    let mut town: HashSet<String> = info.pc.iter().flat_map(|pc| text::words(pc)).collect();
    town.extend(info.pc.as_deref().map(text::norm_postcode));
    for id in info.a[..=CITY].iter().filter(|id| **id != 0) {
        // ("France" isn't Tremblay-en-France)
        town.extend(town_words(&missing.now(e.part(*id))?.flatten().unwrap_or_default(), &[typed.to_vec()]));
    }
    // (every word typed, so not an "alt_name" like "Weg te Haren")
    let names = today(&info.n);
    let whole = |(k, n): &(&String, &String)| {
        besides(&Names::from([((*k).clone(), (*n).clone())]), typed, same, |_| true).iter().any(Vec::is_empty)
    };
    let name = word_set(names.iter().filter(whole).map(|(_, n)| n));
    // (still typing: "Hare", but "FR" isn't Frévent)
    let begins = |w: &String| long(w) && town.iter().any(|t| t.starts_with(w.as_str()));
    let of = |words: &HashSet<String>, w: &String| words.contains(w) || others(same, w).iter().any(|o| words.contains(o));
    Ok(typed.iter().any(|w| (of(&town, w) || begins(w)) && !of(&name, w)))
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
    /// how the query was read: `Found.words`
    reading: usize,
    /// the whole name of its street was typed
    whole: bool,
    /// the words of its street's names
    name: HashSet<String>,
    /// `Found::besides` of its street
    besides: Vec<Vec<String>>,
    /// per word of the reading
    levels: Vec<Level>,
}

/// A street without a typed number.
struct Lacks {
    id: u32,
    /// the readings whose number it has
    has: Vec<usize>,
    /// one of its names was typed as a whole
    whole: bool,
    /// the highest house number it has (0: not known)
    highest: u32,
}

/// What a query with a house number found, as far as the town typed matters.
#[derive(Default)]
pub struct Found {
    /// per reading of the query: its words without the house number and the postcode
    words: Vec<Vec<String>>,
    /// … and the house number
    numbers: Vec<String>,
    postcodes: Vec<String>,
    /// other ways to write some of the words ("avda": "avenida")
    same: Vec<(String, Vec<String>)>,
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
    /// a street, and houses on streets of another name: "Alte Schulstraße 9" for "Schulstr. 9"
    pub unlike: HashSet<(u32, Target)>,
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
    pub fn new(
        readings: &[(usize, String, Vec<String>)],
        (words, postcodes): (&HashSet<&String>, &[String]),
        same: &[(String, Vec<String>)],
    ) -> Found {
        let without = |r: &Vec<String>| r.iter().filter(|w| !words.contains(w)).cloned().collect();
        let words = readings.iter().map(|r| without(&r.2)).collect();
        let numbers = readings.iter().map(|r| r.1.clone()).collect();
        Found { words, numbers, postcodes: postcodes.to_vec(), same: same.to_vec(), ..Default::default() }
    }

    /// A street that has the query's words, but not a house number typed, or only as others read it.
    pub fn lacks(&mut self, id: u32, names: &Names, query: &str, has: Vec<usize>, highest: u32) {
        let whole = whole_name(&today(names), query);
        self.lacks.push(Lacks { id, has, whole, highest });
    }

    /// `level` of a word of the query, in any way to write it.
    fn level<'a, I: Iterator<Item = &'a HashSet<String>>>(&self, word: &str, own: impl Fn() -> I) -> Level {
        let same = others(&self.same, word).iter().map(|w| level(w, own())).max();
        level(word, own()).max(same.unwrap_or(Level::None))
    }

    /// Per name of a street, what it has besides the words of a reading and short ones like articles: nothing of
    /// "Calle de la Cruz" for "Calle Cruz", but the last word of "Calle Cruz de Alcaravaca".
    fn besides(&self, names: &Names, reading: usize) -> Vec<Vec<String>> {
        besides(names, &self.words[reading], &self.same, long)
    }

    /// A house on a street: its document and details, the words of its name and whether the whole name
    /// was typed. `parts`: the names of the house's own quarter. `around`: the municipality typed, if the
    /// house is in a village of it. That is no other town, but the town's street still comes before houses
    /// that are in one ("Kalverstraat 1 Utrecht": De Meern, a village of Utrecht, then Utrecht's
    /// street, then Loosdrecht in the province).
    pub fn house(
        &mut self,
        e: &dyn Index,
        missing: &Missing,
        (target, lon, lat, postcode): (Target, f64, f64, Option<String>),
        reading: usize,
        (street, info, name, whole): (u32, &Info, &HashSet<String>, bool),
        (parts, around): (&[Option<Names>], &[String]),
    ) -> Answer<()> {
        if self.there {
            return Ok(());
        }
        self.parts.read(e, missing, &info.a, &self.words)?;
        let parts: HashSet<String> =
            parts.iter().flatten().flat_map(|n| town_words(n, &self.words)).collect();
        let around: HashSet<String> = around.iter().flat_map(|n| text::words(n)).collect();
        let own = || self.parts.own(&info.a).chain([name, &parts]);
        let in_town = |w: &String| self.level(w, own) == Level::Word;
        let there = whole && self.words[reading].iter().all(in_town);
        let or_around = |w: &String| self.level(w, || own().chain([&around]));
        let levels: Vec<Level> = self.words[reading].iter().map(or_around).collect();
        self.there = there;
        let postcode = postcode.or_else(|| info.pc.clone());
        let names = today(&info.n);
        let (name, besides) = (word_set(names.values()), self.besides(&names, reading));
        self.houses.push(House { target, street, lon, lat, postcode, reading, whole, name, besides, levels });
        Ok(())
    }

    /// The streets of the town typed and the houses in other towns that come after them, or the
    /// street to look for. `best`: the house that ranks best.
    pub fn before(&mut self, e: &dyn Index, best: Option<Target>) -> Answer<(Before, Option<Look>)> {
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
            streets.push((street, doc, info));
        }
        missing.check()?;
        let mut in_town = false;
        // the streets that come before houses, and the houses that are on a street of the town after all
        let (mut pairs, mut on_street) = (Vec::new(), HashSet::new());
        // "3 Maja 3" for "3 Maja 8", in any town: after the street if that comes before others
        let mut misread = Vec::new();
        for (street, doc, info) in streets {
            let names = today(&info.n);
            let name = word_set(names.values());
            let wide: HashSet<String> =
                info.r.iter().flat_map(|t| t.split(' ')).map(str::to_string).collect();
            // by the town's name, not by that of a quarter: a hamlet called like a district isn't what
            // the district is named after
            let by_town = |w: &str| self.level(w, || self.parts.town(&info.a).chain([&name]));
            let own = || self.parts.own(&info.a).chain([&name]);
            let explained = |words: &[String]| -> Vec<Level> {
                let one = |w: &String| match self.level(w, own) {
                    Level::None if self.level(w, || [&wide].into_iter()) != Level::None => Level::Wide,
                    l => l,
                };
                words.iter().map(one).collect()
            };
            let levels: Vec<Vec<Level>> = self.words.iter().map(|words| explained(words)).collect();
            // (of "3 Maja 8" the 8 is left when 3 is read as the number)
            let lacking =
                (0..levels.len()).filter(|r| !street.has.contains(r) && !levels[*r].contains(&Level::None));
            let lacking: Vec<&String> = lacking.map(|r| &self.numbers[r]).collect();
            if lacking.is_empty() {
                continue;
            }
            let besides: Vec<_> = (0..levels.len()).map(|r| self.besides(&names, r)).collect();
            let may_have = lacking.iter().any(|n| may_have(street.highest, n));
            let (lon, lat) = (model::dec_coord(doc.lon), model::dec_coord(doc.lat));
            for h in &self.houses {
                let (words, levels) = (&self.words[h.reading], &levels[h.reading]);
                let left = levels.contains(&Level::None);
                if street.has.contains(&h.reading) && !left {
                    continue;
                }
                // ("Rue de l'Église" in the next town, not "Rue du Champ de l'Église" in this one)
                let differs = |besides: &[Vec<String>], name: &HashSet<String>| {
                    besides.iter().all(|n| n.iter().any(|x| !name.contains(x)))
                };
                if !h.whole && differs(&h.besides, &name) {
                    out.unlike.insert((street.id, h.target));
                }
                let other = !street.whole && (h.whole || differs(&besides[h.reading], &h.name));
                if other || levels.iter().zip(&h.levels).any(|(s, h)| s < h) {
                    continue;
                }
                if left {
                    misread.push((street.id, h.target));
                    continue;
                }
                let contested: Vec<&String> = (words.iter().zip(levels).zip(&h.levels))
                    .filter(|((_, s), h)| *s > h && **s >= Level::Start)
                    .map(|((w, _), _)| w)
                    .collect();
                if contested.is_empty()
                    // (no street typed: "60-264 Poznań" isn't Poznańska 60)
                    || contested.len() == words.len()
                    || contested.iter().any(|w| by_town(w) == Level::None)
                    // ("Põhja pst 27a" on Põhja puiestee, not Kolde pst in the same town)
                    || contested.iter().all(|w| self.level(w, || self.parts.town(&info.a)) == Level::None)
                {
                    continue;
                }
                let (Some(hdoc), Some(hinfo)) = (e.doc(h.street)?, e.info(h.street)?) else { continue };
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
                in_town |= street.whole && levels.iter().all(|l| *l >= Level::Start);
                // the postcode typed is the house's; the street goes on into the house's town
                let mut points = info.pts.iter().map(|p| (p[0] as f64, p[1] as f64)).chain([(lon, lat)]);
                let near = near_extent(info.e, h.lon, h.lat)
                    || points.any(|(x, y)| dist_km(x, y, h.lon, h.lat) < 0.3);
                if near {
                    on_street.insert(h.target);
                }
                if (has_postcode(&h.postcode) && !has_postcode(&info.pc))
                    || !may_have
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
        misread.retain(|(street, _)| out.streets.contains(street));
        out.houses.extend(misread.into_iter().map(|(_, house)| house));
        if in_town {
            return Ok((out, None));
        }
        // a house with the postcode typed is the one meant
        let found = self.houses.iter().any(|h| has_postcode(&h.postcode));
        let best = self.houses.iter().find(|h| Some(h.target) == best && !found);
        Ok((out, best.map(|h| self.look(e, h)).transpose()?.flatten()))
    }

    /// The street to look for: the words that the best house has only by its county or state are the
    /// town, those of its street and town are the street (also as the start of a word, "Lindenstr.",
    /// unless its district has the whole word).
    fn look(&self, e: &dyn Index, h: &House) -> Answer<Option<Look>> {
        let (Some(doc), Some(info)) = (e.doc(h.street)?, e.info(h.street)?) else { return Ok(None) };
        let wide: HashSet<&str> = info.r.iter().flat_map(|t| t.split(' ')).collect();
        let country = word_set(e.country_names(e.country(&doc)).into_iter().flat_map(|n| n.values()));
        let mut look = Look { street: vec![], town: vec![], country: e.country(&doc).to_string() };
        for (word, level) in self.words[h.reading].iter().zip(&h.levels) {
            match level {
                Level::Word => look.street.push(word.clone()),
                Level::Start if !wide.contains(word.as_str()) => look.street.push(word.clone()),
                _ if country.contains(word) => {}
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
                    && words.iter().any(|w| self.level(w, &town) != Level::Word)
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
