//! Mapbox Vector Tiles (spec 2.1) from and to a [`Tile`]. Reading is strict: what a [`Tile`] can't hold is refused, so
//! that nothing gets lost without a word.

use crate::geometry::{FURTHEST, Point, sub};
use crate::tile::{Dictionary, Feature, Hole, LAYERS, MOST_TEXT, OWN, POINT, POLYGON, Shape, Slot, Tile};
use std::collections::HashMap;

type Result<T> = std::result::Result<T, &'static str>;

const CUT: &str = "the tile is cut off";
const EXTENT: u64 = 4096;
const VERSION: u64 = 2;

enum Field<'a> {
    Number(u64),
    Bytes(&'a [u8]),
}

/// A protobuf message.
struct Message<'a>(&'a [u8]);

impl<'a> Message<'a> {
    fn number(&mut self) -> Result<u64> {
        let mut v = 0;
        for shift in (0..64).step_by(7) {
            let (&b, rest) = self.0.split_first().ok_or(CUT)?;
            self.0 = rest;
            v |= u64::from(b & 0x7f) << shift;
            if b < 0x80 {
                return Ok(v);
            }
        }
        Err("a number is too long")
    }

    /// The next field and its number.
    fn field(&mut self) -> Result<Option<(u64, Field<'a>)>> {
        if self.0.is_empty() {
            return Ok(None);
        }
        let key = self.number()?;
        let value = match key & 7 {
            0 => Field::Number(self.number()?),
            2 => {
                let n = usize::try_from(self.number()?).map_err(|_| CUT)?;
                let (bytes, rest) = self.0.split_at_checked(n).ok_or(CUT)?;
                self.0 = rest;
                Field::Bytes(bytes)
            }
            _ => return Err("a field of unknown type"),
        };
        Ok(Some((key >> 3, value)))
    }
}

/// Shapes of the dictionary by what they are.
pub type Index = [HashMap<Shape, u32>; LAYERS.len()];

pub fn index(d: &Dictionary) -> Index {
    d.layers.each_ref().map(|l| l.shapes.iter().cloned().zip(0..).collect())
}

/// Reads a tile. `Err` says what it has that the format can't hold.
pub fn read(mvt: &[u8], d: &Dictionary, index: &Index) -> Result<Tile> {
    let mut tile = Tile::default();
    let mut own = HashMap::new();
    let mut m = Message(mvt);
    while let Some(field) = m.field()? {
        let (3, Field::Bytes(layer)) = field else { return Err("something other than a layer") };
        read_layer(layer, d, index, &mut own, &mut tile)?;
    }
    Ok(tile)
}

fn read_layer(
    bytes: &[u8],
    d: &Dictionary,
    index: &Index,
    own: &mut HashMap<Shape, u32>,
    t: &mut Tile,
) -> Result<()> {
    let (mut name, mut version, mut extent) = (&b""[..], 1, EXTENT);
    let (mut keys, mut values, mut features) = (vec![], vec![], vec![]);
    let mut m = Message(bytes);
    while let Some(field) = m.field()? {
        match field {
            (1, Field::Bytes(b)) => name = b,
            (2, Field::Bytes(b)) => features.push(b),
            (3, Field::Bytes(b)) => keys.push(b),
            (4, Field::Bytes(b)) => values.push(b),
            (5, Field::Number(n)) => extent = n,
            (15, Field::Number(n)) => version = n,
            _ => return Err("an unknown field in a layer"),
        }
    }
    let layer = LAYERS.iter().position(|l| l.as_bytes() == name).ok_or("an unknown layer")?;
    if t.layers.last().is_some_and(|l| l.0 >= layer) {
        return Err("the layers aren't in order");
    }
    if (version, extent) != (VERSION, EXTENT) {
        return Err("a layer of another version or extent");
    }
    let first = t.features.len();
    for bytes in features {
        let (mut id, mut tags, mut kind, mut geometry) = (None, None, None, None);
        let mut m = Message(bytes);
        while let Some(field) = m.field()? {
            match field {
                (1, Field::Number(n)) if id.is_none() => id = Some(n),
                (2, Field::Bytes(b)) if tags.is_none() => tags = Some(b),
                (3, Field::Number(n)) if kind.is_none() => kind = Some(n),
                (4, Field::Bytes(b)) if geometry.is_none() => geometry = Some(b),
                _ => return Err("an unknown field in a feature"),
            }
        }
        let kind = kind.and_then(|k| u8::try_from(k).ok()).filter(|k| (POINT..=POLYGON).contains(k));
        let kind = kind.ok_or("a feature of unknown type")?;
        let mut attributes = vec![];
        let mut m = Message(tags.unwrap_or_default());
        while !m.0.is_empty() {
            let mut next = |list: &[&'_ [u8]]| {
                let i = usize::try_from(m.number()?).ok().filter(|&i| i < list.len());
                i.ok_or("an attribute that doesn't exist")
            };
            attributes.push((keys[next(&keys)?], values[next(&values)?]));
        }
        attributes.sort_unstable_by_key(|a| a.0);
        if attributes.windows(2).any(|w| w[0].0 == w[1].0) {
            return Err("an attribute twice");
        }
        let holes = t.holes.len() as u32;
        let mut shape = Shape { kind, attributes: Vec::with_capacity(attributes.len()) };
        for (key, value) in attributes {
            if key.contains(&0) {
                return Err("a 0 in an attribute's name");
            }
            let slot = read_value(key, value, d, t);
            shape.attributes.push((t.key_number(d, key), slot));
        }
        if t.text.len() > MOST_TEXT {
            return Err("too much text");
        }
        let shape = match index[layer].get(&shape) {
            Some(&i) => i,
            None => *own.entry(shape).or_insert_with_key(|s| {
                t.shapes.push(s.clone());
                OWN + t.shapes.len() as u32 - 1
            }),
        };
        let parts = t.ends.len() as u32;
        read_geometry(geometry.unwrap_or_default(), kind, t)?;
        t.features.push(Feature { id, shape, holes, parts: (parts, t.ends.len() as u32) });
    }
    t.layers.push((layer, first..t.features.len()));
    Ok(())
}

/// Fills a hole if this attribute mostly differs from feature to feature.
fn read_value(key: &[u8], value: &[u8], d: &Dictionary, t: &mut Tile) -> Slot {
    // (as we would write it, or it stays the bytes it is)
    let is = |hole: Hole, text: &[u8]| {
        let mut b = vec![];
        write_hole(&mut b, hole, text);
        b == value
    };
    let mut m = Message(value);
    let slot = match m.field() {
        Ok(Some((1, Field::Bytes(text)))) if !text.contains(&0) && is(Hole::Text(0), text) => {
            let slot = match key {
                b"addr_housenumber" => Slot::House,
                b"ref" | b"iata" => Slot::Label,
                _ if key.starts_with(b"shield_text") => Slot::Label,
                _ if key.starts_with(b"name") => Slot::Name,
                _ => return Slot::Fixed(t.value_number(d, value)),
            };
            let from = t.text.len();
            t.text.extend_from_slice(text);
            let hole = t.add_string(from);
            Some((slot, hole))
        }
        Ok(Some((6, Field::Number(v)))) if matches!(key, b"sort_key" | b"elevation" | b"population") => {
            let n = u32::try_from(v >> 1).ok().filter(|&n| v & 1 == 0 && n < 1 << 30);
            n.map(Hole::Integer).filter(|&h| is(h, b"")).map(|h| (Slot::Integer, h))
        }
        // (a double isn't one of the fields that `Message` knows)
        _ => match value.split_first() {
            Some((&DOUBLE, v)) if matches!(key, b"height" | b"min_height") => {
                v.try_into().ok().map(|v| (Slot::Height, Hole::Height(f64::from_le_bytes(v))))
            }
            _ => None,
        },
    };
    match slot {
        Some((slot, hole)) => {
            t.holes.push(hole);
            slot
        }
        None => Slot::Fixed(t.value_number(d, value)),
    }
}

const MOVE: u64 = 1;
const LINE_TO: u64 = 2;
/// (closes one ring)
const CLOSE: u8 = 1 << 3 | 7;

/// One command for all points, or one per line or ring.
fn read_geometry(bytes: &[u8], kind: u8, t: &mut Tile) -> Result<()> {
    let mut m = Message(bytes);
    let mut at = [0, 0];
    let mut points = |m: &mut Message, n: u64, t: &mut Tile| -> Result<()> {
        for _ in 0..n {
            for v in &mut at {
                let step = u32::try_from(m.number()?).map_err(|_| "a step that is too long")?;
                *v = ((step >> 1) as i32 ^ -((step & 1) as i32))
                    .checked_add(*v)
                    .ok_or("a step that is too long")?;
                if v.unsigned_abs() > FURTHEST as u32 {
                    return Err("a point far outside the tile");
                }
            }
            t.points.push(at);
        }
        Ok(())
    };
    loop {
        let command = m.number()?;
        let count = command >> 3;
        if command & 7 != MOVE || count == 0 || (kind != POINT && count > 1) {
            return Err("an unusual geometry");
        }
        points(&mut m, count, t)?;
        if kind != POINT && m.0.first().is_some_and(|c| u64::from(c & 7) == LINE_TO) {
            let count = m.number()? >> 3;
            if count == 0 {
                return Err("an unusual geometry");
            }
            points(&mut m, count, t)?;
        }
        if kind == POLYGON {
            m.0 = m.0.strip_prefix(&[CLOSE]).ok_or("an unusual geometry")?;
        }
        t.ends.push(t.points.len() as u32);
        if m.0.is_empty() {
            return Ok(());
        }
        if kind == POINT {
            return Err("an unusual geometry");
        }
    }
}

#[inline]
fn put(out: &mut Vec<u8>, mut v: u64) {
    while v > 0x7f {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}
fn put_number(out: &mut Vec<u8>, field: u8, v: u64) {
    out.push(field << 3);
    put(out, v);
}
fn put_bytes(out: &mut Vec<u8>, field: u8, bytes: &[u8]) {
    out.push(field << 3 | 2);
    put(out, bytes.len() as u64);
    out.extend_from_slice(bytes);
}

/// The field of a value that is a double.
const DOUBLE: u8 = 3 << 3 | 1;

fn write_hole(out: &mut Vec<u8>, hole: Hole, text: &[u8]) {
    match hole {
        Hole::Text(_) => put_bytes(out, 1, text),
        Hole::Height(v) => {
            out.push(DOUBLE);
            out.extend_from_slice(&v.to_le_bytes());
        }
        Hole::Integer(v) => put_number(out, 6, u64::from(v) << 1),
    }
}

/// Places in a layer's list of keys or values, by number. Starts anew with each layer.
#[derive(Default)]
struct Places {
    /// The layer it was used in, and where.
    of: Vec<(u32, u32)>,
}
impl Places {
    /// The place of number `i` in `layer`; asks `new` for one the first time.
    #[inline]
    fn get(&mut self, layer: u32, i: u32, new: impl FnOnce() -> u32) -> u32 {
        let i = i as usize;
        if self.of.len() <= i {
            self.of.resize(i + 1, (0, 0));
        }
        if self.of[i].0 != layer {
            self.of[i] = (layer, new());
        }
        self.of[i].1
    }
}

/// Values by what they are.
#[derive(PartialEq, Eq, Hash)]
enum Value<'a> {
    Text(&'a [u8]),
    Height(u64),
    Integer(u32),
}

/// A tile in MVT. (`t` is one that [`read`] or [`crate::walk`] made: every number in it exists.)
pub fn write(t: &Tile, d: &Dictionary) -> Vec<u8> {
    let mut out = Vec::with_capacity(t.points.len() * 4 + t.text.len() + 1024);
    let (mut body, mut feature, mut buffer) = (vec![], vec![], vec![]);
    let [mut keys, mut fixed, mut strings] = [(); 3].map(|_| Places::default());
    let mut same: HashMap<Value, u32> = HashMap::new();
    for (epoch, (layer, features)) in (1..).zip(&t.layers) {
        body.clear();
        put_number(&mut body, 15, VERSION);
        put_bytes(&mut body, 1, LAYERS[*layer].as_bytes());
        let (mut key_list, mut value_list) = (vec![], vec![]);
        let (mut key_count, mut value_count) = (0, 0);
        same.clear();
        for f in &t.features[features.clone()] {
            feature.clear();
            if let Some(id) = f.id {
                put_number(&mut feature, 1, id);
            }
            let Some(shape) = t.shape(d, *layer, f.shape) else { continue };
            buffer.clear();
            let mut holes = t.holes[f.holes as usize..].iter();
            for &(key, slot) in &shape.attributes {
                let place = keys.get(epoch, key, || {
                    put_bytes(&mut key_list, 3, t.key(d, key));
                    key_count += 1;
                    key_count - 1
                });
                put(&mut buffer, place.into());
                let mut add = |value: &mut dyn FnMut(&mut Vec<u8>)| {
                    let mut b = vec![];
                    value(&mut b);
                    put_bytes(&mut value_list, 4, &b);
                    value_count += 1;
                    value_count - 1
                };
                let place = match slot {
                    Slot::Fixed(v) => {
                        fixed.get(epoch, v, || add(&mut |b| b.extend_from_slice(t.value(d, v))))
                    }
                    _ => {
                        let Some(&hole) = holes.next() else { continue };
                        let mut place = |value, text: &[u8]| {
                            *same.entry(value).or_insert_with(|| add(&mut |b| write_hole(b, hole, text)))
                        };
                        match hole {
                            Hole::Text(i) => {
                                let text = t.string(i);
                                strings.get(epoch, i, || place(Value::Text(text), text))
                            }
                            Hole::Height(v) => place(Value::Height(v.to_bits()), b""),
                            Hole::Integer(v) => place(Value::Integer(v), b""),
                        }
                    }
                };
                put(&mut buffer, place.into());
            }
            if !buffer.is_empty() {
                put_bytes(&mut feature, 2, &buffer);
            }
            put_number(&mut feature, 3, shape.kind.into());
            buffer.clear();
            write_geometry(&mut buffer, shape.kind, (f.parts.0..f.parts.1).map(|p| t.part(p)));
            put_bytes(&mut feature, 4, &buffer);
            put_bytes(&mut body, 2, &feature);
        }
        body.extend_from_slice(&key_list);
        body.extend_from_slice(&value_list);
        put_number(&mut body, 5, EXTENT);
        put_bytes(&mut out, 3, &body);
    }
    out
}

fn write_geometry<'a>(out: &mut Vec<u8>, kind: u8, parts: impl Iterator<Item = &'a [Point]>) {
    let mut at = [0, 0];
    let mut points = |out: &mut Vec<u8>, command: u64, points: &[Point]| {
        if points.is_empty() {
            return;
        }
        put(out, (points.len() as u64) << 3 | command);
        for &p in points {
            for d in sub(p, at) {
                put(out, u64::from((d << 1 ^ d >> 31) as u32));
            }
            at = p;
        }
    };
    for part in parts {
        let first = if kind == POINT { part.len() } else { 1 };
        points(out, MOVE, &part[..first]);
        points(out, LINE_TO, &part[first..]);
        if kind == POLYGON {
            out.push(CLOSE);
        }
    }
}
