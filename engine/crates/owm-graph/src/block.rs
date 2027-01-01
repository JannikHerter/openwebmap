//! One block: the junctions of a map cell and the roads that start there.

use crate::rans::{Coder, Counter, Decoder, Encoder, Tables};
use crate::turns::{Arm, Turn, heading_degrees, turn};
use owm_store::cell::{self, Key};

/// In [`Edge::to`]: the road leaves the block, the rest is its number in [`Block::border`].
pub const BORDER: u32 = 1 << 31;
/// Junctions keep headings, names and turns for their first 8 roads, as in Valhalla.
pub const ARMS: usize = 8;

/// What the roads of a way have in common, for one direction (`[u64; 3]`) and the other. The bits are
/// Valhalla's: its third and fourth word of a directed edge, and [`COMMON`]'s bits of the others.
pub type Way = [u64; 6];

pub mod mask {
    //! Which bits of Valhalla's six words of a directed edge go where.
    pub const WAY_1: u64 = 0xfff << 25;
    /// "Destination only" is kept in bit 0: the last word has its place in use.
    pub const DESTINATION: u32 = 62;
    pub const WAY_2: u64 = !(0xff << 32 | 0xf << 50);
    pub const WAY_3: u64 = ((1 << 24) - 1) | ((0xfff << 34) & !(1 << 45)) | (0b111 << 48) | (0b1111 << 57);
    pub const WAY_5: u64 = 0b111 << 61;
    pub const RARE_0: u64 = 1 << 63;
    pub const RARE_1: u64 = 0xff_ffff << 37 | 1 << 61;
    pub const RARE_3: u64 = 0b111 << 45 | 0b11 << 51 | 0b111 << 54 | 0b111 << 61;
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Edge {
    /// The junction it leads to (its number in the block), or [`BORDER`] + a number.
    pub to: u32,
    /// Which road of that junction it is, seen from there.
    pub back: u8,
    /// Against the direction of the way.
    pub reversed: bool,
    pub not_thru: bool,
    pub way: u32,
    pub length: u32,
    pub grade: u8,
    pub up: u8,
    pub down: u8,
    pub curvature: u8,
    pub density: u8,
    /// Bit i: no turn onto road i of the end junction.
    pub restrictions: u8,
    pub heading: u8,
    pub same_name: u8,
    /// Signs, turn restrictions over several roads and other things few roads have ([`pack_rare`]).
    pub rare: u64,
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Node {
    pub first: u32,
    pub count: u32,
    pub access: u16,
    pub kind: u8,
    pub intersection: u8,
    pub density: u8,
    /// signal, mode change, named, drive on the right, tagged access, private, cash only
    pub flags: u8,
    pub time_zone: u16,
    pub admin: u16,
    /// Two bits per road: cars may leave by it, may come from it. Valhalla notes it before a country's
    /// rules change the access, so it can differ from the ways'.
    pub drivable: u16,
}

pub const DEAD_END: u8 = 2;

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
/// A road into another block. Both blocks sort the roads between them alike and name one by its place in that
/// order, not by a junction's number: so a block's bytes stay the same while the next one is edited.
pub struct Border {
    /// The other block, 0 if the graph ends here.
    pub cell: Key,
    /// Its place among the roads between the two blocks: see [`Block::crossing`].
    pub rank: u32,
    /// Its number in [`Block::edges`].
    pub edge: u32,
}

/// A turn restriction over several roads: whoever drives along the first road may not go on over all of the
/// others. Kept twice: with the block of its first road, and backwards with that of its last one, for searches
/// that start at the destination.
#[derive(Clone, Default, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Longer {
    pub backwards: bool,
    /// The road it begins with, going by its number in [`Block::edges`].
    pub edge: u32,
    /// Then at each junction: which of its roads.
    pub slots: Vec<u8>,
    /// For whom and when: number in [`Dictionary::rules`].
    pub rule: u16,
}

<<<<<<< HEAD
=======
/// A limit for vehicles on one direction of a road: what a search has to know before it takes the road.
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Limit {
    /// Its number in [`Block::edges`].
    pub edge: u32,
    /// Valhalla's bits: what is limited (6: height, width, length, weight, hours …), for which vehicles (12), and
    /// whether whoever has their destination there may go on.
    pub kind: u32,
    /// Centimetres, hundredths of a tonne, or Valhalla's bits for hours.
    pub value: u64,
}

>>>>>>> t3/search-small-tables
#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct Block {
    /// Its cell.
    pub key: Key,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub border: Vec<Border>,
    /// Ways that the table doesn't have; [`Edge::way`] counts on from the table's length.
    pub extra_ways: Vec<Way>,
    /// Junctions whose turns aren't what [`crate::turns`] computes: per road Valhalla's two words.
    pub odd_turns: Vec<(u32, Vec<u64>)>,
    /// Sorted.
    pub longer: Vec<Longer>,
    /// Rules that the table doesn't have; [`Longer::rule`] counts on from the table's length.
    pub extra_rules: Vec<Rule>,
<<<<<<< HEAD
=======
    /// By road.
    pub limits: Vec<Limit>,
>>>>>>> t3/search-small-tables
}

impl Block {
    /// Bytes in memory.
    pub fn size(&self) -> usize {
        size_of_val(&self.nodes[..])
            + size_of_val(&self.edges[..])
            + size_of_val(&self.border[..])
            + size_of_val(&self.extra_ways[..])
            + self.odd_turns.iter().map(|x| 32 + 8 * x.1.len()).sum::<usize>()
            + self.longer.iter().map(|x| size_of_val(x) + x.slots.len()).sum::<usize>()
<<<<<<< HEAD
=======
            + size_of_val(&self.limits[..])
    }

    pub fn limits_of(&self, edge: u32) -> &[Limit] {
        let from = self.limits.partition_point(|x| x.edge < edge);
        let count = self.limits[from..].iter().take_while(|x| x.edge == edge).count();
        &self.limits[from..from + count]
>>>>>>> t3/search-small-tables
    }

    /// The other direction of a road that comes from the block `from`, where it is number `rank` of the roads
    /// between the two: the junction here and which of its roads.
    pub fn crossing(&self, from: Key, rank: u32) -> Option<(u32, usize)> {
        let edge = self.border.iter().find(|x| x.cell == from && x.rank == rank)?.edge;
        let node = self.nodes.partition_point(|n| n.first <= edge).checked_sub(1)?;
        Some((node as u32, (edge - self.nodes[node].first) as usize))
    }
}

/// Tables shared by all blocks of a data set. A block can hold what they don't have, only at more bytes, so
/// changed blocks are written with the tables of the base they belong to.
#[derive(Default, Clone, Debug, PartialEq, Eq)]
pub struct Dictionary {
    /// The most frequent first.
    pub ways: Vec<Way>,
    pub rare: Vec<u64>,
    /// Who may pass a junction.
    pub access: Vec<u16>,
    /// For whom and when a turn restriction holds: Valhalla's bits, see [`Rule`].
    pub rules: Vec<Rule>,
    /// Countries and their states, for [`Node::admin`]: ISO codes of the country (2 bytes) and the state (3), 3
    /// unused bytes, then both names, each with a 0 at its end. The first one is empty: unknown.
    pub admins: Vec<Vec<u8>>,
}

/// The most entries of [`Dictionary::rare`], `access` and `rules` that blocks can name.
pub const TABLE: usize = 250;

/// Bits of Valhalla's three words of a restriction over several roads, without the roads: begin (first word),
/// end (second), and kind, vehicles, days, minutes, probability (third).
pub type Rule = [u64; 3];

impl Dictionary {
    pub fn way<'a>(&'a self, b: &'a Block, way: u32) -> &'a Way {
        let w = way as usize;
        if w < self.ways.len() { &self.ways[w] } else { &b.extra_ways[w - self.ways.len()] }
    }

    pub fn rule<'a>(&'a self, b: &'a Block, rule: u16) -> &'a Rule {
        let r = usize::from(rule);
        if r < self.rules.len() { &self.rules[r] } else { &b.extra_rules[r - self.rules.len()] }
    }
}

/// The three words of the direction a road runs in.
pub fn side(w: &Way, reversed: bool) -> [u64; 3] {
    if reversed { [w[3], w[4], w[5]] } else { [w[0], w[1], w[2]] }
}

fn bits(w: u64, at: u32, n: u32) -> u32 {
    ((w >> at) & ((1 << n) - 1)) as u32
}

/// A road at a junction as [`turn`] wants it.
pub fn arm(d: &Dictionary, b: &Block, node: &Node, slot: usize) -> Arm {
    let e = &b.edges[node.first as usize + slot];
    let s = side(d.way(b, e.way), e.reversed);
    Arm {
        heading: heading_degrees(e.heading),
        length: e.length,
        class: bits(s[0], 54, 3) as u8,
        kind: bits(s[0], 40, 6) as u8,
        out: s[1] & 1 == 1,
        into: s[1] >> 12 & 1 == 1,
        roundabout: bits(s[0], 61, 1) == 1,
        link: bits(s[2], 63, 1) == 1,
        internal: bits(s[1], 48, 1) == 1,
        signal: e.rare >> SIGNAL & 1 == 1,
        stop: e.rare >> STOP & 1 == 1,
        out_before: node.drivable >> (2 * slot) & 1 == 1,
        into_before: node.drivable >> (2 * slot + 1) & 1 == 1,
        same_name: e.same_name,
    }
}

const SIGNAL: u32 = 28;
const STOP: u32 = 31;

/// Valhalla's rare bits next to each other: country crossing, the two masks of turn restrictions over
/// several roads and their flag, then from bit 26 lane connectivity, turn lanes, [`SIGNAL`]…
/// Bit 37 says that the dead end flag isn't what the end junction says. From bit 38 on: 1 + the road that
/// Valhalla takes for the other direction, where that isn't the right one (twin roads).
pub fn pack_rare(w: &[u64; 6], odd_dead_end: bool) -> u64 {
    let f = |v: u64, at: u32, n: u32| u64::from(bits(v, at, n));
    f(w[0], 63, 1)
        | f(w[1], 37, 24) << 1
        | f(w[1], 61, 1) << 25
        | f(w[3], 45, 2) << 26
        | f(w[3], 51, 1) << SIGNAL
        | f(w[3], 52, 1) << 29
        | f(w[3], 54, 3) << 30
        | f(w[3], 47, 1) << 33
        | f(w[3], 61, 3) << 34
        | u64::from(odd_dead_end) << 37
}

/// The other way round: the words with these bits set.
pub fn unpack_rare(r: u64) -> [u64; 6] {
    let f = |at: u32, n: u32| u64::from(bits(r, at, n));
    let w3 = f(26, 2) << 45
        | f(SIGNAL, 1) << 51
        | f(29, 1) << 52
        | f(30, 3) << 54
        | f(33, 1) << 47
        | f(34, 3) << 61;
    [f(0, 1) << 63, f(1, 24) << 37 | f(25, 1) << 61, 0, w3, 0, 0]
}

// The contexts: which table of frequencies a value uses.
macro_rules! contexts {
    ($($name:ident $n:expr;)*) => { contexts!(@ 0; $($name $n;)*); };
    (@ $at:expr; $name:ident $n:expr; $($rest:tt)*) => {
        const $name: usize = $at;
        contexts!(@ $at + $n; $($rest)*);
    };
    (@ $at:expr;) => { pub const CONTEXTS: usize = $at; };
}
const GROUPS: usize = 8;
contexts! {
    DEGREE GROUPS + 1;
    SLOT 9;
    KIND 5 * 3;
    WAY 6;
    WAY_ID 1;
    REVERSED 2;
    LENGTH GROUPS;
    CURVATURE 24;
    EDGE_DENSITY 17;
    GRADE 17;
    GRADE_BACK 16;
    UP 16;
    DOWN 16;
    UP_BACK 32;
    DOWN_BACK 32;
    NOT_THRU GROUPS * 3;
    NOT_THRU_BACK GROUPS * 2;
    RARE GROUPS;
    RESTRICTIONS 2;
    NODE_ACCESS 1;
    NODE_KIND 1;
    INTERSECTION 8;
    NODE_DENSITY 17;
    FLAGS 1;
    TIME_ZONE 1;
    ADMIN 1;
    HEADING_OPPOSITE 4 * 4;
    HEADING_NEXT 6 * 4;
    HEADING_FIRST 1;
    DRIVABLE 4;
    NAMES 8;
    ODD_NAMES 1;
    ODD_TURNS 1;
    SPELLED 2 * FIELDS.len();
    LONGER 5;
    NEXT_CELL 6;
    CELL_PLACE 3;
<<<<<<< HEAD
=======
    LIMITS 5;
>>>>>>> t3/search-small-tables
}

/// Names of the contexts, for reports.
pub const CONTEXT_NAMES: &[(&str, usize)] = &[
    ("degree", DEGREE),
    ("slot of the road we came by", SLOT),
    ("where roads lead", KIND),
    ("way", WAY),
    ("way from the table", WAY_ID),
    ("against the way", REVERSED),
    ("length", LENGTH),
    ("curvature", CURVATURE),
    ("road density", EDGE_DENSITY),
    ("slopes", GRADE),
    ("not through", NOT_THRU),
    ("rare", RARE),
    ("restrictions", RESTRICTIONS),
    ("junction: access", NODE_ACCESS),
    ("junction: kind", NODE_KIND),
    ("junction: intersection", INTERSECTION),
    ("junction: density", NODE_DENSITY),
    ("junction: flags, zone, country", FLAGS),
    ("headings", HEADING_OPPOSITE),
    ("junction: drivable", DRIVABLE),
    ("names", NAMES),
    ("odd turns", ODD_TURNS),
    ("ways spelled out", SPELLED),
    ("turn restrictions, longer", LONGER),
    ("roads into other blocks", NEXT_CELL),
<<<<<<< HEAD
=======
    ("limits for vehicles", LIMITS),
>>>>>>> t3/search-small-tables
];

/// The parts of one direction's words: (word, first bit, bits). Bits that no graph has set yet have fields
/// too: nothing may get lost.
const FIELDS: &[(usize, u32, u32)] = &[
    (0, 40, 6), // use
    (0, 54, 3), // class
    (0, 0, 8),  // speed
    (0, 8, 8),  // free flow
    (0, 16, 8), // constrained flow
    (0, 24, 8), // trucks' speed
    (0, 46, 4), // lanes
    (0, 57, 3), // surface
    (0, 60, 2), // toll, roundabout
    (0, 62, 2), // truck route, predicted speeds
    (1, 0, 6),  // access
    (1, 6, 6),
    (1, 12, 6), // access the other way
    (1, 18, 6),
    (1, 34, 3), // difficulty of a hiking path
    (1, 37, 2), // cycle lane
    (1, 39, 3), // cycle network, use the path next to it, dismount
    (1, 42, 3), // sidewalks, shoulder
    (1, 46, 2), // (rare bits, never set here)
    (1, 48, 3), // internal, tunnel, bridge
    (1, 57, 4), // HOV, indoor, lit, trucks to destinations only
    (2, 25, 6), // kinds of truck limits
    (2, 31, 6),
    (2, 61, 3), // default speed, named, link
    (2, 0, 1),  // destination only
];

/// A way that isn't in the table (and each way in the table's own bytes): field by field.
fn spell<C: Coder>(c: &mut C, w: &mut Way) {
    for (i, &(word, at, n)) in FIELDS.iter().enumerate() {
        let mut v = bits(w[word], at, n);
        c.symbol(SPELLED + i, &mut v);
        if C::DECODES {
            w[word] |= u64::from(v) << at;
        }
    }
    // the other direction: mostly the same, with the two accesses swapped
    for (i, &(word, at, n)) in FIELDS.iter().enumerate() {
        let guess = match (word, at) {
            (1, 0 | 6) => bits(w[1], at + 12, n),
            (1, 12 | 18) => bits(w[1], at - 12, n),
            _ => bits(w[word], at, n),
        };
        let mut v = bits(w[word + 3], at, n) ^ guess;
        c.symbol(SPELLED + FIELDS.len() + i, &mut v);
        if C::DECODES {
            w[word + 3] |= u64::from(v ^ guess) << at;
        }
    }
}

/// A number of any size: small ones as they are, larger ones as their leading three bits and plain rest.
fn number<C: Coder>(c: &mut C, context: usize, v: &mut u32) {
    let mut s = *v;
    if !C::DECODES && *v >= 8 {
        let e = 31 - v.leading_zeros();
        s = 8 + (e - 3) * 4 + (*v >> (e - 2) & 3);
    }
    c.symbol(context, &mut s);
    if s < 8 {
        *v = s;
        return;
    }
    let e = ((s - 8) / 4 + 3).min(31);
    let mut rest = *v & ((1 << (e - 2)) - 1);
    c.raw(e - 2, &mut rest);
    *v = ((4 | ((s - 8) % 4)) << (e - 2)) | rest;
}

/// The key of a cell next to `own`, or of any other, or 0.
fn other_cell<C: Coder>(c: &mut C, own: Key, key: &mut Key) -> Checked<()> {
    if own == 0 {
        return Err("a block without a key");
    }
    let (column, row, at) = cell::place(own);
    // 0: none, 1: as large as this one, 2: a quarter of it, 3: four times it …
    let mut size = 0;
    let mut there = (0, 0, 0);
    if !C::DECODES && *key != 0 {
        there = cell::place(*key);
        size = 1 + zigzag(there.2.wrapping_sub(at));
    }
    number(c, CELL_PLACE, &mut size);
    if size == 0 {
        *key = 0;
        return Ok(());
    }
    let level = at.wrapping_add(unzigzag(size - 1));
    if level > cell::LEVELS {
        return Err(DAMAGED);
    }
    let mut steps = [(there.0, column), (there.1, row)].into_iter().zip(1..).map(|((v, own), k)| {
        let from = if level > at { own << (level - at) } else { own >> (at - level) };
        let mut step = zigzag(v.wrapping_sub(from));
        number(c, CELL_PLACE + k, &mut step);
        from.wrapping_add(unzigzag(step))
    });
    let (x, y) = (steps.next().ok_or(DAMAGED)?, steps.next().ok_or(DAMAGED)?);
    *key = cell::from_place(x, y, level).filter(|&k| k != own).ok_or(DAMAGED)?;
    Ok(())
}

/// Numbers around 0, of 32 bits and wrapping: small ones stay small whatever their sign.
fn zigzag(v: u32) -> u32 {
    v << 1 ^ (v as i32 >> 31) as u32
}

fn unzigzag(v: u32) -> u32 {
    v >> 1 ^ (v & 1).wrapping_neg()
}

fn symbol8<C: Coder>(c: &mut C, context: usize, v: &mut u8) {
    let mut s = u32::from(*v);
    c.symbol(context, &mut s);
    *v = s as u8;
}

fn flag<C: Coder>(c: &mut C, context: usize, v: &mut bool) {
    let mut s = u32::from(*v);
    c.symbol(context, &mut s);
    *v = s != 0;
}

fn raw16<C: Coder>(c: &mut C, v: &mut u16) {
    let mut s = u32::from(*v);
    c.raw(16, &mut s);
    *v = s as u16;
}

fn raw64<C: Coder>(c: &mut C, v: &mut u64) {
    let (mut low, mut high) = (*v as u32, (*v >> 32) as u32);
    c.raw(32, &mut low);
    c.raw(32, &mut high);
    *v = u64::from(low) | u64::from(high) << 32;
}

/// Roads that behave alike: motorways, main roads, streets, service roads, tracks, cycle ways, paths, others.
fn group(w: &Way) -> usize {
    match (bits(w[0], 40, 6), bits(w[0], 54, 3)) {
        (3, _) => 4,
        (20 | 21, _) => 5,
        (24..=36, _) => 6,
        (0..=2, 0 | 1) => 0,
        (0..=2, 2..=4) => 1,
        (0 | 10 | 12, _) => 2,
        (4..=9 | 11, _) => 3,
        _ => 7,
    }
}

/// How many ways a block remembers to say "one of those again".
const RECENT: usize = 14;

struct Model<'a> {
    d: &'a Dictionary,
    recent: Vec<u32>,
    /// Roads whose other end wasn't reached yet (junction, road).
    open: Vec<(u32, u32)>,
    /// While decoding, per open road: its other direction, which belongs to a junction still to come.
    back: Vec<(u32, Edge)>,
}

/// What a block or the dictionary may say it has, so that a few damaged bytes don't fill the memory: a value that
/// is nearly certain takes no bytes. The most in Europe are far below.
const MOST_EDGES: usize = 1 << 18;
const MOST_LONGER: u32 = 1 << 16;
<<<<<<< HEAD
=======
const MOST_LIMITS: u32 = 1 << 18;
>>>>>>> t3/search-small-tables
pub const MOST_WAYS: usize = 1 << 16;

const DAMAGED: &str = "damaged block";
type Checked<T> = Result<T, &'static str>;
const UNSET: u32 = u32::MAX;

impl Model<'_> {
    /// Runs over a whole block in the order in which it is stored.
    fn block<C: Coder>(&mut self, b: &mut Block, c: &mut C) -> Checked<()> {
        if b.edges.len() > MOST_EDGES {
            return Err("too many roads for a block");
        }
        let mut count = b.nodes.len() as u32;
        c.raw(16, &mut count);
        if C::DECODES {
            b.nodes.resize(count as usize, Node::default());
        }
        let mut borders = 0;
        for n in 0..count as usize {
            self.node(b, n, &mut borders, c)?;
        }
        if !self.open.is_empty() {
            return Err(DAMAGED);
        }
        self.longer(b, c)?;
<<<<<<< HEAD
        self.borders(b, c)
=======
        self.borders(b, c)?;
        self.limits(b, c)
    }

    fn limits<C: Coder>(&mut self, b: &mut Block, c: &mut C) -> Checked<()> {
        let mut count = b.limits.len() as u32;
        number(c, LIMITS, &mut count);
        if count > MOST_LIMITS {
            return Err(DAMAGED);
        }
        let mut last = Limit::default();
        for k in 0..count as usize {
            let mut x = b.limits.get(k).copied().unwrap_or_default();
            let mut step = x.edge.wrapping_sub(last.edge);
            number(c, LIMITS + 1, &mut step);
            x.edge = last.edge.checked_add(step).filter(|&e| (e as usize) < b.edges.len()).ok_or(DAMAGED)?;
            // both directions of a road and the next pieces of a street mostly have the same
            let mut same = (x.kind, x.value) == (last.kind, last.value);
            flag(c, LIMITS + 2, &mut same);
            if same {
                (x.kind, x.value) = (last.kind, last.value);
            } else {
                number(c, LIMITS + 3, &mut x.kind);
                let mut small = x.value.min(u64::from(u32::MAX)) as u32;
                number(c, LIMITS + 4, &mut small);
                if small == u32::MAX { raw64(c, &mut x.value) } else { x.value = small.into() }
            }
            if C::DECODES {
                b.limits.push(x);
            }
            last = x;
        }
        Ok(())
>>>>>>> t3/search-small-tables
    }

    /// Where the roads into other blocks lead.
    fn borders<C: Coder>(&mut self, b: &mut Block, c: &mut C) -> Checked<()> {
        // the cells met so far, the last one first, and how many roads lead there
        let mut met: Vec<(Key, u32)> = Vec::new();
        for k in 0..b.border.len() {
            let cell = b.border[k].cell;
            let mut at = met.iter().position(|m| m.0 == cell).unwrap_or(met.len()) as u32;
            number(c, NEXT_CELL + met.len().min(5), &mut at);
            let at = at as usize;
            if at > met.len() {
                return Err(DAMAGED);
            }
            let mut next = if at == met.len() { (cell, 0) } else { met.remove(at) };
            if next.1 == 0 {
                other_cell(c, b.key, &mut next.0)?;
            }
            next.1 += 1;
            b.border[k].cell = next.0;
            met.insert(0, next);
        }
        for x in &mut b.border {
            let count = met.iter().find(|m| m.0 == x.cell).map_or(0, |m| m.1);
            if x.cell != 0 {
                c.raw(width(count), &mut x.rank);
            }
            if x.rank >= count {
                return Err(DAMAGED);
            }
        }
        Ok(())
    }

    /// The turn restrictions over several roads.
    fn longer<C: Coder>(&mut self, b: &mut Block, c: &mut C) -> Checked<()> {
        let mut count = b.longer.len() as u32;
        number(c, LONGER, &mut count);
        if count > MOST_LONGER {
            return Err(DAMAGED);
        }
        let mut last = Longer::default();
        let mut rules = 0;
        for k in 0..count as usize {
            let mut r = b.longer.get(k).cloned().unwrap_or_default();
            let mut backwards = r.backwards;
            flag(c, LONGER + 1, &mut backwards);
            let before = if backwards == last.backwards { last.edge } else { 0 };
            let mut step = r.edge.wrapping_sub(before);
            number(c, LONGER + 2, &mut step);
            let mut slots = r.slots.len() as u8;
            symbol8(c, LONGER + 3, &mut slots);
            // (Valhalla has at most 31 roads between the first and the last)
            if !(1..=32).contains(&slots) {
                return Err(DAMAGED);
            }
            // the next one after all that are known is spelled out
            let mut rule = u32::from(r.rule);
            number(c, LONGER + 4, &mut rule);
            let known = self.d.rules.len() + rules;
            if rule as usize > known || known > usize::from(u16::MAX) {
                return Err(DAMAGED);
            }
            if rule as usize == known {
                if C::DECODES {
                    b.extra_rules.push(Rule::default());
                }
                b.extra_rules[rules].iter_mut().for_each(|w| raw64(c, w));
                rules += 1;
            }
            if C::DECODES {
                r = Longer {
                    backwards,
                    edge: before.wrapping_add(step),
                    slots: vec![0; slots.into()],
                    rule: rule as u16,
                };
                if r.edge as usize >= b.edges.len() {
                    return Err(DAMAGED);
                }
            }
            for s in &mut r.slots {
                let mut v = u32::from(*s);
                number(c, LONGER + 3, &mut v);
                *s = v as u8;
            }
            if C::DECODES {
                b.longer.push(r.clone());
            }
            last = r;
        }
        Ok(())
    }

    fn node<C: Coder>(&mut self, b: &mut Block, n: usize, borders: &mut u32, c: &mut C) -> Checked<()> {
        let from = self.open.pop();
        let came = from.map(|(m, s)| (b.nodes[m as usize].first + s) as usize);
        let came_group = came.map_or(GROUPS, |e| group(self.d.way(b, b.edges[e].way)));
        number(c, DEGREE + came_group, &mut b.nodes[n].count);
        let degree = b.nodes[n].count as usize;
        if C::DECODES {
            if degree > 127 || (degree == 0 && came.is_some()) || b.edges.len() + degree > MOST_EDGES {
                return Err(DAMAGED);
            }
            b.nodes[n].first = b.edges.len() as u32;
            b.edges.resize(b.edges.len() + degree, Edge { to: UNSET, ..Edge::default() });
        }
        let first = b.nodes[n].first as usize;

        let mut came_slot = usize::MAX;
        if let (Some(e), Some(there)) = (came, from) {
            let mut slot = u32::from(b.edges[e].back);
            c.symbol(SLOT + degree.min(8), &mut slot);
            came_slot = slot as usize;
            self.close::<C>(b, n, came_slot, there)?;
        }

        let mut opened = Vec::new();
        let mut previous = came.map(|e| b.edges[e]);
        for s in 0..degree {
            if s == came_slot || (C::DECODES && b.edges[first + s].to != UNSET) {
                continue;
            }
            // 0: to a junction we haven't seen, 1: into another block, 2: back to this junction,
            // from 3 on: to a junction we have seen, by the n-th last of the open roads
            let mut kind = 0;
            if !C::DECODES {
                let e = &b.edges[first + s];
                kind = if e.to & BORDER != 0 {
                    1
                } else if e.to == n as u32 {
                    if usize::from(e.back) < s {
                        continue;
                    }
                    2
                } else if e.to > n as u32 {
                    0
                } else {
                    let there = (e.to, u32::from(e.back));
                    let depth = self.open.iter().rev().position(|&o| o == there);
                    3 + depth.ok_or("roads that don't match")? as u32
                };
            }
            number(c, KIND + self.open.len().min(4).div_ceil(2) * 5 + degree.min(4), &mut kind);
            // the other direction of the road, if this block has it
            let mut back = None;
            match kind {
                0 => {
                    let e = b.edges[first + s];
                    back = Some(if C::DECODES { Edge::default() } else { b.edges[self.other(b, &e)] });
                }
                1 => {
                    if C::DECODES {
                        b.edges[first + s].to = BORDER | *borders;
                        b.border.push(Border { edge: (first + s) as u32, ..Border::default() });
                    }
                    *borders += 1;
                }
                2 => {
                    let mut slot = u32::from(b.edges[first + s].back);
                    c.raw(7, &mut slot);
                    let slot = slot as usize;
                    if slot < s || slot >= degree {
                        return Err(DAMAGED);
                    }
                    if C::DECODES {
                        if slot != s && b.edges[first + slot].to != UNSET {
                            return Err(DAMAGED);
                        }
                        b.edges[first + s].to = n as u32;
                        b.edges[first + s].back = slot as u8;
                    }
                    // Valhalla has loops with a single record: they are their own other direction
                    back = (slot != s).then(|| b.edges[first + slot]);
                }
                k => {
                    let k = k as usize - 3;
                    if k >= self.open.len() {
                        return Err(DAMAGED);
                    }
                    let there = self.open.remove(self.open.len() - 1 - k);
                    self.close::<C>(b, n, s, there)?;
                    continue;
                }
            }
            let mut e = b.edges[first + s];
            self.road(b, &mut e, back.as_mut(), previous.as_ref(), c)?;
            if C::DECODES {
                b.edges[first + s] = e;
                if let Some(o) = back {
                    let o = Edge {
                        way: e.way,
                        reversed: !e.reversed,
                        length: e.length,
                        curvature: e.curvature,
                        density: e.density,
                        ..o
                    };
                    if kind == 2 {
                        b.edges[first + usize::from(e.back)] = Edge { to: n as u32, back: s as u8, ..o };
                    } else {
                        self.back.push(((first + s) as u32, o));
                    }
                }
            }
            if kind == 0 {
                opened.push((n as u32, s as u32));
            }
            if previous.is_none() {
                previous = Some(e);
            }
        }
        self.open.extend(opened.iter().rev());
        self.junction(b, n, came_slot, c)
    }

    fn other(&self, b: &Block, e: &Edge) -> usize {
        b.nodes[e.to as usize].first as usize + usize::from(e.back)
    }

    /// Road `s` of junction `n` is the other direction of an open one.
    fn close<C: Coder>(&mut self, b: &mut Block, n: usize, s: usize, there: (u32, u32)) -> Checked<()> {
        if !C::DECODES {
            return Ok(());
        }
        let e = b.nodes[n].first as usize + s;
        let o = b.nodes[there.0 as usize].first + there.1;
        if s >= b.nodes[n].count as usize || b.edges[e].to != UNSET {
            return Err(DAMAGED);
        }
        let k = self.back.iter().rposition(|x| x.0 == o).ok_or(DAMAGED)?;
        b.edges[e] = Edge { to: there.0, back: there.1 as u8, ..self.back.swap_remove(k).1 };
        b.edges[o as usize].to = n as u32;
        b.edges[o as usize].back = s as u8;
        Ok(())
    }

    /// What a road is like, in both directions. `previous`: the road the walk came by, or the junction's first.
    fn road<C: Coder>(
        &mut self,
        b: &mut Block,
        e: &mut Edge,
        mut back: Option<&mut Edge>,
        previous: Option<&Edge>,
        c: &mut C,
    ) -> Checked<()> {
        // the way: one of the recent ones, or from the table, or spelled out
        if let Some(p) = previous {
            self.recall(p.way);
        }
        let known = self.d.ways.len() as u32;
        let mut again = 0;
        if !C::DECODES {
            again = match self.recent.iter().position(|&w| w == e.way) {
                Some(p) => p as u32,
                None if e.way < known => RECENT as u32,
                None => RECENT as u32 + 1,
            };
        }
        let after = previous.map_or(5, |p| match group(self.d.way(b, p.way)) {
            0 | 1 => 0,
            2 => 1,
            3 => 2,
            4 | 5 => 3,
            _ => 4,
        });
        c.symbol(WAY + after, &mut again);
        match again as usize {
            RECENT => number(c, WAY_ID, &mut e.way),
            k if k > RECENT => {
                let mut w = if C::DECODES { Way::default() } else { *self.d.way(b, e.way) };
                spell(c, &mut w);
                if C::DECODES {
                    // it may have been spelled out before, and be forgotten since
                    let k = b.extra_ways.iter().position(|x| *x == w).unwrap_or_else(|| {
                        b.extra_ways.push(w);
                        b.extra_ways.len() - 1
                    });
                    e.way = known + k as u32;
                }
            }
            k => e.way = *self.recent.get(k).ok_or(DAMAGED)?,
        }
        if e.way as usize >= self.d.ways.len() + b.extra_ways.len() {
            return Err(DAMAGED);
        }
        self.recall(e.way);
        let same = previous.is_some_and(|p| p.way == e.way);
        let expected = same && previous.is_some_and(|p| p.reversed);
        let mut turned = e.reversed != expected;
        flag(c, REVERSED + usize::from(same), &mut turned);
        e.reversed = turned != expected;

        let g = group(self.d.way(b, e.way));
        number(c, LENGTH + g, &mut e.length);
        symbol8(c, CURVATURE + (32 - e.length.leading_zeros()).min(23) as usize, &mut e.curvature);
        symbol8(c, EDGE_DENSITY + previous.map_or(16, |p| p.density as usize & 15), &mut e.density);
        symbol8(c, GRADE + previous.map_or(16, |p| p.grade as usize & 15), &mut e.grade);
        symbol8(c, UP + (e.grade as usize & 15), &mut e.up);
        symbol8(c, DOWN + (e.grade as usize & 15), &mut e.down);
        let before = if same { 1 + usize::from(previous.is_some_and(|p| p.not_thru)) } else { 0 };
        flag(c, NOT_THRU + g * 3 + before, &mut e.not_thru);
        self.rare(&mut e.rare, g, c);
        symbol8(c, RESTRICTIONS, &mut e.restrictions);
        if let Some(o) = back.as_mut() {
            symbol8(c, GRADE_BACK + (e.grade as usize & 15), &mut o.grade);
            symbol8(c, UP_BACK + (e.down as usize & 31), &mut o.up);
            symbol8(c, DOWN_BACK + (e.up as usize & 31), &mut o.down);
            flag(c, NOT_THRU_BACK + g * 2 + usize::from(e.not_thru), &mut o.not_thru);
            self.rare(&mut o.rare, g, c);
            symbol8(c, RESTRICTIONS + 1, &mut o.restrictions);
        }
        Ok(())
    }

    fn recall(&mut self, way: u32) {
        match self.recent.iter().position(|&w| w == way) {
            Some(p) => self.recent[..=p].rotate_right(1),
            None => {
                self.recent.insert(0, way);
                self.recent.truncate(RECENT);
            }
        }
    }

    fn rare<C: Coder>(&self, v: &mut u64, g: usize, c: &mut C) {
        const SPELLED: u32 = TABLE as u32;
        let mut id = 0;
        if !C::DECODES {
            id = self.d.rare.iter().take(SPELLED as usize).position(|r| r == v).map_or(SPELLED, |p| p as u32);
        }
        c.symbol(RARE + g, &mut id);
        if id < SPELLED {
            *v = self.d.rare.get(id as usize).copied().unwrap_or(0);
        } else {
            raw64(c, v);
        }
    }

    fn junction<C: Coder>(&mut self, b: &mut Block, n: usize, came_slot: usize, c: &mut C) -> Checked<()> {
        let before = if n == 0 { Node::default() } else { b.nodes[n - 1] };
        let (first, degree) = (b.nodes[n].first as usize, b.nodes[n].count as usize);
        let nearest = if came_slot != usize::MAX { came_slot } else { 0 };
        let density =
            b.edges.get(first + nearest).filter(|_| degree > 0).map_or(16, |e| e.density as usize & 15);
        let node = &mut b.nodes[n];
        const SPELLED: u32 = TABLE as u32;
        let mut id = 0;
        if !C::DECODES {
            let table = self.d.access.iter().take(SPELLED as usize);
            id = table.zip(0..).find(|(a, _)| **a == node.access).map_or(SPELLED, |x| x.1);
        }
        c.symbol(NODE_ACCESS, &mut id);
        if id < SPELLED {
            node.access = self.d.access.get(id as usize).copied().unwrap_or(0);
        } else {
            raw16(c, &mut node.access);
        }
        symbol8(c, NODE_KIND, &mut node.kind);
        symbol8(c, INTERSECTION + degree.min(7), &mut node.intersection);
        symbol8(c, NODE_DENSITY + density, &mut node.density);
        symbol8(c, FLAGS, &mut node.flags);
        for (context, now, was) in
            [(TIME_ZONE, &mut node.time_zone, before.time_zone), (ADMIN, &mut node.admin, before.admin)]
        {
            let mut other = *now != was;
            flag(c, context, &mut other);
            if other {
                raw16(c, now);
            } else {
                *now = was;
            }
        }

        // headings: opposite to the other end of the road where it is straight, else compared to the first one
        let arms = degree.min(ARMS);
        let mut base = None;
        let order =
            (came_slot < arms).then_some(came_slot).into_iter().chain((0..arms).filter(|&s| s != came_slot));
        for (coded, s) in order.enumerate() {
            let e = b.edges[first + s];
            let known = e.to < n as u32 && usize::from(e.back) < ARMS;
            let (context, guess) = if known {
                let o = &b.edges[self.other(b, &e)];
                let long = [12, 40, 150].iter().filter(|&&l| e.length > l).count();
                (HEADING_OPPOSITE + (e.curvature.min(3) as usize) * 4 + long, o.heading.wrapping_add(128))
            } else {
                match base {
                    Some(h) => (HEADING_NEXT + arms.min(5) * 4 + coded.min(3), h),
                    None => (HEADING_FIRST, 0),
                }
            };
            let mut off = e.heading.wrapping_sub(guess);
            symbol8(c, context, &mut off);
            let h = guess.wrapping_add(off);
            b.edges[first + s].heading = h;
            base = base.or(Some(h));
        }

        for s in 0..arms {
            let e = b.edges[first + s];
            let access = side(self.d.way(b, e.way), e.reversed)[1];
            let mut v = u32::from(b.nodes[n].drivable >> (2 * s) & 3);
            c.symbol(DRIVABLE + (access & 1 | (access >> 12 & 1) << 1) as usize, &mut v);
            if C::DECODES {
                b.nodes[n].drivable |= ((v & 3) as u16) << (2 * s);
            }
        }

        // which roads have a name in common
        let expected = |b: &Block, i: usize, k: usize| {
            let [x, y] = [i, k].map(|s| b.edges[first + s]);
            let [p, q] = [&x, &y].map(|e| side(self.d.way(b, e.way), e.reversed)[2] >> 62 & 1 == 1);
            (usize::from(p) + usize::from(q)) * 2 + usize::from(x.way == y.way)
        };
        let mut odd = false;
        if !C::DECODES {
            let has = |i: usize, k: usize| b.edges[first + i].same_name >> k & 1 == 1;
            odd = degree > ARMS || (0..arms).any(|i| !has(i, i) || (0..i).any(|k| has(i, k) != has(k, i)));
        }
        flag(c, ODD_NAMES, &mut odd);
        if odd {
            for s in 0..degree {
                let mut v = u32::from(b.edges[first + s].same_name);
                c.raw(8, &mut v);
                b.edges[first + s].same_name = v as u8;
            }
        } else {
            for i in 0..arms {
                if C::DECODES {
                    b.edges[first + i].same_name |= 1 << i;
                }
                for k in 0..i {
                    let mut same = b.edges[first + i].same_name >> k & 1 == 1;
                    flag(c, NAMES + expected(b, i, k), &mut same);
                    if C::DECODES && same {
                        b.edges[first + i].same_name |= 1 << k;
                        b.edges[first + k].same_name |= 1 << i;
                    }
                }
            }
        }

        let mut odd = !C::DECODES && b.odd_turns.binary_search_by_key(&(n as u32), |x| x.0).is_ok();
        flag(c, ODD_TURNS, &mut odd);
        if odd {
            if C::DECODES {
                b.odd_turns.push((n as u32, vec![0; degree]));
            }
            let at = b.odd_turns.binary_search_by_key(&(n as u32), |x| x.0).map_err(|_| DAMAGED)?;
            for v in &mut b.odd_turns[at].1 {
                raw64(c, v);
            }
        }
        Ok(())
    }
}

fn run<C: Coder>(d: &Dictionary, b: &mut Block, c: &mut C) -> Checked<()> {
    Model { d, recent: Vec::with_capacity(RECENT + 1), open: Vec::new(), back: Vec::new() }.block(b, c)
}

impl Dictionary {
    pub fn count(&self, c: &mut Counter) {
        self.ways.iter().for_each(|w| spell(c, &mut w.clone()));
    }

    /// For the file; `t` has to be trained with [`Dictionary::count`] too.
    pub fn to_bytes(&self, t: &Tables) -> Vec<u8> {
        let mut out = Vec::new();
        for n in [self.ways.len(), self.rare.len(), self.access.len(), self.rules.len()] {
            out.extend_from_slice(&(n as u32).to_le_bytes());
        }
        self.rare.iter().for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
        self.access.iter().for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
        self.rules.iter().flatten().for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
        out.extend_from_slice(&(self.admins.len() as u16).to_le_bytes());
        for a in &self.admins {
            out.extend_from_slice(&(a.len() as u16).to_le_bytes());
            out.extend_from_slice(a);
        }
        let mut e = Encoder::new(t);
        self.ways.iter().for_each(|w| spell(&mut e, &mut w.clone()));
        out.extend_from_slice(&e.finish());
        out
    }

    pub fn from_bytes(b: &[u8], t: &Tables) -> Option<Self> {
        let word = |k: usize| Some(u32::from_le_bytes(b.get(k * 4..k * 4 + 4)?.try_into().ok()?) as usize);
        let (ways, rare, access, rules) = (word(0)?, word(1)?, word(2)?, word(3)?);
        if ways.max(rare).max(access).max(rules) > MOST_WAYS {
            return None;
        }
        let (r, rest) = b.get(16..)?.split_at_checked(rare * 8)?;
        let (a, rest) = rest.split_at_checked(access * 2)?;
        let (u, mut rest) = rest.split_at_checked(rules * 24)?;
        let short = |rest: &mut &[u8]| {
            let (n, more) = rest.split_first_chunk()?;
            *rest = more;
            Some(usize::from(u16::from_le_bytes(*n)))
        };
        let mut admins = Vec::new();
        for _ in 0..short(&mut rest)? {
            let n = short(&mut rest)?;
            let (name, more) = rest.split_at_checked(n)?;
            admins.push(name.to_vec());
            rest = more;
        }
        let u64s =
            |x: &[u8]| -> Vec<u64> { x.as_chunks().0.iter().map(|x| u64::from_le_bytes(*x)).collect() };
        let mut c = Decoder::new(t, rest);
        let mut spelled = |_| {
            let mut w = Way::default();
            spell(&mut c, &mut w);
            w
        };
        let ways = (0..ways).map(&mut spelled).collect();
        c.finished().then(|| Dictionary {
            ways,
            rare: u64s(r),
            rules: u64s(u).as_chunks().0.to_vec(),
            access: a.as_chunks().0.iter().map(|x| u16::from_le_bytes(*x)).collect(),
            admins,
        })
    }
}

/// Everything a reader of the blocks needs once.
pub fn shared_to_bytes(d: &Dictionary, t: &Tables) -> Vec<u8> {
    let tables = t.to_bytes();
    let mut out = (tables.len() as u32).to_le_bytes().to_vec();
    out.extend_from_slice(&tables);
    out.extend_from_slice(&d.to_bytes(t));
    out
}

pub fn shared_from_bytes(b: &[u8]) -> Option<(Dictionary, Tables)> {
    let (n, rest) = b.split_first_chunk()?;
    let (tables, d) = rest.split_at_checked(u32::from_le_bytes(*n) as usize)?;
    let t = Tables::from_bytes(tables, CONTEXTS)?;
    Some((Dictionary::from_bytes(d, &t)?, t))
}

/// Counts what a block holds, to train the tables with.
pub fn count(d: &Dictionary, b: &mut Block, c: &mut Counter) -> Checked<()> {
    run(d, b, c)
}

/// The junctions have to be in the order of the walk: see [`walk`].
pub fn encode(d: &Dictionary, t: &Tables, b: &mut Block) -> Checked<Vec<u8>> {
    let mut e = Encoder::new(t);
    run(d, b, &mut e)?;
    Ok(e.finish())
}

pub fn decode(d: &Dictionary, t: &Tables, key: Key, bytes: &[u8]) -> Checked<Block> {
    let mut b = Block { key, ..Block::default() };
    let mut c = Decoder::new(t, bytes);
    run(d, &mut b, &mut c)?;
    if c.finished() { Ok(b) } else { Err(DAMAGED) }
}

/// Bits for a number below `n`.
fn width(n: u32) -> u32 {
    32 - n.saturating_sub(1).leading_zeros()
}

/// All turns at a junction: per road the two words Valhalla stores there, in one: turn types (24 bits), roads to
/// the left (8), stop impacts (24), roads to the right (8). Position i in each is the turn from road i.
pub fn turns(d: &Dictionary, b: &Block, n: usize, out: &mut Vec<u64>) {
    out.clear();
    if let Ok(at) = b.odd_turns.binary_search_by_key(&(n as u32), |x| x.0) {
        out.extend_from_slice(&b.odd_turns[at].1);
        return;
    }
    computed_turns(d, b, n, out);
}

pub fn computed_turns(d: &Dictionary, b: &Block, n: usize, out: &mut Vec<u64>) {
    let node = &b.nodes[n];
    let edges = &b.edges[node.first as usize..(node.first + node.count) as usize];
    let mut arms = [Arm::default(); ARMS];
    let count = edges.len().min(ARMS);
    for (slot, a) in arms[..count].iter_mut().enumerate() {
        *a = arm(d, b, node, slot);
    }
    let (signal, right) = (node.flags & 1 == 1, node.flags >> 3 & 1 == 1);
    for to in 0..edges.len() {
        let mut w = 0u64;
        for from in 0..if to < ARMS { count } else { 0 } {
            let Turn { kind, left, right, stop_impact } = turn(&arms[..count], from, to, right, signal);
            w |= u64::from(kind) << (3 * from)
                | u64::from(left) << (24 + from)
                | u64::from(stop_impact) << (32 + 3 * from)
                | u64::from(right) << (56 + from);
        }
        out.push(w);
    }
}

/// The order of a block's junctions: from each seed that wasn't reached yet, along the first road of each
/// junction as far as it goes, then back to the last one with roads left. `roads` gives the junctions of
/// the same block that a junction's roads lead to, in order.
pub fn walk<I: DoubleEndedIterator<Item = u32>>(count: u32, roads: impl Fn(u32) -> I) -> Vec<u32> {
    let mut seen = vec![false; count as usize];
    let mut out = Vec::with_capacity(count as usize);
    let mut stack = Vec::new();
    for seed in 0..count {
        stack.push(seed);
        while let Some(n) = stack.pop() {
            if !std::mem::replace(&mut seen[n as usize], true) {
                out.push(n);
                stack.extend(roads(n).rev().filter(|&m| !seen[m as usize]));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shapes::{self, Shapes};

    /// Two junctions with a road between them; at the first one a loop with both directions and one that is its
    /// own other direction, as Java has one.
    fn loops() -> (Dictionary, Block, Shapes) {
        let e = |to, back, reversed, length| Edge { to, back, reversed, length, ..Edge::default() };
        let b = Block {
            nodes: vec![Node { count: 4, ..Node::default() }, Node { first: 4, count: 1, ..Node::default() }],
            edges: vec![
                e(0, 0, false, 1),
                e(1, 0, false, 90),
                e(0, 3, false, 40),
                e(0, 2, true, 40),
                e(0, 1, true, 90),
            ],
            ..Block::default()
        };
        let shapes = Shapes {
            positions: vec![(107_708_681, -6_918_506), (107_709_300, -6_918_100)],
            points: vec![(107_708_685, -6_918_500), (107_708_800, -6_918_400), (107_708_900, -6_918_600)],
            lines: vec![(0, 1), (1, 1), (1, 3), (0, 0), (0, 0)],
        };
        (table(), b, shapes)
    }

    fn table() -> Dictionary {
        Dictionary {
            ways: vec![Way::default()],
            rare: vec![0],
            access: vec![0],
            rules: vec![[0, 0, 7]],
            admins: vec![vec![], b"LU\0\0\0\0\0\0Luxembourg\0\0".to_vec()],
        }
    }

    /// Roads into cells of the same size, a larger and a much smaller one, across the date line, and to nowhere.
    #[test]
    fn neighbours_come_back() {
        let at = |x, y, level| cell::from_place(x, y, level).unwrap();
        let own = at(1023, 300, 10);
        let cells = [at(1022, 300, 10), 0, at(0, 300, 10), at(511, 149, 9), at(1 << 20, 301 << 11, 21)];
        let to = [0, 1, 2, 0, 3, 4, 0, 2];
        let rank = [2, 0, 1, 0, 0, 0, 1, 0];
        let count = to.len() as u32;
        let edge = |k| Edge { to: BORDER | k, ..Edge::default() };
        let border = |k: u32| Border { cell: cells[to[k as usize]], rank: rank[k as usize], edge: k };
        let mut b = Block {
            key: own,
            nodes: vec![Node { count, ..Node::default() }],
            edges: (0..count).map(edge).collect(),
            border: (0..count).map(border).collect(),
            // one rule from the table, two that it doesn't have
            longer: [1, 0, 2, 1]
                .into_iter()
                .zip(0..)
                .map(|(rule, edge)| Longer { backwards: false, edge, slots: vec![1, 0], rule })
                .collect(),
            extra_rules: vec![[1 << 46, 5 << 60, 4], [u64::MAX, 0, 9]],
<<<<<<< HEAD
=======
            // both a street's pieces have the first two, the last ones are by the hour and as large as it goes
            limits: [(0, 66, 190), (1, 66, 190), (1, 65, 350), (7, 71, 1 << 40 | 5), (7, 3, u32::MAX.into())]
                .map(|(edge, kind, value)| Limit { edge, kind, value })
                .to_vec(),
>>>>>>> t3/search-small-tables
            ..Block::default()
        };
        let d = table();
        let mut c = Counter::new(CONTEXTS);
        d.count(&mut c);
        super::count(&d, &mut b, &mut c).unwrap();
        let t = Tables::train(&c);
        assert!(shared_from_bytes(&shared_to_bytes(&d, &t)).is_some_and(|x| x.0 == d));
        let bytes = encode(&d, &t, &mut b).unwrap();
        assert_eq!(decode(&d, &t, own, &bytes).as_ref(), Ok(&b));
        assert_eq!(b.crossing(cells[0], 1), Some((0, 6)));
        assert_eq!(b.crossing(cells[0], 3), None);
        // damaged bytes are an error or another block, never a panic
        for k in 0..bytes.len() * 8 {
            let mut bad = bytes.clone();
            bad[k / 8] ^= 1 << (k % 8);
            _ = decode(&d, &t, own, &bad);
        }
    }

    #[test]
    fn loops_come_back() {
        let (d, mut b, mut s) = loops();
        let mut c = Counter::new(CONTEXTS);
        count(&d, &mut b, &mut c).unwrap();
        let t = Tables::train(&c);
        let bytes = encode(&d, &t, &mut b).unwrap();
        assert_eq!(decode(&d, &t, 0, &bytes).as_ref(), Ok(&b));
        let mut c = Counter::new(shapes::CONTEXTS);
        shapes::count(&b, &mut s, &mut c).unwrap();
        let t = Tables::train(&c);
        let bytes = shapes::encode(&b, &t, &mut s).unwrap();
        assert_eq!(shapes::decode(&b, &t, &bytes), Ok(s));
    }
}
