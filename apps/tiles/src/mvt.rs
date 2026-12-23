//! Mapbox Vector Tiles (spec 2.1), just far enough to take features and attributes out of
//! them: names, values and geometries stay the bytes they are in the tile and are copied.

use crate::convert::Result;

/// A cursor over a protobuf message.
#[derive(Clone, Copy)]
pub struct Proto<'a> {
    buf: &'a [u8],
}

impl<'a> Proto<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf }
    }

    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }

    pub fn varint(&mut self) -> Result<u64> {
        let mut v = 0u64;
        for (i, &b) in self.buf.iter().enumerate().take(10) {
            v |= u64::from(b & 0x7f) << (7 * i);
            if b < 0x80 {
                self.buf = &self.buf[i + 1..];
                return Ok(v);
            }
        }
        Err("cut-off or overlong varint".into())
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (head, rest) = self.buf.split_at_checked(n).ok_or("cut-off tile")?;
        self.buf = rest;
        Ok(head)
    }

    fn bytes(&mut self) -> Result<&'a [u8]> {
        let n = self.varint()?;
        self.take(usize::try_from(n)?)
    }

    /// The next field: its number and value.
    fn field(&mut self) -> Result<(u64, Field<'a>)> {
        let key = self.varint()?;
        let value = match key & 7 {
            0 => Field::Varint(self.varint()?),
            1 => Field::Fixed64(self.take(8)?.try_into()?),
            2 => Field::Bytes(self.bytes()?),
            5 => Field::Fixed32(self.take(4)?.try_into()?),
            w => return Err(format!("wire type {w}").into()),
        };
        Ok((key >> 3, value))
    }
}

enum Field<'a> {
    Varint(u64),
    Fixed64([u8; 8]),
    Fixed32([u8; 4]),
    Bytes(&'a [u8]),
}

/// An attribute's value as the filters see it (a map's numbers are all doubles).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Value<'a> {
    Str(&'a str),
    Num(f64),
    Bool(bool),
}

pub struct Layer<'a> {
    pub name: &'a str,
    pub version: u64,
    pub extent: u64,
    pub keys: Vec<&'a str>,
    /// Each value's message, as it is in the tile.
    pub values: Vec<&'a [u8]>,
    pub features: Vec<Feature<'a>>,
}

pub struct Feature<'a> {
    pub id: Option<u64>,
    /// 1 point, 2 line, 3 polygon.
    pub kind: u64,
    /// Pairs of indexes into the layer's keys and values, packed.
    pub tags: &'a [u8],
    pub geometry: &'a [u8],
}

pub fn read(tile: &[u8]) -> Result<Vec<Layer<'_>>> {
    let mut p = Proto::new(tile);
    let mut layers = Vec::new();
    while !p.is_empty() {
        match p.field()? {
            (3, Field::Bytes(b)) => layers.push(read_layer(b)?),
            (n, _) => return Err(format!("field {n} in a tile").into()),
        }
    }
    Ok(layers)
}

fn read_layer(buf: &[u8]) -> Result<Layer<'_>> {
    let mut p = Proto::new(buf);
    let mut l = Layer { name: "", version: 1, extent: 4096, keys: vec![], values: vec![], features: vec![] };
    while !p.is_empty() {
        match p.field()? {
            (1, Field::Bytes(b)) => l.name = std::str::from_utf8(b)?,
            (2, Field::Bytes(b)) => l.features.push(read_feature(b)?),
            (3, Field::Bytes(b)) => l.keys.push(std::str::from_utf8(b)?),
            (4, Field::Bytes(b)) => l.values.push(b),
            (5, Field::Varint(v)) => l.extent = v,
            (15, Field::Varint(v)) => l.version = v,
            // an extension would be lost without a word
            (n, _) => return Err(format!("field {n} in a layer").into()),
        }
    }
    Ok(l)
}

fn read_feature(buf: &[u8]) -> Result<Feature<'_>> {
    let mut p = Proto::new(buf);
    let mut f = Feature { id: None, kind: 0, tags: &[], geometry: &[] };
    while !p.is_empty() {
        match p.field()? {
            (1, Field::Varint(v)) => f.id = Some(v),
            // (a second packed run would continue the first: no writer does that)
            (2, Field::Bytes(b)) if f.tags.is_empty() => f.tags = b,
            (3, Field::Varint(v)) => f.kind = v,
            (4, Field::Bytes(b)) if f.geometry.is_empty() => f.geometry = b,
            (n, _) => return Err(format!("field {n} in a feature").into()),
        }
    }
    Ok(f)
}

pub fn value(message: &[u8]) -> Result<Value<'_>> {
    let mut p = Proto::new(message);
    let mut value = None;
    while !p.is_empty() {
        value = Some(match p.field()? {
            (1, Field::Bytes(b)) => Value::Str(std::str::from_utf8(b)?),
            (2, Field::Fixed32(b)) => Value::Num(f64::from(f32::from_le_bytes(b))),
            (3, Field::Fixed64(b)) => Value::Num(f64::from_le_bytes(b)),
            (4, Field::Varint(v)) => Value::Num(v as i64 as f64),
            (5, Field::Varint(v)) => Value::Num(v as f64),
            (6, Field::Varint(v)) => Value::Num(((v >> 1) as i64 ^ -((v & 1) as i64)) as f64),
            (7, Field::Varint(v)) => Value::Bool(v != 0),
            (n, _) => return Err(format!("field {n} in a value").into()),
        });
    }
    value.ok_or_else(|| "a value without a value".into())
}

/// A geometry's west, north, east and south edge; `None` for an empty one.
pub fn bounds(geometry: &[u8]) -> Result<Option<[i64; 4]>> {
    let mut p = Proto::new(geometry);
    let mut b: Option<[i64; 4]> = None;
    let mut at = [0i64; 2];
    while !p.is_empty() {
        let command = p.varint()?;
        // ClosePath has no coordinates
        for _ in 0..if command & 7 == 7 { 0 } else { command >> 3 } {
            for v in &mut at {
                let d = p.varint()?;
                *v += (d >> 1) as i64 ^ -((d & 1) as i64);
            }
            let [x, y] = at;
            b = Some(b.map_or([x, y, x, y], |b| [b[0].min(x), b[1].min(y), b[2].max(x), b[3].max(y)]));
        }
    }
    Ok(b)
}

pub fn put_varint(out: &mut Vec<u8>, mut v: u64) {
    while v > 0x7f {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

pub fn put_bytes(out: &mut Vec<u8>, field: u64, bytes: &[u8]) {
    put_varint(out, field << 3 | 2);
    put_varint(out, bytes.len() as u64);
    out.extend_from_slice(bytes);
}

pub fn put_number(out: &mut Vec<u8>, field: u64, v: u64) {
    put_varint(out, field << 3);
    put_varint(out, v);
}
