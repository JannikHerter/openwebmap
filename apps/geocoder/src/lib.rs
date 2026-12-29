//! The geocoder's parts, for its program (main.rs) and for tools that read its index. How places are ranked, how a query is read and what an answer
//! looks like is in `owm_search` (engine/crates/owm-search), which the apps share.

pub mod ahead;
pub mod along;
pub mod at_least;
pub mod batches;
pub mod brand;
pub mod build;
pub mod conflate;
pub mod deadline;
pub mod dump;
#[cfg(test)]
mod e2e_tests;
pub mod engine;
pub mod extsort;
mod facilities;
pub mod index;
pub mod keep;
pub mod limits;
pub mod names;
pub mod offline;
pub mod query;
pub mod scratch;
pub mod server;
pub mod store;
pub mod streets;
pub mod venues;
pub mod wire;
pub mod words;

pub(crate) use owm_search::{countries, format, search, text, translit};
