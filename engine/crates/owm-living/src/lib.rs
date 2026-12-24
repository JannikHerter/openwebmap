//! OpenWebMap's living map: OSM as a store of objects that takes OSM's minutely changes, and the map,
//! search and routing data made from it, updated in place instead of rebuilt.
//!
//! The rule everything follows: what is stored is a pure function of the current OSM data, never of how it
//! got there. So an updated store has to be equal to a new one, byte by byte, and `judge` checks that.

pub mod feature;
pub mod model;
pub mod schema;
