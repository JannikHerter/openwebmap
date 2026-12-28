//! What planes of one kind have in common, trained once and stored next to them: how heights are rounded, how
//! they are predicted, and what the entropy coder starts with.

use crate::METRE;
use crate::plane::{CONTEXTS, INPUTS, SETS};
use crate::rans::{Model, Starts};

/// How heights are rounded in the blocks of a class.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rule {
    /// Multiples of a step, plus an offset. The same height gives the same value in every plane.
    Grid { step: i32, offset: i32 },
    /// The difference to the prediction, in steps: no height is off by more than half a step.
    Loose { step: i32 },
    /// The steps of flat land in [`crate::tile::flat_step`].
    Contour,
}

/// A quarter of a metre to 8 m. (The limits of [`crate::plane`]'s divisions; a test there tries all of them.)
pub(crate) const STEPS: std::ops::RangeInclusive<i32> = METRE / 4..=8 * METRE;

impl Rule {
    pub(crate) fn step(self) -> i32 {
        match self {
            Rule::Grid { step, .. } | Rule::Loose { step } => step,
            Rule::Contour => METRE,
        }
    }

    fn to_bytes(self) -> [u8; 5] {
        let (kind, step, offset) = match self {
            Rule::Grid { step, offset } => (0, step, offset),
            Rule::Loose { step } => (1, step, 0),
            Rule::Contour => (2, METRE, 0),
        };
        let ([a, b], [c, d]) = ((step as u16).to_le_bytes(), (offset as i16).to_le_bytes());
        [kind, a, b, c, d]
    }

    fn from_bytes([kind, a, b, c, d]: [u8; 5]) -> Option<Rule> {
        let step = i32::from(u16::from_le_bytes([a, b]));
        let offset = i32::from(i16::from_le_bytes([c, d]));
        let fits = STEPS.contains(&step) && offset.abs() < step;
        match kind {
            0 if fits => Some(Rule::Grid { step, offset }),
            1 if fits => Some(Rule::Loose { step }),
            2 => Some(Rule::Contour),
            _ => None,
        }
    }
}

/// Weights of the neighbours, in 1 / 8192.
pub type Weights = [i16; INPUTS];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tables {
    /// By class: 0 is flat, 3 is steep.
    pub rules: [Rule; 4],
    pub(crate) weights: [Weights; SETS],
    pub(crate) models: Vec<Model>,
}

/// Bytes of the rules, and of a model: its rate and 15 starts (the first one is always 0).
const RULES: usize = 4 * 5;
const MODEL: usize = 1 + 15 * 2;
/// Bytes of one kind's tables.
const SIZE: usize = RULES + SETS * INPUTS * 2 + CONTEXTS * MODEL;
/// The tables of a pack are one block. A block of heights names its own with four bits.
const KINDS: usize = 16;

impl Tables {
    /// Whether planes have to say the class of their blocks.
    pub(crate) fn classes(&self) -> bool {
        self.rules.iter().any(|r| *r != self.rules[0])
    }

    fn put(&self, out: &mut Vec<u8>) {
        out.extend(self.rules.iter().flat_map(|r| r.to_bytes()));
        out.extend(self.weights.iter().flatten().flat_map(|w| w.to_le_bytes()));
        for m in &self.models {
            out.push(m.rate);
            out.extend(m.starts[1..].iter().flat_map(|s| s.to_le_bytes()));
        }
    }

    fn take(bytes: &[u8]) -> Option<Tables> {
        let (rules, rest) = bytes.split_at_checked(RULES)?;
        let (weights, models) = rest.split_at_checked(SETS * INPUTS * 2)?;
        let rule = |k: usize| Rule::from_bytes(std::array::from_fn(|i| rules[k * 5 + i]));
        let rules = [rule(0)?, rule(1)?, rule(2)?, rule(3)?];
        let number = |b: &[u8], i: usize| i16::from_le_bytes([b[2 * i], b[2 * i + 1]]);
        let weights = std::array::from_fn(|s| std::array::from_fn(|i| number(weights, s * INPUTS + i)));
        let model = |b: &[u8; MODEL]| {
            let starts: Starts = std::array::from_fn(|i| if i == 0 { 0 } else { number(&b[1..], i - 1) });
            Some(Model { starts, rate: b[0] }).filter(Model::sound)
        };
        let models = models.as_chunks().0.iter().map(model).collect::<Option<Vec<Model>>>()?;
        (models.len() == CONTEXTS).then_some(Tables { rules, weights, models })
    }
}

/// The tables of all kinds as one block.
pub fn to_bytes(all: &[Tables]) -> Vec<u8> {
    let mut out = Vec::with_capacity(all.len() * SIZE);
    all.iter().for_each(|t| t.put(&mut out));
    out
}

/// `None` if they are damaged.
pub fn from_bytes(bytes: &[u8]) -> Option<Vec<Tables>> {
    let (kinds, rest) = bytes.as_chunks::<SIZE>();
    let fits = rest.is_empty() && (1..=KINDS).contains(&kinds.len());
    fits.then(|| kinds.iter().map(|b| Tables::take(b)).collect())?
}
