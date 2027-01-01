//! The blocks of a pack: what is stored for a cell.
//!
//! ```text
//! u8            quarters of the cell it covers (bits 0-3), number of its tables (bits 4-7)
//! planes        samples: one per part, each with its length before it if another follows; pixels: one
//! ```

use crate::place::{Part, Places, SIDE, Shape};
use crate::plane::{self, Frame, Plane, SMALL};
use crate::tables::{Rule, Tables};
use crate::{METRE, MOST, spline};
use owm_store::Reader;

/// A block without its first byte.
fn open<'a, 't>(bytes: &'a [u8], tables: &'t [Tables]) -> Option<(Shape, &'t Tables, &'a [u8])> {
    let (&first, rest) = bytes.split_first()?;
    let shape = Shape::around(first & 15).filter(|s| s.quarters() == first & 15)?;
    Some((shape, tables.get(usize::from(first >> 4))?, rest))
}

/// A rectangle of samples has classes on the grid of all samples.
fn frame(part: &Part) -> Frame {
    let into = |v: i32| v.rem_euclid(SMALL as i32) as usize;
    Frame { width: part.width, height: part.height, left: into(part.first_column), top: into(part.first_row) }
}

/// The planes of a block of samples, north to south.
fn planes(bytes: &[u8], tables: &Tables, parts: &[Part]) -> Option<Vec<Plane>> {
    let mut r = Reader(bytes);
    let mut out = Vec::with_capacity(parts.len());
    for (k, part) in parts.iter().enumerate() {
        let length = if k + 1 < parts.len() { r.count()? } else { r.0.len() };
        out.push(plane::decode(r.take(length)?, tables, frame(part))?);
    }
    Some(out)
}

/// Draws a block of samples: the shape it covers, and in it pixels of zoom 12 in half metres, `SIDE` a row.
pub(crate) fn samples(bytes: &[u8], tables: &[Tables], places: &Places) -> Option<(Shape, Vec<i32>)> {
    let (shape, tables, rest) = open(bytes, tables)?;
    let mut pixels = vec![0; SIDE * SIDE];
    let parts = places.parts(shape);
    for (part, plane) in parts.iter().zip(planes(rest, tables, &parts)?) {
        spline::draw(&plane.heights, part, shape, places, &mut pixels);
    }
    // to the nearest half metre
    const HALF: i32 = spline::METRE / 2;
    let round = |p: i32| p.wrapping_add(HALF / 2).div_euclid(HALF).wrapping_mul(METRE / 2);
    pixels.iter_mut().for_each(|p| *p = round(*p).clamp(-MOST, MOST));
    Some((shape, pixels))
}

/// Pixels of a cell as they are stored.
pub(crate) struct Pixels {
    pub shape: Shape,
    /// Of just that shape, smoothed where their steps are coarse.
    pub heights: Vec<i32>,
    /// Which blocks of 16 x 16 have the steps of today's archive already.
    pub done: Vec<bool>,
}

pub(crate) fn pixels(bytes: &[u8], tables: &[Tables]) -> Option<Pixels> {
    let (shape, tables, rest) = open(bytes, tables)?;
    let frame = Frame::new(shape.width, shape.height);
    let mut plane = plane::decode(rest, tables, frame)?;
    plane::smooth(&mut plane, tables, frame);
    let loose = |class: &u8| matches!(tables.rules[usize::from(class & 3)], Rule::Loose { .. });
    Some(Pixels { shape, heights: plane.heights, done: plane.classes.iter().map(|c| !loose(c)).collect() })
}

#[cfg(feature = "write")]
pub mod write {
    //! Making blocks. Each is read again before it is given out.

    use std::ops::Range;

    use super::*;
    use crate::place::columns;
    use crate::plane::Raw;
    use crate::tile;

    /// The planes of samples a shape needs. `at` gives heights by row (from the north pole), column (from
    /// 180 W; may be outside of 0..360 degrees) and the columns per degree wanted: near 50, 60 … degrees also
    /// for rows that have others.
    ///
    /// Where two sources meet, each with errors of its own, a border could show as a line. Blocks of samples
    /// for which `careful(rows, columns, columns per degree)` holds, and those where the grid changes, get
    /// the steps of flat land. It has to give the same answer in every cell that has the block.
    pub fn sample_planes(
        places: &Places,
        shape: Shape,
        at: impl Fn(i32, i32, i32) -> i32,
        careful: impl Fn(Range<i32>, Range<i32>, i32) -> bool,
    ) -> Vec<Raw> {
        let plane = |part: &Part| {
            let at = |x: i32, y: i32| at(part.first_row + y, part.first_column + x, part.per_degree);
            // (their distance is near 31 m in both directions, by the choice of the columns)
            let frame = frame(part);
            let mut classes = plane::slopes(frame, 494, at);
            const SIZE: i32 = SMALL as i32;
            for (k, class) in classes.iter_mut().enumerate() {
                let (row, column) = ((k / frame.blocks().0) as i32, (k % frame.blocks().0) as i32);
                let row = part.first_row - frame.top as i32 + row * SIZE;
                let column = part.first_column - frame.left as i32 + column * SIZE;
                let other_grid = columns(row - 4) != columns(row + SIZE + 4);
                if other_grid || careful(row..row + SIZE, column..column + SIZE, part.per_degree) {
                    *class = 0;
                }
            }
            let places = (0..part.height).flat_map(|y| (0..part.width).map(move |x| (x as i32, y as i32)));
            Raw { heights: places.map(|(x, y)| at(x, y)).collect(), classes, frame }
        };
        places.parts(shape).iter().map(plane).collect()
    }

    /// A block of samples, from the planes of [`sample_planes`].
    pub fn samples(
        places: &Places,
        shape: Shape,
        raw: &[Raw],
        tables: &[Tables],
        number: u8,
    ) -> Result<Vec<u8>, &'static str> {
        let own = tables.get(usize::from(number)).ok_or("no tables of this number")?;
        let mut out = vec![shape.quarters() | number << 4];
        let mut written = Vec::with_capacity(raw.len());
        for (k, r) in raw.iter().enumerate() {
            let (bytes, plane) = plane::encode(r, own)?;
            if k + 1 < raw.len() {
                owm_store::put_varint(&mut out, bytes.len() as u64);
            }
            out.extend(bytes);
            written.push(plane);
        }
        let again = open(&out, tables).and_then(|(s, t, rest)| planes(rest, t, &places.parts(s)));
        if again.as_ref() == Some(&written) { Ok(out) } else { Err("a block doesn't come back") }
    }

    /// Pixels of zoom 12 for tables with the steps of flat land in class 0: flat blocks get today's steps, the
    /// others their slope's class. `exact`: all blocks have today's steps, and classes 0 and 1 only.
    /// `at` gives pixels of the cell in multiples of half a metre. Blocks of 16 x 16 pixels for which
    /// `careful(column, row)` holds, those next to another source, get the steps of flat land too.
    pub fn pixel_plane(
        places: &Places,
        shape: Shape,
        exact: bool,
        at: impl Fn(usize, usize) -> i32,
        careful: impl Fn(usize, usize) -> bool,
    ) -> Raw {
        const SIZE: usize = tile::SIZE;
        let frame = Frame::new(shape.width, shape.height);
        let get = |x: i32, y: i32| {
            let inside = |v: i32, most: usize| v.clamp(0, most as i32 - 1) as usize;
            at(shape.x + inside(x, shape.width), shape.y + inside(y, shape.height))
        };
        let mut classes = plane::slopes(frame, places.pixel_size(), get);
        let mut heights = vec![0; shape.width * shape.height];
        let tiles =
            (0..shape.height).step_by(SIZE).flat_map(|y| (0..shape.width).step_by(SIZE).map(move |x| (x, y)));
        for (x0, y0) in tiles {
            let old: Vec<i32> =
                (0..SIZE * SIZE).map(|i| get((x0 + i % SIZE) as i32, (y0 + i / SIZE) as i32)).collect();
            let (flat, new) = (tile::flat_blocks(&old), tile::coarsen(&old));
            for (k, flat) in flat.into_iter().enumerate() {
                let (column, row) = (k % (SIZE / SMALL) + x0 / SMALL, k / (SIZE / SMALL) + y0 / SMALL);
                let careful = !exact && careful(shape.x / SMALL + column, shape.y / SMALL + row);
                for (y, x) in tile::pixels(k) {
                    let i = y * SIZE + x;
                    heights[(y0 + y) * shape.width + x0 + x] = match (flat || exact, careful) {
                        (true, _) => new[i],
                        (_, true) => tile::flat_step(old[i]),
                        _ => old[i],
                    };
                }
                let class = &mut classes[row * (shape.width / SMALL) + column];
                *class = match (flat || careful, exact) {
                    (true, _) => 0,
                    (_, true) => 1,
                    _ => (*class).max(1),
                };
            }
        }
        Raw { heights, classes, frame }
    }

    /// Whole metres: the tiles of a zoom above 12.
    pub fn plain_plane(shape: Shape, heights: Vec<i32>) -> Raw {
        let frame = Frame::new(shape.width, shape.height);
        let (w, h) = frame.blocks();
        Raw { heights, classes: vec![0; w * h], frame }
    }

    /// A block of pixels. `exact`: only if every height comes back.
    pub fn pixels(
        shape: Shape,
        raw: &Raw,
        tables: &[Tables],
        number: u8,
        exact: bool,
    ) -> Result<Vec<u8>, &'static str> {
        let own = tables.get(usize::from(number)).ok_or("no tables of this number")?;
        let (bytes, plane) = plane::encode(raw, own)?;
        if exact && plane.heights != raw.heights {
            return Err("heights that the steps of these tables don't have");
        }
        if plane::decode(&bytes, own, raw.frame) != Some(plane) {
            return Err("a block doesn't come back");
        }
        let mut out = vec![shape.quarters() | number << 4];
        out.extend(bytes);
        Ok(out)
    }
}
