//! Ported from protomaps/basemaps (BSD-3-Clause): layers/Boundaries.java. Countries and regions below zoom
//! 6 come from Natural Earth, not from here.
//!
//! The lines are the ways of the boundary relations. A way that several relations share is one line, with
//! the highest of their levels (the smallest number).

use super::number::parse_int;
use super::{SetAttrs, feature_id, new_feature, zoom};
use crate::feature::{Feature, Geom, Layer, Source};
use crate::model::Tags;

pub fn process(source: &Source, out: &mut Vec<Feature>) {
    if !source.can_be_line() {
        return;
    }
    // Beware coastlines and coastal waters (eg with admin borders in large estuaries)
    // like mouth of Columbia River between Oregon and Washington in USA
    if source.tags.is("natural", &["coastline"]) || source.tags.is("maritime", &["yes"]) {
        return;
    }
    let relations = || source.parents.iter().filter_map(|parent| admin_record(parent.tags));
    let Some(level) = relations().map(|relation| relation.level).min() else { return };
    let disputed_relation = relations().any(|relation| relation.disputed);

    let (kind, min_zoom) = match level {
        2 => ("country", 6),
        // 3 is used in Colombia, Brazil, Kenya (historical)
        3 | 4 => ("region", 6),
        // 5 is used in Colombia, Brazil
        5 | 6 => ("county", 8),
        _ => ("locality", 10),
    };

    let disputed =
        disputed_relation || source.tags.is("boundary", &["disputed", "claim"]) || is_disputed(source.tags);
    let sort_rank = if disputed { 288 } else { 289 };

    let mut feature = new_feature(source, Layer::Boundaries, Geom::Line);
    feature.id = feature_id(source);
    feature.set("kind", kind).set("kind_detail", i64::from(level)).set("sort_rank", i64::from(sort_rank));
    if disputed {
        feature.set("disputed", true);
    }
    feature.sort_key = sort_rank;
    feature.min_size = 0.0;
    feature.min_zoom = zoom(min_zoom);
    out.push(feature);
}

fn is_disputed(tags: &Tags) -> bool {
    tags.is("disputed", &["yes"]) || tags.has("disputed_by") || tags.has("claimed_by")
}

struct AdminRecord {
    level: i32,
    disputed: bool,
}

/// What a relation says about the boundary, if it is one the map shows. `preprocessOsmRelation`
fn admin_record(relation: &Tags) -> Option<AdminRecord> {
    if !relation.is("type", &["boundary"])
        || !relation.is("boundary", &["administrative", "disputed", "claim"])
    {
        return None;
    }
    let level = parse_int(relation.get("admin_level")?)?;
    let disputed = relation.is("boundary", &["disputed"]) || is_disputed(relation);
    (level <= 8).then_some(AdminRecord { level, disputed })
}
