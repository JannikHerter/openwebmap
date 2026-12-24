//! Builds a hierarchy over a graph with turns: the order ([`dissect`]), the hierarchy ([`cch`]), its weights and
//! queries ([`hierarchy`]) and how it is cut into cells and blocks ([`cells`], [`layout`]).

pub mod cch;
pub mod cells;
pub mod dissect;
pub mod hierarchy;
pub mod layout;
pub mod util;
