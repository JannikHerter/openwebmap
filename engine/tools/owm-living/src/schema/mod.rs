//! The map's schema: which features an OSM object becomes (Protomaps' basemap, version 4).
//!
//! Ported from protomaps/basemaps 4.15.2 (BSD-3-Clause, see LICENSE-protomaps), the part that reads OSM.
//! Each layer has its own file, in the order of the Java file it names. The Java rules are lists where
//! every rule that matches counts and a later one overrides an earlier one. Here the same lists are `if`s
//! that set a variable, in the same order.
//!
//! What the Java does per tile afterwards (merging, leaving out small things) is described in `post`.

mod boundaries;
mod buildings;
mod earth;
mod landuse;
mod locale;
mod names;
mod number;
mod places;
mod pois;
pub mod post;
mod roads;
mod script;
mod script_table;
mod water;

#[cfg(test)]
mod tests;

use std::borrow::Cow;

use crate::feature::{Feature, Geom, Layer, Source, Value};
use crate::model::{Kind, Tags};

/// The deepest zoom of the tiles.
const MAX_ZOOM: i32 = 15;

/// Data from outside OSM that the schema reads. It is static: a new version of it means new tiles.
#[derive(Clone, Copy)]
pub struct Context<'a> {
    /// How often a Wikidata item's Wikipedia pages are viewed (QRank), 0 if it isn't known.
    /// The argument is the item's number: 90 for Q90.
    pub qrank: &'a (dyn Fn(u64) -> u64 + Sync),
}

/// The features of one object, in the order of the layers below. A feature's attributes are sorted by key.
pub fn features(source: &Source, context: &Context) -> Vec<Feature> {
    let mut out = Vec::new();
    if source.tags.is_empty() && source.parents.is_empty() {
        return out;
    }
    boundaries::process(source, &mut out);
    buildings::process(source, &mut out);
    landuse::process(source, &mut out);
    places::process(source, &mut out);
    pois::process(source, context, &mut out);
    roads::process(source, &mut out);
    // The transit layer exists, but the schema puts nothing into it (Transit.java)
    water::process(source, &mut out);
    earth::process(source, &mut out);
    for feature in &mut out {
        feature.attrs.sort_unstable_by(|a, b| a.key.cmp(&b.key));
    }
    out
}

/// A tag's value if it isn't empty: `Matcher.with(key)`. `Tags::has` is Java's `hasTag`, which takes an
/// empty value too.
fn value<'a>(tags: &'a Tags, key: &str) -> Option<&'a str> {
    tags.get(key).filter(|v| !v.is_empty())
}

/// Whether the tag is there and says something else than "no".
fn has_and_not_no(tags: &Tags, key: &str) -> bool {
    tags.get(key).is_some_and(|v| v != "no")
}

/// A new feature with the id Planetiler gives by itself: the OSM id and one digit for the kind of object.
fn new_feature(source: &Source, layer: Layer, geom: Geom) -> Feature {
    let mut feature = Feature::new(layer, geom);
    let kind = match source.id.kind {
        Kind::Node => 1,
        Kind::Way => 2,
        Kind::Relation => 3,
    };
    feature.id = (source.id.id as u64).wrapping_mul(10).wrapping_add(kind);
    if !matches!(geom, Geom::Line | Geom::Polygon) {
        feature.min_size = 0.0;
    }
    feature
}

/// The id most features get (FeatureId.java): the kind of object above bit 44, the OSM id below.
fn feature_id(source: &Source) -> u64 {
    let kind = match source.id.kind {
        Kind::Node => 1,
        Kind::Way => 2,
        Kind::Relation => 3,
    };
    (kind << 44) | source.id.id as u64
}

/// A zoom as a feature has it. The rules also give zooms beyond the deepest one.
fn zoom(z: i32) -> u8 {
    z.clamp(0, MAX_ZOOM) as u8
}

/// Shorter ways to set attributes. An empty text sets nothing.
trait SetAttrs {
    fn set(&mut self, key: impl Into<Cow<'static, str>>, value: impl Into<Value>) -> &mut Self;
    fn set_from(
        &mut self,
        min_zoom: i32,
        key: impl Into<Cow<'static, str>>,
        value: impl Into<Value>,
    ) -> &mut Self;
    /// The value of a tag, if the object has it.
    fn set_text(&mut self, key: impl Into<Cow<'static, str>>, text: Option<&str>) -> &mut Self;
    fn set_text_from(
        &mut self,
        min_zoom: i32,
        key: impl Into<Cow<'static, str>>,
        text: Option<&str>,
    ) -> &mut Self;
}

impl SetAttrs for Feature {
    fn set(&mut self, key: impl Into<Cow<'static, str>>, value: impl Into<Value>) -> &mut Self {
        self.set_from(0, key, value)
    }

    fn set_from(
        &mut self,
        min_zoom: i32,
        key: impl Into<Cow<'static, str>>,
        value: impl Into<Value>,
    ) -> &mut Self {
        self.attr_from(key, Some(value.into()), zoom(min_zoom))
    }

    fn set_text(&mut self, key: impl Into<Cow<'static, str>>, text: Option<&str>) -> &mut Self {
        self.set_text_from(0, key, text)
    }

    fn set_text_from(
        &mut self,
        min_zoom: i32,
        key: impl Into<Cow<'static, str>>,
        text: Option<&str>,
    ) -> &mut Self {
        if let Some(text) = text.filter(|t| !t.is_empty()) {
            self.set_from(min_zoom, key, text);
        }
        self
    }
}

/// "is_bridge" or "is_tunnel", from zoom 12 on.
fn set_bridge_or_tunnel(feature: &mut Feature, tags: &Tags) {
    if has_and_not_no(tags, "bridge") {
        feature.set_from(12, "is_bridge", true);
    } else if has_and_not_no(tags, "tunnel") {
        feature.set_from(12, "is_tunnel", true);
    }
}
