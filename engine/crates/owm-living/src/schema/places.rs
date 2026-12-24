//! Ported from protomaps/basemaps (BSD-3-Clause): layers/Places.java. Labels of countries, regions, towns
//! and quarters.

use std::collections::HashMap;
use std::sync::LazyLock;

use super::names::{set_names, set_refs};
use super::number::java_length;
use super::{SetAttrs, feature_id, new_feature, value, zoom};
use crate::feature::{Feature, Geom, Grid, Layer, Source};
use crate::model::Tags;

/// The population rank is how many of these a place reaches.
const POPULATION_BREAKS: [i32; 18] = [
    0,
    200,
    1_000,
    2_000,
    5_000,
    10_000,
    20_000,
    50_000,
    100_000,
    200_000,
    500_000,
    1_000_000,
    5_000_000,
    10_000_000,
    20_000_000,
    50_000_000,
    100_000_000,
    1_000_000_000,
];

/// Countries whose states and provinces get a label.
const REGION_COUNTRIES: [&str; 6] = ["US", "CA", "BR", "IN", "CN", "AU"];

/// Zooms and ranks from Natural Earth, for the places it knows (tiles/src/main/resources/places.csv).
struct WikidataConfig {
    min_zoom: i32,
    max_zoom: i32,
    rank_max: i64,
}

static WIKIDATA_CONFIGS: LazyLock<HashMap<&str, WikidataConfig>> = LazyLock::new(|| {
    let rows = include_str!("places.csv").lines().skip(1);
    rows.filter_map(|row| {
        let mut columns = row.split(',');
        let wikidata = columns.next()?;
        let mut number = || columns.next()?.parse::<i32>().ok();
        let (min_zoom, max_zoom, rank_max) = (number()?, number()?, number()?);
        Some((wikidata, WikidataConfig { min_zoom, max_zoom, rank_max: i64::from(rank_max) }))
    })
    .collect()
});

struct Kind<'a> {
    kind: &'static str,
    detail: &'a str,
    /// The population if the place has no tag for it, 0 for none.
    population_fallback: i32,
}

/// `osmKindsIndex`. Every place has one value, so the order doesn't matter here.
fn kind<'a>(tags: &'a Tags, country: Option<&str>) -> Option<Kind<'a>> {
    let place = tags.get("place")?;
    let (kind, detail, fallback) = match place {
        "country" => ("country", "", 0),
        "state" | "province" if country.is_some_and(|c| REGION_COUNTRIES.contains(&c)) => ("region", "", 0),
        "city" => ("locality", place, 5000),
        "town" => ("locality", place, 10000),

        // Neighborhood-scale places
        "neighbourhood" => ("neighbourhood", "", 0),
        "suburb" => ("neighbourhood", place, 0),
        "quarter" => ("macrohood", "", 0),

        // Smaller places
        "village" => ("locality", place, 2000),
        "locality" => ("locality", "", 1000),
        "hamlet" => ("locality", "", 200),
        "isolated_dwelling" => ("locality", "", 100),
        "farm" => ("locality", "", 50),
        "allotments" => ("locality", "", 1000),
        _ => return None,
    };
    let population_fallback = if value(tags, "population").is_some() { 0 } else { fallback };
    Some(Kind { kind, detail, population_fallback })
}

struct Zooms {
    min_zoom: i32,
    max_zoom: i32,
    kind_rank: i32,
}

/// `zoomsIndex`. Its rules for hamlets, farms and so on are left out: they ask for a detail that `kind`
/// (like the Java) only gives to cities, towns, villages and suburbs, so they never match.
fn zooms(kind: &Kind, population: i32) -> Zooms {
    let has_fallback = kind.population_fallback > 0;
    let (min_zoom, max_zoom, kind_rank) = match (kind.kind, kind.detail) {
        ("country", _) => (5, 8, 0),
        ("region", _) => (8, 11, 1),
        ("locality", "city") => (if has_fallback { 8 } else { 7 }, 15, 2),
        ("locality", "town") => (if has_fallback { 9 } else { 7 }, 15, 2),
        ("locality", "village") => (if population >= 2000 { 11 } else { 10 }, 15, 3),
        ("locality", _) => (if has_fallback { 12 } else { 11 }, 15, 4),
        ("macrohood", _) => (10, 15, 10),
        ("neighbourhood", "suburb") => (12, 15, 9),
        // neighbourhood
        _ => (12, 15, 11),
    };
    Zooms { min_zoom, max_zoom, kind_rank }
}

/// The population of a tag: all its digits, 0 if there are none or too many. `Matcher.getInteger`
fn population_of(tags: &Tags) -> i32 {
    let digits: String = tags.get("population").unwrap_or("").chars().filter(char::is_ascii_digit).collect();
    digits.parse().unwrap_or(0)
}

/// Lower ones win where labels collide: a low zoom, then the kind, then many inhabitants, then a short
/// name.
pub fn sort_key(min_zoom: i32, kind_rank: i32, population: i64, name: &str) -> i32 {
    /// Planetiler's SORT_KEY_MIN
    const MIN: i32 = -(1 << 21);
    const MAX_POPULATION: f64 = 40_000_000.0;
    const POPULATION_LEVELS: i32 = 65;

    // On a logarithmic scale, turned round so that the largest comes first
    let population = (MAX_POPULATION / population as f64).clamp(1.0, MAX_POPULATION);
    let level = (population.ln() / MAX_POPULATION.ln() * f64::from(POPULATION_LEVELS)).floor() as i32;

    let mut key = (min_zoom * 10).clamp(0, 150);
    key = key * 13 + kind_rank.clamp(0, 12);
    key = key * POPULATION_LEVELS + level.min(POPULATION_LEVELS - 1);
    key = key * 32 + java_length(name).min(31) as i32;
    key + MIN
}

fn label_grid(zoom: u8) -> Option<Grid> {
    match zoom {
        0..=11 => Some(Grid { size: 24.0, limit: 1 }),
        12..=14 => Some(Grid { size: 24.0, limit: 2 }),
        15 => Some(Grid { size: 16.0, limit: 3 }),
        _ => None,
    }
}

pub fn process(source: &Source, out: &mut Vec<Feature>) {
    let tags = source.tags;
    if !source.is_point() || !tags.has("place") {
        return;
    }
    let Some(name) = tags.get("name") else { return };
    let Some(kind) = kind(tags, source.country) else { return };

    let tagged_population = population_of(tags);
    let Zooms { mut min_zoom, mut max_zoom, kind_rank } = zooms(&kind, tagged_population);
    let population = if tagged_population == 0 { kind.population_fallback } else { tagged_population };
    let mut population_rank = POPULATION_BREAKS.iter().filter(|&&least| population >= least).count() as i64;

    let wikidata = tags.get("wikidata");
    if let Some(config) = wikidata.and_then(|id| WIKIDATA_CONFIGS.get(id)) {
        match kind.kind {
            "country" | "region" => {
                min_zoom = config.min_zoom;
                max_zoom = config.max_zoom;
            }
            "locality" => {
                min_zoom = config.min_zoom;
                population_rank = config.rank_max;
            }
            _ => {}
        }
    }

    // The table gives towns a last zoom of -1. Only countries and regions read it, so this is a country with
    // a town's Wikidata item
    if max_zoom < min_zoom {
        return;
    }

    let mut feature = new_feature(source, Layer::Places, Geom::Point);
    feature.id = feature_id(source);
    feature
        .set("kind", kind.kind)
        .set_text("kind_detail", tags.get("place"))
        .set("min_zoom", i64::from(min_zoom) + 1)
        .set_text("capital", tags.get("capital"))
        .set("population", i64::from(population))
        .set("population_rank", population_rank)
        .set_text("wikidata", wikidata);
    feature.min_zoom = zoom(min_zoom);
    feature.max_zoom = zoom(max_zoom);

    feature.sort_key = sort_key(min_zoom, kind_rank, i64::from(population), name);
    feature.set("sort_key", i64::from(feature.sort_key));

    feature.grid = Some(label_grid);
    // Larger than the grid's cells, so that neighbouring tiles choose the same labels
    feature.buffer = 24.0;
    feature.buffer_at = Some(|zoom| (zoom <= 12).then_some(64.0));

    set_names(&mut feature, tags, 0);
    set_refs(&mut feature, tags, 0);
    out.push(feature);
}
