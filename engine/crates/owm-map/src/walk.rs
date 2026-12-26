//! What a tile's symbols mean. [`Walk`] goes through a tile once, in order, and codes each thing by what is known by
//! then. It always builds the tile from what the coder gives back, and looks at `source` only to know what to
//! say: encoder and decoder can't see different things.
//!
//! The savings, about in this order: a feature mostly has the attributes of the one before; a corner of a building
//! mostly is a right angle, and the last one follows from the others; a line goes on along points that are there
//! already; an address is in the middle of its building; names repeat.

use crate::contexts::*;
use crate::geometry::Point;
use crate::known::Known;
use crate::places::Buildings;
use crate::rans::{Coder, size};
use crate::tile::*;
use std::ops::Range;

pub type Result<T> = std::result::Result<T, &'static str>;

pub const DAMAGED: &str = "damaged tile";
const FEW_BITS: u32 = 4;
/// How many different strings back one is found again. (Each costs a move of those after it.)
const FAR_BACK: usize = 4096;

pub struct Walk<'a, C> {
    pub c: C,
    pub d: &'a Dictionary,
    pub source: &'a Tile,
    pub out: Tile,
    pub known: &'a mut Known,
    /// Strings by number, the latest last: names and labels.
    said: [Vec<u32>; 2],
    pub most_points: usize,
    attributes: usize,
    own_text: usize,
}

/// What a layer's next feature is compared with.
pub struct Layer {
    pub layer: usize,
    pub first_feature: usize,
    pub first_point: usize,
    pub shape: u32,
    /// The feature before had the same shape as the one before it.
    pub same: bool,
    /// Per type of OpenStreetMap object.
    pub ids: [u64; 3],
    pub house: u32,
    pub height: u32,
    pub integer: u32,
    /// The last start, the step to it, and the size class of that step.
    pub at: Point,
    pub gone: Point,
    pub far: usize,
    /// The points of the feature before.
    pub before: Range<usize>,
    pub buildings: Buildings,
}

pub fn walk<'a, C: Coder>(
    c: C,
    d: &'a Dictionary,
    source: &'a Tile,
    known: &'a mut Known,
) -> Result<(Tile, C)> {
    let said = [vec![], vec![]];
    let mut w =
        Walk { c, d, source, out: Tile::default(), known, said, most_points: 0, attributes: 0, own_text: 0 };
    w.tile()?;
    Ok((w.out, w.c))
}

impl<'a, C: Coder> Walk<'a, C> {
    fn tile(&mut self) -> Result<()> {
        if self.source.points.len() > MOST_POINTS {
            return Err("too many points");
        }
        // how many bits their number has: up to 15 more than the fewest
        let bits = size(self.source.points.len() as u32).max(FEW_BITS);
        let bits = FEW_BITS + self.c.symbol(POINTS_BITS, bits - FEW_BITS);
        self.most_points = (1 << bits) - 1;
        self.known.start(bits);
        let source = self.source;
        let mut layers = source.layers.iter().peekable();
        for layer in 0..L {
            let there = layers.next_if(|l| l.0 == layer);
            if self.c.bit(LAYER + layer, there.is_some()) {
                self.layer(layer, there.map_or(0..0, |l| l.1.clone()))?;
            }
        }
        Ok(())
    }

    fn layer(&mut self, layer: usize, features: Range<usize>) -> Result<()> {
        let first = self.out.features.len();
        let points = self.out.points.len();
        let mut l = Layer {
            layer,
            first_feature: first,
            first_point: points,
            shape: 0,
            same: false,
            ids: [0; 3],
            house: 0,
            height: 0,
            integer: 0,
            at: [0; 2],
            gone: [0; 2],
            far: 0,
            before: points..points,
            buildings: Buildings::default(),
        };
        // (each has at least a point, and those are limited)
        for i in 0..self.c.number(FEATURES + layer * N, features.len() as u32) as usize {
            let wanted =
                if C::DECODES { Feature::default() } else { self.source.features[features.start + i] };
            let shape = self.shape(&mut l, wanted.shape, i == 0)?;
            let id = self.id(&mut l, wanted.id);
            let holes = self.out.holes.len() as u32;
            self.attributes(&mut l, shape, wanted.holes as usize)?;
            let parts = self.out.ends.len() as u32;
            self.geometry(&mut l, shape, wanted.parts)?;
            let parts = (parts, self.out.ends.len() as u32);
            self.out.features.push(Feature { id, shape, holes, parts });
        }
        self.out.layers.push((layer, first..self.out.features.len()));
        Ok(())
    }

    fn shape(&mut self, l: &mut Layer, wanted: u32, first: bool) -> Result<u32> {
        let layer = l.layer;
        l.same = self.c.bit(SAME + layer * 2 + usize::from(l.same), wanted == l.shape && !first);
        if !l.same {
            let (c, v) = (SHAPE + layer * 273, wanted.min(OWN));
            let high = self.c.symbol(c, v >> 8);
            let middle = self.c.symbol(c + 1 + high as usize, v >> 4 & 15);
            let upper = high << 4 | middle;
            l.shape = upper << 4 | self.c.symbol(c + 17 + upper as usize, v & 15);
            if l.shape == OWN {
                let own = self.c.number(OWN_SHAPE, wanted.wrapping_sub(OWN));
                l.shape = OWN + own;
                if own as usize == self.out.shapes.len() {
                    let shape = self.own_shape(layer, own as usize)?;
                    self.out.shapes.push(shape);
                }
            }
        }
        let shape = self.out.shape(self.d, layer, l.shape).ok_or(DAMAGED)?;
        self.attributes += shape.attributes.len();
        if self.attributes > MOST_ATTRIBUTES { Err("too many attributes") } else { Ok(l.shape) }
    }

    /// A shape that the dictionary doesn't list: its keys in their order, each with its value's place in the list
    /// for that key.
    fn own_shape(&mut self, layer: usize, i: usize) -> Result<Shape> {
        let (d, source) = (self.d, self.source);
        let words = &d.layers[layer].words;
        let wanted = source.shapes.get(i);
        let kind = self.c.symbol(OWN_KIND, wanted.map_or(0, |s| s.kind.into())) as u8;
        let count = self.c.number(OWN_COUNT, wanted.map_or(0, |s| s.attributes.len() as u32));
        self.attributes += count as usize;
        if !(POINT..=POLYGON).contains(&kind) || self.attributes > MOST_ATTRIBUTES {
            return Err(DAMAGED);
        }
        let mut attributes = vec![];
        let mut next = 0;
        for k in 0..count as usize {
            let wanted = wanted.map(|s| s.attributes[k]);
            // how many keys further; 0: a new one
            let far = wanted.and_then(|a| words[next..].iter().position(|w| w.0 == a.0));
            let far =
                self.c.number(OWN_KEY + (layer * 4 + k.min(3)) * N, far.map_or(0, |f| f as u32 + 1)) as usize;
            let word = if far > 0 {
                next += far;
                Some(next - 1)
            } else {
                None
            };
            let (key, values) = match word {
                Some(w) => words.get(w).map(|w| (w.0, &w.1[..])).ok_or(DAMAGED)?,
                None => {
                    let from = self.out.text.len();
                    self.text(1, wanted.map_or(&[], |a| source.key(d, a.0)))?;
                    let key = self.out.text.split_off(from);
                    self.own_text(key.len())?;
                    (self.out.key_number(d, &key), &[][..])
                }
            };
            let c = layer * 8 + word.unwrap_or(7).min(7);
            let slot = wanted.map_or(0, |a| match a.1 {
                Slot::Fixed(_) => 0,
                Slot::Name => 1,
                Slot::Label => 2,
                Slot::House => 3,
                Slot::Height => 4,
                Slot::Integer => 5,
            });
            let slot = match self.c.symbol(OWN_SLOT + c, slot) {
                0 => {
                    let wanted = wanted.map(|a| if let Slot::Fixed(v) = a.1 { v } else { 0 });
                    let place = wanted.and_then(|v| values.iter().position(|&x| x == v));
                    match self.c.number(OWN_VALUE + c * N, place.map_or(0, |p| p as u32 + 1)) {
                        0 => self.own_value(wanted.map_or(&[], |v| source.value(d, v)))?,
                        p => Slot::Fixed(*values.get(p as usize - 1).ok_or(DAMAGED)?),
                    }
                }
                1 => Slot::Name,
                2 => Slot::Label,
                3 => Slot::House,
                4 => Slot::Height,
                5 => Slot::Integer,
                _ => return Err(DAMAGED),
            };
            attributes.push((key, slot));
        }
        Ok(Shape { kind, attributes })
    }

    /// Counts the bytes of keys and values that the dictionary doesn't have.
    fn own_text(&mut self, length: usize) -> Result<()> {
        self.own_text = self.own_text.saturating_add(length);
        if self.own_text > MOST_TEXT { Err("too much text") } else { Ok(()) }
    }

    fn own_value(&mut self, wanted: &[u8]) -> Result<Slot> {
        let length = self.c.number(OWN_LENGTH, wanted.len() as u32) as usize;
        self.own_text(length)?;
        let mut value = vec![];
        for i in 0..length {
            value.push(self.c.plain(8, wanted.get(i).copied().unwrap_or(0).into()) as u8);
        }
        Ok(Slot::Fixed(self.out.value_number(self.d, &value)))
    }

    /// Ids are `type << 44 | OpenStreetMap's id`, plus one. Mostly they rise.
    fn id(&mut self, l: &mut Layer, wanted: Option<u64>) -> Option<u64> {
        const BITS: u32 = 44;
        const LOW: u64 = (1 << BITS) - 1;
        const OTHER: u32 = 4;
        let v = wanted.unwrap_or(0).wrapping_sub(1);
        let kind = if wanted.is_none() { 0 } else { (v >> BITS).min(3) as u32 + 1 };
        let kind = self.c.symbol(ID_TYPE + l.layer, kind);
        if kind == 0 {
            return None;
        }
        if kind >= OTHER {
            let high = self.c.plain(32, (v >> 32) as u32);
            return Some((u64::from(high) << 32 | u64::from(self.c.plain(32, v as u32))).wrapping_add(1));
        }
        let k = kind as usize - 1;
        let low = v & LOW;
        let step = low.checked_sub(l.ids[k]).filter(|&s| s < 1 << 30);
        l.ids[k] = if self.c.bit(ID_RISES + l.layer * 3 + k, step.is_some()) {
            let step = step.unwrap_or(0) as u32;
            let c = ID_STEP + l.layer * 3;
            let bits = size(step);
            let high = self.c.symbol(c, bits >> 4).min(1);
            let bits = high << 4 | self.c.symbol(c + 1 + high as usize, bits & 15);
            let rest = bits.saturating_sub(1);
            let step = if bits < 2 { bits } else { 1 << rest | self.c.plain(rest, step & ((1 << rest) - 1)) };
            (l.ids[k] + u64::from(step)) & LOW
        } else {
            let high = self.c.plain(BITS - 30, (low >> 30) as u32);
            u64::from(high) << 30 | u64::from(self.c.plain(30, low as u32 & ((1 << 30) - 1)))
        };
        Some((u64::from(kind - 1) << BITS | l.ids[k]) + 1)
    }

    /// What fills the shape's holes.
    fn attributes(&mut self, l: &mut Layer, shape: u32, mut wanted: usize) -> Result<()> {
        let source = self.source;
        let mut holes = 0;
        for k in 0.. {
            let shape = self.out.shape(self.d, l.layer, shape).ok_or(DAMAGED)?;
            let Some(&(_, slot)) = shape.attributes.get(k) else { return Ok(()) };
            if matches!(slot, Slot::Fixed(_)) {
                continue;
            }
            let hole = if C::DECODES { None } else { source.holes.get(wanted).copied() };
            wanted += 1;
            let text = if let Some(Hole::Text(i)) = hole { source.string(i) } else { &[] };
            let hole = match slot {
                Slot::Name | Slot::Label => {
                    let c = SAID + (l.layer * 8 + holes.min(7)) * 2 + usize::from(l.same);
                    self.name(usize::from(slot == Slot::Label), c, text)?
                }
                Slot::House => {
                    let from = self.out.text.len();
                    self.house(l, text)?;
                    self.out.add_string(from)
                }
                Slot::Height => {
                    let v = if let Some(Hole::Height(v)) = hole { v } else { 0.0 };
                    Hole::Height(self.height(l, v))
                }
                Slot::Integer | Slot::Fixed(_) => {
                    let v = if let Some(Hole::Integer(v)) = hole { v } else { 0 };
                    let step = self.c.signed(INTEGER, v as i32 - l.integer as i32);
                    l.integer = l.integer.saturating_add_signed(step) & ((1 << 30) - 1);
                    Hole::Integer(l.integer)
                }
            };
            holes += 1;
            self.out.holes.push(hole);
        }
        Ok(())
    }

    /// Text byte by byte after the one or two bytes before, and a 0. Goes to the end of the tile's text.
    fn text(&mut self, class: usize, wanted: &[u8]) -> Result<()> {
        let (mut a, mut b) = (0u32, 0u32);
        for i in 0.. {
            let v = u32::from(wanted.get(i).copied().unwrap_or(0));
            let c = if class == 0 {
                NAME + ((b | a << 8).wrapping_mul(0x9E37_79B1) >> 22) as usize * 17
            } else {
                LABEL + b as usize * 17
            };
            let high = self.c.symbol(c, v >> 4);
            let v = high << 4 | self.c.symbol(c + 1 + high as usize, v & 15);
            if v == 0 {
                break;
            }
            if self.out.text.len() >= MOST_TEXT {
                return Err("too much text");
            }
            self.out.text.push(v as u8);
            (a, b) = (b, v);
        }
        Ok(())
    }

    /// A name, often one that was there before: how many names back.
    fn name(&mut self, class: usize, c: usize, wanted: &[u8]) -> Result<Hole> {
        let recent = self.said[class].iter().rev().take(FAR_BACK);
        let back =
            if C::DECODES { None } else { recent.into_iter().position(|&s| self.out.string(s) == wanted) };
        let back = back.map_or(0, |b| b as u32 + 1);
        let mut back = match self.c.symbol(c, back.min(15)) {
            15 => 15u32.saturating_add(self.c.number(SAID_BACK + class * N, back.saturating_sub(15))),
            b => b,
        } as usize;
        let hole = if back == 0 {
            let from = self.out.text.len();
            self.text(class, wanted)?;
            back = 1;
            let hole = self.out.add_string(from);
            self.said[class].push(self.out.strings.len() as u32 - 1);
            hole
        } else {
            let said = &self.said[class];
            Hole::Text(*said.len().checked_sub(back).and_then(|i| said.get(i)).ok_or(DAMAGED)?)
        };
        if back > FAR_BACK {
            return Err(DAMAGED);
        }
        let from = self.said[class].len() - back;
        self.said[class][from..].rotate_left(1);
        Ok(hole)
    }

    /// A house number: mostly near the one before.
    fn house(&mut self, l: &mut Layer, wanted: &[u8]) -> Result<()> {
        let digits = wanted.iter().take_while(|c| c.is_ascii_digit()).count();
        let plain = (1..=6).contains(&digits) && wanted[0] != b'0';
        if !self.c.bit(HOUSE_PLAIN, plain) {
            return self.text(1, wanted);
        }
        let (number, rest) = wanted.split_at(if plain { digits } else { 0 });
        let number = number.iter().fold(0, |n, c| n * 10 + u32::from(c - b'0'));
        let near = l.house > 0 && number.abs_diff(l.house) < 256;
        l.house = if self.c.bit(HOUSE_NEAR, near) {
            let c = HOUSE_STEP + (size(l.house) as usize / 3).min(3) * S;
            l.house.saturating_add_signed(self.c.signed(c, number as i32 - l.house as i32)) & ((1 << 30) - 1)
        } else {
            self.c.number(HOUSE_NEW, number)
        };
        self.out.text.extend_from_slice(l.house.to_string().as_bytes());
        let end = match rest {
            [] => 0,
            [c] if c.is_ascii_alphabetic() => 1,
            _ => 2,
        };
        match self.c.symbol(HOUSE_END, end) {
            0 => {}
            1 => {
                let v = u32::from(rest.first().copied().unwrap_or(0));
                let high = self.c.symbol(HOUSE_LETTER, v >> 4);
                let low = self.c.symbol(HOUSE_LETTER + 1 + high as usize, v & 15);
                self.out.text.push((high << 4 | low) as u8);
            }
            _ => self.text(1, rest)?,
        }
        if self.out.text.len() > MOST_TEXT { Err("too much text") } else { Ok(()) }
    }

    /// Up to 11: so many floors of 3 m and more, and a roof of 2 m. 12 to 14: whole metres, tenths, hundredths.
    fn height(&mut self, l: &mut Layer, wanted: f64) -> f64 {
        const PLAIN: u32 = 15;
        let value = |class: u32, n: u32| match class {
            ..12 => f64::from(5 + 3 * class),
            12 => f64::from(n),
            13 => f64::from(n) / 10.0,
            _ => f64::from(n) / 100.0,
        };
        let number = |class: u32| match class {
            ..12 => 0,
            12 => wanted as u32,
            13 => (wanted * 10.0).round() as u32,
            _ => (wanted * 100.0).round() as u32,
        };
        // (every bit has to come back, also that of -0)
        let fits = |&class: &u32| {
            number(class) < 1 << 30 && value(class, number(class)).to_bits() == wanted.to_bits()
        };
        let class = if C::DECODES { 0 } else { (0..PLAIN).find(fits).unwrap_or(PLAIN) };
        l.height = self.c.symbol(HEIGHT + l.height as usize, class);
        match l.height {
            PLAIN => {
                let bits = wanted.to_bits();
                let high = self.c.plain(32, (bits >> 32) as u32);
                f64::from_bits(u64::from(high) << 32 | u64::from(self.c.plain(32, bits as u32)))
            }
            class @ 12.. => {
                let n = self.c.number(HEIGHT_NUMBER + (class as usize - 12) * N, number(class));
                value(class, n)
            }
            class => value(class, 0),
        }
    }
}
