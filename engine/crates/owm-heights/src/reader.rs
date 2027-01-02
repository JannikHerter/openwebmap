//! Tiles of any zoom from the blocks of an [`owm_store::Store`].
//!
//! | Section | Key | Block |
//! |---|---|---|
//! | `tables` | 0 | the tables of all kinds of planes ([`tables`]) |
//! | `samples` | tile of zoom 11 | GLO-30 ([`crate::block`]) |
//! | `pixels` | tile of zoom 11 | zoom 12 of finer models |
//! | `zooms` | tile of zoom z - 1 | tiles of zoom z (1 to 10), those that aren't made from the zoom below |
//!
//! Zoom 9 and every second one above are enough: a missing one is made from the block with the zoom below.
//! (All of zoom 1 has to be there, for zoom 0.)

use std::cell::{Cell as Flag, RefCell};
use std::rc::Rc;

use owm_store::{Codec, Dataset, Kind, Root, Stop, Store, cell};

use crate::block::{self, Pixels};
use crate::place::{Places, SIDE, Shape, ZOOM};
use crate::plane::SMALL;
use crate::tables::{self, Tables};
use crate::tile::{self, SIZE};

/// The sections of a pack, and how they are stored. (A reader that took another codec could be made to unpack
/// 64 MB from a few bytes, for each block of a tile.)
pub const SECTIONS: [(&str, Kind, Codec); 4] = [
    ("tables", Kind::Dense, Codec::Deflate),
    ("samples", Kind::Keyed, Codec::Raw),
    ("pixels", Kind::Keyed, Codec::Raw),
    ("zooms", Kind::Keyed, Codec::Raw),
];

/// West, south, east, north in degrees: there are no tiles beyond it. In the `meta` of `tables`, four i32 of 1e-7
/// degrees; packs from before 2027 have none.
pub fn bounds(root: &Root) -> Option<[f64; 4]> {
    let meta: [u8; 16] = root.section("tables")?.meta[..].try_into().ok()?;
    let (sides, _) = meta.as_chunks::<4>();
    Some(std::array::from_fn(|i| f64::from(i32::from_le_bytes(sides[i])) / 1e7))
}

/// The `meta` for [`bounds`]. Rounded inwards: a tile that only touches them isn't there.
pub fn bounds_to_bytes([west, south, east, north]: [f64; 4]) -> Vec<u8> {
    let low = |side: f64| (side * 1e7).ceil() as i32;
    let high = |side: f64| (side * 1e7).floor() as i32;
    [low(west), low(south), high(east), high(north)].map(i32::to_le_bytes).concat()
}

/// The largest zoom that has blocks in `zooms`.
pub const STORED_ZOOM: u32 = 10;

/// What a tile of zoom 12 was made from.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Source {
    /// Nothing is stored: the sea.
    Nothing,
    Samples,
    Pixels,
}

/// Pixels of zoom 12 of one tile of zoom 11.
pub struct Cell {
    /// As exact as they are stored: `SIDE` x `SIDE`.
    pixels: Vec<i32>,
    /// Of each quarter.
    sources: [Source; 4],
    /// Of pixels: which blocks of 16 x 16 have their steps already.
    done: Vec<bool>,
}

impl Cell {
    fn new(samples: Option<(Shape, Vec<i32>)>, pixels: Option<Pixels>) -> Cell {
        let mut cell = Cell { pixels: Vec::new(), sources: [Source::Nothing; 4], done: Vec::new() };
        if let Some((shape, pixels)) = samples {
            cell.pixels = pixels;
            cell.note(shape, Source::Samples);
        }
        cell.pixels.resize(SIDE * SIDE, 0);
        if let Some(Pixels { shape, heights, done }) = pixels {
            cell.done.resize((SIDE / SMALL).pow(2), false);
            for (y, row) in heights.chunks_exact(shape.width).enumerate() {
                cell.pixels[(shape.y + y) * SIDE + shape.x..][..shape.width].copy_from_slice(row);
            }
            for (y, row) in done.chunks_exact(shape.width / SMALL).enumerate() {
                cell.done[(shape.y / SMALL + y) * (SIDE / SMALL) + shape.x / SMALL..][..row.len()]
                    .copy_from_slice(row);
            }
            cell.note(shape, Source::Pixels);
        }
        cell
    }

    fn note(&mut self, shape: Shape, source: Source) {
        for (k, s) in self.sources.iter_mut().enumerate() {
            if shape.has(k % 2, k / 2) {
                *s = source;
            }
        }
    }

    fn is_empty(&self) -> bool {
        self.sources == [Source::Nothing; 4]
    }

    /// Of the tile of zoom 12 in this column and row (0 or 1).
    pub fn source(&self, column: usize, row: usize) -> Source {
        self.sources[row * 2 + column]
    }

    /// A tile of zoom 12 with the steps of today's archive.
    pub fn tile(&self, column: usize, row: usize) -> Vec<i32> {
        let (x0, y0) = (column * SIZE, row * SIZE);
        let at = |i: usize| ((y0 + i / SIZE) * SIDE, x0 + i % SIZE);
        let raw: Vec<i32> = (0..SIZE * SIZE).map(at).map(|(y, x)| self.pixels[y + x]).collect();
        match self.source(column, row) {
            Source::Nothing => raw,
            Source::Samples => tile::coarsen(&raw),
            Source::Pixels => {
                let done =
                    |i: usize| self.done[(y0 + i / SIZE) / SMALL * (SIDE / SMALL) + (x0 + i % SIZE) / SMALL];
                raw.iter().enumerate().map(|(i, &h)| if done(i) { h } else { tile::slope_step(h) }).collect()
            }
        }
    }

    /// Its tile of zoom 11.
    pub fn halved(&self) -> Vec<i32> {
        tile::halve(|x, y| self.pixels[y * SIDE + x])
    }
}

/// Cells to keep: a map asks for the four tiles of one within moments, and zoom 10 needs four of them.
const KEPT: usize = 4;

/// A cell and its place.
type Kept = ((u32, u32), Rc<Cell>);

/// Makes tiles from a data set.
pub struct Heights {
    data: Dataset,
    /// The packs' sections are ones that this reader knows.
    known: Flag<bool>,
    tables: RefCell<Option<Rc<Vec<Tables>>>>,
    kept: RefCell<Vec<Kept>>,
}

impl Heights {
    pub fn new(data: Dataset) -> Heights {
        Heights { data, known: Flag::new(false), tables: RefCell::default(), kept: RefCell::default() }
    }

    /// Looks at the version and the kind of each section, once.
    fn check(&self, store: &Store) -> Result<(), Stop> {
        if self.known.get() {
            return Ok(());
        }
        // (asks for all before the first ?)
        let roots: Vec<_> = self.data.0.iter().map(|&id| store.root(id)).collect();
        for root in roots {
            let root = root?;
            for (name, kind, codec) in SECTIONS {
                let known = |s: &owm_store::Section| {
                    s.version == crate::VERSION && s.kind == kind && s.codec == codec
                };
                if !root.section(name).is_none_or(known) {
                    return Err(Stop::Damaged);
                }
            }
        }
        self.known.set(true);
        Ok(())
    }

    /// How planes of each kind are coded.
    pub fn tables(&self, store: &Store) -> Result<Rc<Vec<Tables>>, Stop> {
        if let Some(t) = &*self.tables.borrow() {
            return Ok(t.clone());
        }
        self.check(store)?;
        let bytes = store.block(&self.data, "tables", 0)?.ok_or(Stop::Damaged)?;
        let all = Rc::new(tables::from_bytes(&bytes).ok_or(Stop::Damaged)?);
        *self.tables.borrow_mut() = Some(all.clone());
        Ok(all)
    }

    /// The pixels of zoom 12 in a tile of zoom 11.
    pub fn cell(&self, store: &Store, x: u32, y: u32) -> Result<Rc<Cell>, Stop> {
        if let Some((_, c)) = self.kept.borrow().iter().find(|(key, _)| *key == (x, y)) {
            return Ok(c.clone());
        }
        let key = cell::from_place(x, y, ZOOM).ok_or(Stop::Damaged)?;
        self.check(store)?;
        // (all three before the first ? is one trip)
        let blocks = ["samples", "pixels"].map(|s| store.block(&self.data, s, key));
        let tables = self.tables(store)?;
        let [samples, pixels] = blocks;
        let (samples, pixels) = (samples?, pixels?);
        let samples = samples.map(|b| block::samples(&b, &tables, &Places::new(x, y)).ok_or(Stop::Damaged));
        let pixels = pixels.map(|b| block::pixels(&b, &tables).ok_or(Stop::Damaged));
        let cell = Rc::new(Cell::new(samples.transpose()?, pixels.transpose()?));
        let mut kept = self.kept.borrow_mut();
        if kept.len() >= KEPT {
            kept.remove(0);
        }
        kept.push(((x, y), cell.clone()));
        Ok(cell)
    }

    /// The heights of a tile, `SIZE` x `SIZE`; `None` where there are none (the sea, or a tile that isn't in the
    /// data). Needs up to 30 MB, the cells kept included and the blocks in the store not (measured, a tile of zoom
    /// 10 from four cells that have both kinds of blocks); damaged blocks don't need more.
    pub fn tile(&self, store: &Store, zoom: u32, x: u32, y: u32) -> Result<Option<Vec<i32>>, Stop> {
        if zoom > ZOOM + 1 || u64::from(x.max(y)) >> zoom > 0 {
            return Ok(None);
        }
        let (column, row) = (x as usize % 2, y as usize % 2);
        if zoom > ZOOM {
            let cell = self.cell(store, x / 2, y / 2)?;
            return Ok((cell.source(column, row) != Source::Nothing).then(|| cell.tile(column, row)));
        }
        if zoom == ZOOM {
            let cell = self.cell(store, x, y)?;
            return Ok((!cell.is_empty()).then(|| cell.halved()));
        }
        if zoom > 0
            && let Some((shape, heights)) = self.stored(store, zoom, x / 2, y / 2)?
            && shape.has(column, row)
        {
            let (x0, y0) = (column * SIZE - shape.x, row * SIZE - shape.y);
            let row = |y: usize| &heights[(y0 + y) * shape.width + x0..][..SIZE];
            return Ok(Some((0..SIZE).flat_map(row).copied().collect()));
        }
        if zoom == STORED_ZOOM {
            let places = [(0, 0), (1, 0), (0, 1), (1, 1)].map(|(a, b)| (2 * x + a, 2 * y + b));
            // (asks for all four before the first ?)
            let cells = places.map(|(x, y)| self.cell(store, x, y));
            let mut quarters = Vec::with_capacity(4);
            for cell in cells {
                let cell = cell?;
                quarters.push((!cell.is_empty()).then(|| cell.halved()));
            }
            let at = |x: usize, y: usize| {
                let quarter = &quarters[y / SIZE * 2 + x / SIZE];
                quarter.as_ref().map_or(0, |q| q[y % SIZE * SIZE + x % SIZE])
            };
            return Ok(quarters.iter().any(Option::is_some).then(|| tile::halve(at)));
        }
        // the tiles of the zoom below are one block
        Ok(self.stored(store, zoom + 1, x, y)?.map(|(shape, heights)| tile::halve_part(shape, &heights)))
    }

    /// The tiles of a zoom that are stored as such, in a tile of the zoom before.
    fn stored(&self, store: &Store, zoom: u32, x: u32, y: u32) -> Result<Option<(Shape, Vec<i32>)>, Stop> {
        let key = cell::from_place(x, y, zoom - 1).ok_or(Stop::Damaged)?;
        self.check(store)?;
        let block = store.block(&self.data, "zooms", key);
        let tables = self.tables(store)?;
        let Some(bytes) = block? else { return Ok(None) };
        let pixels = block::pixels(&bytes, &tables).ok_or(Stop::Damaged)?;
        Ok(Some((pixels.shape, pixels.heights)))
    }
}
