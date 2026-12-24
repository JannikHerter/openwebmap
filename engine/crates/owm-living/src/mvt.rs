//! Writes Mapbox Vector Tiles 2.1 (https://github.com/mapbox/vector-tile-spec).

use std::collections::HashMap;

use crate::bytes::Writer;
use crate::feature::{Layer, Value};

/// Steps per tile side.
pub const EXTENT: i32 = 4096;

pub type Point = (i32, i32);

#[derive(Clone, PartialEq, Debug)]
pub enum Shape {
    Points(Vec<Point>),
    Lines(Vec<Vec<Point>>),
    /// Polygons of rings, outer ones first, each closed (first point = last point).
    Polygons(Vec<Vec<Vec<Point>>>),
}

pub fn layer_name(layer: Layer) -> &'static str {
    match layer {
        Layer::Boundaries => "boundaries",
        Layer::Buildings => "buildings",
        Layer::Earth => "earth",
        Layer::Landcover => "landcover",
        Layer::Landuse => "landuse",
        Layer::Places => "places",
        Layer::Pois => "pois",
        Layer::Roads => "roads",
        Layer::Transit => "transit",
        Layer::Water => "water",
    }
}

fn field(out: &mut Writer, number: u64, data: &[u8]) {
    out.u(number << 3 | 2);
    out.bytes(data);
}

fn number_field(out: &mut Writer, number: u64, value: u64) {
    out.u(number << 3);
    out.u(value);
}

/// Collects one layer. Keys and values are numbered in the order they come.
#[derive(Default)]
pub struct LayerWriter {
    features: Writer,
    keys: Vec<String>,
    key_numbers: HashMap<String, u64>,
    values: Vec<Vec<u8>>,
    value_numbers: HashMap<Vec<u8>, u64>,
}

impl LayerWriter {
    pub fn add<'a>(&mut self, id: u64, attrs: impl Iterator<Item = (&'a str, &'a Value)>, shape: &Shape) {
        let (geometry, kind) = geometry(shape);
        self.add_ready(id, attrs, &geometry, kind);
    }

    /// The same with a geometry that is already encoded.
    pub fn add_ready<'a>(
        &mut self,
        id: u64,
        attrs: impl Iterator<Item = (&'a str, &'a Value)>,
        geometry: &[u8],
        kind: u64,
    ) {
        if geometry.is_empty() {
            return;
        }
        let mut tags = Writer::default();
        for (key, value) in attrs {
            let next = self.keys.len() as u64;
            tags.u(*self.key_numbers.entry(key.to_owned()).or_insert_with(|| {
                self.keys.push(key.to_owned());
                next
            }));
            let next = self.values.len() as u64;
            tags.u(*self.value_numbers.entry(encode_value(value)).or_insert_with_key(|bytes| {
                self.values.push(bytes.clone());
                next
            }));
        }
        let mut feature = Writer::default();
        if id != 0 {
            number_field(&mut feature, 1, id);
        }
        field(&mut feature, 2, &tags.0);
        number_field(&mut feature, 3, kind);
        field(&mut feature, 4, geometry);
        field(&mut self.features, 2, &feature.0);
    }

    pub fn is_empty(&self) -> bool {
        self.features.0.is_empty()
    }

    /// Appends the layer to a tile.
    pub fn finish(self, layer: Layer, tile: &mut Writer) {
        let mut out = Writer::default();
        field(&mut out, 1, layer_name(layer).as_bytes());
        out.0.extend(self.features.0);
        self.keys.iter().for_each(|k| field(&mut out, 3, k.as_bytes()));
        self.values.iter().for_each(|v| field(&mut out, 4, v));
        number_field(&mut out, 5, EXTENT as u64);
        number_field(&mut out, 15, 2);
        field(tile, 3, &out.0);
    }
}

pub fn encode_value(value: &Value) -> Vec<u8> {
    let mut out = Writer::default();
    match value {
        Value::Str(s) => field(&mut out, 1, s.as_bytes()),
        Value::Double(v) => {
            out.u(3 << 3 | 1);
            out.0.extend(v.to_le_bytes());
        }
        Value::Int(v) => {
            out.u(6 << 3);
            out.i(*v);
        }
        Value::Bool(v) => number_field(&mut out, 7, *v as u64),
    }
    out.0
}

const MOVE: u64 = 1;
const LINE: u64 = 2;
const CLOSE: u64 = 7;

fn geometry(shape: &Shape) -> (Vec<u8>, u64) {
    let mut out = Writer::default();
    let mut at = (0, 0);
    let to = |out: &mut Writer, at: &mut Point, p: Point| {
        out.i((p.0 - at.0) as i64);
        out.i((p.1 - at.1) as i64);
        *at = p;
    };
    match shape {
        Shape::Points(points) => {
            if !points.is_empty() {
                out.u((points.len() as u64) << 3 | MOVE);
                points.iter().for_each(|p| to(&mut out, &mut at, *p));
            }
            (out.0, 1)
        }
        Shape::Lines(lines) => {
            for line in lines.iter().filter(|l| l.len() >= 2) {
                out.u(1 << 3 | MOVE);
                to(&mut out, &mut at, line[0]);
                out.u((line.len() as u64 - 1) << 3 | LINE);
                line[1..].iter().for_each(|p| to(&mut out, &mut at, *p));
            }
            (out.0, 2)
        }
        Shape::Polygons(polygons) => {
            for (n, ring) in polygons.iter().flat_map(|p| p.iter().enumerate()).filter(|r| r.1.len() >= 4) {
                // outer rings go clockwise on the screen, holes the other way
                let backwards = (area2(ring) > 0) != (n == 0);
                let mut points: Vec<Point> = ring[..ring.len() - 1].to_vec();
                if backwards {
                    points[1..].reverse();
                }
                out.u(1 << 3 | MOVE);
                to(&mut out, &mut at, points[0]);
                out.u((points.len() as u64 - 1) << 3 | LINE);
                points[1..].iter().for_each(|p| to(&mut out, &mut at, *p));
                out.u(1 << 3 | CLOSE);
            }
            (out.0, 3)
        }
    }
}

/// Twice the area, positive for clockwise on the screen.
pub fn area2(ring: &[Point]) -> i64 {
    ring.windows(2).map(|s| s[0].0 as i64 * s[1].1 as i64 - s[1].0 as i64 * s[0].1 as i64).sum()
}
