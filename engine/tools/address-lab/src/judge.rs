//! Scores answers against an official register: what does the register say about the address at this place, and
//! does the answer say the same?
//!
//! The register's address is found by place and house number alone, never by street or town, so that a wrong answer
//! can't pick its own truth.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{self, BufRead};
use std::rc::Rc;

use owm_address::geo::{Bounds, Grid, Spot, distance2, metres_per_unit, units};
use owm_address::names::abbreviates;

use crate::row::{CITY, Row, STREET, Sort, spot};

/// One address of a register. A name in several languages has several spellings.
pub struct Truth {
    pub at: Spot,
    /// Reduced to letters and digits; a Czech house has several (123/4a, 4a, 123).
    pub numbers: Vec<String>,
    pub street: Vec<String>,
    /// The village or postal town, as people write it.
    pub place: Vec<String>,
    pub municipality: Vec<String>,
    pub postcode: String,
    /// The post's town exactly as on a letter, where the register says it.
    pub post: Vec<String>,
    /// Shorter names of it, without what tells two post offices of a town apart.
    pub post_short: Vec<String>,
}

impl Truth {
    /// Everything it says, to sort by.
    fn content(&self) -> impl Ord + '_ {
        let post = (&self.post, &self.post_short);
        (
            &self.numbers,
            &self.street,
            &self.place,
            &self.municipality,
            &self.postcode,
            post,
            (self.at.x, self.at.y),
        )
    }
}

pub struct Register {
    pub list: Vec<Truth>,
    grid: Grid,
    /// Every place name of the register: a name that is one of them, but not of this address, is wrong.
    places: BTreeSet<Box<str>>,
}

/// "town shown" is right with any name of the town that the register has, "post's town" only with the one on a letter.
pub const ASKED: [&str; 8] =
    ["street", "postcode", "municipality", "place", "town shown", "no false place", "number", "post's town"];

/// For a field: right, wrong, and no answer.
#[derive(Clone, Copy, Default, Debug)]
pub struct Score {
    pub right: u64,
    pub wrong: u64,
    pub missing: u64,
}

impl Score {
    pub fn add(&mut self, verdict: Result<(), bool>) {
        match verdict {
            Ok(()) => self.right += 1,
            Err(false) => self.wrong += 1,
            Err(true) => self.missing += 1,
        }
    }

    pub fn sum(&mut self, more: &Score) {
        self.right += more.right;
        self.wrong += more.wrong;
        self.missing += more.missing;
    }

    pub fn all(self) -> u64 {
        self.right + self.wrong + self.missing
    }

    pub fn share(self) -> f64 {
        self.right as f64 / self.all().max(1) as f64
    }
}

pub type Verdict = [Option<Result<(), bool>>; 8];

/// Of two answers to the same question the better one, field by field.
pub fn best(a: Verdict, b: Verdict) -> Verdict {
    std::array::from_fn(|f| match (a[f], b[f]) {
        (Some(Ok(())), _) | (_, Some(Ok(()))) => Some(Ok(())),
        (Some(Err(false)), _) | (_, Some(Err(false))) => Some(Err(false)),
        (a, b) => a.or(b),
    })
}

/// A name reduced to what two spellings of it share, for judging only: the rules have their own, stricter, comparison.
pub fn plain(name: &str) -> Rc<str> {
    thread_local!(static KNOWN: RefCell<HashMap<Box<str>, Rc<str>>> = RefCell::default());
    KNOWN.with_borrow_mut(|known| {
        if let Some(p) = known.get(name) {
            return p.clone();
        }
        let p: Rc<str> = reduce(name).into();
        known.insert(name.into(), p.clone());
        p
    })
}

fn reduce(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        match c {
            'à' | 'á' | 'â' | 'ã' | 'ā' | 'ă' | 'ą' => out.push('a'),
            // ("Aaby" and "Åby")
            'å' => out.push_str("aa"),
            'ä' | 'æ' => out.push_str("ae"),
            'ç' | 'č' | 'ć' => out.push('c'),
            'ď' => out.push('d'),
            'è' | 'é' | 'ê' | 'ë' | 'ě' | 'ę' | 'ē' => out.push('e'),
            'ì' | 'í' | 'î' | 'ï' | 'ī' => out.push('i'),
            'ł' | 'ľ' | 'ĺ' => out.push('l'),
            'ñ' | 'ň' | 'ń' => out.push('n'),
            'ò' | 'ó' | 'ô' | 'õ' | 'ő' => out.push('o'),
            'ö' | 'ø' | 'œ' => out.push_str("oe"),
            'ř' | 'ŕ' => out.push('r'),
            'š' | 'ś' | 'ş' | 'ș' => out.push('s'),
            'ß' => out.push_str("ss"),
            'ť' | 'ț' | 'ţ' => out.push('t'),
            'ù' | 'ú' | 'û' | 'ů' | 'ű' => out.push('u'),
            'ü' => out.push_str("ue"),
            'ý' | 'ÿ' => out.push('y'),
            'ž' | 'ź' | 'ż' => out.push('z'),
            c if c.is_alphanumeric() => out.push(c),
            _ => {}
        }
    }
    for (long, short) in [("strasse", "str"), ("straat", "str"), ("saint", "st"), ("sankt", "st")] {
        out = out.replace(long, short);
    }
    out
}

/// Whether one of the names is the one of the register.
fn same(answer: &[String], truth: &[String]) -> bool {
    answer.iter().any(|a| truth.iter().any(|t| plain(a) == plain(t)))
}

/// The same for a town or village: "Waidhofen a.d. Thaya" is Waidhofen an der Thaya, whoever shortens it.
pub fn same_place(answer: &[String], truth: &[String]) -> bool {
    let shortened = |a: &str, b: &str| a.contains('.') && abbreviates(a, b);
    same(answer, truth) || answer.iter().any(|a| truth.iter().any(|t| shortened(a, t) || shortened(t, a)))
}

fn number(n: &str) -> String {
    n.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// Whether the part of the map around `at` is held back: a third of the cells of about 10 km. Their misses are
/// counted, and not shown to whoever writes the rules.
pub fn held_back(at: Spot) -> bool {
    let cell = u64::from(at.x >> 21) << 32 | u64::from(at.y >> 21);
    (cell.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 40) % 3 == 0
}

impl Register {
    /// Reads lines of `lon lat number street place municipality postcode` with tabs between, and `|` between
    /// spellings. The post's town may follow, and shorter names of it.
    pub fn read(from: impl BufRead) -> io::Result<Register> {
        let names = |s: &str| s.split('|').filter(|n| !n.is_empty()).map(str::to_string).collect::<Vec<_>>();
        let mut r = Register { list: Vec::new(), grid: Grid::default(), places: BTreeSet::new() };
        for line in from.lines() {
            let line = line?;
            let f: Vec<&str> = line.split('\t').collect();
            let [lon, lat, n, street, place, municipality, postcode, ref post @ ..] = f[..] else { continue };
            let (Ok(lon), Ok(lat)) = (lon.parse(), lat.parse()) else { continue };
            let truth = Truth {
                at: spot(lon, lat),
                numbers: n.split('|').map(number).collect(),
                street: names(street),
                place: names(place),
                municipality: names(municipality),
                postcode: postcode.replace(' ', ""),
                post: post.first().map_or(Vec::new(), |p| names(p)),
                post_short: post.get(1).map_or(Vec::new(), |p| names(p)),
            };
            r.places.extend(truth.place.iter().map(|p| Box::from(&*plain(p))));
            r.grid.add(Bounds { min: truth.at, max: truth.at }, r.list.len() as u32);
            r.list.push(truth);
        }
        r.grid.close();
        Ok(r)
    }

    /// Of each postcode with 20 addresses or more: their middle, and the names of the municipality, village and post's town
    /// most of them are in.
    pub fn postcode_towns(&self) -> BTreeMap<&str, (Spot, Vec<String>)> {
        type Count<'a> = BTreeMap<&'a [String], u32>;
        let mut all: BTreeMap<&str, ([u64; 3], [Count; 3])> = BTreeMap::new();
        for t in self.list.iter().filter(|t| !t.postcode.is_empty()) {
            let (n, counts) = all.entry(&t.postcode).or_default();
            n.iter_mut().zip([1, u64::from(t.at.x), u64::from(t.at.y)]).for_each(|(n, more)| *n += more);
            for (count, names) in counts.iter_mut().zip([&t.municipality, &t.place, &t.post]) {
                *count.entry(names).or_default() += u32::from(!names.is_empty());
            }
        }
        let most = |count: Count| count.into_iter().max_by_key(|c| c.1).map_or(Vec::new(), |c| c.0.to_vec());
        let all = all.into_iter().filter(|(_, (n, _))| n[0] >= 20);
        all.map(|(code, ([n, x, y], counts))| {
            let middle = Spot { x: (x / n) as u32, y: (y / n) as u32 };
            (code, (middle, counts.into_iter().flat_map(most).collect()))
        })
        .collect()
    }

    /// The register's addresses within `metres`, nearest first.
    fn around(&self, at: Spot, metres: f64) -> Vec<(f64, &Truth)> {
        let reach = units(at, metres);
        let mut near: Vec<(f64, &Truth)> = self
            .grid
            .near(at, reach)
            .into_iter()
            .map(|n| &self.list[n as usize])
            .map(|t| (distance2(at, t.at), t))
            .filter(|(d, _)| *d <= reach * reach)
            .collect();
        // (the order of the register's lines says nothing)
        near.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.content().cmp(&b.1.content())));
        near
    }

    /// More names of places: a part of a register doesn't know those of the rest. One place in a line, as in [`Register::read`].
    pub fn add_places(&mut self, from: impl BufRead) -> io::Result<()> {
        for line in from.lines() {
            self.places.extend(line?.split('|').filter(|n| !n.is_empty()).map(|n| Box::from(&*plain(n))));
        }
        Ok(())
    }

    /// Whether there is any address near enough to be one of [`Register::witnesses`].
    pub fn is_near(&self, at: Spot) -> bool {
        !self.around(at, 150.0).is_empty()
    }

    /// The addresses that speak for an object. Empty: the register can't judge it. What it is, its house numbers and names have to
    /// be those of the map: with those of an answer that is to be judged, its mistakes would decide what counts.
    pub fn witnesses(&self, sort: Sort, at: Spot, numbers: &[String], names: &[String]) -> Vec<&Truth> {
        match sort {
            Sort::House => {
                let own: Vec<String> = numbers.iter().map(|n| number(n)).collect();
                let has = |t: &Truth| t.numbers.iter().any(|n| own.contains(n));
                let same: Vec<_> = self.around(at, 60.0).into_iter().filter(|(_, t)| has(t)).collect();
                let Some(first) = same.first() else { return Vec::new() };
                // two streets' number 5 at about the same distance: nobody knows which it is
                let near = 4.0 * first.0.max(units(at, 1.0).powi(2));
                let likely: Vec<&Truth> = same.iter().filter(|(d, _)| *d <= near).map(|(_, t)| *t).collect();
                // (of one street, they speak together: where they say different things, nothing is judged)
                if likely.iter().all(|t| t.street == likely[0].street) { likely } else { Vec::new() }
            }
            Sort::Poi => self.around(at, 20.0).into_iter().map(|(_, t)| t).collect(),
            Sort::Street => {
                let near = self.around(at, 150.0).into_iter().map(|(_, t)| t);
                near.filter(|t| same(names, &t.street)).collect()
            }
            Sort::Other => Vec::new(),
        }
    }

    fn beside(&self, at: Spot) -> Option<&Truth> {
        match self.around(at, 30.0)[..] {
            [a, b, ..] if a.0 <= 100.0 / metres_per_unit(at).powi(2) && b.0 > 9.0 * a.0 => Some(a.1),
            _ => None,
        }
    }

    /// Whether a street spelled differently ("Rue Dr Klein", "Rue Docteur Klein") is the one of `truth`: of all
    /// streets the register has within 500 m, it has to be the most similar, and clearly similar.
    fn means(&self, answer: &[String], truth: &Truth) -> bool {
        let pairs = |s: &str| {
            let c: Vec<char> = plain(s).chars().collect();
            c.windows(2).map(|w| (w[0], w[1])).collect::<BTreeSet<_>>()
        };
        // (a village alone isn't its "Oberwelten, Hauptstraße" spelled differently)
        if same(answer, &truth.place) {
            return false;
        }
        let answer: Vec<_> = answer.iter().map(|a| pairs(a)).collect();
        let like = |t: &Truth| {
            let of = |a: &BTreeSet<_>, b: &BTreeSet<_>| {
                2.0 * a.intersection(b).count() as f64 / (a.len() + b.len()).max(1) as f64
            };
            let all = answer.iter().flat_map(|a| t.street.iter().map(move |s| of(a, &pairs(s))));
            all.fold(0.0, f64::max)
        };
        let own = like(truth);
        if own < 0.6 {
            return false;
        }
        let others: BTreeMap<&Vec<String>, &Truth> =
            self.around(truth.at, 500.0).into_iter().map(|(_, t)| (&t.street, t)).collect();
        !others.values().any(|t| t.street != truth.street && like(t) >= own)
    }

    /// The number in its place and the names of that place, if the register has two numbers for this house (its lines are as
    /// `truth.sh` writes them for Czechia and Slovakia: all together, on the street, in the place) or only one, on a street.
    pub fn in_place<'a>(witnesses: &[&'a Truth]) -> Option<(&'a str, &'a [String])> {
        let of = |t: &'a Truth| {
            let on_street = !same(&t.street, &t.place);
            on_street.then(|| Some((t.numbers.last()?.as_str(), &t.place[..])))?
        };
        let first = of(witnesses.first()?)?;
        witnesses.iter().all(|w| of(w) == Some(first)).then_some(first)
    }

    /// Whether an address "place number" is the one of [`Register::in_place`].
    pub fn is_in_place(truth: (&str, &[String]), numbers: &[String], place: &[String]) -> bool {
        numbers.iter().any(|n| number(n) == truth.0) && same_place(place, truth.1)
    }

    /// The fields of the places in a row that are another locality of the register.
    pub fn false_places(&self, row: &Row, witnesses: &[&Truth]) -> Vec<usize> {
        let fine = |field: usize, names: &[String]| {
            witnesses.iter().any(|w| {
                let post = field == CITY && (same_place(names, &w.post) || same_place(names, &w.post_short));
                post || same_place(names, &w.place) || same_place(names, &w.municipality)
            })
        };
        let known = |n: &String| self.places.contains(&*plain(n));
        // a place has its name in many languages: it is wrong when none of them is right
        let wrong = |field: usize, names: &[String]| names.iter().any(known) && !fine(field, names);
        row.places.iter().filter(|(field, names)| wrong(*field, names)).map(|(field, _)| *field).collect()
    }

    /// Right (`Ok`), wrong (`Err(false)`) or missing (`Err(true)`) for each of [`ASKED`]; `None` where the register
    /// doesn't say or its witnesses don't agree.
    pub fn judge(&self, row: &Row, witnesses: &[&Truth]) -> Verdict {
        let Some(first) = witnesses.first() else { return Default::default() };
        let agreed = |f: fn(&Truth) -> &Vec<String>| {
            !f(first).is_empty() && witnesses.iter().all(|w| same(f(w), f(first)))
        };
        let verdict = |right: bool, there: bool| Some(if right { Ok(()) } else { Err(!there) });
        // everything but the street is a place of some size
        let places: Vec<String> = row.parts[STREET + 1..].iter().flatten().cloned().collect();
        let mut out: Verdict = Default::default();
        if row.sort != Sort::Street && agreed(|t| &t.street) {
            let ours = &row.parts[STREET];
            out[0] = verdict(same(ours, &first.street) || self.means(ours, first), !ours.is_empty());
        }
        if !first.postcode.is_empty() && witnesses.iter().all(|w| w.postcode == first.postcode) {
            let ours = row.postcode.as_deref().map(|p| p.replace(' ', ""));
            out[1] = verdict(ours.as_deref() == Some(&*first.postcode), ours.is_some());
        }
        if agreed(|t| &t.municipality) {
            out[2] = verdict(same_place(&places, &first.municipality), !row.parts[CITY].is_empty());
        }
        if agreed(|t| &t.place) {
            out[3] = verdict(same_place(&places, &first.place), !row.parts[CITY].is_empty());
            let shown = &row.parts[CITY];
            // (any of them may be the right address)
            let names =
                |w: &Truth| [&w.place, &w.municipality, &w.post, &w.post_short].map(|t| same_place(shown, t));
            let right = witnesses.iter().any(|w| names(w).contains(&true));
            out[4] = verdict(right, !shown.is_empty());
            out[5] = verdict(self.false_places(row, witnesses).is_empty(), true);
        }
        // a shop's house number: the register's address beside it, if no other is nearly as close
        if let (Sort::Poi, Some(of)) = (row.sort, self.beside(row.at)) {
            let ours = row.number.as_deref().map(number);
            out[6] = verdict(ours.is_some_and(|n| of.numbers.contains(&n)), row.number.is_some());
        }
        if agreed(|t| &t.post) {
            let shown = &row.parts[CITY];
            out[7] = verdict(same_place(shown, &first.post), !shown.is_empty());
        }
        out
    }
}

pub type Table = BTreeMap<(Sort, usize), Score>;

pub fn count(table: &mut Table, sort: Sort, verdict: &Verdict) {
    for (field, v) in verdict.iter().enumerate() {
        let score = table.entry((sort, field)).or_default();
        match v {
            Some(Ok(())) => score.right += 1,
            Some(Err(false)) => score.wrong += 1,
            Some(Err(true)) => score.missing += 1,
            None => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A village whose letters go to another one's post office, and that other village.
    const VILLAGES: &str = "15.0\t46.0\t7\t\tZgornji Log\tSevnica\t8290\tLoka - Polje\tLoka\n\
                            15.2\t46.0\t1\t\tLoka\tSevnica\t1434\tLoka\n\
                            15.4\t46.0\t1\t\tBlanca\tSevnica\t8283";

    /// What the judge says about house 7 if this is its town, and this a part of the town.
    fn shows(town: &str, part: &str) -> Verdict {
        shows_in(&Register::read(VILLAGES.as_bytes()).unwrap(), town, part)
    }

    fn shows_in(register: &Register, town: &str, part: &str) -> Verdict {
        let mut row = Row {
            id: "N1".into(),
            sort: Sort::House,
            at: spot(15.0, 46.0),
            country: "si".into(),
            number: Some("7".into()),
            postcode: None,
            parts: Default::default(),
            places: vec![(CITY, vec![town.into()]), (CITY - 1, vec![part.into()])],
        };
        row.parts[CITY] = vec![town.into()];
        register.judge(&row, &register.witnesses(row.sort, row.at, &["7".into()], &[]))
    }

    #[test]
    fn two_streets_at_one_spot_judge_nothing_in_any_order() {
        let mut lines = [
            "15.0\t46.0\t5\tRing\tLog\t\t",
            "15.0\t46.0\t5\tWeg\tLog\t\t",
            "15.0\t46.0002\t5\tRing\tLog\t\t",
        ];
        let five = |lines: &[&str]| {
            let register = Register::read(lines.join("\n").as_bytes()).unwrap();
            let found = register.witnesses(Sort::House, spot(15.0, 46.0), &["5".into()], &[]);
            found.into_iter().map(|t| t.street[0].clone()).collect::<Vec<_>>()
        };
        for _ in 0..3 {
            lines.rotate_left(1);
            assert!(five(&lines).is_empty());
        }
        lines.sort();
        assert_eq!(five(&[lines[0], lines[2]]), ["Ring"]);
    }

    #[test]
    fn addresses_at_one_spot_judge_only_what_they_agree_about() {
        let lines =
            ["15.0\t46.0\t7\tRing\tDorf\tWest\t12345\tWest", "15.0\t46.0\t7\tRing\tDorf\tEast\t12345\tEast"];
        let judge = |lines: [&str; 2]| {
            let register = Register::read(lines.join("\n").as_bytes()).unwrap();
            shows_in(&register, "West", "Dorf")
        };
        let verdict = judge(lines);
        assert_eq!(verdict, judge([lines[1], lines[0]]));
        // the postcode and the village, but not the municipality and the post's town
        assert_eq!([1, 2, 3, 7].map(|f| verdict[f].is_some()), [true, false, true, false]);
        // either town may be shown
        let register = Register::read(lines.join("\n").as_bytes()).unwrap();
        let shown = ["West", "East", "Nord"].map(|town| shows_in(&register, town, "Dorf")[4]);
        assert_eq!(shown, [Some(Ok(())), Some(Ok(())), Some(Err(false))]);
    }

    #[test]
    fn the_better_of_two_answers() {
        let all = |v| [v; 8];
        let (right, wrong, missing) = (Some(Ok(())), Some(Err(false)), Some(Err(true)));
        for (a, b, of) in
            [(right, wrong, right), (wrong, missing, wrong), (missing, right, right), (None, None, None)]
        {
            assert_eq!([best(all(a), all(b)), best(all(b), all(a))], [all(of); 2]);
        }
    }

    #[test]
    fn a_village_alone_is_no_street() {
        let line = "15.0\t46.0\t5\tHauptstraße|Oberwelten, Hauptstraße\tOberwelten\t\t";
        let register = Register::read(line.as_bytes()).unwrap();
        let means = |street: &str| register.means(&[street.into()], &register.list[0]);
        assert_eq!(["Oberwelten", "Hauptstrasze", "Oberwelten Hauptstr"].map(means), [false, true, true]);
    }

    #[test]
    fn a_part_of_a_register_judges_like_the_whole() {
        // only house 7's line, and the names of the other places
        let own = VILLAGES.lines().next().unwrap();
        let false_place = |more: &str| {
            let mut register = Register::read(own.as_bytes()).unwrap();
            register.add_places(more.as_bytes()).unwrap();
            shows_in(&register, "Zgornji Log", "Blanca")[5]
        };
        assert_eq!(false_place(""), Some(Ok(())));
        assert_eq!(false_place("Loka\nBlanca|Blanza"), Some(Err(false)));
    }

    #[test]
    fn the_town_shown_can_be_the_posts() {
        let (shown, no_false_place) = (4, 5);
        for town in ["Zgornji Log", "Sevnica", "Loka", "Loka-Polje"] {
            let verdict = shows(town, "");
            assert_eq!([verdict[shown], verdict[no_false_place]], [Some(Ok(())); 2], "{town}");
        }
        // the village is still another one
        assert_eq!(shows("Loka", "")[3], Some(Err(false)));
        assert_eq!(shows("Loka", "Loka")[no_false_place], Some(Err(false)));
        // only one is on its letters, and whole
        assert_eq!(shows("Loka-Polje", "")[7], Some(Ok(())));
        assert_eq!(["Loka", "Sevnica"].map(|t| shows(t, "")[7]), [Some(Err(false)); 2]);
        let verdict = shows("Blanca", "");
        assert_eq!([verdict[shown], verdict[no_false_place]], [Some(Err(false)); 2]);
    }
}
