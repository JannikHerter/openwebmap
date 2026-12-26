//! Vector map tiles in little more than half the bytes of gzipped MVT, and back.
//!
//! The tiles are those of the Protomaps basemap (its nine layers, 4096 units to a side). A tile is taken apart into what
//! it says, and each part is coded by what the tiles have in common and what is known of this tile so far
//! ([`walk`]), with models that adapt to the tile ([`rans`]). What tiles have in common is in the [`Tables`], trained
//! once per archive and zoom; without the very same tables a tile can't be read.
//!
//! **What comes back** ([`decode`] after [`encode`]): the same layers, the same features in the same order, with the same
//! ids, the same geometry command by command, and the same attributes, each value with its type and every bit.
//! **What may differ**, because it says nothing: the order of a feature's attributes (now by name), the order of a
//! layer's lists of keys and values, entries in them that no feature uses or that are there twice, and how the
//! bytes are arranged (order of fields, defaults that are written or not, numbers longer than needed).
//! A tile with anything else, such as an unknown layer or field, is refused by [`encode`]. [`plain`] stores it as it is.
//!
//! No IO, and no trust in the bytes: damaged ones give an error (a [`checksum`] ends every tile; 1 of 65,536 passes it),
//! never a panic, and ones made on purpose can't claim more memory than the limits in `tile.rs` allow (the worst took
//! 165 MB).

mod contexts;
mod geometry;
mod known;
mod mvt;
mod places;
mod rans;
mod tables;
mod tile;
mod walk;

pub use tables::Tables;

/// An encoded tile never starts like this: the MVT follows as it is.
const PLAIN: [u8; 2] = [0, 0];

/// Encodes a tile (MVT, not compressed). `Err` says what the format can't hold.
pub fn encode(tables: &Tables, mvt: &[u8]) -> Result<Vec<u8>, &'static str> {
    let tile = mvt::read(mvt, &tables.dictionary, &tables.index)?;
    let c = rans::Encoder::new(&tables.models);
    let (_, c) = walk::walk(c, &tables.dictionary, &tile, &mut known::Known::default())?;
    Ok(sealed(c.finish()))
}

/// Any bytes in a form that [`decode`] gives back as they are.
pub fn plain(mvt: &[u8]) -> Vec<u8> {
    sealed([&PLAIN, mvt].concat())
}

fn sealed(mut bytes: Vec<u8>) -> Vec<u8> {
    bytes.extend(checksum(&bytes));
    bytes
}

/// What ends a tile: CRC-16 (CCITT) of the bytes before it. It sees every single wrong bit.
pub fn checksum(bytes: &[u8]) -> [u8; 2] {
    let sum = bytes.iter().fold(u16::MAX, |sum, &b| {
        let mut s = sum.swap_bytes() ^ u16::from(b);
        s ^= (s & 0xff) >> 4;
        s ^= s << 12;
        s ^ (s & 0xff) << 5
    });
    sum.to_be_bytes()
}

/// The tile in MVT. For many tiles a [`Decoder`] is faster.
pub fn decode(tables: &Tables, bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    Decoder::new(tables).decode(bytes)
}

/// Decodes tiles one after the other and keeps its memory.
pub struct Decoder<'t> {
    tables: &'t Tables,
    models: Vec<rans::Model>,
    known: known::Known,
}

impl<'t> Decoder<'t> {
    pub fn new(tables: &'t Tables) -> Self {
        Decoder { tables, models: Vec::new(), known: known::Known::default() }
    }

    pub fn decode(&mut self, bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
        let (bytes, sum) = bytes.split_last_chunk().ok_or("damaged tile")?;
        if *sum != checksum(bytes) {
            return Err("damaged tile");
        }
        if let Some(mvt) = bytes.strip_prefix(&PLAIN) {
            return Ok(mvt.to_vec());
        }
        let c = rans::Decoder::new(&self.tables.models, &mut self.models, bytes);
        let none = tile::Tile::default();
        let (tile, c) = walk::walk(c, &self.tables.dictionary, &none, &mut self.known)?;
        if !c.finished() {
            return Err("damaged tile");
        }
        Ok(mvt::write(&tile, &self.tables.dictionary))
    }
}
