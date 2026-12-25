//! How well known a place is, from 0 to 1: by its kind, and by how often people read about it on Wikipedia.
//!
//! The reading comes from QRank (https://qrank.toolforge.org, CC0): the page views of a year for each Wikidata item,
//! all of Wikipedia's languages together.

use std::collections::BTreeMap;
use std::io::{self, BufRead};

use owm_address::thing::Tags;

/// Views by Wikidata item, of those that are asked for.
#[derive(Default)]
pub struct Views {
    of: BTreeMap<u64, u64>,
    /// Trial: with the formula of the address rules.
    pub by_rules: bool,
}

fn item(id: &str) -> Option<u64> {
    id.trim().strip_prefix('Q')?.parse().ok()
}

/// The first item of a `wikidata` tag, which can be a list.
pub fn first_item(tag: &str) -> Option<u64> {
    tag.split(';').find_map(item)
}

impl Views {
    pub const NONE: Views = Views { of: BTreeMap::new(), by_rules: false };

    /// Trial: all of the file, 34 million items.
    pub fn all(file: impl BufRead) -> io::Result<Views> {
        let mut of = BTreeMap::new();
        for line in file.lines() {
            let line = line?;
            let Some((id, n)) = line.split_once(',') else { continue };
            if let (Some(id), Ok(n)) = (item(id), n.trim().parse()) {
                of.insert(id, n);
            }
        }
        Ok(Views { of, by_rules: std::env::var_os("OWM_IMPORTANCE").is_some_and(|v| v == "rules") })
    }

    /// `wanted`: only these are kept, the file has 34 million. `file`: QRank's lines, "Q64,123456".
    pub fn read(wanted: impl Iterator<Item = u64>, file: impl BufRead) -> io::Result<Views> {
        let mut views: BTreeMap<u64, u64> = wanted.map(|q| (q, 0)).collect();
        for line in file.lines().skip(1) {
            let line = line?;
            let row = line.split_once(',').and_then(|(q, n)| Some((item(q)?, n.trim().parse().ok()?)));
            let (q, n) = row.ok_or_else(|| io::Error::other(format!("no line of QRank: {line:?}")))?;
            if let Some(v) = views.get_mut(&q) {
                *v = n;
            }
        }
        Ok(Views { of: views, by_rules: std::env::var_os("OWM_IMPORTANCE").is_some_and(|v| v == "rules") })
    }

    pub fn of(&self, kind: &str, tags: &Tags) -> f64 {
        let wikidata = tags.get("wikidata");
        if self.by_rules {
            return owm_address::importance::importance(tags, self.views(wikidata));
        }
        self.importance(kind, wikidata)
    }

    fn views(&self, wikidata: Option<&str>) -> Option<u64> {
        wikidata.and_then(first_item).and_then(|q| self.of.get(&q)).copied()
    }

    /// `kind`: what most places of a kind have in the dumps we use today. The line through the views is what fits
    /// Luxembourg's dump best (999 places, rank correlation 0.71), so that ours can stand beside the others.
    pub fn importance(&self, kind: &str, wikidata: Option<&str>) -> f64 {
        let least = match kind {
            "country" => 0.35,
            "state" => 0.29,
            "county" => 0.24,
            "city" => 0.15,
            "district" => 0.13,
            "other" => 0.11,
            "locality" => 0.07,
            "street" => 0.05,
            _ => 0.0,
        };
        let views = self.views(wikidata).unwrap_or(0);
        let known = if views == 0 { 0.0 } else { 0.141 * libm::log10(views as f64) - 0.179 };
        // (four digits: a machine with another logarithm writes the same)
        (known.clamp(least, 1.0) * 1e4).round() / 1e4
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_many_read_about_is_important() {
        let file = "Entity,QRank\nQ64,1000000\nQ7,5\nQ9,10000\n";
        let views = Views::read([64, 7].into_iter(), file.as_bytes()).unwrap();
        assert_eq!(views.importance("city", Some("Q64")), 0.667);
        assert_eq!(views.importance("house", Some("x; Q64")), 0.667);
        assert_eq!(views.importance("city", Some("Q7")), 0.15, "not less than others of its kind");
        assert_eq!(views.importance("city", Some("Q9")), 0.15, "wasn't asked for");
        assert!(Views::read([1].into_iter(), "Entity\nQ1".as_bytes()).is_err());
    }
}
