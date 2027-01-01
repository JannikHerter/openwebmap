//! Makes a pack of heights ([`owm_heights`]) from the files of GLO-30 and an archive of Mapterhorn's terrain tiles,
//! and checks it against the published tiles.
//!
//! Which source a tile of zoom 12 has isn't in the archive, and how exact the national ones are to be is a decision:
//! both come with a list ([`plan::National`]). All other land is taken to be GLO-30's.

pub mod build;
pub mod check;
pub mod glo;
pub mod plan;
pub mod published;
pub mod train;
mod work;

use openwebmap_tiles::convert::Result;
use owm_heights::METRE;
use owm_heights::tables::{self, Rule, Tables};
use std::path::Path;

/// Kinds of planes, by the number of their tables: samples of GLO-30.
pub const SAMPLES: u8 = 0;
/// National pixels: flat blocks as in today's archive, the others in steps of 1.5 and 2 m.
pub const STEPS: u8 = 1;
/// National pixels as in today's archive.
pub const EXACT: u8 = 2;
/// Whole metres: the tiles of the zooms above 12 that can't be made from others.
pub const ZOOMS: u8 = 3;

const fn grid(quarters: i32) -> Rule {
    Rule::Grid { step: quarters * METRE / 4, offset: 0 }
}
const fn loose(quarters: i32) -> Rule {
    Rule::Loose { step: quarters * METRE / 4 }
}
/// By kind and by how steep a block is: the steeper, the less a height says.
pub const RULES: [[Rule; 4]; 4] = [
    [Rule::Contour, grid(6), grid(8), grid(16)],
    [Rule::Contour, loose(6), loose(8), loose(8)],
    [Rule::Contour, Rule::Grid { step: METRE, offset: -METRE / 4 }, Rule::Contour, Rule::Contour],
    [grid(4); 4],
];

/// The tables that `train` wrote.
pub fn read_tables(path: &Path) -> Result<Vec<Tables>> {
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let tables = tables::from_bytes(&bytes).filter(|t| t.iter().map(|t| t.rules).eq(RULES));
    tables.ok_or_else(|| format!("{}: not tables of this version", path.display()).into())
}
