//! What is stored for which tiles.

use crate::build;
use crate::glo::{self, Glo};
use crate::published::{Published, ZOOM, quarters, shape_of};
use openwebmap_tiles::convert::Result;
use openwebmap_tiles::terrain;
use owm_heights::place::{self, Places, Shape};
use owm_heights::reader::Source;
use owm_heights::tile::SIZE;
use owm_heights::{METRE, SMALL};
use owm_store::cell;
use std::collections::{BTreeSet, HashMap};
use std::ops::Range;

/// How exact national heights are.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    /// Those of today's archive.
    Exact,
    Steps,
}

/// The tiles whose heights are from finer models than GLO-30, by zoom, column and row.
#[derive(Debug, Default)]
pub struct National(HashMap<(u8, u32, u32), How>);

impl National {
    /// Lines of `zoom/x/y exact` or `zoom/x/y steps`: all tiles of zoom 12 in that tile. Of several lines for a tile
    /// the one with the highest zoom counts. `#` starts a comment.
    pub fn parse(text: &str) -> Result<National> {
        let mut all = HashMap::new();
        for (n, line) in text.lines().enumerate() {
            let line = line.split('#').next().unwrap_or_default().trim();
            if line.is_empty() {
                continue;
            }
            let read = || {
                let (tile, how) = line.split_once(char::is_whitespace)?;
                let mut numbers = tile.split('/').map(|n| n.parse::<u32>().ok());
                let (z, x, y) = (numbers.next()??, numbers.next()??, numbers.next()??);
                let how = match how.trim() {
                    "exact" => How::Exact,
                    "steps" => How::Steps,
                    _ => return None,
                };
                let fits = numbers.next().is_none() && z <= u32::from(ZOOM) && x.max(y) >> z == 0;
                fits.then_some(((z as u8, x, y), how))
            };
            let (tile, how) = read().ok_or_else(|| {
                format!("line {} of the national tiles: {line:?} isn't like \"9/123/45 exact\"", n + 1)
            })?;
            if all.insert(tile, how).is_some() {
                return Err(format!("line {} of the national tiles: {line:?} is there twice", n + 1).into());
            }
        }
        Ok(National(all))
    }

    fn of(&self, x: u32, y: u32) -> Option<How> {
        (0..=ZOOM).find_map(|up| self.0.get(&(ZOOM - up, x >> up, y >> up)).copied())
    }
}

/// So many samples a published height can be away from the ones it is drawn from.
const NEAR: i32 = 4;

/// What is stored for a tile of zoom 11 with land.
#[derive(Clone, Debug)]
pub struct Cell {
    pub x: u32,
    pub y: u32,
    pub samples: Option<Shape>,
    /// Drawn over the samples.
    pub pixels: Option<(Shape, How)>,
}

impl Cell {
    pub fn key(&self) -> u64 {
        key(self.x, self.y)
    }

    /// What the tile of zoom 12 in this column and row is made from.
    pub fn source(&self, column: usize, row: usize) -> Source {
        if self.pixels.is_some_and(|p| p.0.has(column, row)) {
            Source::Pixels
        } else if self.samples.is_some_and(|s| s.has(column, row)) {
            Source::Samples
        } else {
            Source::Nothing
        }
    }
}

fn key(x: u32, y: u32) -> u64 {
    cell::from_place(x, y, place::ZOOM).expect("a tile of zoom 11")
}

/// The cells with land, by their key.
pub struct Plan(pub Vec<Cell>);

impl Plan {
    pub fn new(published: &Published, national: &National) -> Result<Plan> {
        let mut cells = Vec::new();
        for (x, y) in published.area.tiles(place::ZOOM as u8) {
            let how = |column: usize, row: usize| national.of(2 * x + column as u32, 2 * y + row as u32);
            let land = |column: usize, row: usize| {
                published.is_sea(ZOOM, 2 * x + column as u32, 2 * y + row as u32).map(|sea| !sea)
            };
            let pixels = shape_of(|a, b| Ok(how(a, b).is_some() && land(a, b)?))?;
            // (what the pixels cover needs no samples)
            let covered = |a, b| pixels.is_some_and(|p| p.has(a, b));
            let samples = shape_of(|a, b| Ok(how(a, b).is_none() && !covered(a, b) && land(a, b)?))?;
            let exact = quarters().any(|(a, b)| covered(a, b) && how(a, b) == Some(How::Exact));
            let pixels = pixels.map(|shape| (shape, if exact { How::Exact } else { How::Steps }));
            if samples.is_some() || pixels.is_some() {
                cells.push(Cell { x, y, samples, pixels });
            }
        }
        cells.sort_by_key(Cell::key);
        Ok(Plan(cells))
    }

    pub fn cell(&self, x: u32, y: u32) -> Option<&Cell> {
        self.0.binary_search_by_key(&key(x, y), Cell::key).ok().map(|i| &self.0[i])
    }

    /// What a tile of zoom 12 is made from; `x` goes on around the earth.
    fn source(&self, x: i64, y: i64) -> Source {
        if !(0..1 << ZOOM).contains(&y) {
            return Source::Nothing;
        }
        let (x, y) = (x.rem_euclid(1 << ZOOM) as u32, y as u32);
        self.cell(x / 2, y / 2).map_or(Source::Nothing, |c| c.source(x as usize % 2, y as usize % 2))
    }

    /// The tiles of pixels in and around a cell.
    pub fn pixels_around(&self, cell: &Cell) -> Vec<Rectangle> {
        let (x, y) = (2 * i64::from(cell.x), 2 * i64::from(cell.y));
        let around = (y - 1..=y + 2).flat_map(|y| (x - 1..=x + 2).map(move |x| (x, y)));
        around
            .filter(|&(x, y)| self.source(x, y) == Source::Pixels)
            .map(|(x, y)| {
                let (x, y) = (x.rem_euclid(1 << ZOOM) as usize, y as usize);
                let places = Places::new(x as u32 / 2, y as u32 / 2);
                let (left, top) = (x % 2 * SIZE, y % 2 * SIZE);
                let row = |pixel: usize| (places.row(pixel) >> place::FRACTION) as i32;
                Rectangle { rows: row(top)..row(top + SIZE - 1), places, left }
            })
            .collect()
    }

    /// Whether a block of 16 x 16 pixels of a cell is next to a tile made from samples.
    pub fn at_samples(&self, cell: &Cell, column: usize, row: usize) -> bool {
        const BLOCKS: usize = SIZE / SMALL;
        let x = 2 * i64::from(cell.x) + (column / BLOCKS) as i64;
        let y = 2 * i64::from(cell.y) + (row / BLOCKS) as i64;
        let samples = |x: i64, y: i64| self.source(x, y) == Source::Samples;
        let (column, row) = (column % BLOCKS, row % BLOCKS);
        column == 0 && samples(x - 1, y)
            || column == BLOCKS - 1 && samples(x + 1, y)
            || row == 0 && samples(x, y - 1)
            || row == BLOCKS - 1 && samples(x, y + 1)
    }

    /// An error if files of GLO-30 are missing, or if there is land in square degrees that GLO-30 doesn't have: it
    /// would become the sea.
    pub fn need_samples(&self, published: &Published, glo: &Glo) -> Result<()> {
        let (mut at_gaps, mut needed) = (Vec::new(), BTreeSet::new());
        for cell in &self.0 {
            let Some(shape) = cell.samples else { continue };
            let places = Places::new(cell.x, cell.y);
            // (the samples of all quarters of the shape are read, also where pixels are drawn over them)
            for (column, row) in quarters().filter(|&(a, b)| shape.has(a, b)) {
                let quarter = Shape { x: column * SIZE, y: row * SIZE, width: SIZE, height: SIZE };
                let mut around = BTreeSet::new();
                for p in places.parts(quarter) {
                    // (a part is smaller than a square degree: all it touches have a corner)
                    let rows = [p.first_row - build::MORE, p.first_row + p.height as i32 - 1 + build::MORE];
                    let columns =
                        [p.first_column - build::MORE, p.first_column + p.width as i32 - 1 + build::MORE];
                    let corners = rows.iter().flat_map(|r| columns.iter().map(move |c| (*r, *c)));
                    around.extend(corners.map(|(r, c)| glo::square(r, c, p.per_degree)));
                }
                if cell.source(column, row) == Source::Samples && !around.iter().all(|s| glo.has(*s)) {
                    at_gaps.push((cell, column, row));
                }
                needed.extend(around);
            }
        }
        glo.need(&needed)?;
        let mut without = Vec::new();
        for (cell, column, row) in at_gaps {
            let (x, y) = (2 * cell.x + column as u32, 2 * cell.y + row as u32);
            let quarter = Shape { x: column * SIZE, y: row * SIZE, width: SIZE, height: SIZE };
            if land_in_gap(&Places::new(cell.x, cell.y), quarter, &published.heights(ZOOM, x, y)?, glo)? {
                without.push(format!("{ZOOM}/{x}/{y} exact"));
            }
        }
        if without.is_empty() {
            return Ok(());
        }
        Err(format!(
            "{}\n{} tiles of zoom {ZOOM} have land where GLO-30 has nothing. With the lines above in the list for \
             --national they stay as they are published",
            without.join("\n"),
            without.len()
        )
        .into())
    }
}

/// Whether a published tile has land in square degrees that GLO-30 doesn't have. The published heights are drawn from
/// samples too, so at the edge of a square they reach a little over it: that is no land if a sample near by is as high (or as far below 0).
/// (So a strip of land along the edge, narrower than [`NEAR`] and lower than what is beside it, isn't noticed.)
fn land_in_gap(places: &Places, quarter: Shape, heights: &[i32], glo: &Glo) -> Result<bool> {
    let lines = heights.as_chunks::<SIZE>().0;
    for p in places.parts(quarter) {
        let mut found = Vec::new();
        for k in p.pixels.clone() {
            let row = (places.row(k) >> place::FRACTION) as i32;
            for (i, h) in lines[k - quarter.y].iter().enumerate().filter(|x| *x.1 != 0) {
                let column = (places.column(quarter.x + i, p.per_degree) >> place::FRACTION) as i32;
                if !glo.has(glo::square(row, column, p.per_degree)) {
                    found.push((row, column, *h));
                }
            }
        }
        if found.is_empty() {
            continue;
        }
        let around = |from: i32, count: usize| from - NEAR..from + count as i32 + NEAR;
        let samples =
            &glo.window(p.per_degree, around(p.first_column, p.width), around(p.first_row, p.height))?;
        let explained = |&(row, column, h): &(i32, i32, i32)| {
            let around = (row - NEAR..=row + NEAR)
                .flat_map(|r| (column - NEAR..=column + NEAR).map(move |c| h.signum() * samples.at(r, c)));
            let near = around.max().unwrap_or(0);
            // (published in half metres)
            near > 0
                && i64::from(h.abs()) * i64::from(METRE)
                    <= i64::from(near + METRE / 2) * i64::from(terrain::METRE)
        };
        if !found.iter().all(explained) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Where a tile of zoom 12 lies among the samples.
pub struct Rectangle {
    places: Places,
    left: usize,
    rows: Range<i32>,
}

impl Rectangle {
    /// Whether a block of samples is in it or next to it.
    pub fn is_near(&self, rows: &Range<i32>, columns: &Range<i32>, per_degree: i32) -> bool {
        const NEAR: i32 = 4;
        let column = |pixel: usize| (self.places.column(pixel, per_degree) >> place::FRACTION) as i32;
        let (left, right) = (column(self.left), column(self.left + SIZE - 1));
        // (samples are counted on over 180 degrees, pixels aren't)
        let around = 360 * per_degree;
        let turns = (columns.start - left + around / 2).div_euclid(around) * around;
        rows.start <= self.rows.end + NEAR
            && rows.end >= self.rows.start - NEAR
            && columns.start <= right + turns + NEAR
            && columns.end >= left + turns - NEAR
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_of_national_tiles() {
        let list =
            National::parse("# made by hand\n8/10/20 exact\n\n9/21/41 steps # a part of it\n").unwrap();
        assert_eq!(list.of(160, 320), Some(How::Exact));
        assert_eq!(list.of(175, 335), Some(How::Steps));
        assert_eq!(list.of(176, 320), None);
        for bad in ["8/10 exact", "8/10/20", "8/256/0 exact", "13/0/0 exact", "8/1/1/1 exact", "8/1/1 maybe"]
        {
            assert!(National::parse(bad).is_err(), "{bad}");
        }
        assert!(National::parse("8/1/1 exact\n8/1/1 steps").is_err());
    }

    #[test]
    fn neighbours_over_180_degrees() {
        let cell = |x: u32, pixels: bool| Cell {
            x,
            y: 700,
            samples: (!pixels).then_some(Shape::ALL),
            pixels: pixels.then_some((Shape::ALL, How::Steps)),
        };
        let mut cells = vec![cell(0, false), cell(2047, true)];
        cells.sort_by_key(Cell::key);
        let plan = Plan(cells);
        assert!(plan.at_samples(plan.cell(2047, 700).unwrap(), 63, 5));
        assert!(!plan.at_samples(plan.cell(2047, 700).unwrap(), 0, 5));
        let near = plan.pixels_around(plan.cell(0, 700).unwrap());
        let row = (Places::new(0, 700).row(700) >> place::FRACTION) as i32;
        let is_near = |columns: Range<i32>| near.iter().any(|r| r.is_near(&(row..row + 16), &columns, 3600));
        assert!(is_near(-16..0) && is_near(0..16) && !is_near(16..32));
        assert!(is_near(360 * 3600 - 16..360 * 3600));
    }
}
