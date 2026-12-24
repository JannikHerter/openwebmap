//! The map's schema: which features an OSM object becomes (Protomaps' basemap, version 4).

use crate::feature::{Feature, Source};

/// The features of one object, in no particular order.
pub fn features(_source: &Source) -> Vec<Feature> {
    Vec::new()
}
