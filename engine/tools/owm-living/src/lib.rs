//! OpenWebMap's living map: OSM as a store of objects that takes OSM's minutely changes, and the map,
//! search and routing data made from it, updated in place instead of rebuilt.
//!
//! The rule everything follows: what is stored is a pure function of the current OSM data, never of how it
//! got there. So an updated store has to be equal to a new one, byte by byte, and `owm-living compare` checks that.

pub mod apply;
pub mod base;
pub mod blocks;
pub mod build;
pub mod bytes;
pub mod cell;
pub mod dirty;
pub mod draw;
pub mod far;
pub mod feature;
pub mod follow;
pub mod geometry;
pub mod kv;
pub mod lines;
pub mod model;
pub mod mvt;
pub mod osc;
pub mod parts;
pub mod pbf;
pub mod places;
pub mod pmtiles;
pub mod region;
pub mod schema;
pub mod sorter;
pub mod store;
pub mod threads;
pub mod tile;
pub mod tiles;
