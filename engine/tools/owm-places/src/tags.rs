// Ported to Rust from Nominatim 5.3.3 (https://nominatim.org), lib-lua/themes/nominatim/{init,presets}.lua and
// topics/full.lua. Those files are licensed under the Apache License, Version 2.0
// (see LICENSE-APACHE; Nominatim's README says so, the files don't):
// Copyright (C) 2025 by the Nominatim developer community. For a full list of authors see its git log.
// Changed: another language, one fixed configuration ("full" with extratags), and a fixed choice where the
// original depends on the order of a Lua table (several fallback tags; of two tags for the same part of the address,
// the one with "addr:" counts).
//! Which tags make an object a place, and which are its name and its address.

use std::collections::BTreeMap;

pub type Tags = BTreeMap<String, String>;

#[derive(Clone, Default, Debug, PartialEq)]
pub struct Row {
    pub key: String,
    pub value: String,
    pub name: Tags,
    pub address: Tags,
    pub extra: Tags,
}

impl Row {
    pub fn is_place(&self) -> bool {
        self.key == "place" || self.key == "boundary"
    }

    /// Adds a name to search for, if it isn't there.
    pub fn also_called(&mut self, name: &str) {
        let there = |(k, v): (&String, &String)| {
            (k.starts_with("name") || k == "alt_name") && v.split(';').any(|n| n.trim() == name)
        };
        if !self.name.iter().any(there) {
            let other = self.name.entry("alt_name".into()).or_default();
            *other = if other.is_empty() { name.into() } else { format!("{other};{name}") };
        }
    }
}

#[derive(Default, Debug)]
pub struct Found {
    pub admin_level: i16,
    pub rows: Vec<Row>,
    /// `addr:interpolation`, with the rest of the address
    pub interpolation: Option<(String, Tags)>,
    /// a postcode area (relations), or a postcode on something that is no place
    pub postcode_area: Option<String>,
    pub postcode_point: Option<String>,
}

/// What to do with a tag that can make a place.
#[derive(Clone, Copy, PartialEq)]
enum Use {
    Always,
    Named,
    NamedWithKey,
    Fallback,
    Never,
    Delete,
    Extra,
    PostcodeArea,
    Footway,
    Lock,
    /// only if the other tag isn't there, and only with a name
    NamedWithout(&'static str),
    Without(&'static str),
    With(&'static str, &'static str),
    NamedWith(&'static str, &'static str),
}

fn main_use(key: &str, value: &str) -> Option<Use> {
    use Use::*;
    Some(match (key, value) {
        ("boundary", "place" | "land_area") => Delete,
        ("boundary", "protected_area") => Fallback,
        ("boundary", "postal_code") => PostcodeArea,
        ("boundary", _) => Named,
        ("landuse", "cemetery") => Always,
        ("landuse", _) => Fallback,
        ("place", _) => Always,
        ("waterway", "riverbank") => Delete,
        ("waterway", _) => Named,
        ("natural", "yes" | "no" | "coastline") => Delete,
        ("natural", "saddle") => Fallback,
        ("natural", "water") => NamedWithout("water"),
        ("natural", _) => Named,
        ("mountain_pass", "no") => Delete,
        ("mountain_pass", _) => Always,
        ("water", "river" | "stream" | "canal" | "ditch" | "drain" | "fish_pass") => Never,
        ("water", "yes" | "intermittent" | "tidal") => Delete,
        ("water", _) => NamedWith("natural", "water"),
        (
            "aerialway" | "aeroway" | "amenity" | "club" | "craft" | "leisure" | "office" | "shop"
            | "tourism" | "highway" | "railway" | "building" | "historic" | "healthcare" | "junction"
            | "bridge" | "tunnel" | "emergency" | "military",
            "no",
        ) => Extra,
        ("aerialway", "pylon") => Extra,
        ("amenity", "parking_space" | "parking_entrance" | "waste_disposal" | "hunting_stand") => Extra,
        ("emergency", "yes" | "fire_hydrant") => Extra,
        ("healthcare" | "historic" | "military" | "tourism", "yes") => Extra,
        (
            "aerialway" | "aeroway" | "amenity" | "club" | "craft" | "emergency" | "military" | "office"
            | "shop",
            _,
        ) => Always,
        ("building" | "healthcare" | "historic" | "junction", _) => Fallback,
        ("bridge" | "tunnel", _) => NamedWithKey,
        (
            "highway",
            "turning_circle" | "mini_roundabout" | "noexit" | "crossing" | "give_way" | "stop"
            | "turning_loop" | "passing_place",
        ) => Extra,
        (
            "highway",
            "street_lamp" | "traffic_signals" | "service" | "cycleway" | "path" | "steps" | "bridleway"
            | "track" | "motorway_link" | "trunk_link" | "primary_link" | "secondary_link" | "tertiary_link",
        ) => Named,
        ("highway", "footway") => Footway,
        ("highway", _) => Always,
        ("information", "yes") => Delete,
        ("information", "route_marker" | "trail_blaze") => Never,
        ("information", _) => With("tourism", "information"),
        ("leisure", "nature_reserve" | "swimming_pool" | "garden" | "common") => Named,
        ("leisure", _) => Always,
        ("lock", "yes") => Lock,
        ("man_made", "pier" | "tower" | "bridge" | "water_tower" | "lighthouse" | "watermill" | "tunnel") => {
            Always
        }
        ("man_made", "works" | "dyke" | "adit") => Named,
        (
            "railway",
            "rail" | "abandoned" | "disused" | "razed" | "level_crossing" | "switch" | "signal"
            | "buffer_stop",
        ) => Extra,
        ("railway", _) => Named,
        ("tourism", "attraction") => Fallback,
        ("tourism", "information") => Without("information"),
        ("tourism", _) => Always,
        _ => return None,
    })
}

#[derive(PartialEq)]
enum Filter {
    Delete,
    Extra,
}

/// Tags that are no part of a place.
fn filter(key: &str) -> Option<Filter> {
    let starts = |all: &[&str]| all.iter().any(|p| key.starts_with(p));
    match key {
        "note"
        | "source"
        | "attribution"
        | "comment"
        | "fixme"
        | "created_by"
        | "tiger:cfcc"
        | "tiger:reviewed"
        | "import"
        | "ref:bygningsnr"
        | "building:ruian:type"
        | "type"
        | "is_in:postcode" => {
            return Some(Filter::Delete);
        }
        "name:full" | "name:etymology" | "name:signed" | "name:botanical" | "addr:TW:dataset" => {
            return Some(Filter::Extra);
        }
        _ => {}
    }
    if key.ends_with("source")
        || starts(&[
            "note:",
            "source:",
            "nysgissam:",
            "NHD:",
            "nhd:",
            "gnis:",
            "geobase:",
            "yh:",
            "osak:",
            "naptan:",
            "CLC:",
            "it:fvg:",
            "lacounty:",
            "ref:linz:",
            "survey:",
            "ref:ruian:",
        ])
    {
        return Some(Filter::Delete);
    }
    let parts = [
        "name:prefix:",
        "name:suffix:",
        "name:etymology:",
        "addr:street:",
        "addr:city:",
        "addr:district:",
        "addr:province:",
        "addr:subdistrict:",
        "addr:place:",
    ];
    (key.ends_with(":prefix") || key.ends_with(":suffix") || starts(&parts)).then_some(Filter::Extra)
}

#[derive(PartialEq, Clone, Copy)]
enum NameKind {
    Main,
    Extra,
    House,
}

fn name_kind(key: &str) -> Option<NameKind> {
    match key {
        "addr:housename" => return Some(NameKind::House),
        "ref" | "int_ref" | "nat_ref" | "reg_ref" | "loc_ref" | "old_ref" | "ISO3166-2" | "iata" | "icao"
        | "faa" => {
            return Some(NameKind::Extra);
        }
        "brand" => return Some(NameKind::Main),
        _ => {}
    }
    let base = key.split_once(':').map_or(key, |(b, _)| b);
    let main = [
        "name",
        "int_name",
        "reg_name",
        "loc_name",
        "old_name",
        "alt_name",
        "official_name",
        "place_name",
        "short_name",
    ];
    (main.contains(&base) || key.starts_with("alt_name_")).then_some(NameKind::Main)
}

/// An address tag as the address calls it, and whether it makes something a house.
fn address_key(key: &str) -> Option<(&str, bool)> {
    Some(match key {
        "addr:housenumber" | "addr:conscriptionnumber" | "addr:streetnumber" => (&key[5..], true),
        "addr:interpolation" => ("interpolation", false),
        "postal_code" | "postcode" | "addr:postcode" | "tiger:zip_left" | "tiger:zip_right" => {
            ("postcode", false)
        }
        "country_code" | "ISO3166-1" | "addr:country_code" | "is_in:country_code" | "addr:country"
        | "is_in:country" => ("country", false),
        "tiger:county" => (key, false),
        _ => (key.strip_prefix("addr:").or_else(|| key.strip_prefix("is_in:"))?, false),
    })
}

/// `way`: ways can be interpolations, relations postcode areas.
pub fn read<'a>(tags: impl Iterator<Item = (&'a str, &'a str)>, way: bool, relation: bool) -> Found {
    let all: Tags = tags.map(|(k, v)| (k.to_string(), v.to_string())).collect();
    let mut found = Found { admin_level: 15, ..Found::default() };
    if let Some(l) = all.get("admin_level").and_then(|l| l.trim().parse::<f64>().ok()) {
        if l.fract() == 0.0 && (1.0..=15.0).contains(&l) {
            found.admin_level = l as i16;
        }
    }
    let (mut inside, mut extra) = (Tags::new(), Tags::new());
    let mut any = false;
    for (k, v) in &all {
        let main = main_use(k, v);
        let extra_tag = main == Some(Use::Extra) || (main.is_none() && filter(k) == Some(Filter::Extra));
        if main == Some(Use::Delete)
            || k == "admin_level"
            || (main.is_none() && filter(k) == Some(Filter::Delete))
        {
            continue;
        }
        if extra_tag {
            extra.insert(k.clone(), v.clone());
            continue;
        }
        any |= main.is_some()
            || k == "addr:housename"
            || address_key(k).is_some_and(|(a, house)| house || a == "interpolation" || a == "postcode");
        inside.insert(k.clone(), v.clone());
    }
    if !any {
        return found;
    }
    // a boundary that is a place too is only a boundary
    if inside.get("boundary").is_some_and(|b| b == "administrative") {
        if let Some(p) = inside.get("place").filter(|p| !p.starts_with("isl")).cloned() {
            inside.remove("place");
            extra.insert("place".into(), p);
        }
    }

    let (mut name, mut address) = (Tags::new(), Tags::new());
    let (mut has_name, mut house) = (false, false);
    let (mut rest, mut parts) = (Tags::new(), vec![]);
    for (k, v) in inside {
        if let Some(kind) = name_kind(&k) {
            has_name |= kind != NameKind::Extra;
            house |= kind == NameKind::House;
            name.insert(k, v);
        } else if let Some((a, is_house)) = address_key(&k) {
            has_name |= is_house;
            house |= is_house;
            parts.push((!k.starts_with("addr:"), a.to_string(), v));
        } else {
            rest.insert(k, v);
        }
    }
    parts.sort();
    for (_, key, value) in parts {
        address.entry(key).or_insert(value);
    }
    if address.get("country").is_some_and(|c| c.len() != 2) {
        address.remove("country");
    }
    if let (true, Some(kind), None) = (way, address.get("interpolation"), address.get("housenumber")) {
        let others = address.iter().filter(|(k, _)| *k != "interpolation");
        found.interpolation = Some((kind.clone(), others.map(|(k, v)| (k.clone(), v.clone())).collect()));
    }

    let mut fallback: Option<(String, String)> = None;
    let mut postcode_area = false;
    for (k, v) in &rest {
        let mut names = name.clone();
        let is = |key: &str, value: &str| rest.get(key).is_some_and(|v| v == value);
        let taken = match main_use(k, v) {
            Some(Use::Always) => true,
            Some(Use::Named) => has_name,
            Some(Use::NamedWithKey) => {
                let prefix = format!("{k}:name");
                let own = rest.iter().filter_map(|(n, v)| {
                    let end = n.strip_prefix(&prefix)?;
                    (end.is_empty() || end.starts_with(':'))
                        .then(|| (n[k.len() + 1..].to_string(), v.clone()))
                });
                names = own.collect();
                !names.is_empty()
            }
            Some(Use::Footway) => {
                let kind = all.get("footway").map(|f| &**f);
                has_name && !matches!(kind, Some("sidewalk" | "crossing" | "link"))
            }
            Some(Use::Lock) => {
                let lock = all.get("lock_name").filter(|_| all.contains_key("waterway"));
                names = lock.map(|n| ("name".to_string(), n.clone())).into_iter().collect();
                if let (Some(_), Some(r)) = (lock, all.get("lock_ref")) {
                    names.insert("ref".into(), r.clone());
                }
                lock.is_some()
            }
            Some(Use::NamedWithout(key)) => has_name && !rest.contains_key(key),
            Some(Use::Without(key)) => !rest.contains_key(key),
            Some(Use::With(key, value)) => is(key, value),
            Some(Use::NamedWith(key, value)) => has_name && is(key, value),
            Some(Use::Fallback) => {
                if has_name && fallback.is_none() {
                    fallback = Some((k.clone(), v.clone()));
                }
                false
            }
            Some(Use::PostcodeArea) => {
                postcode_area = true;
                if relation {
                    found.postcode_area = address.get("postcode").cloned();
                }
                false
            }
            _ => false,
        };
        if taken {
            found.rows.push(Row {
                key: k.clone(),
                value: v.clone(),
                name: names,
                address: address.clone(),
                extra: Tags::new(),
            });
        }
    }
    if found.rows.is_empty() {
        if let Some((key, value)) = fallback {
            found.rows.push(Row { key, value, name, address, extra: Tags::new() });
        } else if house {
            // only an address: of the names only that of the house counts
            name.retain(|k, _| k == "addr:housename");
            found.rows.push(Row {
                key: "place".into(),
                value: "house".into(),
                name,
                address,
                extra: Tags::new(),
            });
        } else if !postcode_area {
            found.postcode_point = address.get("postcode").cloned();
        }
    }
    for row in &mut found.rows {
        row.extra = extra.clone();
        let others = rest.iter().filter(|(k, _)| **k != row.key && !k.starts_with("tiger:"));
        row.extra.extend(others.map(|(k, v)| (k.clone(), v.clone())));
        for (k, v) in &all {
            if (k == "wikidata" || k == "wikipedia" || k == "capital" || k.starts_with("wikipedia:"))
                && !row.extra.contains_key(k)
            {
                row.extra.insert(k.clone(), v.clone());
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(tags: &[(&str, &str)]) -> Vec<(String, String)> {
        let found = read(tags.iter().copied(), true, false);
        found.rows.into_iter().map(|r| (r.key, r.value)).collect()
    }
    fn row(k: &str, v: &str) -> Vec<(String, String)> {
        vec![(k.into(), v.into())]
    }

    #[test]
    fn a_house_is_its_building_or_only_an_address() {
        assert_eq!(rows(&[("building", "yes")]), []);
        assert_eq!(rows(&[("building", "yes"), ("addr:housenumber", "1")]), row("building", "yes"));
        assert_eq!(rows(&[("addr:housenumber", "1"), ("entrance", "yes")]), row("place", "house"));
        assert_eq!(rows(&[("addr:street", "A")]), []);
    }

    #[test]
    fn an_object_can_be_two_places() {
        let all = rows(&[("amenity", "cafe"), ("shop", "bakery"), ("building", "yes"), ("name", "A")]);
        assert_eq!(all, [row("amenity", "cafe"), row("shop", "bakery")].concat());
    }

    #[test]
    fn streets_without_a_name_are_places_but_paths_are_not() {
        assert_eq!(rows(&[("highway", "residential")]), row("highway", "residential"));
        assert_eq!(rows(&[("highway", "footway")]), []);
        assert_eq!(rows(&[("highway", "crossing"), ("name", "A")]), []);
    }

    #[test]
    fn a_boundary_that_is_a_place_too_is_a_boundary() {
        let tags = [("boundary", "administrative"), ("place", "town"), ("name", "A"), ("admin_level", "8")];
        let found = read(tags.iter().copied(), false, true);
        assert_eq!((found.rows.len(), found.admin_level), (1, 8));
        assert_eq!(found.rows[0].extra.get("place").map(|p| &**p), Some("town"));
    }

    #[test]
    fn a_tunnel_has_its_own_name() {
        let tags = [("highway", "primary"), ("name", "Street"), ("tunnel", "yes"), ("tunnel:name", "Tunnel")];
        let found = read(tags.iter().copied(), true, false);
        assert_eq!(found.rows[1].key, "tunnel");
        assert_eq!(found.rows[1].name, Tags::from([("name".into(), "Tunnel".into())]));
    }
}
