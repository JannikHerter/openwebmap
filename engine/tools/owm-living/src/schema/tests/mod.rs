//! The Java original's tests, ported from protomaps/basemaps (BSD-3-Clause), and some of our own.
//!
//! Like there (LayerTest.java), a test gives an object's tags and shape, and checks *all* features it becomes
//! in all layers. Of each feature it names only the attributes it is about.
//!
//! Left out: the tests for sources that aren't ported (Overture, Natural Earth, prepared land and ocean),
//! and those of functions no layer of the Java calls (`parseWellFormedDouble`, `getShield`).

mod boundaries;
mod buildings;
mod earth;
mod landuse;
mod locale;
mod names;
mod number;
mod odd_input;
mod places;
mod pois;
mod post;
mod roads;
mod script;
mod water;

use std::fmt::Debug;

use super::{Context, features};
use crate::feature::{Feature, Parent, Shape, Source, Value};
use crate::model::{Kind, ObjId, Tags};

/// An object's geometry, as far as the schema asks for it.
#[derive(Clone)]
struct Place {
    shape: Shape,
    country: Option<&'static str>,
    area: f64,
    envelope_area: f64,
    length: f64,
}

/// Longitude and latitude to web mercator, from 0 to 1.
fn mercator((lon, lat): (f64, f64)) -> (f64, f64) {
    let sin = lat.to_radians().sin();
    (lon / 360.0 + 0.5, 0.5 - ((1.0 + sin) / (1.0 - sin)).ln() / (4.0 * std::f64::consts::PI))
}

/// Coarse boxes, not real borders: just enough for tests to land inside a country.
fn country_of(points: &[(f64, f64)]) -> Option<&'static str> {
    let all_in = |west: f64, south: f64, east: f64, north: f64| {
        points.iter().all(|&(lon, lat)| (west..=east).contains(&lon) && (south..=north).contains(&lat))
    };
    if all_in(-124.0, 25.0, -71.0, 47.0) {
        Some("US")
    } else if all_in(3.3, 50.7, 7.3, 53.6) {
        Some("NL")
    } else {
        None
    }
}

fn point(lon: f64, lat: f64) -> Place {
    let country = country_of(&[(lon, lat)]);
    Place { shape: Shape::Point, country, area: 0.0, envelope_area: 0.0, length: 0.0 }
}

fn line(from: (f64, f64), to: (f64, f64)) -> Place {
    let (a, b) = (mercator(from), mercator(to));
    Place {
        shape: Shape::Way { line: true, polygon: false },
        country: country_of(&[from, to]),
        area: 0.0,
        envelope_area: ((a.0 - b.0) * (a.1 - b.1)).abs(),
        length: (a.0 - b.0).hypot(a.1 - b.1),
    }
}

/// The line most tests use.
fn a_line() -> Place {
    line((0.0, 0.0), (1.0, 1.0))
}

/// A square with sides of so many degrees, at 0°, 0°.
fn square(degrees: f64) -> Place {
    let (a, b) = (mercator((0.0, 0.0)), mercator((degrees, degrees)));
    let area = ((a.0 - b.0) * (a.1 - b.1)).abs();
    Place {
        shape: Shape::Way { line: false, polygon: true },
        country: None,
        area,
        envelope_area: area,
        length: 0.0,
    }
}

/// Half of the square with sides of 1 degree.
fn triangle() -> Place {
    let square = square(1.0);
    Place { area: square.area / 2.0, ..square }
}

fn tags(pairs: &[(&str, &str)]) -> Tags {
    Tags::new(pairs.iter().map(|&(key, value)| (key.to_owned(), value.to_owned())).collect())
}

/// The features of an object with the id 123 (a node or a way) that is part of `relations`.
fn process_member(place: &Place, tags: &Tags, relations: &[Tags]) -> Vec<Feature> {
    let parents: Vec<Parent> = (1..).zip(relations).map(|(id, tags)| Parent { id, tags, role: "" }).collect();
    let kind = if place.shape == Shape::Point { Kind::Node } else { Kind::Way };
    let source = Source {
        id: ObjId { kind, id: 123 },
        tags,
        shape: place.shape,
        parents: &parents,
        country: place.country,
        area: place.area,
        envelope_area: place.envelope_area,
        length: place.length,
    };
    features(&source, &Context { qrank: &|id| if id == 8888 { 100_000 } else { 0 } })
}

fn process(place: &Place, pairs: &[(&str, &str)]) -> Vec<Feature> {
    process_member(place, &tags(pairs), &[])
}

/// What a feature is expected to have. `_minzoom` and `_maxzoom` are the feature's own zooms, and the text
/// "<null>" means that it doesn't have the attribute.
type Expected<'a> = &'a [(&'a str, &'a dyn Debug)];

fn assert_features(zoom: u8, actual: &[Feature], expected: &[Expected]) {
    assert_eq!(actual.len(), expected.len(), "number of features: {actual:#?}");
    for (feature, expected) in actual.iter().zip(expected) {
        for (key, value) in *expected {
            let value = format!("{value:?}");
            let found = attribute(feature, key, zoom).unwrap_or("\"<null>\"".to_owned());
            assert_eq!(found, value, "{key} of {feature:#?}");
        }
    }
}

/// An attribute at a zoom, written like its expected value.
fn attribute(feature: &Feature, key: &str, zoom: u8) -> Option<String> {
    match key {
        "_minzoom" => return Some(feature.min_zoom.to_string()),
        "_maxzoom" => return Some(feature.max_zoom.to_string()),
        _ => {}
    }
    let attr = feature.attrs.iter().find(|attr| attr.key == key && attr.min_zoom <= zoom)?;
    Some(match &attr.value {
        Value::Str(v) => format!("{v:?}"),
        Value::Int(v) => format!("{v:?}"),
        Value::Double(v) => format!("{v:?}"),
        Value::Bool(v) => format!("{v:?}"),
    })
}

/// Tests of the form "name: zoom, place, [tags] => [attributes of the first feature], [of the second], …;"
macro_rules! cases {
    ($(
        $name:ident: zoom $zoom:literal, $place:expr, [$($key:literal = $value:literal),*]
            => $([$($attr:literal = $expected:literal),*]),*;
    )*) => {
        $(
            #[test]
            fn $name() {
                let actual = process(&$place, &[$(($key, $value)),*]);
                assert_features($zoom, &actual, &[$(&[$(($attr, &$expected)),*]),*]);
            }
        )*
    };
}
use cases;
