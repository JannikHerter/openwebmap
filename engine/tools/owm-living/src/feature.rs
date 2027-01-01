//! What a map schema gets (`Source`) and gives (`Feature`): the seam between OSM's objects and the
//! map's tiles. The same split as Planetiler's, so that a profile written for it can be ported.
//!
//! A feature must depend on nothing but its `Source`: that is what makes updating a tile the same as
//! building it.

use std::borrow::Cow;

use crate::model::{ObjId, Tags};

/// What an object can be drawn as. A closed way can be both a line and a polygon.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Shape {
    Point,
    /// A way. `polygon`: closed, and not `area=no`. `line`: open, or not `area=yes`.
    Way {
        line: bool,
        polygon: bool,
    },
    /// A relation of type multipolygon or boundary whose rings close.
    MultiPolygon,
}

/// A relation the object is a direct member of.
#[derive(Clone, PartialEq, Debug)]
pub struct Parent<'a> {
    pub id: i64,
    pub tags: &'a Tags,
    pub role: &'a str,
}

/// One OSM object, with everything the schema may ask about it.
pub struct Source<'a> {
    pub id: ObjId,
    pub tags: &'a Tags,
    pub shape: Shape,
    /// The relations it is a member of, sorted by id.
    pub parents: &'a [Parent<'a>],
    /// ISO 3166-1 alpha-2, of a point on the object.
    pub country: Option<&'a str>,
    /// Area of the polygon, and of its bounding box, as shares of the web mercator world (0 to 1).
    pub area: f64,
    pub envelope_area: f64,
    /// Length of the line as a share of the world's width.
    pub length: f64,
}

impl Source<'_> {
    pub fn is_point(&self) -> bool {
        self.shape == Shape::Point
    }

    pub fn can_be_line(&self) -> bool {
        matches!(self.shape, Shape::Way { line: true, .. })
    }

    pub fn can_be_polygon(&self) -> bool {
        matches!(self.shape, Shape::Way { polygon: true, .. } | Shape::MultiPolygon)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
#[repr(u8)]
pub enum Layer {
    Boundaries,
    Buildings,
    Earth,
    Landcover,
    Landuse,
    Places,
    Pois,
    Roads,
    Transit,
    Water,
}

/// Which geometry of the source the feature gets.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Geom {
    Point,
    Line,
    Polygon,
    Centroid,
    PointOnSurface,
    /// The middle of the largest circle that fits into the polygon.
    InnermostPoint,
}

#[derive(Clone, PartialEq, Debug)]
pub enum Value {
    Str(String),
    Int(i64),
    Double(f64),
    Bool(bool),
}

#[derive(Clone, PartialEq, Debug)]
pub struct Attr {
    pub key: Cow<'static, str>,
    pub value: Value,
    /// Left out of tiles below this zoom.
    pub min_zoom: u8,
}

/// At most `limit` points per grid cell of `size` pixels, the lowest sort keys first.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Grid {
    pub size: f64,
    pub limit: u32,
}

/// The label grids and the buffers that depend on the zoom, as the schema has them.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum LabelGrid {
    Places,
    Pois,
}

impl LabelGrid {
    pub fn at(self, zoom: u8) -> Option<Grid> {
        match (self, zoom) {
            (LabelGrid::Places, 0..=11) => Some(Grid { size: 24.0, limit: 1 }),
            (LabelGrid::Places, 12..=14) => Some(Grid { size: 24.0, limit: 2 }),
            (LabelGrid::Places, 15) => Some(Grid { size: 16.0, limit: 3 }),
            // Even with the zooms by category there are too many points in the middle of a city: leave out
            // the labels that wouldn't fit before the deepest zoom
            (LabelGrid::Pois, 0..=14) => Some(Grid { size: 8.0, limit: 1 }),
            _ => None,
        }
    }

    /// Larger than the grid's cells, so that neighbouring tiles choose the same labels.
    pub fn buffer_at(self, zoom: u8) -> Option<f64> {
        (self == LabelGrid::Places && zoom <= 12).then_some(64.0)
    }
}

/// One thing in one layer of the map. Pixels are those of a 256 px tile, as in Planetiler.
#[derive(Clone, PartialEq, Debug)]
pub struct Feature {
    pub layer: Layer,
    pub geom: Geom,
    /// The id in the tile, 0 for none.
    pub id: u64,
    pub min_zoom: u8,
    pub max_zoom: u8,
    pub attrs: Vec<Attr>,
    /// Lower ones come first in the tile.
    pub sort_key: i32,
    pub buffer: f64,
    /// Smaller lines and polygons are left out (below the deepest zoom).
    pub min_size: f64,
    /// How far simplifying may move a line (below the deepest zoom).
    pub tolerance: f64,
    /// Its label grid, if it has one.
    pub grid: Option<LabelGrid>,
}

impl Feature {
    pub fn new(layer: Layer, geom: Geom) -> Feature {
        Feature {
            layer,
            geom,
            id: 0,
            min_zoom: 0,
            max_zoom: 15,
            attrs: Vec::new(),
            sort_key: 0,
            buffer: 4.0,
            min_size: 1.0,
            tolerance: 0.1,
            grid: None,
        }
    }

    /// Sets an attribute at every zoom. `None` takes it away.
    pub fn attr(&mut self, key: impl Into<Cow<'static, str>>, value: Option<Value>) -> &mut Self {
        self.attr_from(key, value, 0)
    }

    /// Sets an attribute from a zoom on. Setting it again replaces it.
    pub fn attr_from(
        &mut self,
        key: impl Into<Cow<'static, str>>,
        value: Option<Value>,
        min_zoom: u8,
    ) -> &mut Self {
        let key = key.into();
        self.attrs.retain(|a| a.key != key);
        if let Some(value) = value {
            self.attrs.push(Attr { key, value, min_zoom });
        }
        self
    }
}

impl From<&str> for Value {
    fn from(v: &str) -> Value {
        Value::Str(v.to_owned())
    }
}
impl From<String> for Value {
    fn from(v: String) -> Value {
        Value::Str(v)
    }
}
impl From<i64> for Value {
    fn from(v: i64) -> Value {
        Value::Int(v)
    }
}
impl From<f64> for Value {
    fn from(v: f64) -> Value {
        Value::Double(v)
    }
}
impl From<bool> for Value {
    fn from(v: bool) -> Value {
        Value::Bool(v)
    }
}
