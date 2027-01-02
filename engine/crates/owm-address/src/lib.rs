//! Which street, town, municipality and postcode everything in OpenStreetMap belongs to.
//!
//! The idea: millions of objects in OSM state their own address. Each is a witness for what lies near it. So a shop
//! without an address asks the house it is in, a road asks the houses that name it, and only where nobody has
//! said anything do distances to roads and village signs decide.
//!
//! Every rule here comes from OSM's data, OSM's wiki, an official register or an experiment, and `docs/address-rules.md`
//! says which. Nothing in this crate was taken from another geocoder's code.
//!
//! An answer depends on the object, on the borders around it and on what lies within a fixed distance, and on nothing
//! else. That is what lets a change to OSM be worked in by asking again about the objects near it.

pub mod answer;
pub mod change;
pub mod country;
pub mod evidence;
pub mod geo;
pub mod importance;
pub mod interpolation;
pub mod names;
pub mod postcodes;
pub mod reach;
pub mod thing;

pub use answer::{Answer, Named, Street};
pub use evidence::Evidence;
