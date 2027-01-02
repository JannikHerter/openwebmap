//! Are two vector tiles the same? A parser of its own on purpose: the coder's couldn't see its own mistakes.
//! It takes all of MVT apart (spec 2.1), also what the coder refuses.

use std::collections::BTreeMap;

type Result<T> = std::result::Result<T, String>;

/// A value with its type, bit by bit.
#[derive(Clone, Debug, PartialEq)]
enum Value {
    Text(Vec<u8>),
    Float(u32),
    Double(u64),
    Int(u64),
    Uint(u64),
    Sint(u64),
    Bool(bool),
}

#[derive(Debug, PartialEq)]
struct Feature {
    id: Option<u64>,
    kind: u64,
    attributes: BTreeMap<Vec<u8>, Value>,
    /// The commands, each with its points: absolute ones.
    geometry: Vec<(u64, Vec<(i64, i64)>)>,
}

#[derive(Debug, PartialEq)]
struct Layer {
    name: Vec<u8>,
    version: u64,
    extent: u64,
    features: Vec<Feature>,
}

/// A field of a protobuf message: its number, and its value as a number or as bytes.
struct Field<'a> {
    number: u64,
    value: u64,
    bytes: &'a [u8],
    wire: u64,
}

fn varint(b: &[u8], at: &mut usize) -> Result<u64> {
    let mut v = 0u128;
    for shift in 0..10 {
        let byte = *b.get(*at).ok_or("cut off")?;
        *at += 1;
        v += u128::from(byte % 128) << (7 * shift);
        if byte < 128 {
            return u64::try_from(v).map_err(|e| e.to_string());
        }
    }
    Err("an endless number".into())
}

fn numbers(b: &[u8]) -> Result<Vec<u64>> {
    let (mut at, mut out) = (0, vec![]);
    while at < b.len() {
        out.push(varint(b, &mut at)?);
    }
    Ok(out)
}

fn fields(b: &[u8]) -> Result<Vec<Field<'_>>> {
    let (mut at, mut out) = (0, vec![]);
    while at < b.len() {
        let key = varint(b, &mut at)?;
        let mut f = Field { number: key / 8, value: 0, bytes: &[], wire: key % 8 };
        let length = match f.wire {
            0 => {
                f.value = varint(b, &mut at)?;
                0
            }
            1 => 8,
            2 => varint(b, &mut at)? as usize,
            5 => 4,
            w => return Err(format!("wire type {w}")),
        };
        f.bytes = b.get(at..at.saturating_add(length)).ok_or("cut off")?;
        at += length;
        out.push(f);
    }
    Ok(out)
}

fn value(b: &[u8]) -> Result<Value> {
    let fields = fields(b)?;
    let [f] = &fields[..] else { return Err(format!("a value with {} fields", fields.len())) };
    let fixed = || f.bytes.iter().rev().fold(0, |v, &b| v * 256 + u64::from(b));
    Ok(match (f.number, f.wire) {
        (1, 2) => Value::Text(f.bytes.to_vec()),
        (2, 5) => Value::Float(fixed() as u32),
        (3, 1) => Value::Double(fixed()),
        (4, 0) => Value::Int(f.value),
        (5, 0) => Value::Uint(f.value),
        (6, 0) => Value::Sint(f.value),
        (7, 0) => Value::Bool(f.value != 0),
        other => return Err(format!("a value of type {other:?}")),
    })
}

fn feature(b: &[u8], keys: &[&[u8]], values: &[Value]) -> Result<Feature> {
    let mut out = Feature { id: None, kind: 0, attributes: BTreeMap::new(), geometry: vec![] };
    let (mut x, mut y) = (0i64, 0i64);
    for f in fields(b)? {
        match f.number {
            1 => out.id = Some(f.value),
            2 => {
                for pair in numbers(f.bytes)?.chunks(2) {
                    let &[k, v] = pair else { return Err("half an attribute".into()) };
                    let key = keys.get(k as usize).ok_or("no such key")?;
                    let value = values.get(v as usize).ok_or("no such value")?;
                    if out.attributes.insert(key.to_vec(), value.clone()).is_some() {
                        return Err("an attribute twice".into());
                    }
                }
            }
            3 => out.kind = f.value,
            4 => {
                let mut n = numbers(f.bytes)?.into_iter();
                while let Some(command) = n.next() {
                    let mut points = vec![];
                    let count = command / 8;
                    for _ in 0..if command % 8 == 7 { 0 } else { count } {
                        let mut step = || {
                            let v = n.next().ok_or("a point is missing")? as i64;
                            Ok::<_, String>(if v % 2 == 0 { v / 2 } else { -(v / 2) - 1 })
                        };
                        x += step()?;
                        y += step()?;
                        points.push((x, y));
                    }
                    out.geometry.push((command, points));
                }
            }
            n => return Err(format!("field {n} in a feature")),
        }
    }
    Ok(out)
}

fn layer(b: &[u8]) -> Result<Layer> {
    let fields = fields(b)?;
    let all = |number| fields.iter().filter(move |f| f.number == number);
    if let Some(f) = fields.iter().find(|f| !matches!(f.number, 1..=5 | 15)) {
        return Err(format!("field {} in a layer", f.number));
    }
    let keys: Vec<&[u8]> = all(3).map(|f| f.bytes).collect();
    let values = all(4).map(|f| value(f.bytes)).collect::<Result<Vec<_>>>()?;
    Ok(Layer {
        name: all(1).next_back().ok_or("a layer without a name")?.bytes.to_vec(),
        version: all(15).next_back().map_or(1, |f| f.value),
        extent: all(5).next_back().map_or(4096, |f| f.value),
        features: all(2).map(|f| feature(f.bytes, &keys, &values)).collect::<Result<_>>()?,
    })
}

fn tile(b: &[u8]) -> Result<Vec<Layer>> {
    let layers = fields(b)?.into_iter().map(|f| match f.number {
        3 => layer(f.bytes),
        n => Err(format!("field {n} in a tile")),
    });
    layers.collect()
}

/// `Err` says what the first difference is.
pub fn same(a: &[u8], b: &[u8]) -> Result<()> {
    // (a tile that stays as it is may have what this parser doesn't know)
    if a == b {
        return Ok(());
    }
    let (a, b) = (tile(a)?, tile(b)?);
    if a == b {
        return Ok(());
    }
    if a.len() != b.len() {
        return Err(format!("{} layers, now {}", a.len(), b.len()));
    }
    let layer = a.iter().zip(&b).find(|(a, b)| a != b).ok_or("they differ")?;
    let name = String::from_utf8_lossy(&layer.0.name);
    let (a, b) = (&layer.0.features, &layer.1.features);
    match a.iter().zip(b).enumerate().find(|(_, (a, b))| a != b) {
        Some((i, (a, b))) => Err(format!("{name}, feature {i}:\n{a:?}\nnow\n{b:?}")),
        None => Err(format!("{name}: {} features, now {}", a.len(), b.len())),
    }
}
