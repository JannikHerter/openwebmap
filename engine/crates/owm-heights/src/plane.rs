//! A plane of heights as differences to a prediction.
//!
//! A height is guessed from the known ones to its left and above it, with one of [`SETS`] sets of weights;
//! every block of 32 x 32 names the set that fits it. The difference, in steps, is coded in a context that
//! knows how large the last differences around it were, how rough the land is, and how near the guess is to
//! the middle between two steps.
//!
//! One function encodes and decodes: the plane it returns is built only from what the coder gave back.

use crate::rans::{Coder, Decoder};
use crate::tables::{Rule, Tables, Weights};
use crate::{METRE, MOST};

/// Known heights around the one to guess, as differences to its left neighbour.
pub const INPUTS: usize = 12;
pub const SETS: usize = 12;
/// Side of the blocks that name a set.
pub(crate) const BLOCK: usize = 32;
/// Side of the blocks that have a class.
pub const SMALL: usize = 16;
/// Weights are multiples of 1 / 8192.
const BITS: u32 = 13;

const SIZES: usize = 14;
const ROUGH: usize = 5;
const BETWEEN: usize = 5;
const ESCAPES: usize = SIZES * ROUGH * BETWEEN;
const SET: usize = ESCAPES + 16 * SIZES;
const CLASS: usize = SET + SETS + 1;
pub const CONTEXTS: usize = CLASS + 5 * 4;

/// Left and right of a row are copies of its first and last height.
const EDGE: usize = 3;

/// Which plane it is. Classes belong to blocks of a grid that neighbouring planes share: the first height is
/// `left` columns and `top` rows into its block.
#[derive(Clone, Copy, Debug)]
pub struct Frame {
    pub width: usize,
    pub height: usize,
    pub left: usize,
    pub top: usize,
}

impl Frame {
    pub fn new(width: usize, height: usize) -> Frame {
        Frame { width, height, left: 0, top: 0 }
    }
    /// Blocks with a class, per row and per column.
    pub fn blocks(&self) -> (usize, usize) {
        ((self.left + self.width).div_ceil(SMALL), (self.top + self.height).div_ceil(SMALL))
    }
}

/// A plane before it is encoded.
#[cfg(feature = "write")]
pub struct Raw {
    pub heights: Vec<i32>,
    /// One per block of the frame's grid.
    pub classes: Vec<u8>,
    pub frame: Frame,
}

/// What an encoder knows. A decoder gives an empty one.
#[derive(Clone, Copy, Default)]
pub(crate) struct Source<'a> {
    pub heights: &'a [i32],
    /// one per block of 32 x 32
    pub sets: &'a [u8],
    /// one per block of 16 x 16 of the grid
    pub classes: &'a [u8],
}

/// Heights and the classes of their blocks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plane {
    pub heights: Vec<i32>,
    pub classes: Vec<u8>,
}

/// Reads a plane. `None` if the bytes aren't those of such a plane.
pub fn decode(bytes: &[u8], tables: &Tables, frame: Frame) -> Option<Plane> {
    let mut d = Decoder::new(&tables.models, bytes);
    let (plane, sound) = code(&mut d, tables, frame, Source::default());
    (sound && d.finished()).then_some(plane)
}

/// A rule with what its divisions need.
#[derive(Clone, Copy)]
struct Steps {
    rule: Rule,
    step: i32,
    /// 2^32 / step, rounded up
    inverse: i64,
    /// a sum of 7 differences to sixteenths of a step, in 1 / 2^20
    mean: u64,
    /// roughness to sixteenths of a step, in 1 / 2^20
    rough: u64,
}

impl Steps {
    fn new(rule: Rule) -> Steps {
        let step = rule.step();
        let s = step as u64;
        Steps {
            rule,
            step,
            inverse: (1 << 32) / i64::from(step) + 1,
            mean: (16 << 20) / (7 * s),
            rough: (2 << 20) / s,
        }
    }

    /// Whole steps below a height, and what is left of it.
    #[inline(always)]
    fn divide(&self, height: i32) -> (i32, i32) {
        // (2^17 steps more, so that the shift rounds down below 0 too)
        let above = i64::from(height) + (i64::from(self.step) << 17);
        let steps = ((above * self.inverse) >> 32) as i32 - (1 << 17);
        (steps, height.wrapping_sub(steps.wrapping_mul(self.step)))
    }

    /// The number of the value next to a height, and where the height lies between two values (0 to 4).
    #[inline(always)]
    fn nearest(&self, height: i32) -> (i32, usize) {
        match self.rule {
            Rule::Grid { step, offset } => {
                let (n, rest) = self.divide(height.wrapping_sub(offset).wrapping_add(step / 2));
                (n, ((rest * BETWEEN as i32) as u32 / step as u32).min(4) as usize)
            }
            Rule::Loose { .. } => (0, 2),
            Rule::Contour => {
                // six values in 5 m, the first and the last half a metre long
                const HALF: i32 = METRE / 2;
                let (five, a) = (height.div_euclid(5 * METRE), height.rem_euclid(5 * METRE));
                let place = if a < HALF {
                    2 * a
                } else if a < 9 * HALF {
                    a + HALF
                } else {
                    5 * METRE + 2 * (a - 9 * HALF)
                } + HALF;
                (
                    five.wrapping_mul(6).wrapping_add(place / METRE),
                    (place % METRE) as usize * BETWEEN / METRE as usize,
                )
            }
        }
    }

    #[inline(always)]
    fn value(&self, nearest: i32, difference: i32, guess: i32) -> i32 {
        let n = nearest.wrapping_add(difference);
        match self.rule {
            Rule::Grid { step, offset } => n.wrapping_mul(step).wrapping_add(offset),
            Rule::Loose { step } => difference.wrapping_mul(step).wrapping_add(guess),
            Rule::Contour => {
                let above = [0, 1, 3, 5, 7, 9][n.rem_euclid(6) as usize] * (METRE / 2);
                n.div_euclid(6).wrapping_mul(5 * METRE).wrapping_add(above)
            }
        }
    }

    /// What `value` needs to come as near to a height as it can.
    #[inline(always)]
    fn difference(&self, height: i32, nearest: i32, guess: i32) -> i32 {
        match self.rule {
            Rule::Loose { step } => (height - guess + step / 2).div_euclid(step),
            _ => self.nearest(height).0 - nearest,
        }
    }
}

/// 0, or 1 and more, two for each doubling. `size` is in sixteenths of a step.
#[inline(always)]
fn bin(size: u64) -> usize {
    ((size * size) >> 3).max(1).ilog2() as usize + 1
}

/// The neighbours of the height at `x` (with the edge) as differences to the left one.
#[inline(always)]
fn look([now, one, two, three]: [&[i32]; 4], x: usize) -> (i32, [i32; INPUTS]) {
    let (now, one) = (&now[x - 3..x], &one[x - 3..x + 4]);
    let (two, three) = (&two[x - 3..x + 4], &three[x - 3..x + 4]);
    let w = now[2];
    let known =
        [one[3], one[2], one[4], now[1], two[3], one[5], two[2], two[4], one[1], three[3], now[0], one[6]];
    (w, known.map(|k| k.wrapping_sub(w)))
}

#[inline(always)]
fn guess(left: i32, inputs: &[i32; INPUTS], weights: &Weights) -> i32 {
    let sum =
        inputs.iter().zip(weights).fold(0i32, |s, (i, w)| s.wrapping_add(i.wrapping_mul(i32::from(*w))));
    // (so that no difference is too large for the coder, whatever the weights are)
    left.wrapping_add(sum.wrapping_add(1 << (BITS - 1)) >> BITS).clamp(-MOST, MOST)
}

/// How much the row above changes here.
#[inline(always)]
fn roughness(inputs: &[i32; INPUTS]) -> u64 {
    let (north, west) = (inputs[1].unsigned_abs(), inputs[0].wrapping_sub(inputs[1]).unsigned_abs());
    u64::from(north.max(west))
}

/// Codes a plane. False if it has values that no encoder writes.
pub(crate) fn code<C: Coder>(coder: &mut C, tables: &Tables, frame: Frame, source: Source) -> (Plane, bool) {
    let Frame { width, height, left, top } = frame;
    let steps = tables.rules.map(Steps::new);
    let (sets_wide, (blocks, block_rows)) = (width.div_ceil(BLOCK), frame.blocks());
    let mut sound = true;
    let mut classes = vec![0u8; blocks * block_rows];
    let mut sets = vec![0u8; sets_wide];
    let mut last_set = SETS;
    // the rows with their edges, after three more that aren't there
    let stride = width + 2 * EDGE;
    let mut rows = vec![0i32; stride * (height + EDGE)];
    // sizes of the differences in this row and the one above, two columns more on each side
    let (mut above, mut here) = (vec![0u32; width + 4], vec![0u32; width + 4]);
    for y in 0..height {
        if y % BLOCK == 0 {
            for (b, set) in sets.iter_mut().enumerate() {
                let of = source.sets.get(y / BLOCK * sets_wide + b).copied().unwrap_or(0);
                last_set = coder.symbol(SET + last_set, u32::from(of)) as usize;
                sound &= last_set < SETS;
                last_set = last_set.min(SETS - 1);
                *set = last_set as u8;
            }
        }
        let block_row = (top + y) / SMALL * blocks;
        if tables.classes() && (y == 0 || (top + y) % SMALL == 0) {
            let mut before = 4;
            for b in 0..blocks {
                let up = if y > 0 { usize::from(classes[block_row - blocks + b]) } else { 0 };
                let of = source.classes.get(block_row + b).copied().unwrap_or(0);
                let class = coder.symbol(CLASS + before * 4 + up, u32::from(of)) as u8;
                sound &= class < 4;
                classes[block_row + b] = class.min(3);
                before = usize::from(class.min(3));
            }
        }
        let (known, new) = rows.split_at_mut(stride * (y + EDGE));
        let one = &known[stride * (y + 2)..];
        let two = &known[stride * (y + 1)..stride * (y + 2)];
        let three = &known[stride * y..stride * (y + 1)];
        let now = &mut new[..stride];
        now[..EDGE].fill(one[EDGE]);
        (here[0], here[1]) = (0, 0);
        for x in 0..width {
            let class = classes[block_row + (left + x) / SMALL];
            let s = &steps[usize::from(class & 3)];
            let (west, inputs) = if y > 0 {
                look([now, one, two, three], x + EDGE)
            } else {
                // (nothing above)
                (now[x + EDGE - 1], [0; INPUTS])
            };
            let guess = guess(west, &inputs, &tables.weights[usize::from(sets[x / BLOCK]) % SETS]);
            let sum = 2 * (u64::from(here[x + 1]) + u64::from(above[x + 2]))
                + u64::from(above[x + 1])
                + u64::from(above[x + 3])
                + u64::from(here[x]);
            let size = if sum == 0 { 0 } else { bin((sum * s.mean) >> 20).min(SIZES - 1) };
            let rough = roughness(&inputs);
            let rough = if rough == 0 { 0 } else { bin((rough * s.rough) >> 20).min(2 * ROUGH - 1) / 2 };
            let (nearest, between) = s.nearest(guess);
            // of large differences the lowest bits are noise
            let plain = (((sum * s.mean) >> 20) / 48).checked_ilog2().map_or(0, |n| (n + 1).min(12));
            let given = if C::DECODES {
                0
            } else {
                let d = s.difference(source.heights[y * width + x], nearest, guess);
                (d << 1 ^ d >> 31) as u32
            };
            let context = (size * ROUGH + rough) * BETWEEN + between;
            let mut high = coder.symbol(context, (given >> plain).min(15));
            if high == 15 {
                high += coder.number(ESCAPES + size * 16, (given >> plain).wrapping_sub(15));
            }
            let coded = high << plain | coder.raw(plain, given & ((1 << plain) - 1));
            let difference = (coded >> 1) as i32 ^ -((coded & 1) as i32);
            now[x + EDGE] = s.value(nearest, difference, guess);
            here[x + 2] = difference.unsigned_abs().min(1 << 16) * s.step as u32;
        }
        let (first, last) = (now[EDGE], now[EDGE + width - 1]);
        now[..EDGE].fill(first);
        now[EDGE + width..].fill(last);
        if y == 0 {
            let (missing, first) = rows.split_at_mut(stride * EDGE);
            missing.chunks_exact_mut(stride).for_each(|r| r.copy_from_slice(&first[..stride]));
        }
        std::mem::swap(&mut above, &mut here);
        (above[width + 2], above[width + 3]) = (above[width + 1], above[width + 1]);
    }
    let mut heights = Vec::with_capacity(width * height);
    for row in rows.chunks_exact(stride).skip(EDGE) {
        heights.extend(row[EDGE..EDGE + width].iter().map(|h| h.clamp(&-MOST, &MOST)));
    }
    (Plane { heights, classes }, sound)
}

/// Takes the noise of coarse steps out of a decoded plane without neighbours of its own to draw it from (the
/// spline does that for samples): the mean of 3 x 3 heights with the weights 1 2 1, but never further than
/// half a step away. Blocks whose rule has fixed values stay as they are. The first and last heights of a row
/// aren't mixed with the one neighbour they have, nor the first and last row: on a slope that would pull them
/// to one side, and the border to the next tile would show.
pub fn smooth(plane: &mut Plane, tables: &Tables, frame: Frame) {
    if !tables.rules.iter().any(|r| matches!(r, Rule::Loose { .. })) {
        return;
    }
    let Frame { width, height, left, top } = frame;
    let old = &plane.heights;
    let blocks = frame.blocks().0;
    let mut out = old.clone();
    for y in 0..height {
        let row = |y: usize| &old[y * width..][..width];
        let rows = if y == 0 || y + 1 == height { [row(y); 3] } else { [row(y - 1), row(y), row(y + 1)] };
        for x in 0..width {
            let class = plane.classes[(top + y) / SMALL * blocks + (left + x) / SMALL];
            let Rule::Loose { step } = tables.rules[usize::from(class & 3)] else { continue };
            let (w, e) = if x == 0 || x + 1 == width { (x, x) } else { (x - 1, x + 1) };
            let across = rows.map(|r| r[w].wrapping_add(r[x].wrapping_mul(2)).wrapping_add(r[e]));
            let sum = across[0].wrapping_add(across[1].wrapping_mul(2)).wrapping_add(across[2]);
            let (mean, h) = (sum.wrapping_add(8) >> 4, rows[1][x]);
            out[y * width + x] = mean.clamp(h.saturating_sub(step / 2), h.saturating_add(step / 2));
        }
    }
    plane.heights = out;
}

/// Encodes a plane: its bytes, and what a decoder will read. The same heights, classes and tables give the same
/// bytes on every machine. Heights further from the sea than [`MOST`] are refused.
#[cfg(feature = "write")]
pub(crate) fn encode(raw: &Raw, tables: &Tables) -> Result<(Vec<u8>, Plane), &'static str> {
    if raw.heights.iter().any(|h| !(-MOST..=MOST).contains(h)) {
        return Err("a height that no tile can hold");
    }
    let mut e = crate::rans::Encoder::new(&tables.models);
    let sets = choose(&raw.heights, raw, tables);
    let source = Source { heights: &raw.heights, sets: &sets, classes: &raw.classes };
    let (plane, _) = code(&mut e, tables, raw.frame, source);
    Ok((e.finish(), plane))
}

/// Heights with an edge, to look at them the way the coder does.
/// (Near the left edge only almost: this chooses and trains, it doesn't code.)
#[cfg(feature = "write")]
pub(crate) struct Edged {
    rows: Vec<i32>,
    stride: usize,
}

#[cfg(feature = "write")]
impl Edged {
    pub fn new(heights: &[i32], width: usize) -> Edged {
        let mut rows = Vec::with_capacity(heights.len() + heights.len() / 32);
        let first = &heights[..width];
        for (y, row) in [first; EDGE].into_iter().chain(heights.chunks_exact(width)).enumerate() {
            // (what is left of a row's first height is known only as the one above it)
            let before = if y > EDGE { rows[(y - 1) * (width + 2 * EDGE) + EDGE] } else { row[0] };
            rows.extend([before; EDGE]);
            rows.extend_from_slice(row);
            rows.extend([row[width - 1]; EDGE]);
        }
        Edged { rows, stride: width + 2 * EDGE }
    }
    pub fn look(&self, x: usize, y: usize) -> (i32, [i32; INPUTS]) {
        let row = |k: usize| &self.rows[(y + EDGE - k) * self.stride..][..self.stride];
        if y == 0 {
            let w = if x > 0 { row(0)[x + EDGE - 1] } else { 0 };
            return (w, [0; INPUTS]);
        }
        look([row(0), row(1), row(2), row(3)], x + EDGE)
    }
}

/// The set of weights that costs each block of 32 x 32 the least. `heights`: the plane's own, or as a decoder
/// sees them.
#[cfg(feature = "write")]
pub(crate) fn choose(heights: &[i32], raw: &Raw, tables: &Tables) -> Vec<u8> {
    let Frame { width, height, left, top } = raw.frame;
    let edged = Edged::new(heights, width);
    let blocks = raw.frame.blocks().0;
    let mut out = Vec::new();
    for y0 in (0..height).step_by(BLOCK) {
        for x0 in (0..width).step_by(BLOCK) {
            let mut costs = [0u64; SETS];
            for y in y0..(y0 + BLOCK).min(height) {
                for x in (x0 + y % 2..(x0 + BLOCK).min(width)).step_by(2) {
                    let class = raw.classes[(top + y) / SMALL * blocks + (left + x) / SMALL];
                    let step = tables.rules[usize::from(class)].step() as u32;
                    let (west, inputs) = edged.look(x, y);
                    for (cost, weights) in costs.iter_mut().zip(&tables.weights) {
                        let off = (heights[y * width + x] - guess(west, &inputs, weights)).unsigned_abs();
                        *cost += u64::from(bits(16 + (off * 32).checked_div(step).unwrap_or(0)));
                    }
                }
            }
            out.push((0..SETS).min_by_key(|&s| costs[s]).unwrap_or(0) as u8);
        }
    }
    out
}

/// About 16 times the binary logarithm.
#[cfg(feature = "write")]
fn bits(v: u32) -> u32 {
    let whole = v.ilog2();
    whole * 16 + ((u64::from(v) << 4 >> whole) as u32 & 15)
}

/// Classes by slope: up to 4 %, 12 % and 35 %, by the mean of each block of 16 x 16 on the shared grid.
/// `at` gives heights by column and row, also a step outside the plane; `size` is the distance of two of them
/// in sixteenths of a metre.
#[cfg(feature = "write")]
pub fn slopes(frame: Frame, size: i32, at: impl Fn(i32, i32) -> i32) -> Vec<u8> {
    let (wide, high) = frame.blocks();
    let mut out = Vec::with_capacity(wide * high);
    for b in 0..wide * high {
        let (x0, y0) =
            ((b % wide * SMALL) as i32 - frame.left as i32, (b / wide * SMALL) as i32 - frame.top as i32);
        let mut sum = 0u64;
        for y in y0..y0 + SMALL as i32 {
            for x in x0..x0 + SMALL as i32 {
                let (dx, dy) = (at(x + 1, y) - at(x - 1, y), at(x, y + 1) - at(x, y - 1));
                sum += (256 * (i64::from(dx).pow(2) + i64::from(dy).pow(2)) as u64).isqrt();
            }
        }
        // the rise over two distances, 256 times, each in 1 / 16
        let limit = |percent: u64| percent * 2 * size as u64 * 256 * 16 / 100;
        out.push([4, 12, 35].iter().filter(|&&p| sum >= limit(p)).count() as u8);
    }
    out
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::tables::STEPS;
    use crate::train;

    /// Hills, a flat plain and a cliff.
    fn land(width: usize, height: usize, seed: u32) -> Vec<i32> {
        let mut state = seed;
        (0..width * height)
            .map(|i| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let (x, y) = ((i % width) as i32, (i / width) as i32);
                let hill = (900 - (x - 60).pow(2) - (y - 50).pow(2) / 2).max(0) * 3;
                let cliff = if x + y > 150 { 4000 + 40 * (x - y) } else { 0 };
                hill + cliff + (state >> 28) as i32
            })
            .collect()
    }

    fn raw(heights: Vec<i32>, frame: Frame) -> Raw {
        let at = |x: i32, y: i32| {
            let x = x.clamp(0, frame.width as i32 - 1) as usize;
            heights[y.clamp(0, frame.height as i32 - 1) as usize * frame.width + x]
        };
        let classes = slopes(frame, 30 * METRE, at);
        Raw { heights, classes, frame }
    }

    fn sample(frame: Frame, seed: u32) -> Raw {
        raw(land(frame.width, frame.height, seed), frame)
    }

    pub(crate) fn tables(rules: [Rule; 4]) -> Tables {
        train::train(&[sample(Frame::new(128, 96), 1), sample(Frame::new(100, 70), 2)], rules, 3)
    }

    const fn grid(step: i32) -> Rule {
        Rule::Grid { step, offset: 0 }
    }
    const GRIDS: [Rule; 4] = [grid(16), grid(24), grid(32), grid(64)];
    const LOOSE: [Rule; 4] =
        [Rule::Contour, Rule::Loose { step: 24 }, Rule::Loose { step: 32 }, Rule::Loose { step: 64 }];

    #[test]
    fn planes_come_back() {
        for rules in [[grid(8); 4], GRIDS, LOOSE] {
            let tables = tables(rules);
            for frame in
                [Frame::new(128, 96), Frame { width: 131, height: 45, left: 5, top: 15 }, Frame::new(1, 1)]
            {
                let mut rough = sample(frame, 3);
                // as far from each other as heights can be
                let ends = |(i, h): (usize, &mut i32)| *h = if i % 7 < 3 { MOST } else { -MOST };
                let mut wild = sample(frame, 4);
                wild.heights.iter_mut().enumerate().for_each(ends);
                rough.heights[0] = -MOST;
                for s in [rough, wild] {
                    let (bytes, plane) = encode(&s, &tables).unwrap();
                    assert_eq!(decode(&bytes, &tables, frame).as_ref(), Some(&plane));
                    let blocks = frame.blocks().0;
                    for (i, (new, old)) in plane.heights.iter().zip(&s.heights).enumerate() {
                        let (x, y) = (i % frame.width + frame.left, i / frame.width + frame.top);
                        let rule = rules[usize::from(s.classes[y / SMALL * blocks + x / SMALL])];
                        assert!((new - old).abs() <= rule.step() / 2, "{rule:?}: {old} became {new}");
                    }
                }
            }
        }
        let high = raw(vec![MOST + 1], Frame::new(1, 1));
        assert!(encode(&high, &tables(GRIDS)).is_err());
    }

    #[test]
    fn overlapping_planes_agree_on_a_grid() {
        // the samples that two cells share must be the same in both, or their border shows
        let tables = tables(GRIDS);
        let whole = land(160, 96, 4);
        let at = |x: i32, y: i32| whole[y.clamp(0, 95) as usize * 160 + x.clamp(0, 159) as usize];
        let cut = |from: usize, to: usize| {
            let frame = Frame { width: to - from, height: 96, left: from % SMALL, top: 0 };
            let part = |x: i32, y: i32| at(x + from as i32, y);
            let places = (0..96).flat_map(|y| (0..to - from).map(move |x| (x as i32, y)));
            let heights = places.map(|(x, y)| part(x, y)).collect();
            let raw = Raw { heights, classes: slopes(frame, 30 * METRE, part), frame };
            encode(&raw, &tables).unwrap().1.heights
        };
        let (west, east) = (cut(0, 90), cut(83, 160));
        for y in 0..96 {
            assert_eq!(west[y * 90 + 83..y * 90 + 90], east[y * 77..y * 77 + 7]);
        }
    }

    #[test]
    fn divisions_are_exact() {
        for step in STEPS {
            let s = Steps::new(grid(step));
            // (a guess and what a grid adds to it)
            let most = (MOST + 2 * step) / step;
            for n in -most..=most {
                for height in [n * step - 1, n * step, n * step + step / 2] {
                    let exact = (height.div_euclid(step), height.rem_euclid(step));
                    assert_eq!(s.divide(height), exact, "{height} / {step}");
                }
            }
        }
    }

    #[test]
    fn smoothing_is_bounded() {
        let tables = tables([Rule::Contour, Rule::Loose { step: 24 }, grid(16), Rule::Loose { step: 32 }]);
        let frame = Frame::new(64, 16);
        // four blocks, one of each class: a bump on a slope
        let bumps: Vec<i32> =
            (0..64 * 16).map(|i| i % 64 * 40 + if i % 64 % 5 == 2 { 90 } else { 0 }).collect();
        let mut plane = Plane { heights: bumps.clone(), classes: vec![0, 1, 2, 3] };
        smooth(&mut plane, &tables, frame);
        for (i, (new, old)) in plane.heights.iter().zip(&bumps).enumerate() {
            let most = [0, 12, 0, 16][i % 64 / 16];
            assert!((new - old).abs() <= most, "{i}");
        }
        assert_ne!(plane.heights, bumps);
        // a slope stays one, also at the edges
        let slope: Vec<i32> = (0..64 * 16).map(|i| i % 64 * 40 + i / 64 * 24).collect();
        let mut plane = Plane { heights: slope.clone(), classes: vec![3; 4] };
        smooth(&mut plane, &tables, frame);
        assert_eq!(plane.heights, slope);
    }
}
