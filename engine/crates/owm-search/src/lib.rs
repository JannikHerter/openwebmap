//! The search of OpenWebMap: Photon's `/api` and `/reverse` over an [`Index`].
//!
//! The ranking (`search.rs`, `rerank.rs`), how a query is read (`countries.rs`, `text.rs`,
//! `translit.rs`) and the answers (`api.rs`, `format.rs`) are here once. What they read is a
//! trait: the server's geocoder answers it from tantivy and memory maps (apps/geocoder), a
//! browser or a phone from a static pack read in small ranges.
//!
//! An index may answer [`Stop::Miss`]: something still has to be loaded. The search then goes on
//! with its other questions, so that everything it knows it needs is loaded at once, and is
//! called again.

mod angle;
pub mod api;
pub mod countries;
pub mod format;
pub mod index;
mod json;
pub mod kinds;
pub mod model;
pub mod pack;
pub mod rerank;
pub mod search;
mod sight;
pub mod sorted;
pub mod text;
mod town;
pub mod translit;
mod unicode;
pub mod weights;

pub use index::{Answer, Index};
pub use owm_store::Stop;
use owm_store::{map, sort};
