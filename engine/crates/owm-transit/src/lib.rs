//! Connections by public transport, worked out on the device.
//!
//! The stops are cut into a binary tree of cells. For each cell the builder worked out which stops of
//! which lines are needed by people who only pass through it, per level of the tree ([`CellBlock`]). A
//! question reads the blocks around its ends in full and of every other cell what passing through
//! needs: 1 + depth blocks per end ([`keys`]), all known in advance. From those and the delays
//! ([`Live`]) it makes a small network of one or two days ([`Net`]) and searches all of it ([`Search`]).

pub mod ask;
mod block;
mod lines;
mod live;
mod net;
mod query;
mod rides;
mod search;
pub mod stops;

pub use block::{CellBlock, Column, Line, Profiles, Trip, Walk, key, keys};
pub use lines::{EXTRA, LINES, LineBlock, Part};
pub use live::{Change, Live, MAX_AGE, Platform, Step};
pub use net::{Chain, Name, Net, Window};
pub use query::{
    AROUND, Answer, CELLS, Days, INFO, Journey, LINE_BLOCKS, Leg, Near, ON_THE_WAY, Query, SOON, STOP_BLOCKS,
    Timetable, When,
};
pub use rides::{Call, Departure, TripView};
pub use search::{Ends, Found, INF, RIDES, Ride, Search, Work};
