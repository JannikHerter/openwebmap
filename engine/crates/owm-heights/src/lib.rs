//! Heights, stored once and near the resolution of their source, and the terrain tiles made from them.
//!
//! - Where only the Copernicus model GLO-30 is known, a cell has its **samples** (one per 1 to 10 seconds of arc).
//!   Zoom 12 is drawn from them with a cubic B-spline ([`spline`]).
//! - Where a finer national model is, a cell has the **pixels of zoom 12**: exactly those of today's terrain
//!   archive, or in coarser steps where the land is steep.
//! - Zooms 11 and 10 are means of 2 x 2 pixels of the zoom below ([`tile::halve`]). Zoom 9 and every second one
//!   above are stored, as is 10 where four cells of pixels would have to be read, and what isn't such a mean.
//!
//! All three are planes of numbers in one code ([`plane`]): predicted from the neighbours, what remains goes
//! through an entropy coder ([`rans`]). Reading needs whole numbers only, so a phone, a browser and a server
//! make the same tile. No IO, clock or threads: the host brings the bytes ([`owm_store`]).
//!
//! **Damaged or hostile bytes** give an error or other heights, never a panic. What a block unpacks to follows from
//! its place, not from its bytes, so they can't ask for memory either ([`reader::Heights::tile`]).

pub mod block;
pub mod place;
mod plane;
mod rans;
pub mod reader;
mod spline;
pub mod tables;
pub mod tile;
#[cfg(feature = "write")]
pub mod train;

#[cfg(feature = "write")]
pub use plane::Raw;
pub use plane::{Frame, SMALL};

/// Heights are whole numbers of sixteenths of a metre.
pub const METRE: i32 = 16;

/// No height is further from the sea than this, up or down: what the Terrarium encoding of terrain tiles holds.
pub const MOST: i32 = 32767 * METRE;

/// Of the bytes in all sections, as a pack notes it per section: a reader that knows another one can't read them.
pub const VERSION: u16 = 1;
