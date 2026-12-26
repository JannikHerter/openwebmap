//! Entropy coding (rANS, Jarek Duda's asymmetric numeral systems) of values below 16, each in a context whose
//! probabilities follow what was seen. They start from trained ones, so that short blocks are cheap too.
//! (`owm-map` codes the same way, with other plain bits and another end; `owm-graph` with tables that don't adapt.)

/// Probabilities are multiples of 1 / 32768.
const SCALE: u32 = 15;
const TOTAL: i32 = 1 << SCALE;
/// The least probability of a value.
pub(crate) const LEAST: i32 = 6;
const LOW: u32 = 1 << 16;
/// The rate of a context that doesn't adapt.
pub const FIXED: u8 = 15;

/// Where each value's part of 0..32768 starts.
pub type Starts = [i16; 16];

/// What a context starts with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Model {
    pub starts: Starts,
    /// A new value moves the probabilities by 1 / 2^rate of the way.
    pub rate: u8,
}

impl Model {
    /// False for tables that would lose values (damaged ones).
    pub fn sound(&self) -> bool {
        self.starts[0] == 0
            && self.starts.windows(2).all(|w| i32::from(w[1]) - i32::from(w[0]) >= LEAST - 1)
            && i32::from(self.starts[15]) <= TOTAL - LEAST + 1
            && (matches!(self.rate, 4..=8) || self.rate == FIXED)
    }
}

/// Codes values in a given context. One function runs over any of these, so counting, encoding and decoding
/// can't disagree about the order or the contexts.
pub trait Coder {
    const DECODES: bool;
    /// A value below 16. Encoders return what they are given, the decoder what it reads.
    fn symbol(&mut self, context: usize, value: u32) -> u32;
    /// Plain bits, at most 15.
    fn raw(&mut self, bits: u32, value: u32) -> u32;

    /// A number below 2^30: its length in bits, up to 3 bits below the first with a context, the others plain.
    /// Uses 16 contexts.
    fn number(&mut self, context: usize, value: u32) -> u32 {
        let length = self.symbol(context, (32 - value.leading_zeros()).min(15));
        if length < 2 {
            return length;
        }
        if length == 15 {
            let high = self.raw(15, value >> 15 & 0x7fff);
            return high << 15 | self.raw(15, value & 0x7fff);
        }
        let rest = length - 1;
        let top_bits = rest.min(3);
        let low_bits = rest - top_bits;
        let top = self.symbol(context + length as usize, value >> low_bits & ((1 << top_bits) - 1));
        let low = self.raw(low_bits, value & ((1 << low_bits) - 1));
        (1 << top_bits | top & 7) << low_bits | low
    }
}

#[inline(always)]
fn learn(starts: &mut Starts, value: usize, rate: u8) {
    for (i, s) in starts.iter_mut().enumerate() {
        let i = i as i32;
        let goal = if i <= value as i32 { i * LEAST } else { TOTAL - (16 - i) * LEAST };
        *s = (i32::from(*s) + ((goal - i32::from(*s)) >> rate)) as i16;
    }
}

/// A value's start and size.
#[inline(always)]
fn part(starts: &Starts, value: usize) -> (u32, u32) {
    let start = starts[value & 15] as u32;
    let end = if value >= 15 { TOTAL as u32 } else { starts[value + 1] as u32 };
    (start, end.wrapping_sub(start))
}

/// Reads what [`Encoder`] wrote. Damaged bytes give wrong values, never a panic: past the end, zeros follow.
pub struct Decoder<'a> {
    starts: Vec<Starts>,
    rates: Vec<u8>,
    bytes: &'a [u8],
    at: usize,
    state: u32,
}

impl<'a> Decoder<'a> {
    pub fn new(models: &[Model], bytes: &'a [u8]) -> Self {
        let mut d = Decoder {
            starts: models.iter().map(|m| m.starts).collect(),
            rates: models.iter().map(|m| m.rate).collect(),
            bytes,
            at: 0,
            state: 0,
        };
        d.state = d.word() << 16;
        d.state |= d.word();
        d
    }

    #[inline(always)]
    fn word(&mut self) -> u32 {
        let w =
            self.bytes.get(self.at..self.at + 2).map_or(0, |b| u32::from(u16::from_le_bytes([b[0], b[1]])));
        self.at += 2;
        w
    }

    #[inline(always)]
    fn refill(&mut self) {
        if self.state < LOW {
            self.state = self.state << 16 | self.word();
        }
    }

    /// True if every byte was used and the state is back where the encoder began.
    pub fn finished(&self) -> bool {
        self.at == self.bytes.len() && self.state == LOW
    }
}

impl Coder for Decoder<'_> {
    const DECODES: bool = true;
    #[inline(always)]
    fn symbol(&mut self, context: usize, _: u32) -> u32 {
        let place = self.state & (TOTAL as u32 - 1);
        let starts = &mut self.starts[context];
        let value = (starts.iter().map(|&s| i16::from(s <= place as i16)).sum::<i16>() as usize).max(1) - 1;
        let (start, size) = part(starts, value);
        self.state = size.wrapping_mul(self.state >> SCALE).wrapping_add(place).wrapping_sub(start);
        let rate = self.rates[context];
        if rate < FIXED {
            learn(starts, value, rate);
        }
        self.refill();
        value as u32
    }

    #[inline(always)]
    fn raw(&mut self, bits: u32, _: u32) -> u32 {
        if bits == 0 {
            return 0;
        }
        let place = self.state & (TOTAL as u32 - 1);
        let left = SCALE - bits;
        self.state = ((self.state >> SCALE) << left) + (place & ((1 << left) - 1));
        self.refill();
        place >> left
    }
}

/// Collects values; rANS writes backwards, so the bytes come at the end.
#[cfg(feature = "write")]
pub struct Encoder {
    starts: Vec<Starts>,
    rates: Vec<u8>,
    /// start and size of each value's part
    parts: Vec<(u16, u16)>,
}

#[cfg(feature = "write")]
impl Encoder {
    pub fn new(models: &[Model]) -> Self {
        Encoder {
            starts: models.iter().map(|m| m.starts).collect(),
            rates: models.iter().map(|m| m.rate).collect(),
            parts: Vec::new(),
        }
    }

    pub fn finish(self) -> Vec<u8> {
        let mut state = LOW;
        let mut words = Vec::new();
        for &(start, size) in self.parts.iter().rev() {
            let (start, size) = (u32::from(start), u32::from(size));
            if u64::from(state) >= u64::from(size) << (32 - SCALE) {
                words.push(state as u16);
                state >>= 16;
            }
            state = ((state / size) << SCALE) + state % size + start;
        }
        words.push(state as u16);
        words.push((state >> 16) as u16);
        words.iter().rev().flat_map(|w| w.to_le_bytes()).collect()
    }
}

#[cfg(feature = "write")]
impl Coder for Encoder {
    const DECODES: bool = false;
    fn symbol(&mut self, context: usize, value: u32) -> u32 {
        let (start, size) = part(&self.starts[context], value as usize);
        self.parts.push((start as u16, size as u16));
        if self.rates[context] < FIXED {
            learn(&mut self.starts[context], value as usize, self.rates[context]);
        }
        value
    }
    fn raw(&mut self, bits: u32, value: u32) -> u32 {
        if bits > 0 {
            self.parts.push(((value << (SCALE - bits)) as u16, 1 << (SCALE - bits)));
        }
        value
    }
}

/// Notes the values each context sees, block by block, for [`train_models`].
#[cfg(feature = "write")]
pub struct Counter {
    seen: Vec<Vec<u8>>,
}

#[cfg(feature = "write")]
const END: u8 = 255;

#[cfg(feature = "write")]
impl Counter {
    pub fn new(contexts: usize) -> Self {
        Counter { seen: vec![Vec::new(); contexts] }
    }
    /// The next values belong to another block.
    pub fn end(&mut self) {
        self.seen.iter_mut().filter(|s| s.last().is_some_and(|&v| v != END)).for_each(|s| s.push(END));
    }
}

#[cfg(feature = "write")]
impl Coder for Counter {
    const DECODES: bool = false;
    fn symbol(&mut self, context: usize, value: u32) -> u32 {
        self.seen[context].push(value as u8);
        value
    }
    fn raw(&mut self, _: u32, value: u32) -> u32 {
        value
    }
}

/// The start and the rate that would have cost each context the least.
#[cfg(feature = "write")]
pub fn train_models(counter: &Counter) -> Vec<Model> {
    let prices = prices();
    let model = |seen: &Vec<u8>| {
        // a block counts at most like 64 values: the start is for a block's first ones
        let (mut first, mut all) = ([0.15f64; 16], [0.15f64; 16]);
        for block in seen.split(|&v| v == END) {
            let weight = (64.0 / block.len().max(1) as f64).min(1.0);
            for &v in block {
                first[usize::from(v)] += weight;
                all[usize::from(v)] += 1.0;
            }
        }
        let first = from_counts(&first);
        let mut best = Model { starts: first, rate: FIXED };
        let mut least = cost(seen, best, &prices);
        for starts in [first, from_counts(&all)] {
            for rate in [4, 5, 6, 7, 8, FIXED] {
                let bits = cost(seen, Model { starts, rate }, &prices);
                // (hardly better: rather the one before)
                if u128::from(bits) * 2000 < u128::from(least) * 1999 {
                    (least, best) = (bits, Model { starts, rate });
                }
            }
        }
        best
    };
    counter.seen.iter().map(model).collect()
}

#[cfg(feature = "write")]
fn from_counts(counts: &[f64; 16]) -> Starts {
    let sum: f64 = counts.iter().sum();
    let mut sizes = counts.map(|c| LEAST + (c / sum * f64::from(TOTAL - 16 * LEAST)) as i32);
    let largest = (0..16).max_by_key(|&i| sizes[i]).unwrap_or(0);
    sizes[largest] += TOTAL - sizes.iter().sum::<i32>();
    let mut starts = [0i16; 16];
    for i in 1..16 {
        starts[i] = starts[i - 1] + sizes[i - 1] as i16;
    }
    starts
}

/// What the values cost with a model, in 1 / 65536 bits.
#[cfg(feature = "write")]
fn cost(seen: &[u8], model: Model, prices: &[u32]) -> u64 {
    let (mut starts, mut sum) = (model.starts, 0);
    for &v in seen {
        if v == END {
            starts = model.starts;
            continue;
        }
        sum += u64::from(prices[part(&starts, usize::from(v)).1 as usize]);
        if model.rate < FIXED {
            learn(&mut starts, usize::from(v), model.rate);
        }
    }
    sum
}

/// What a value with each share costs. In integers: `f64::log2` may round differently on another machine, and the
/// tables with it.
#[cfg(feature = "write")]
fn prices() -> Vec<u32> {
    let log = |v: u32| {
        let whole = v.ilog2();
        let (mut m, mut log) = (u64::from(v) << (31 - whole), whole);
        for _ in 0..16 {
            m = (m * m) >> 31;
            let up = (m >> 32) as u32;
            m >>= up;
            log = log << 1 | up;
        }
        log
    };
    (0..=TOTAL as u32).map(|share| if share == 0 { u32::MAX } else { (SCALE << 16) - log(share) }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_come_back() {
        let mut state = 1u64;
        let mut random = || {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (state >> 33) as u32
        };
        // a skewed value, plain bits or a number of any length
        let values: Vec<(u32, u32)> = (0..30_000)
            .map(|_| match random() % 3 {
                0 => (0, (random() % 16).min(random() % 16)),
                1 => {
                    let bits = 1 + random() % 15;
                    (bits, random() & ((1 << bits) - 1))
                }
                _ => (99, (random() % (1 << 30)) >> (random() % 30)),
            })
            .collect();
        fn code<C: Coder>(c: &mut C, kind: u32, value: u32) -> u32 {
            match kind {
                0 => c.symbol(0, value),
                99 => c.number(1, value),
                bits => c.raw(bits, value),
            }
        }
        let mut counter = Counter::new(17);
        for &(k, v) in &values[..10_000] {
            code(&mut counter, k, v);
        }
        counter.end();
        let models = train_models(&counter);
        assert!(models.iter().all(Model::sound));
        let mut e = Encoder::new(&models);
        for &(k, v) in &values {
            code(&mut e, k, v);
        }
        let bytes = e.finish();
        let mut d = Decoder::new(&models, &bytes);
        for &(k, v) in &values {
            assert_eq!(code(&mut d, k, 0), v);
        }
        assert!(d.finished());
    }
}
