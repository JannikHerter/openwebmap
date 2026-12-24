//! The search's index as a static file: a pack (owm-store) that is read a few blocks at a time,
//! on the user's device. `tools/search-pack` writes it from the server's index.
//!
//! What it is built around: a round trip costs more than some kilobytes, so
//!
//! - a place stands whole wherever it is found, under each word of its names. A list of ids
//!   would need another round trip for the names, and sixty blocks for sixty places. The other
//!   words of the query are compared with the place itself, so one list of the rarest word is
//!   enough, however common the others are.
//! - blocks know where the blocks below them are (`Link`), so there is no directory to load.
//!
//! | section  | what | loaded |
//! |---|---|---|
//! | `search` | its `meta`: names of countries, key=value table, areas, first words of the pages | with the root |
//! | `pages`  | the entries of the tree (`tree.rs`) and the words of addresses (`words.rs`) | per word |
//! | `tree`   | places by word, the best known first | per letter |
//! | `areas`  | places by area and word (`area.rs`) | around the map, and in a town the query names |
//! | `houses` | house numbers by street (`houses.rs`) | for the streets found |
//!
//! It isn't the server's index in another form: of a word that very many places have it knows
//! the best known ones, those around the map, and those in the towns the query names.

pub mod area;
pub mod houses;
pub mod place;
pub mod slips;
pub mod tree;
pub mod words;

pub const VERSION: u16 = 4;

/// A way to write a word of the query: the word's number, how it is written, whether it may
/// go on.
type Form<'a> = (usize, &'a str, bool);
