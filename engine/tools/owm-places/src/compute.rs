//! From OSM to a dump in one go, with the address rules of `owm-address`.

use std::borrow::Cow;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{self, BufRead, Write};

use owm_address::answer::{Kind as What, Rules};
use owm_address::country::Role;
use owm_address::geo::Spot;
use owm_address::names;
use owm_address::thing::{self, Group, Id, Shape, Thing};
use owm_address::{Answer, Evidence, Named};
use owm_living::cell::Cell;
use owm_living::model::{Pos, Relation, Tags};
use serde_json::{Value, json};

use crate::dump;
use crate::extract::Region;
use crate::importance::{self, Views};
use crate::living::{Counted, NO_POSTCODE, Written};
use crate::objects::{Object, Raw, group};
use crate::postcodes::{self, Sum, Town, position};
use crate::records::{self, Head, Parts, country};
use crate::{middle, tags};

/// What a dump calls it.
fn word(kind: What) -> &'static str {
    match kind {
        What::House => "house",
        What::Street => "street",
        What::Locality => "locality",
        What::District => "district",
        What::City => "city",
        What::County => "county",
        What::State => "state",
        What::Country => "country",
        What::Other => "other",
    }
}

/// Which part of a dump's address a role is.
fn part(role: &Role) -> &'static str {
    match role {
        Role::Country => "country",
        Role::State => "state",
        Role::County => "county",
        Role::Municipality | Role::Section => "other",
        Role::Suburb => "district",
        Role::Neighbourhood => "locality",
    }
}

fn collect(region: &Region) -> io::Result<(Vec<Object>, Vec<Group>)> {
    let (mut all, mut groups) = (vec![], vec![]);
    all.extend(region.tagged.values().filter_map(|n| Raw::of_node(n).object()));
    all.extend(region.ways.values().filter_map(|w| Raw::of_way(w)?.object()));
    for r in region.relations.values() {
        groups.extend(group(r));
        let raw = Raw::of_relation(r, |way| Ok(region.ways.get(&way).cloned()))?;
        all.extend(raw.and_then(|raw| raw.object()));
    }
    all.sort_by_key(|o| o.thing.id);
    groups.sort_by_key(|g| g.id);
    Ok((all, groups))
}

/// `street`: the road and its name, or what stands in its place.
fn parts<'a>(
    answer: &Answer,
    street: Option<(Option<Id>, Option<&str>)>,
    own: Option<Id>,
    tags: impl Fn(Id) -> Option<&'a thing::Tags>,
) -> Parts {
    let what = word(answer.kind);
    let mut parts = Parts::default();
    // the tags of an object, or a name that is only written somewhere
    let mut add = |kind: &str, object: Option<Id>, name: Option<&str>| {
        let tags = object.and_then(&tags).into_iter().flat_map(|t| t.iter());
        // (of two that are the same the last counts)
        parts.add(what, kind, &tags.chain(name.map(|n| ("name", n))).collect::<Vec<_>>());
    };
    if let Some((road, name)) = street {
        add("street", road, name);
    }
    let town = answer.town.iter().map(|(n, _)| ("city", n));
    for (kind, n) in town.clone().chain(answer.parts.iter().map(|(r, n)| (part(r), n))) {
        // (the town can be one of the parts, and an object isn't a part of itself)
        let again = kind == "city" && town.clone().any(|(_, t)| t == n && !std::ptr::eq(t, n));
        if own.is_none_or(|own| *n != Named::Object(own)) && !again {
            match n {
                Named::Object(id) => add(kind, Some(*id), None),
                Named::Text(text) => add(kind, None, Some(text)),
            }
        }
    }
    // "Nykøbing F": the names on the map too, or nobody finds it with "Nykøbing Falster" or in another language
    let is_part = |id: &Id| answer.parts.iter().any(|(_, n)| *n == Named::Object(*id));
    if let Some(place) = answer.town_place.filter(|id| own != Some(*id) && !is_part(id)) {
        parts.also_in(tags(place).into_iter().flat_map(|t| t.iter()));
    }
    parts
}

fn object_id(id: Id) -> (&'static str, i64) {
    match id {
        Id::Node(n) => ("N", n),
        Id::Way(n) => ("W", n),
        Id::Relation(n) => ("R", n),
    }
}

/// The row of a town that is on the map as a border and as a point: what the border says, and what only the point says.
fn town(border: &tags::Row, admin_level: i16, seat: &Thing) -> tags::Row {
    let (way, relation) = (matches!(seat.id, Id::Way(_)), matches!(seat.id, Id::Relation(_)));
    let seat_row = tags::read(seat.tags.iter(), way, relation).rows.into_iter().find(tags::Row::is_place);
    let seat_row = seat_row.unwrap_or_default();
    let mut row = border.clone();
    if (&*row.key, &*row.value) == ("boundary", "administrative") {
        row.extra.insert("admin_level".into(), admin_level.to_string());
    }
    row.extra.remove("place");
    (row.key, row.value) = ("place".into(), seat.tags.get("place").unwrap_or("yes").into());
    for (all, more) in [(&mut row.name, &seat_row.name), (&mut row.extra, &seat_row.extra)] {
        for (k, v) in more {
            all.entry(k.clone()).or_insert_with(|| v.clone());
        }
    }
    // (they can be spelled in two ways, most often in a language of somewhere else)
    let names = seat_row.name.iter().filter(|(k, _)| *k == "name" || k.starts_with("name:"));
    for (_, other) in names.filter(|(k, v)| border.name.get(*k).is_some_and(|own| own != *v)) {
        row.also_called(other);
    }
    if let Some(full) = seat.tags.full_name() {
        row.also_called(&full);
    }
    row
}

/// Where a settlement is shown.
fn center(seat: &Thing) -> Option<Pos> {
    let lines = |all: &[Vec<Spot>]| -> Vec<Vec<Pos>> {
        all.iter().map(|l| l.iter().map(|s| position(*s)).collect()).collect()
    };
    match &seat.shape {
        Shape::Point(at) => Some(position(*at)),
        Shape::Lines(all) => middle::of_lines(&lines(all)),
        Shape::Area(all) => middle::of_area(&lines(all)),
    }
}

/// What has to be known to write about an object.
pub struct Knowledge<'a> {
    pub evidence: Evidence,
    pub rules: Rules,
    /// the country of what lies in no country's border
    pub home: &'a str,
    pub by_id: HashMap<Id, &'a Thing>,
    pub views: &'a Views<'a>,
}

impl Knowledge<'_> {
    /// All that is written about an object: its lines, those of the houses along it, and the postcode it counts for.
    pub fn all(&self, o: &Object) -> io::Result<Written> {
        let answer = |o: &Object| self.evidence.ask(&self.rules, &o.thing, self.home);
        let (mut lines, mut stated, mut silent) = (vec![], None, vec![]);
        if let Some(answer) = answer(o) {
            lines = self.lines(o, &answer, &mut silent)?;
            stated = postcodes::stated(&o.thing, &answer);
        }
        let mut houses = vec![];
        for house in self.evidence.houses_along(&o.thing) {
            let Shape::Point(at) = house.shape else { continue };
            let house = Object::between(house, at);
            if let Some(answer) = answer(&house) {
                for line in self.lines(&house, &answer, &mut silent)? {
                    // (the search gives them no id: it is the line's, the same for all of them)
                    houses.extend(dump::records(&line).cloned().map(|mut one| {
                        one["on_line"] = true.into();
                        one
                    }));
                }
            }
        }
        if !houses.is_empty() {
            lines.push(json!({"type": "Place", "content": houses}));
        }
        Written::new(&lines, stated, silent)
    }

    /// The lines of an object: one for each of its main tags. A town that is on the map twice has one line. `silent` gets
    /// of each record without a postcode the places whose postcode it can get.
    fn lines(&self, o: &Object, answer: &Answer, silent: &mut Vec<Vec<Town>>) -> io::Result<Vec<Value>> {
        let places = owm_address::postcodes::lacks(answer);
        let lacks = !places.is_empty();
        let postcode = answer.postcode.as_ref().map(|p| &*p.0).or(lacks.then_some(NO_POSTCODE));
        let own_town = o.thing.tags.first(&["addr:city", "addr:town", "addr:village", "addr:hamlet"]);
        let parts = |street| {
            let mut parts = parts(answer, street, Some(o.thing.id), |id| Some(&self.by_id.get(&id)?.tags));
            own_town.iter().for_each(|town| parts.calls_itself_in(town));
            parts
        };
        let street = answer.street.as_ref().map(|(street, _)| (street.road, Some(&*street.name)));
        let mut addresses = vec![(parts(street), &answer.numbers)];
        // "Dvorce 123" for "Hlavní 123/5, Dvorce": the village stands where the street does
        if let Some(second) = &answer.in_place {
            let place = match &second.place {
                Named::Object(id) => (Some(*id), None),
                Named::Text(name) => (None, Some(&**name)),
            };
            let second = (parts(Some(place)), &second.numbers);
            // (in a village without streets that is the same)
            let street = |parts: &Parts| parts.json().get("street").cloned();
            if second.1 != addresses[0].1 || street(&second.0) != street(&addresses[0].0) {
                addresses.push(second);
            }
        }
        let own = self.views.importance(&o.thing.tags)?;
        let mut rows: Vec<_> = o.rows.iter().map(|r| (Cow::Borrowed(r), o.center, own)).collect();
        if answer.same_as.is_some() {
            rows.retain(|r| !r.0.is_place());
        }
        if let Some(seat) = answer.seat.and_then(|id| self.by_id.get(&id)) {
            // (an island's border can have a row for the island too; the border comes first)
            let mut first = true;
            rows.retain(|r| !r.0.is_place() || std::mem::take(&mut first));
            for (row, at, known) in rows.iter_mut().filter(|r| r.0.is_place()) {
                *row = Cow::Owned(town(row, o.admin_level, seat));
                *at = center(seat).unwrap_or(*at);
                *known = known.max(self.views.importance(&seat.tags)?);
            }
        }
        rows.sort_by(|(a, ..), (b, ..)| (&a.key, &a.value).cmp(&(&b.key, &b.value)));
        let line = |(row, center, importance): (Cow<tags::Row>, Pos, f64)| {
            let head = Head {
                object: object_id(o.thing.id),
                row: &row,
                admin_level: o.admin_level,
                kind: word(answer.kind),
                country: &answer.country,
                postcode,
                importance,
                center,
                bounds: o.bounds,
            };
            head.line(&addresses)
        };
        let lines: Vec<Value> = rows.into_iter().filter_map(line).collect();
        if lacks {
            silent.extend(lines.iter().flat_map(dump::records).map(|_| places.clone()));
        }
        Ok(lines)
    }
}

/// The line of a postcode. `tags`: of the towns its houses are in, and of the borders around them.
pub fn postcode<'a>(
    (country, code): &postcodes::Key,
    houses: &Sum,
    tags: impl Fn(Id) -> Option<&'a thing::Tags>,
) -> Option<Value> {
    let answer = owm_address::postcodes::answer(country, code, &houses.homes, |id| tags(id)?.get("name"));
    let mut parts = parts(&answer, None, None, &tags);
    // the other towns can be searched for, if one house in 20 is there. (A town can lie in two municipalities, and be its
    // point for some houses, its border for others and a text for more: each can have names that the others don't.)
    let mut towns: BTreeMap<Result<String, Id>, (u64, BTreeSet<&Named>)> = BTreeMap::new();
    for (town, n) in houses.homes.iter().filter_map(|(home, n)| Some((home.town.as_ref()?, n))) {
        let name = match town {
            Named::Object(id) => tags(*id).and_then(|t| t.get("name")).ok_or(*id),
            Named::Text(name) => Ok(&**name),
        };
        let (count, forms) = towns.entry(name.map(names::key)).or_default();
        *count += n;
        forms.insert(town);
    }
    let mut others: Vec<_> = towns.into_values().filter(|(n, _)| n * 20 >= houses.count).collect();
    others.sort_by_key(|(n, _)| Reverse(*n));
    for town in others.into_iter().flat_map(|(_, forms)| forms) {
        match town {
            Named::Object(id) => parts.also_in(tags(*id).into_iter().flat_map(|t| t.iter())),
            Named::Text(name) => parts.also_in([("name", &**name)].into_iter()),
        }
    }
    let (center, b) = (position(houses.middle()?), houses.bounds()?);
    let bounds = (position(b.min), position(b.max));
    Some(records::postcode(code, country, center, bounds, &parts, importance::POSTCODE))
}

/// What a dump starts with. `time`: how old the data is, empty if nobody said it.
pub fn first_line(time: &str) -> Value {
    let mut content = json!({"version": "0.1.0", "generator": "owm-places"});
    if !time.is_empty() {
        content["data_timestamp"] = time.into();
    }
    json!({"type": "NominatimDumpFile", "content": content})
}

/// The names of the countries whose borders are here, whole or not.
pub fn countries<'a>(relations: impl Iterator<Item = &'a Relation>) -> Value {
    let mut all: Vec<_> = relations.filter(|r| r.tags.get("admin_level") == Some("2")).collect();
    all.sort_by_key(|r| r.id);
    let code = |t: &Tags| Some(t.get("ISO3166-1:alpha2").or(t.get("ISO3166-1"))?.to_string());
    let line = |r: &&Relation| {
        let code =
            code(&r.tags).filter(|c| c.len() == 2 && r.tags.get("boundary") == Some("administrative"))?;
        Some(country(&code, r.tags.iter()))
    };
    json!({"type": "CountryInfo", "content": all.iter().filter_map(line).collect::<Vec<_>>()})
}

/// `home`: the country of what lies in no country's border. Empty if the extract has the border of its country.
/// `views`: QRank's lines.
pub fn run(region: &Region, home: &str, views: impl BufRead, mut out: impl Write) -> io::Result<()> {
    let start = std::time::Instant::now();
    let (all, groups) = collect(region)?;
    let took = |what: &str| eprintln!("{:>7} ms: {what}", start.elapsed().as_millis());
    took("collected");
    let useful = all.iter().map(|o| &o.thing).filter(|t| thing::uses(&t.tags).any());
    let evidence = Evidence::new(useful, &groups);
    took("evidence");
    dump::write(&first_line(""), &mut out)?;
    dump::write(&countries(region.relations.values()), &mut out)?;
    let items = all.iter().filter_map(|o| importance::first_item(o.thing.tags.get("wikidata")?));
    let views = Views::read(items, views)?;
    took("views");
    let by_id = all.iter().map(|o| (o.thing.id, &o.thing)).collect();
    let know = Knowledge { evidence, rules: Rules::default(), home, by_id, views: &views };
    let asked: Vec<&Object> = all.iter().filter(|o| o.is_asked()).collect();
    let (mut counted, mut silent) = (Counted::default(), vec![]);
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    // some thousand at a time, so that they don't pile up; each thread's part is written in turn: always the same order
    for some in asked.chunks(4096 * cores) {
        let records = std::thread::scope(|threads| {
            let know = &know;
            let parts = some
                .chunks(some.len().div_ceil(cores))
                .map(|part| threads.spawn(move || part.iter().map(|o| know.all(o)).collect::<Vec<_>>()));
            let parts: Vec<_> = parts.collect();
            parts.into_iter().flat_map(|p| p.join().expect("a thread stopped")).collect::<Vec<_>>()
        });
        for record in records {
            let written = record?;
            counted.count(Cell(0), &written, 1);
            if written.silent.is_empty() {
                out.write_all(written.lines(|_| Ok(None))?.as_bytes())?;
            } else {
                silent.push(written);
            }
        }
    }
    // (their towns' postcodes are known only now)
    let codes: BTreeMap<&Town, &str> = counted.towns.iter().filter_map(|(t, sum)| Some((t, sum.code()?))).collect();
    let code = |town: &Town| Ok(codes.get(town).map(|code| code.to_string()));
    silent.iter().try_for_each(|written| out.write_all(written.lines(code)?.as_bytes()))?;
    took("records");
    let tags = |id| Some(&know.by_id.get(&id)?.tags);
    let mut lines = counted.postcodes.iter().filter_map(|(key, houses)| postcode(key, houses, tags));
    lines.try_for_each(|line| dump::write(&line, &mut out))?;
    took("postcodes");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use owm_address::postcodes::Home;

    #[test]
    fn a_town_is_one_for_a_postcode_whatever_its_form() {
        let text = |name: &str| Named::Text(name.into());
        let home = |town: Named, around: &str| Home {
            town: Some(town),
            parts: vec![(Role::Municipality, text(around))],
        };
        // 4 of 53 are in Dorf, 2 in Hof
        let homes = [
            (home(text("Ort"), "Ort"), 47),
            (home(text("Dorf"), "Ort"), 1),
            (home(Named::Object(Id::Node(1)), "Ort"), 1),
            (home(Named::Object(Id::Relation(1)), "Au"), 2),
            (home(text("Hof"), "Au"), 2),
        ];
        let point = thing::Tags::new([("name", "Dorf"), ("name:de", "Dorf")]);
        let border = thing::Tags::new([("name", "dorf"), ("name:fr", "Village")]);
        let tags = |id| match id {
            Id::Node(1) => Some(&point),
            Id::Relation(1) => Some(&border),
            _ => None,
        };
        let one = Spot { x: 2_200_000_000, y: 1_400_000_000 };
        let (x, y) = (one.x as u64, one.y as u64);
        let (xx, yy) = (53 * (x * x) as u128, 53 * (y * y) as u128);
        let houses = Sum { count: 53, x: 53 * x, y: 53 * y, xx, yy, homes: homes.into() };
        let line = postcode(&("de".into(), "12345".into()), &houses, tags).unwrap();
        let expected = json!({"city": "Ort", "other": ["Ort", "Dorf", "dorf"], "other:de": "Dorf", "other:fr": "Village"});
        assert_eq!(line["content"][0]["address"], expected);
    }

    #[test]
    fn a_town_can_be_found_by_the_names_of_its_border_and_of_its_point() {
        let border = [("name", "Boechout"), ("name:ru", "Бухаут"), ("alt_name", "Boekhout")];
        let border = [&border[..], &[("boundary", "administrative"), ("admin_level", "8")]].concat();
        let border = tags::read(border.into_iter(), false, true).rows.remove(0);
        let point =
            [("place", "town"), ("name", "Boechout"), ("name:ru", "Букхаут"), ("name:fr", "Boechout")];
        let shape = Shape::Point(Spot { x: 0, y: 0 });
        let seat = Thing { id: Id::Node(1), tags: thing::Tags::new(point), shape };
        let names = town(&border, 8, &seat).name;
        let names: Vec<_> = names.iter().map(|(k, v)| (&**k, &**v)).collect();
        let expected = [
            ("alt_name", "Boekhout;Букхаут"),
            ("name", "Boechout"),
            ("name:fr", "Boechout"),
            ("name:ru", "Бухаут"),
        ];
        assert_eq!(names, expected);

        // (what only the point has stays too)
        let point = [
            ("place", "suburb"),
            ("name", "Ville Haute"),
            ("name:suffix", "(Mitte)"),
            ("alt_name", "Centre"),
        ];
        let seat = Thing { tags: thing::Tags::new(point), ..seat };
        let border = [("name", "Ville-Haute"), ("boundary", "administrative"), ("admin_level", "9")];
        let border = tags::read(border.into_iter(), false, true).rows.remove(0);
        assert_eq!(town(&border, 9, &seat).name["alt_name"], "Centre;Ville Haute;Ville Haute (Mitte)");
    }
}
