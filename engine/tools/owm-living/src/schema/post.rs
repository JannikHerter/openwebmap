//! What happens to a layer's features inside one tile, after they are cut to it. Ported from
//! protomaps/basemaps (BSD-3-Clause): `postProcess` of the layers, postprocess/Area.java and
//! postprocess/LinkSimplify.java.
//!
//! [`post`] lists the steps of a layer at a zoom. The caller runs them one after the other on all features
//! of the layer in the tile, sorted by their sort key. The attribute steps are functions here. The geometry
//! steps are only described: pixels are those of a 256 px tile, and the coordinates are the tile's, with
//! its buffer.
//!
//! A feature's attributes are those it has at the tile's zoom (`Attr::min_zoom` ≤ zoom).

use std::collections::HashSet;

use crate::feature::{Attr, Layer, Value};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Step {
    /// Leave out ramps that lead nowhere at this zoom. For lines whose `pm:highway` is `link`: count for
    /// each coordinate how many times it is an end of such a link or any vertex of a line whose
    /// `pm:highway` is `main`. Keep a link only if both its ends count at least 2 (itself included).
    /// All other features stay. The counts are of all features before any is left out.
    LinkSimplify { main: &'static str, link: &'static str },

    /// Call [`change_attrs`] for every feature.
    ChangeAttrs,

    /// Call [`unique_addresses`].
    UniqueAddresses,

    /// Leave out features whose bounding box in the tile is smaller than this many square pixels.
    FilterArea { min_area: f64 },

    /// Planetiler's `FeatureMerge.mergeLineStrings`: join lines with the same attributes where their ends
    /// touch. Other geometries pass through and come first in the result, then the merged groups in the
    /// order of their first member.
    ///
    /// Lines shorter than `min_length` after joining are left out, `tolerance` simplifies, and pieces more
    /// than `buffer` outside of the tile are cut off. All of this also happens to a line that is alone in
    /// its group (Planetiler skips that only without a buffer).
    MergeLines { min_length: f64, tolerance: f64, buffer: f64 },

    /// Planetiler's `FeatureMerge.mergeNearbyPolygons`: join polygons with the same attributes that are
    /// less than `min_distance` apart, by growing them by `buffer`, joining, and shrinking again. The
    /// order is as in `MergeLines`.
    ///
    /// Joined or single polygons whose bounding box is below `min_area` are left out, then polygons and
    /// holes with an area below `min_area` and `min_hole_area` (all in square pixels).
    MergePolygons { min_area: f64, min_hole_area: f64, min_distance: f64, buffer: f64 },
}

/// The steps of a layer at a zoom, in order.
///
/// A merged group of two or more features has the id of its first member with the last decimal digit set
/// to 0 (`id / 10 * 10`), see [`merged_id`].
pub fn post(layer: Layer, zoom: u8) -> Vec<Step> {
    // Square pixels of a 4096 tile as those of a 256 tile
    let area = |pixels: f64| pixels / (4096.0 * 4096.0) * (256.0 * 256.0);
    let merge_polygons = |min_area: f64, buffer: f64| Step::MergePolygons {
        min_area,
        min_hole_area: min_area,
        min_distance: 0.5,
        buffer,
    };
    match layer {
        Layer::Boundaries => vec![Step::MergeLines {
            min_length: 0.0,
            tolerance: if zoom < 6 { 0.2 } else { 0.4 },
            buffer: 4.0,
        }],
        Layer::Buildings if zoom == 15 => vec![Step::UniqueAddresses],
        Layer::Buildings if zoom > 15 => vec![],
        Layer::Buildings => vec![Step::ChangeAttrs, merge_polygons(3.125, 0.5)],
        Layer::Landuse if zoom == 15 => vec![],
        Layer::Landuse => {
            let min_area = match zoom {
                0..=5 => area(800.0),
                6 => area(600.0),
                _ => area(400.0),
            };
            let mut steps = vec![Step::FilterArea { min_area }];
            // We only care about park boundaries inside groups of adjacent parks at higher zooms when they are
            // labeled so at lower zooms we merge them to reduce file size
            if zoom <= 6 {
                steps.push(merge_polygons(3.125, 0.5));
            }
            steps
        }
        Layer::Roads => {
            let mut steps = Vec::new();
            // limit the application of LinkSimplify to where cloverleafs are unlikely to be at tile edges.
            if zoom < 12 {
                for (main, link) in [
                    ("motorway", "motorway_link"),
                    ("trunk", "trunk_link"),
                    ("primary", "primary_link"),
                    ("secondary", "secondary_link"),
                ] {
                    steps.push(Step::LinkSimplify { main, link });
                }
            }
            steps.push(Step::ChangeAttrs);
            steps.push(Step::MergeLines { min_length: 0.5, tolerance: 0.1, buffer: 4.0 });
            steps
        }
        Layer::Water => vec![
            Step::MergeLines { min_length: 0.5, tolerance: 0.2, buffer: 4.0 },
            merge_polygons(1.0, 0.0625),
        ],
        Layer::Earth | Layer::Landcover => vec![merge_polygons(1.0, 0.0625)],
        Layer::Places | Layer::Pois | Layer::Transit => vec![],
    }
}

/// The id of a feature merged from several, whose first has `id`.
pub fn merged_id(id: u64) -> u64 {
    id / 10 * 10
}

/// Changes one feature's attributes at a zoom: rougher heights for buildings (so that more of them are
/// equal and can be merged), and no `pm:highway` for roads.
///
/// The Java also takes the names off landuse and buildings where it filters by area. They never have one,
/// so that isn't here.
pub fn change_attrs(layer: Layer, zoom: u8, attrs: &mut Vec<Attr>) {
    match layer {
        Layer::Roads => attrs.retain(|attr| attr.key != "pm:highway"),
        Layer::Buildings => {
            let step = match zoom {
                0..=12 => 20.0,
                13 => 10.0,
                14 => 5.0,
                _ => return,
            };
            for attr in attrs.iter_mut().filter(|attr| attr.key == "height" || attr.key == "min_height") {
                if let Value::Double(height) = &mut attr.value
                    && *height > 0.0
                {
                    *height = quantize(*height, step);
                }
            }
        }
        _ => {}
    }
}

/// The nearest multiple of `step`, but not 0.
pub fn quantize(value: f64, step: f64) -> f64 {
    if value < step { step } else { (value / step + 0.5).floor() * step }
}

/// Keeps one of several addresses that are the same (house number and street), at zoom 15. First come the
/// buildings, then the addresses, both in the order they had. Takes the street off the addresses: it is
/// only there to compare them.
///
/// `attrs` gives a feature's attributes.
pub fn unique_addresses<T>(features: Vec<T>, attrs: impl Fn(&mut T) -> &mut Vec<Attr>) -> Vec<T> {
    let mut buildings = Vec::new();
    let mut addresses = Vec::new();
    let mut seen = HashSet::new();
    for mut feature in features {
        let feature_attrs = attrs(&mut feature);
        let text = |key: &str| match &feature_attrs.iter().find(|attr| attr.key == key)?.value {
            Value::Str(text) => Some(text.clone()),
            _ => None,
        };
        let Some(number) = text("addr_housenumber") else {
            buildings.push(feature);
            continue;
        };
        if seen.insert((number, text("addr_street"))) {
            feature_attrs.retain(|attr| attr.key != "addr_street");
            addresses.push(feature);
        }
    }
    buildings.append(&mut addresses);
    buildings
}
