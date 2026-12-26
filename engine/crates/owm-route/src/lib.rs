//! Routes on the engine's road graph (`owm-graph`): who travels ([`vehicle`]), what a car
//! ([`cost`]) or a cyclist ([`bike`]) pays, what a driver may do ([`states`]),
//! the files ([`files`], read by [`data`]) and the questions ([`snap`], [`route`], as the apps ask them [`ask`]).

pub mod ask;
pub mod bike;
pub mod cost;
pub mod data;
pub mod fast;
pub mod files;
pub mod route;
pub mod snap;
pub mod states;
pub mod vehicle;
