//! What the tiles of an archive have in common, stored once beside them: the dictionary and the models' starts.

use crate::contexts::{CONTEXTS, STILL_FROM};
use crate::known::Known;
use crate::mvt::{self, Index};
use crate::rans::{self, Counter, Model, Models, STILL};
use crate::tile::{Common, Dictionary, LAYERS, Names, OWN, POINT, POLYGON, Shape, Slot, Tile};
use crate::walk::walk;
use std::collections::BTreeMap;

/// The last byte is the version of the format, of tables and tiles.
const MAGIC: &[u8; 8] = b"OWMMAP\0\x01";
const DAMAGED: &str = "damaged tables";
/// A shape or a value that occurs less often isn't worth its place.
const FEW: u64 = 3;

pub struct Tables {
    pub(crate) dictionary: Dictionary,
    pub(crate) index: Index,
    pub(crate) models: Models,
}

impl Tables {
    /// Makes tables from some tiles (MVT) that are like those to be encoded. The same tiles give the same tables. Tiles
    /// that the format can't hold are left out; the second value says how many.
    pub fn train<'a>(tiles: impl Iterator<Item = &'a [u8]> + Clone) -> (Self, usize) {
        let dictionary = dictionary(tiles.clone());
        let index = mvt::index(&dictionary);
        let mut counter = Counter::new(CONTEXTS);
        let mut known = Known::default();
        let mut refused = 0;
        for tile in tiles {
            let done = mvt::read(tile, &dictionary, &index)
                .and_then(|t| walk(&mut counter, &dictionary, &t, &mut known).map(|_| ()));
            refused += usize::from(done.is_err());
            counter.end_tile();
        }
        let models = rans::train(&counter, STILL_FROM);
        (Tables { dictionary, index, models }, refused)
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = MAGIC.to_vec();
        let d = &self.dictionary;
        for names in [&d.keys, &d.values] {
            put(&mut out, names.list.len());
            for name in &names.list {
                put(&mut out, name.len());
                out.extend_from_slice(name);
            }
        }
        for layer in &d.layers {
            put(&mut out, layer.words.len());
            for (key, values) in &layer.words {
                put(&mut out, *key as usize);
                put(&mut out, values.len());
                values.iter().for_each(|&v| put(&mut out, v as usize));
            }
            put(&mut out, layer.shapes.len());
            for shape in &layer.shapes {
                out.push(shape.kind);
                put(&mut out, shape.attributes.len());
                for &(key, slot) in &shape.attributes {
                    put(&mut out, key as usize);
                    put(&mut out, slot_number(slot));
                }
            }
        }
        put(&mut out, self.models.start.len());
        out.extend_from_slice(&self.models.rates[..self.models.still]);
        for model in &self.models.start {
            model.shares().iter().for_each(|&s| put(&mut out, s.into()));
        }
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, &'static str> {
        let mut r = Reader(bytes.strip_prefix(MAGIC).ok_or("not tables of this version")?);
        Self::read(&mut r).filter(|_| r.0.is_empty()).ok_or(DAMAGED)
    }

    fn read(r: &mut Reader) -> Option<Self> {
        let mut d = Dictionary::default();
        for names in [&mut d.keys, &mut d.values] {
            *names = r.names()?;
        }
        let keys = d.keys.list.len();
        let values = d.values.list.len();
        for layer in &mut d.layers {
            for _ in 0..r.number()? {
                let key = r.below(keys)?;
                let list = (0..r.count()?).map(|_| r.below(values)).collect::<Option<_>>()?;
                layer.words.push((key, list));
            }
            for _ in 0..r.number()? {
                let kind = r.byte().filter(|k| (POINT..=POLYGON).contains(k))?;
                let attribute = |r: &mut Reader| Some((r.below(keys)?, slot(r.number()?, values)?));
                let attributes = (0..r.count()?).map(|_| attribute(r)).collect::<Option<_>>()?;
                layer.shapes.push(Shape { kind, attributes });
            }
            if layer.shapes.len() > OWN as usize {
                return None;
            }
        }
        if r.number()? != CONTEXTS {
            return None;
        }
        let mut rates = vec![STILL; CONTEXTS];
        for rate in &mut rates[..STILL_FROM] {
            *rate = r.byte().filter(|r| (1..=STILL).contains(r))?;
        }
        let mut start = Vec::with_capacity(CONTEXTS);
        for _ in 0..CONTEXTS {
            let mut shares = [0; 15];
            for share in &mut shares {
                *share = u16::try_from(r.number()?).ok()?;
            }
            start.push(Model::from_shares(shares)?);
        }
        let index = mvt::index(&d);
        Some(Tables { dictionary: d, index, models: Models { start, rates, still: STILL_FROM } })
    }
}

/// The shapes that occur often, and for the others every key with its common values.
fn dictionary<'a>(tiles: impl Iterator<Item = &'a [u8]>) -> Dictionary {
    // (numbers of this pass in the maps, those of the dictionary at the end)
    let mut all = Tile::default();
    let none = Dictionary::default();
    let empty = mvt::index(&none);
    let mut counts = [const { BTreeMap::<Shape, u64>::new() }; LAYERS.len()];
    for tile in tiles {
        let Ok(t) = mvt::read(tile, &none, &empty) else { continue };
        let numbers: Vec<Shape> = t.shapes.iter().map(|s| renumber(s, &t, &none, &none, &mut all)).collect();
        for (layer, features) in &t.layers {
            for f in &t.features[features.clone()] {
                *counts[*layer].entry(numbers[(f.shape - OWN) as usize].clone()).or_default() += 1;
            }
        }
    }
    let mut d = Dictionary::default();
    let mut numbers = Tile::default();
    for (layer, counts) in counts.iter().enumerate() {
        let mut words: BTreeMap<&[u8], BTreeMap<&[u8], u64>> = BTreeMap::new();
        for (shape, n) in counts {
            for &(key, slot) in &shape.attributes {
                let values = words.entry(all.key(&none, key)).or_default();
                if let Slot::Fixed(v) = slot {
                    *values.entry(all.value(&none, v)).or_default() += n;
                }
            }
        }
        // the most frequent first; ties by what they are, not by the order of the tiles
        let mut shapes: Vec<_> = counts.iter().filter(|s| *s.1 >= FEW).collect();
        shapes.sort_by_cached_key(|(s, n)| (std::cmp::Reverse(**n), spelled(s, &all, &none)));
        shapes.truncate(OWN as usize);
        let common = Common {
            shapes: shapes.iter().map(|(s, _)| renumber(s, &all, &none, &none, &mut numbers)).collect(),
            words: words
                .into_iter()
                .map(|(key, values)| {
                    let mut values: Vec<_> = values.into_iter().filter(|v| v.1 >= FEW).collect();
                    values.sort_by_key(|v| std::cmp::Reverse(v.1));
                    let values = values.iter().map(|v| numbers.value_number(&none, v.0)).collect();
                    (numbers.key_number(&none, key), values)
                })
                .collect(),
        };
        d.layers[layer] = common;
    }
    d.keys = numbers.keys;
    d.values = numbers.values;
    d
}

/// The same shape with the numbers of another tile.
fn renumber(s: &Shape, from: &Tile, d: &Dictionary, to_d: &Dictionary, to: &mut Tile) -> Shape {
    let attributes = s.attributes.iter().map(|&(key, slot)| {
        let slot = if let Slot::Fixed(v) = slot {
            Slot::Fixed(to.value_number(to_d, from.value(d, v)))
        } else {
            slot
        };
        (to.key_number(to_d, from.key(d, key)), slot)
    });
    Shape { kind: s.kind, attributes: attributes.collect() }
}

type Spelled<'a> = (u8, Vec<(&'a [u8], usize, &'a [u8])>);
fn spelled<'a>(s: &Shape, t: &'a Tile, d: &'a Dictionary) -> Spelled<'a> {
    let attributes = s.attributes.iter().map(|&(key, slot)| match slot {
        Slot::Fixed(v) => (t.key(d, key), 5, t.value(d, v)),
        _ => (t.key(d, key), slot_number(slot), &b""[..]),
    });
    (s.kind, attributes.collect())
}

const HOLES: [Slot; 5] = [Slot::Name, Slot::Label, Slot::House, Slot::Height, Slot::Integer];
fn slot_number(slot: Slot) -> usize {
    match slot {
        Slot::Fixed(v) => HOLES.len() + v as usize,
        _ => HOLES.iter().position(|&s| s == slot).unwrap_or(0),
    }
}
fn slot(number: usize, values: usize) -> Option<Slot> {
    match number.checked_sub(HOLES.len()) {
        None => Some(HOLES[number]),
        Some(v) => (v < values).then_some(Slot::Fixed(v as u32)),
    }
}

fn put(out: &mut Vec<u8>, mut v: usize) {
    while v > 0x7f {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn byte(&mut self) -> Option<u8> {
        let (&b, rest) = self.0.split_first()?;
        self.0 = rest;
        Some(b)
    }
    fn number(&mut self) -> Option<usize> {
        let mut v = 0;
        for shift in (0..28).step_by(7) {
            let b = self.byte()?;
            v |= usize::from(b & 0x7f) << shift;
            if b < 0x80 {
                return Some(v);
            }
        }
        None
    }
    fn below(&mut self, n: usize) -> Option<u32> {
        self.number().filter(|&v| v < n).map(|v| v as u32)
    }
    /// Of things that take a byte or more each.
    fn count(&mut self) -> Option<usize> {
        self.number().filter(|&n| n <= self.0.len())
    }
    fn names(&mut self) -> Option<Names> {
        let mut names = Names::default();
        for i in 0..self.number()? {
            let n = self.count()?;
            let (name, rest) = self.0.split_at(n);
            self.0 = rest;
            // (each once)
            if names.number(name) as usize != i {
                return None;
            }
        }
        Some(names)
    }
}
