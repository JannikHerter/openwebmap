//! The road graph of the engine, in blocks of a few hundred junctions that are decoded one at a time.
//!
//! What a block doesn't store:
//! - **the second direction of a road**: both directions are one record;
//! - **where a road leads**: junctions are numbered by a depth-first walk along the roads, so a road to a new
//!   junction always leads to the next number;
//! - **what a way's roads have in common** (class, speed, surface, access …): an index into a table of the
//!   combinations that exist, and mostly just "as the road before";
//! - **what follows from the rest**: turn types, stop impacts, dead ends ([`turns`]).
//!
//! The rest is coded with tables of how often each value occurs ([`rans`]), trained once per data set and
//! stored next to the blocks. No IO: the host brings the bytes of a block.

/// Of the bytes in all sections, as a pack notes it per section: a reader that knows another one can't read them.
<<<<<<< HEAD
pub const VERSION: u16 = 2;
=======
pub const VERSION: u16 = 3;
>>>>>>> t3/search-small-tables

pub mod angles;
pub mod block;
pub mod car;
pub mod guide;
pub mod rans;
pub mod search;
pub mod shapes;
pub mod turns;
