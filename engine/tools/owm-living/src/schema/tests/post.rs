//! The steps per tile. Two are ported from BuildingsTest.java and LanduseTest.java.

use super::super::post::{Step, change_attrs, merged_id, post, quantize, unique_addresses};
use crate::feature::{Attr, Layer, Value};

fn attr(key: &'static str, value: impl Into<Value>) -> Attr {
    Attr { key: key.into(), value: value.into(), min_zoom: 0 }
}

/// `BuildingsTest.deduplicateAddress`
#[test]
fn deduplicate_address() {
    let address = |number: &str| vec![attr("addr_housenumber", number), attr("addr_street", "main")];
    let building = vec![attr("kind", "building")];
    let features = vec![address("1"), address("1"), building.clone(), address("2")];
    let number_only = |number: &str| vec![attr("addr_housenumber", number)];
    assert_eq!(unique_addresses(features, |attrs| attrs), [building, number_only("1"), number_only("2")]);
}

/// `LanduseTest.postProcessFiltersSmallPolygonsBelowZoom15`: 1 px² is left out, 4 px² stay.
#[test]
fn landuse_filters_small_polygons_below_zoom_15() {
    let [Step::FilterArea { min_area }] = post(Layer::Landuse, 14)[..] else { panic!() };
    assert!(1.0 < min_area && min_area < 4.0);
    assert_eq!(post(Layer::Landuse, 15), []);
}

#[test]
fn heights_get_rougher() {
    let height_at = |zoom, height: f64| {
        let mut attrs = vec![attr("height", height), attr("kind", "building")];
        change_attrs(Layer::Buildings, zoom, &mut attrs);
        let Value::Double(height) = attrs[0].value else { panic!() };
        height
    };
    assert_eq!(height_at(15, 12.6), 12.6);
    assert_eq!(height_at(14, 12.6), 15.0);
    assert_eq!(height_at(13, 12.6), 10.0);
    assert_eq!(height_at(12, 12.6), 20.0);
    assert_eq!(height_at(14, 0.0), 0.0);
    assert_eq!(quantize(1.0, 5.0), 5.0);
}

#[test]
fn road_helper_attribute_goes() {
    let mut attrs = vec![attr("kind", "highway"), attr("pm:highway", "motorway")];
    change_attrs(Layer::Roads, 15, &mut attrs);
    assert_eq!(attrs, [attr("kind", "highway")]);
}

#[test]
fn links_are_only_simplified_at_low_zooms() {
    let links = |zoom| {
        post(Layer::Roads, zoom).iter().filter(|step| matches!(step, Step::LinkSimplify { .. })).count()
    };
    assert_eq!(links(11), 4);
    assert_eq!(links(12), 0);
}

#[test]
fn id_of_merged_features() {
    assert_eq!(merged_id(1239), 1230);
}
