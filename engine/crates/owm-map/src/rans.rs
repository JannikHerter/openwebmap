//! Entropy coding (rANS, Jarek Duda's asymmetric numeral systems) with models of 16 symbols that adapt while a
//! tile is read. A tile is small, so where they start and how fast they adapt is trained ([`train`]) and comes
//! with the tables. `owm-graph` codes with tables that stay as they are, which suits its larger blocks.

/// Probabilities are multiples of 1 / 32768.
const SCALE: u32 = 15;
const ONE: i32 = 1 << SCALE;
/// No symbol gets less than this: every one can occur, and none is free.
const LEAST: i32 = 6;
/// The state is at least this much while there are words to read.
const LOW: u32 = 1 << 16;
/// As a rate: doesn't adapt.
pub const STILL: u8 = 15;

/// Where each symbol's share begins. The last one ends at [`ONE`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(align(32))]
pub struct Model([u16; 16]);

impl Model {
    /// `None` if a symbol would have no share.
    pub fn from_shares(shares: [u16; 15]) -> Option<Self> {
        let mut starts = [0u16; 16];
        for (i, &share) in shares.iter().enumerate() {
            starts[i + 1] = starts[i].checked_add(share).filter(|&s| share > 0 && s < ONE as u16)?;
        }
        Some(Model(starts))
    }

    pub fn shares(&self) -> [u16; 15] {
        std::array::from_fn(|i| self.0[i + 1] - self.0[i])
    }

    fn from_counts(counts: &[f64; 16]) -> Self {
        let sum: f64 = counts.iter().sum();
        let free = f64::from(ONE - 16 * LEAST);
        let mut shares = counts.map(|n| LEAST + (n / sum * free) as i32);
        // what rounding left over
        let most = (0..16).max_by_key(|&i| shares[i]).unwrap_or(0);
        shares[most] += ONE - shares.iter().sum::<i32>();
        let mut starts = [0; 16];
        for i in 1..16 {
            starts[i] = starts[i - 1] + shares[i - 1] as u16;
        }
        Model(starts)
    }

    /// Start and size of a symbol's share.
    #[inline(always)]
    fn share(&self, symbol: usize) -> (u32, u32) {
        let start = u32::from(self.0[symbol]);
        let end = self.0.get(symbol + 1).map_or(ONE as u32, |&s| u32::from(s));
        (start, end - start)
    }

    #[inline(always)]
    fn find(&self, position: u32) -> usize {
        // (no early exit: the compiler makes one comparison of 16 numbers of it)
        let p = position as i16;
        self.0.iter().map(|&s| i16::from(s as i16 <= p)).sum::<i16>() as usize - 1
    }

    /// Moves towards "always this symbol". The shares stay above 0: neighbours only get closer than
    /// [`LEAST`] if they started that way, and then not any closer.
    #[inline(always)]
    fn adapt(&mut self, symbol: usize, rate: u8) {
        for (i, start) in self.0.iter_mut().enumerate() {
            let goal = if i <= symbol { i as i32 * LEAST } else { ONE - (16 - i as i32) * LEAST };
            let s = i32::from(*start);
            *start = (s + ((goal - s) >> rate)) as u16;
        }
    }
}

/// The models of all contexts at the start of a tile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Models {
    pub start: Vec<Model>,
    /// How fast each adapts: a shift, [`STILL`]: not at all.
    pub rates: Vec<u8>,
    /// From this context on nothing adapts: a tile needs no copy of these.
    pub still: usize,
}

/// Codes symbols in a given context. One function runs over any of these, so counting, encoding and decoding can't
/// disagree. Each method takes the value to write and returns the value; a decoder ignores what it gets.
pub trait Coder {
    const DECODES: bool;

    /// Below 16.
    fn symbol(&mut self, context: usize, value: u32) -> u32;

    /// One of `n` values that are equally likely. `n` is at most 32768.
    fn uniform(&mut self, n: u32, value: u32) -> u32;

    #[inline]
    fn bit(&mut self, context: usize, value: bool) -> bool {
        self.symbol(context, u32::from(value)) != 0
    }

    /// Bits without a model, at most 32.
    #[inline]
    fn plain(&mut self, bits: u32, value: u32) -> u32 {
        let (mut left, mut out) = (bits, 0);
        while left > 0 {
            let n = left.min(SCALE);
            left -= n;
            out = out << n | self.uniform(1 << n, value >> left & ((1 << n) - 1));
        }
        out
    }

    /// Below 2^30, in 16 contexts: how many bits it has, up to three bits after the first one, the rest plain.
    #[inline]
    fn number(&mut self, context: usize, value: u32) -> u32 {
        let bits = self.symbol(context, size(value).min(15));
        if bits < 2 {
            return bits;
        }
        if bits == 15 {
            return self.plain(30, value);
        }
        let known = (bits - 1).min(3);
        let rest = bits - 1 - known;
        let upper = self.symbol(context + bits as usize, value >> rest & ((1 << known) - 1));
        (1 << known | upper) << rest | self.plain(rest, value & ((1 << rest) - 1))
    }

    /// Between -2^30 and 2^30, in 17 contexts.
    #[inline]
    fn signed(&mut self, context: usize, value: i32) -> i32 {
        let n = self.number(context, value.unsigned_abs()) as i32;
        if n != 0 && self.bit(context + 16, value < 0) { -n } else { n }
    }
}

/// How many bits a number has.
#[inline]
pub fn size(v: u32) -> u32 {
    32 - v.leading_zeros()
}

/// Collects the symbols; rANS writes backwards, so the bytes come at the end.
pub struct Encoder<'t> {
    models: &'t Models,
    now: Vec<Model>,
    shares: Vec<(u16, u16)>,
}

impl<'t> Encoder<'t> {
    pub fn new(models: &'t Models) -> Self {
        Encoder { models, now: models.start.clone(), shares: Vec::new() }
    }

    /// Words of 16 bits. The first one is never 0.
    pub fn finish(self) -> Vec<u8> {
        // (starts below `LOW`: the first symbols then only make it larger, instead of two bytes for nothing)
        let mut x = 1u32;
        let mut words = Vec::new();
        for &(start, share) in self.shares.iter().rev() {
            let (start, share) = (u32::from(start), u32::from(share));
            if u64::from(x) >= u64::from(share) << (32 - SCALE) {
                words.push(x as u16);
                x >>= 16;
            }
            x = ((x / share) << SCALE) + x % share + start;
        }
        words.push(x as u16);
        if x >= LOW {
            words.push((x >> 16) as u16);
        }
        words.iter().rev().flat_map(|w| w.to_le_bytes()).collect()
    }
}

impl Coder for Encoder<'_> {
    const DECODES: bool = false;

    fn symbol(&mut self, context: usize, value: u32) -> u32 {
        let model = &mut self.now[context];
        let (start, share) = model.share(value as usize);
        self.shares.push((start as u16, share as u16));
        let rate = self.models.rates[context];
        if rate != STILL {
            model.adapt(value as usize, rate);
        }
        value
    }

    fn uniform(&mut self, n: u32, value: u32) -> u32 {
        if n > 1 {
            let share = ONE as u32 / n;
            self.shares.push(((value * share) as u16, share as u16));
        }
        value
    }
}

pub struct Decoder<'t, 'b> {
    models: &'t Models,
    now: &'b mut Vec<Model>,
    words: std::slice::Iter<'b, [u8; 2]>,
    /// An odd byte at the end.
    rest: bool,
    x: u32,
}

impl<'t, 'b> Decoder<'t, 'b> {
    /// `now`: memory for the models that adapt. Damaged bytes give wrong values here, never a panic.
    pub fn new(models: &'t Models, now: &'b mut Vec<Model>, bytes: &'b [u8]) -> Self {
        now.clear();
        now.extend_from_slice(&models.start[..models.still]);
        let (words, rest) = bytes.as_chunks();
        let mut d = Decoder { models, now, words: words.iter(), rest: !rest.is_empty(), x: 0 };
        d.refill();
        d.refill();
        d
    }

    #[inline(always)]
    fn refill(&mut self) {
        if self.x < LOW
            && let Some(&w) = self.words.next()
        {
            self.x = self.x << 16 | u32::from(u16::from_le_bytes(w));
        }
    }

    /// True if every byte was used and the state is back where the encoder began. Damage mostly shows here.
    pub fn finished(&self) -> bool {
        self.x == 1 && self.words.len() == 0 && !self.rest
    }
}

impl Coder for Decoder<'_, '_> {
    const DECODES: bool = true;

    #[inline]
    fn symbol(&mut self, context: usize, _: u32) -> u32 {
        let position = self.x & (ONE as u32 - 1);
        let rest = self.x >> SCALE;
        let s = if let Some(model) = self.now.get_mut(context) {
            let s = model.find(position);
            let (start, share) = model.share(s);
            self.x = share * rest + position - start;
            let rate = self.models.rates[context];
            if rate != STILL {
                model.adapt(s, rate);
            }
            s
        } else {
            let model = &self.models.start[context];
            let s = model.find(position);
            let (start, share) = model.share(s);
            self.x = share * rest + position - start;
            s
        };
        self.refill();
        s as u32
    }

    #[inline]
    fn uniform(&mut self, n: u32, _: u32) -> u32 {
        if n <= 1 {
            return 0;
        }
        let share = ONE as u32 / n;
        let position = self.x & (ONE as u32 - 1);
        // (behind the last one's share there can be a rest)
        let value = (position / share).min(n - 1);
        self.x = share * (self.x >> SCALE) + position - value * share;
        self.refill();
        value
    }
}

/// Between two tiles in [`Counter::seen`].
const NEXT_TILE: u8 = 255;

/// Notes what each context sees, tile by tile, to train the models with.
pub struct Counter {
    seen: Vec<Vec<u8>>,
}

impl Counter {
    pub fn new(contexts: usize) -> Self {
        Counter { seen: vec![Vec::new(); contexts] }
    }

    pub fn end_tile(&mut self) {
        for s in &mut self.seen {
            if s.last().is_some_and(|&v| v != NEXT_TILE) {
                s.push(NEXT_TILE);
            }
        }
    }
}

impl Coder for &mut Counter {
    const DECODES: bool = false;
    fn symbol(&mut self, context: usize, value: u32) -> u32 {
        self.seen[context].push(value as u8);
        value
    }
    fn uniform(&mut self, _: u32, value: u32) -> u32 {
        value
    }
}

/// The starts and rates that would have made the counted tiles smallest. Contexts from `still` on don't adapt.
pub fn train(counter: &Counter, still: usize) -> Models {
    let prices = prices();
    let mut models = Models { start: Vec::new(), rates: Vec::new(), still };
    for (context, seen) in counter.seen.iter().enumerate() {
        let mut all = [0.15; 16];
        // a start is for the first symbols of a tile, so a large tile counts like one with 64
        let mut early = all;
        for tile in seen.split(|&s| s == NEXT_TILE) {
            let weight = (64.0 / tile.len().max(1) as f64).min(1.0);
            for &s in tile {
                all[usize::from(s)] += 1.0;
                early[usize::from(s)] += weight;
            }
        }
        let (all, early) = (Model::from_counts(&all), Model::from_counts(&early));
        let mut best = (all, STILL);
        if context < still {
            let mut least = u64::MAX;
            let choices = [early, all].into_iter().flat_map(|m| [STILL, 4, 5, 6, 7, 8].map(|rate| (m, rate)));
            for (start, rate) in choices {
                let price = price(seen, start, rate, &prices);
                // (hardly better: rather the simpler one)
                if u128::from(price) * 2000 < u128::from(least) * 1999 {
                    (least, best) = (price, (start, rate));
                }
            }
        }
        models.start.push(best.0);
        models.rates.push(best.1);
    }
    models
}

fn price(seen: &[u8], start: Model, rate: u8, prices: &[u32]) -> u64 {
    let mut model = start;
    let mut sum = 0;
    for &s in seen {
        if s == NEXT_TILE {
            model = start;
            continue;
        }
        sum += u64::from(prices[model.share(usize::from(s)).1 as usize]);
        if rate != STILL {
            model.adapt(usize::from(s), rate);
        }
    }
    sum
}

/// What a symbol with each share costs, in 1 / 65536 bits. In integers: `f64::log2` may round differently on another
/// machine, and the tables with it.
fn prices() -> Vec<u32> {
    let log = |v: u32| {
        let whole = size(v) - 1;
        let (mut m, mut log) = (u64::from(v) << (31 - whole), whole);
        for _ in 0..16 {
            m = (m * m) >> 31;
            let up = (m >> 32) as u32;
            m >>= up;
            log = log << 1 | up;
        }
        log
    };
    (0..=ONE as u32).map(|share| if share == 0 { u32::MAX } else { (SCALE << 16) - log(share) }).collect()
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
        // numbers of every size, signed ones, plain bits and uniform values in turn
        type Values = (u32, i32, u32, (u32, u32));
        let values: Vec<Values> = (0..5000)
            .map(|_| {
                let n = 1 + random() % 32768;
                (
                    random() >> (1 + random() % 30),
                    random() as i32 >> (2 + random() % 28),
                    random(),
                    (n, random() % n),
                )
            })
            .collect();
        fn run(c: &mut impl Coder, v: Values) -> Values {
            (c.number(17, v.0), c.signed(0, v.1), c.plain(32, v.2), (v.3.0, c.uniform(v.3.0, v.3.1)))
        }
        let mut counter = Counter::new(33);
        for tile in values.chunks(100) {
            tile.iter().for_each(|&v| _ = run(&mut &mut counter, v));
            counter.end_tile();
        }
        let models = train(&counter, 33);
        for tile in [&values[..0], &values[..1], &values[..]] {
            let mut e = Encoder::new(&models);
            tile.iter().for_each(|&v| assert_eq!(run(&mut e, v), v));
            let bytes = e.finish();
            assert_ne!(bytes[..2], [0, 0]);
            let mut now = Vec::new();
            let mut d = Decoder::new(&models, &mut now, &bytes);
            for &v in tile {
                assert_eq!(run(&mut d, (0, 0, 0, (v.3.0, 0))), v);
            }
            assert!(d.finished());
        }
    }

    #[test]
    fn a_share_never_vanishes() {
        // as uneven as a table may be, then pushed around
        for symbol in 0..16 {
            let mut shares = [1; 15];
            shares[symbol % 15] = ONE as u16 - 16;
            let mut m = Model::from_shares(shares).unwrap();
            for k in 0..4000 {
                m.adapt(if k < 2000 { symbol } else { 15 - symbol }, 4 + (k % 5) as u8);
                assert!((0..16).all(|s| m.share(s).1 > 0));
            }
        }
        assert!(Model::from_shares([0; 15]).is_none());
        assert!(Model::from_shares([ONE as u16 / 15 + 1; 15]).is_none());
    }
}
