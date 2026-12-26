//! A tile in flat lists, between MVT ([`crate::mvt`]) and the coder ([`crate::walk`]).
//!
//! Features don't have attributes of their own but a [`Shape`]: their kind of geometry and the attributes with the
//! values that few features don't share ("a building, `kind`=`building`, with some height"). The common shapes are in
//! the [`Dictionary`]. Names, heights and other values of single features are holes in the shape, filled per feature.

use crate::geometry::Point;
use std::collections::HashMap;
use std::ops::Range;

/// The layers of Protomaps' tiles, in their order. (`landcover` is only in zooms 0 to 7.)
pub const LAYERS: [&str; 9] =
    ["boundaries", "buildings", "earth", "landcover", "landuse", "places", "pois", "roads", "water"];
pub const BUILDINGS: usize = 1;
pub const ROADS: usize = 7;

/// The kinds of geometry, numbered as in MVT (a line is 2).
pub const POINT: u8 = 1;
pub const POLYGON: u8 = 3;

/// Limits for a whole tile. A nearly certain value costs nothing, so a few damaged bytes could claim any number
/// of things. Each feature has a point or more, so there are not more of those either.
/// (The largest of 2 million tiles, with 389 kB in gzip, have 263,000 points; 17,000 attributes and 57 kB of text are
/// the most in 60 large ones.)
pub const MOST_POINTS: usize = (1 << 19) - 1;
pub const MOST_ATTRIBUTES: usize = 1 << 19;
pub const MOST_TEXT: usize = 1 << 21;

/// An attribute's value in a shape.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Slot {
    /// The number of a value.
    Fixed(u32),
    /// Text in many languages, or short text without them (road numbers, codes).
    Name,
    Label,
    House,
    /// A double, in metres.
    Height,
    /// A `sint` of 0 and more, below 2^30.
    Integer,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Shape {
    pub kind: u8,
    /// The number of the key and its value, in the order of the keys' names.
    pub attributes: Vec<(u32, Slot)>,
}

/// What fills a hole.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Hole {
    /// The number of a string.
    Text(u32),
    Height(f64),
    Integer(u32),
}

/// Byte strings by number.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Names {
    pub list: Vec<Box<[u8]>>,
    numbers: HashMap<Box<[u8]>, u32>,
}

impl Names {
    pub fn find(&self, name: &[u8]) -> Option<u32> {
        self.numbers.get(name).copied()
    }
    /// Its number, a new one if it has none.
    pub fn number(&mut self, name: &[u8]) -> u32 {
        self.find(name).unwrap_or_else(|| {
            self.list.push(name.into());
            self.numbers.insert(name.into(), self.list.len() as u32 - 1);
            self.list.len() as u32 - 1
        })
    }
}

/// Shapes from this number on are the tile's own.
pub const OWN: u32 = 4095;

/// What the tiles of an archive have in common.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Dictionary {
    pub keys: Names,
    /// Values as in MVT: the bytes of the whole message, so that a `sint` stays one.
    pub values: Names,
    pub layers: [Common; LAYERS.len()],
}

/// What a layer's features have in common, always the most frequent first.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Common {
    /// At most [`OWN`].
    pub shapes: Vec<Shape>,
    /// Every key in the order of their names, with its values: for the shapes that aren't listed.
    pub words: Vec<(u32, Vec<u32>)>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Feature {
    pub id: Option<u64>,
    pub shape: u32,
    /// The first of its holes.
    pub holes: u32,
    /// Its lines, rings or groups of points.
    pub parts: (u32, u32),
}

#[derive(Debug, Default)]
pub struct Tile {
    /// Which layer, and its features.
    pub layers: Vec<(usize, Range<usize>)>,
    pub features: Vec<Feature>,
    pub points: Vec<Point>,
    /// Where each part ends in `points`. None is empty.
    pub ends: Vec<u32>,
    pub holes: Vec<Hole>,
    pub text: Vec<u8>,
    /// Where each string is in `text`.
    pub strings: Vec<(u32, u32)>,
    /// What the dictionary doesn't have. Numbers go on after the dictionary's.
    pub shapes: Vec<Shape>,
    pub keys: Names,
    pub values: Names,
}

fn number(common: &Names, own: &mut Names, name: &[u8]) -> u32 {
    common.find(name).unwrap_or_else(|| common.list.len() as u32 + own.number(name))
}
fn name<'a>(common: &'a Names, own: &'a Names, number: u32) -> &'a [u8] {
    let i = number as usize;
    common.list.get(i).unwrap_or_else(|| &own.list[i - common.list.len()])
}

impl Tile {
    pub fn part(&self, i: u32) -> &[Point] {
        let from = if i == 0 { 0 } else { self.ends[i as usize - 1] };
        &self.points[from as usize..self.ends[i as usize] as usize]
    }
    pub fn string(&self, i: u32) -> &[u8] {
        let (from, to) = self.strings[i as usize];
        &self.text[from as usize..to as usize]
    }
    /// The bytes added to `text` since `from` as a string.
    pub fn add_string(&mut self, from: usize) -> Hole {
        self.strings.push((from as u32, self.text.len() as u32));
        Hole::Text(self.strings.len() as u32 - 1)
    }
    /// `None`: neither the dictionary nor the tile has it.
    pub fn shape<'a>(&'a self, d: &'a Dictionary, layer: usize, shape: u32) -> Option<&'a Shape> {
        match shape.checked_sub(OWN) {
            None => d.layers[layer].shapes.get(shape as usize),
            Some(own) => self.shapes.get(own as usize),
        }
    }
    pub fn key_number(&mut self, d: &Dictionary, key: &[u8]) -> u32 {
        number(&d.keys, &mut self.keys, key)
    }
    pub fn value_number(&mut self, d: &Dictionary, value: &[u8]) -> u32 {
        number(&d.values, &mut self.values, value)
    }
    pub fn key<'a>(&'a self, d: &'a Dictionary, i: u32) -> &'a [u8] {
        name(&d.keys, &self.keys, i)
    }
    pub fn value<'a>(&'a self, d: &'a Dictionary, i: u32) -> &'a [u8] {
        name(&d.values, &self.values, i)
    }
}
