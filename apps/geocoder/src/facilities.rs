//! Photon leaves out most facilities without a name or number. Match its records by OSM
//! type, id and class (a node can be both a toilet and a playground). Stream the much
//! larger OSM supplement after the dump, keeping only ids in memory.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{self, BufRead};

use serde::Deserialize;

use crate::dump::{Config, Place};
use crate::store::enc_osm;

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
pub struct Id(u64, u8);

pub fn id(osm: &str, key: &str, value: &str) -> Option<Id> {
    let kind = match (key, value) {
        ("amenity", "drinking_water") => 0,
        ("amenity", "toilets") => 1,
        ("amenity", "atm") => 2,
        ("leisure", "playground") => 3,
        _ => return None,
    };
    let osm = enc_osm(osm);
    (osm != 0).then_some(Id(osm, kind))
}

pub fn access_tag(key: &str) -> bool {
    matches!(
        key,
        "access"
            | "access:conditional"
            | "foot"
            | "foot:conditional"
            | "toilets:access"
            | "toilets:access:conditional"
            | "drinking_water"
            | "drinking_water:legal"
            | "drinking_water:conditional"
            | "disused"
            | "abandoned"
            | "locked"
            | "construction"
            | "operational_status"
    )
}

/// No access tag is usual for these facilities. Don't infer public access from a fee,
/// opening hours, or a more permissive tag alongside a restriction.
pub fn public(value: &str, tags: &BTreeMap<String, String>) -> bool {
    let tag = |k: &str| tags.get(k).map(|s| s.trim().to_ascii_lowercase());
    let open =
        |k: &str| matches!(tag(k).as_deref(), None | Some("yes" | "public" | "permissive" | "designated"));
    open("access")
        && open("foot")
        && !tags.contains_key("access:conditional")
        && !tags.contains_key("foot:conditional")
        && (value != "toilets"
            || (open("toilets:access") && !tags.contains_key("toilets:access:conditional")))
        && (value != "drinking_water"
            || (matches!(tag("drinking_water").as_deref(), None | Some("yes"))
                && tag("drinking_water:legal").as_deref() != Some("no")
                && !tags.contains_key("drinking_water:conditional")))
        && tag("construction").as_deref() != Some(value)
        && !["disused", "abandoned", "locked", "construction"]
            .iter()
            .any(|k| tag(k).as_deref() == Some("yes"))
        && !matches!(
            tag("operational_status").as_deref(),
            Some("broken" | "closed" | "out_of_order" | "non-operational" | "under_construction")
        )
}

#[derive(Deserialize)]
struct Facility {
    osm: String,
    key: String,
    value: String,
    lon: f64,
    lat: f64,
    tags: BTreeMap<String, String>,
}

#[derive(Default)]
pub struct Facilities {
    /// First dump position by identity. The workers finish out of order.
    seen: HashMap<Id, Option<u64>>,
    /// Dump positions to keep for name and address searches only.
    excluded: HashSet<u64>,
}

impl Facilities {
    pub fn into_excluded(self) -> HashSet<u64> {
        self.excluded
    }

    pub fn record(&mut self, id: Id, pos: u64, public: bool) {
        let first = self.seen.entry(id).or_insert(Some(pos));
        // A restriction in either source, including another country's copy, wins.
        if !public || first.is_none() {
            self.excluded.extend(first.take());
            self.excluded.insert(pos);
        } else if let Some(old) = first
            && *old != pos
        {
            self.excluded.insert((*old).max(pos));
            *old = (*old).min(pos);
        }
    }

    pub fn add_missing(
        &mut self,
        input: impl BufRead,
        cfg: &Config,
        mut add: impl FnMut(Place) -> io::Result<u64>,
    ) -> io::Result<()> {
        for line in input.lines() {
            let f: Facility = serde_json::from_str(&line?)?;
            let Some(id) = id(&f.osm, &f.key, &f.value) else {
                return Err(io::Error::other("invalid facility class or OSM id"));
            };
            if !public(&f.value, &f.tags) {
                self.excluded.extend(self.seen.insert(id, None).flatten());
                continue;
            }
            if self.seen.contains_key(&id) || f.tags.get("name").is_some_and(|s| !s.trim().is_empty()) {
                continue;
            }
            // No guessed address, fabricated name or new brand matches.
            let pos = add(Place {
                osm: f.osm,
                key: f.key,
                value: f.value,
                lon: f.lon,
                lat: f.lat,
                kind: "house".into(),
                extra: f
                    .tags
                    .into_iter()
                    .filter(|(k, _)| cfg.extra_tags.contains(k) || access_tag(k))
                    .collect(),
                ..Place::default()
            })?;
            self.seen.insert(id, Some(pos));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The overlay builder runs the same cases in scripts/data/extra-pois.test.ts.
    #[test]
    fn playground_access() {
        let cases: Vec<(bool, BTreeMap<String, String>)> =
            serde_json::from_str(include_str!("../testdata/playground-access.json")).unwrap();
        for (expected, tags) in cases {
            assert_eq!(public("playground", &tags), expected, "{tags:?}");
        }
    }

    #[test]
    fn access_is_independent_of_name_or_fee() {
        for (k, v) in [
            ("access", "no"),
            ("access", "Private"),
            ("access", "customers"),
            ("access", "permit"),
            ("foot", "no"),
            ("access:conditional", "no @ (Mo)"),
            ("foot:conditional", "private @ (Su)"),
            ("toilets:access", "customers"),
            ("locked", "yes"),
            ("operational_status", "broken"),
            ("disused", "yes"),
        ] {
            assert!(access_tag(k));
            assert!(!public("toilets", &[(k.into(), v.into())].into()), "{k}={v}");
        }
        for (k, v) in [
            ("drinking_water", "no"),
            ("drinking_water:legal", "no"),
            ("drinking_water:conditional", "no @ (Nov-Mar)"),
        ] {
            assert!(access_tag(k));
            let tags = [(k.into(), v.into())].into();
            assert!(!public("drinking_water", &tags));
            assert!(public("toilets", &tags));
        }
        assert!(public(
            "toilets",
            &[("access".into(), "permissive".into()), ("fee".into(), "yes".into())].into()
        ));
    }
}
