//! Packs: immutable files of numbered or keyed blocks, read a few blocks at a time.
//!
//! A [`Store`] never reads anything itself. Code that needs a block asks for it; if it isn't
//! there, the store notes the byte range and answers [`Stop::Miss`]. The host (a browser's
//! worker, an app, a server) loads the noted ranges, all at once, gives them to
//! [`Store::provide`] and calls again. So the same code runs over HTTP ranges, over a file
//! saved on the phone and over a memory map, and a test can count bytes and round trips.
//!
//! The layout of a pack is in `pack.rs`.

mod bytes;
pub mod cell;
mod crc;
mod job;
pub mod map;
mod pack;
mod patch;
pub mod sort;
mod store;
#[cfg(feature = "write")]
mod write;

pub use bytes::{Reader, put_varint, unzigzag, zigzag};
pub use crc::crc32;
pub use job::{Job, Step, Traffic, drive, retry};
pub use pack::{Codec, Kind, Link, PAGE, Root, SHEET, Section, TRAILER, Trailer};
pub use store::{Block, Dataset, PackId, Range, Stop, Store, merge, unpack};
#[cfg(feature = "write")]
pub use write::{Built, PackWriter};
