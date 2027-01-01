//! Ported from protomaps/basemaps (BSD-3-Clause): layers/Earth.java. The land itself isn't made here.

use super::names::set_names;
use super::{MAX_ZOOM, SetAttrs, feature_id, new_feature, zoom};
use crate::feature::{Feature, Geom, Layer, Source};

/// How far simplifying may move a line of land or water, in pixels.
pub const PIXEL_TOLERANCE: f64 = 0.2;

pub fn process(source: &Source, out: &mut Vec<Feature>) {
    let tags = source.tags;
    if source.can_be_line() && !source.can_be_polygon() && tags.is("natural", &["cliff"]) {
        let min_zoom = 12;
        let mut feature = new_feature(source, Layer::Earth, Geom::Line);
        feature.id = feature_id(source);
        feature.set("min_zoom", i64::from(min_zoom) + 1).set("kind", "cliff");
        feature.tolerance = PIXEL_TOLERANCE;
        feature.min_zoom = zoom(min_zoom);
        set_names(&mut feature, tags, 0);
        out.push(feature);
    }

    if source.can_be_polygon() && tags.is("place", &["island"]) {
        let mut feature = new_feature(source, Layer::Earth, Geom::InnermostPoint);
        feature.id = feature_id(source);
        feature.set("kind", "island");
        feature.min_zoom = zoom(first_zoom_with_size(source.area, 20.0).max(6));
        set_names(&mut feature, tags, 0);
        out.push(feature);
    }
}

/// The first zoom where a polygon is as large as a square with sides of `pixels`, the deepest one if none
/// is. The Java sets a minimum size on the point for this.
fn first_zoom_with_size(area: f64, pixels: f64) -> i32 {
    let side = area.abs().sqrt() * 256.0;
    (0..MAX_ZOOM).find(|&z| side * f64::from(1 << z) >= pixels).unwrap_or(MAX_ZOOM)
}
