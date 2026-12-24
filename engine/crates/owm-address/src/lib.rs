//! Which street, town, municipality and postcode everything in OpenStreetMap belongs to.
//!
//! Every rule here comes from OSM's data, OSM's wiki, an official register or an experiment, and `docs/address-rules.md`
//! says which. Nothing in this crate was taken from another geocoder's code.
//!
//! An answer depends on the object, on the borders around it and on what lies within a fixed distance, and on nothing
//! else. That is what lets a change to OSM be worked in by asking again about the objects near it.

pub mod geo;
pub mod thing;
