//! Entropy coding with fixed tables (rANS, Jarek Duda's asymmetric numeral systems): a value that occurs in
//! half of the cases costs one bit, one that occurs always costs nothing. Each context has a table of its own.

/// Probabilities are multiples of 1 / 4096.
const SCALE: u32 = 12;
const TOTAL: u32 = 1 << SCALE;
const LOW: u32 = 1 << 23;
/// Stands for a value that the table doesn't have; the value follows as 8 plain bits.
const ESCAPE: usize = 255;

/// Codes values in a given context. One model function runs over any of these, so counting, encoding and
/// decoding can't disagree about the order or the contexts.
pub trait Coder {
    const DECODES: bool;
    /// A value below 255 in a context.
    fn symbol(&mut self, context: usize, value: &mut u32);
    /// Plain bits, at most 32.
    fn raw(&mut self, bits: u32, value: &mut u32);
}

/// Counts how often each value occurs.
#[derive(Clone)]
pub struct Counter {
    pub counts: Vec<[u64; 256]>,
    /// Plain bits asked for after a symbol of that context (for reports).
    pub raw_bits: Vec<u64>,
    last: usize,
}

impl Counter {
    pub fn new(contexts: usize) -> Self {
        Counter { counts: vec![[0; 256]; contexts], raw_bits: vec![0; contexts], last: 0 }
    }

    /// What another part of the data has.
    pub fn add(&mut self, other: &Counter) {
        for (sum, x) in self.counts.iter_mut().flatten().zip(other.counts.iter().flatten()) {
            *sum += x;
        }
        self.raw_bits.iter_mut().zip(&other.raw_bits).for_each(|(sum, x)| *sum += x);
    }
}

impl Coder for Counter {
    const DECODES: bool = false;
    fn symbol(&mut self, context: usize, value: &mut u32) {
        self.counts[context][*value as usize] += 1;
        self.last = context;
    }
    fn raw(&mut self, bits: u32, _: &mut u32) {
        self.raw_bits[self.last] += u64::from(bits);
    }
}

/// One value of a context's table, for the decoder.
#[derive(Clone, Copy, Default)]
struct Entry {
    start: u16,
    frequency: u16,
    symbol: u8,
}

/// The first entry to look at for the upper bits of a position: a table of all 4096 positions per context
/// would be megabytes, and every value a cache miss.
const JUMP: u32 = 5;

pub struct Tables {
    frequencies: Vec<[u16; 256]>,
    starts: Vec<[u16; 256]>,
    /// Per context: where its entries begin, and the jumps from there.
    jumps: Vec<(u32, [u8; 1 << JUMP])>,
    entries: Vec<Entry>,
}

impl Tables {
    pub fn train(c: &Counter) -> Self {
        Self::from_frequencies(c.counts.iter().map(normalize).collect())
    }

    fn from_frequencies(frequencies: Vec<[u16; 256]>) -> Self {
        let mut starts = Vec::with_capacity(frequencies.len());
        let mut jumps = Vec::with_capacity(frequencies.len());
        let mut entries: Vec<Entry> = Vec::new();
        for f in &frequencies {
            let mut start = [0u16; 256];
            let mut at = 0u16;
            let first = entries.len();
            for s in 0..256 {
                start[s] = at;
                if f[s] > 0 {
                    entries.push(Entry { start: at, frequency: f[s], symbol: s as u8 });
                    at += f[s];
                }
            }
            debug_assert_eq!(u32::from(at), TOTAL);
            let jump = std::array::from_fn(|j| {
                let position = (j as u16) << (SCALE - JUMP);
                (entries[first..].partition_point(|e| e.start <= position) - 1) as u8
            });
            jumps.push((first as u32, jump));
            starts.push(start);
        }
        Tables { frequencies, starts, jumps, entries }
    }

    #[inline(always)]
    fn find(&self, context: usize, position: u32) -> Entry {
        let (first, jump) = &self.jumps[context];
        let mut k = *first as usize + usize::from(jump[(position >> (SCALE - JUMP)) as usize]);
        loop {
            let e = self.entries[k];
            if position < u32::from(e.start) + u32::from(e.frequency) {
                return e;
            }
            k += 1;
        }
    }

    /// For the file: per context the values that occur, with their frequencies.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = (self.frequencies.len() as u16).to_le_bytes().to_vec();
        for f in &self.frequencies {
            out.push((f.iter().filter(|&&f| f > 0).count() - 1) as u8);
            for (s, &f) in f.iter().enumerate().filter(|&(_, &f)| f > 0) {
                out.push(s as u8);
                out.extend_from_slice(&f.to_le_bytes());
            }
        }
        out
    }

    /// `contexts`: how many the reader will ask for.
    pub fn from_bytes(b: &[u8], contexts: usize) -> Option<Self> {
        let n = u16::from_le_bytes([*b.first()?, *b.get(1)?]) as usize;
        if n != contexts {
            return None;
        }
        let mut p = 2;
        let mut frequencies = Vec::with_capacity(n);
        for _ in 0..n {
            let count = usize::from(*b.get(p)?) + 1;
            p += 1;
            let mut f = [0u16; 256];
            for &[value, low, high] in b.get(p..p + 3 * count)?.as_chunks().0 {
                f[usize::from(value)] = u16::from_le_bytes([low, high]);
            }
            if f.iter().map(|&v| u32::from(v)).sum::<u32>() != TOTAL {
                return None;
            }
            p += 3 * count;
            frequencies.push(f);
        }
        Some(Self::from_frequencies(frequencies))
    }

    /// What a value costs, in bits (for reports).
    pub fn cost(&self, context: usize, value: usize) -> f64 {
        let bits = |f: u16| f64::from(SCALE) - f64::from(f).log2();
        match self.frequencies[context][value] {
            0 => bits(self.frequencies[context][ESCAPE]) + 8.0,
            f => bits(f),
        }
    }
}

/// Counts to frequencies that add up to `TOTAL`, none of the seen values below 1, and the escape always there.
fn normalize(counts: &[u64; 256]) -> [u16; 256] {
    let mut c = *counts;
    c[ESCAPE] = c[ESCAPE].max(1);
    let sum: u64 = c.iter().sum();
    let mut f = [0u16; 256];
    for s in 0..256 {
        if c[s] > 0 {
            f[s] = ((c[s] as f64 / sum as f64 * f64::from(TOTAL)).round() as u16).clamp(1, TOTAL as u16);
        }
    }
    loop {
        let total: i64 = f.iter().map(|&v| i64::from(v)).sum();
        let off = total - i64::from(TOTAL);
        if off == 0 {
            return f;
        }
        // the largest one hardly notices
        let s = (0..256).max_by_key(|&s| (f[s], std::cmp::Reverse(s))).unwrap();
        let step = if off > 0 { off.min(i64::from(f[s]) / 2).max(1) } else { off };
        f[s] = (i64::from(f[s]) - step) as u16;
    }
}

/// Collects the values of a block; rANS writes backwards, so the bytes come at the end.
pub struct Encoder<'t> {
    tables: &'t Tables,
    /// (start, frequency, bits); plain bits are symbols with equal probabilities.
    ops: Vec<(u32, u32, u32)>,
}

impl<'t> Encoder<'t> {
    pub fn new(tables: &'t Tables) -> Self {
        Encoder { tables, ops: Vec::new() }
    }

    pub fn finish(&mut self) -> Vec<u8> {
        let mut x = LOW;
        let mut out = Vec::new();
        for &(start, frequency, bits) in self.ops.iter().rev() {
            let limit = ((LOW >> bits) << 8) * frequency;
            while x >= limit {
                out.push(x as u8);
                x >>= 8;
            }
            x = ((x / frequency) << bits) + x % frequency + start;
        }
        out.extend_from_slice(&x.to_le_bytes());
        out.reverse();
        self.ops.clear();
        out
    }
}

impl Coder for Encoder<'_> {
    const DECODES: bool = false;
    fn symbol(&mut self, context: usize, value: &mut u32) {
        let v = *value as usize;
        let f = self.tables.frequencies[context][v];
        if f > 0 && v != ESCAPE {
            self.ops.push((u32::from(self.tables.starts[context][v]), u32::from(f), SCALE));
        } else {
            let (s, f) = (self.tables.starts[context][ESCAPE], self.tables.frequencies[context][ESCAPE]);
            self.ops.push((u32::from(s), u32::from(f), SCALE));
            self.raw(8, value);
        }
    }
    fn raw(&mut self, bits: u32, value: &mut u32) {
        let (mut left, mut v) = (bits, *value);
        while left > 0 {
            let n = left.min(SCALE);
            self.ops.push((v & ((1 << n) - 1), 1, n));
            v = v.checked_shr(n).unwrap_or(0);
            left -= n;
        }
    }
}

pub struct Decoder<'t, 'b> {
    tables: &'t Tables,
    bytes: &'b [u8],
    at: usize,
    x: u32,
}

impl<'t, 'b> Decoder<'t, 'b> {
    /// Damaged bytes give wrong values, never a panic here: past the end, zeros follow.
    pub fn new(tables: &'t Tables, bytes: &'b [u8]) -> Self {
        let mut d = Decoder { tables, bytes, at: 0, x: 0 };
        for _ in 0..4 {
            d.x = d.x << 8 | d.next();
        }
        d
    }
    #[inline(always)]
    fn next(&mut self) -> u32 {
        let b = self.bytes.get(self.at).copied().unwrap_or(0);
        self.at += 1;
        u32::from(b)
    }
    #[inline(always)]
    fn refill(&mut self) {
        while self.x < LOW && self.at < self.bytes.len() {
            self.x = self.x << 8 | self.next();
        }
    }
    /// True if every byte was used and the state is back where the encoder began.
    pub fn finished(&self) -> bool {
        self.at == self.bytes.len() && self.x == LOW
    }
}

impl Coder for Decoder<'_, '_> {
    const DECODES: bool = true;
    #[inline(always)]
    fn symbol(&mut self, context: usize, value: &mut u32) {
        let low = self.x & (TOTAL - 1);
        let s = self.tables.find(context, low);
        self.x = u32::from(s.frequency) * (self.x >> SCALE) + low - u32::from(s.start);
        self.refill();
        *value = u32::from(s.symbol);
        if *value == ESCAPE as u32 {
            self.raw(8, value);
        }
    }
    #[inline(always)]
    fn raw(&mut self, bits: u32, value: &mut u32) {
        let (mut done, mut v) = (0, 0);
        while done < bits {
            let n = (bits - done).min(SCALE);
            v |= (self.x & ((1 << n) - 1)) << done;
            self.x >>= n;
            self.refill();
            done += n;
        }
        *value = v;
    }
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
        // skewed values in three contexts, plain bits of every width between them
        let mut values: Vec<(usize, u32)> = (0..20_000)
            .map(|_| {
                let r = random();
                if r % 5 == 0 {
                    (100 + (r >> 8) as usize % 33, random())
                } else {
                    ((r >> 8) as usize % 3, (random() % 200).min(random() % 200))
                }
            })
            .map(|(c, v)| {
                if c == 132 {
                    (c, v)
                } else if c >= 100 {
                    (c, v & ((1 << (c - 100)) - 1))
                } else {
                    (c, v)
                }
            })
            .collect();
        let mut counter = Counter::new(3);
        let run = |c: &mut dyn FnMut(usize, &mut u32), values: &mut Vec<(usize, u32)>| {
            values.iter_mut().for_each(|(k, v)| c(*k, v))
        };
        run(
            &mut |k, v| if k >= 100 { counter.raw(k as u32 - 100, v) } else { counter.symbol(k, v) },
            &mut values,
        );
        // a value the table has never seen
        let tables = Tables::from_bytes(&Tables::train(&counter).to_bytes(), counter.counts.len()).unwrap();
        assert!(Tables::from_bytes(&tables.to_bytes(), counter.counts.len() + 1).is_none());
        values.push((0, 254));
        let mut e = Encoder::new(&tables);
        run(&mut |k, v| if k >= 100 { e.raw(k as u32 - 100, v) } else { e.symbol(k, v) }, &mut values);
        let bytes = e.finish();
        let mut d = Decoder::new(&tables, &bytes);
        for &(k, v) in &values {
            let mut got = 0;
            if k >= 100 {
                d.raw(k as u32 - 100, &mut got)
            } else {
                d.symbol(k, &mut got)
            }
            assert_eq!(got, v);
        }
        assert!(d.finished());
    }
}
