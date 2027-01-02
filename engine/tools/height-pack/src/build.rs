//! Writes a pack, front to back: nothing but the plan has to be in memory at once.

use crate::check;
use crate::glo::Glo;
use crate::plan::{Cell, How, Plan};
use crate::published::{Published, ZOOM, quarters, shape_of};
use crate::work::{each, in_order};
use crate::{EXACT, SAMPLES, STEPS, ZOOMS};
use openwebmap_tiles::convert::Result;
use owm_heights::block::write;
use owm_heights::place::{self, Places, SIDE, Shape};
use owm_heights::reader::{SECTIONS, STORED_ZOOM, bounds_to_bytes};
use owm_heights::tables::{self, Tables};
use owm_heights::{METRE, Raw, SMALL, VERSION, tile};
use owm_store::{PackWriter, TRAILER, Trailer, cell};
use std::collections::HashSet;
use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

/// Steps of the heights as Mapterhorn has them: half a metre in zoom 12, a metre in all others.
const HALF: i32 = METRE / 2;

/// Samples needed around a cell's own: blocks of 16 that a side of it cuts are looked at whole, with a sample more
/// for the slope.
pub const MORE: i32 = SMALL as i32 + 1;

/// The planes with a cell's samples.
pub fn samples_of(glo: &Glo, plan: &Plan, cell: &Cell, places: &Places, shape: Shape) -> Result<Vec<Raw>> {
    let parts = places.parts(shape);
    let windows = parts.iter().map(|p| {
        let around = |from: i32, count: usize| from - MORE..from + count as i32 + MORE;
        glo.window(p.per_degree, around(p.first_column, p.width), around(p.first_row, p.height))
    });
    let windows = windows.collect::<Result<Vec<_>>>()?;
    let at = |row: i32, column: i32, per_degree: i32| {
        let part = parts.iter().position(|p| p.per_degree == per_degree).expect("a part with these columns");
        windows[part].at(row, column)
    };
    let pixels = plan.pixels_around(cell);
    // (by rows and columns, so that all cells that have a block agree)
    let careful = |rows, columns, per_degree| pixels.iter().any(|p| p.is_near(&rows, &columns, per_degree));
    Ok(write::sample_planes(places, shape, at, careful))
}

/// The plane with a cell's pixels.
pub fn pixels_of(
    published: &Published,
    plan: &Plan,
    cell: &Cell,
    places: &Places,
    shape: Shape,
    how: How,
) -> Result<Raw> {
    let exact = how == How::Exact;
    let heights = published.square(ZOOM, cell.x, cell.y, shape, HALF, exact)?;
    let at = |x: usize, y: usize| heights[(y - shape.y) * shape.width + x - shape.x];
    let careful = |column, row| plan.at_samples(cell, column, row);
    Ok(write::pixel_plane(places, shape, exact, at, careful))
}

/// Tiles of zoom `z` that are stored: those in `shape` of the tile `x`, `y` of the zoom before.
pub struct Zoom {
    pub z: u8,
    pub x: u32,
    pub y: u32,
    pub shape: Shape,
}

impl Zoom {
    pub fn key(&self) -> u64 {
        cell::from_place(self.x, self.y, u32::from(self.z) - 1).expect("a tile above zoom 10")
    }

    pub fn plane(&self, published: &Published) -> Result<Raw> {
        let heights = published.square(self.z, self.x, self.y, self.shape, METRE, true)?;
        Ok(write::plain_plane(self.shape, heights))
    }
}

/// The tiles above zoom 11 that a reader couldn't make from what else is stored, by their key.
pub fn zooms(published: &Published, plan: &Plan, threads: usize) -> Result<Vec<Zoom>> {
    let mut all = Vec::new();
    let mut below: HashSet<(u32, u32)> = HashSet::new();
    for z in (published.min_zoom.max(1)..=STORED_ZOOM as u8).rev() {
        let stored = |x: u32, y: u32| {
            if z == 1 {
                // (zoom 0 has no place of its own: it is always made from these)
                return Ok(!published.is_sea(z, x, y)?);
            }
            if z == STORED_ZOOM as u8 {
                let cells = quarters().filter_map(|(a, b)| plan.cell(2 * x + a as u32, 2 * y + b as u32));
                let cells: Vec<&Cell> = cells.collect();
                // (made from four cells of pixels it would take a fifth of a second)
                return Ok(cells.iter().any(|c| c.pixels.is_some())
                    || cells.is_empty() && !published.is_sea(z, x, y)?);
            }
            let shape = shape_of(|a, b| Ok(below.contains(&(2 * x + a as u32, 2 * y + b as u32))))?;
            let Some(shape) = shape else { return Ok(!published.is_sea(z, x, y)?) };
            let made = tile::halve_part(shape, &published.square(z + 1, x, y, shape, METRE, true)?);
            Ok(made != published.square(z, x / 2, y / 2, one(x, y), METRE, true)?)
        };
        let tiles = published.area.tiles(z);
        let found = each(&tiles, threads, |&(x, y)| stored(x, y))?;
        below = tiles.into_iter().zip(found).filter_map(|(tile, stored)| stored.then_some(tile)).collect();
        for (x, y) in published.area.tiles(z - 1) {
            let shape = shape_of(|a, b| Ok(below.contains(&(2 * x + a as u32, 2 * y + b as u32))))?;
            all.extend(shape.map(|shape| Zoom { z, x, y, shape }));
        }
    }
    all.sort_by_key(Zoom::key);
    Ok(all)
}

/// The shape of a single tile in the one above it.
pub fn one(x: u32, y: u32) -> Shape {
    let at = |v: u32| v as usize % 2 * tile::SIZE;
    Shape { x: at(x), y: at(y), width: SIDE / 2, height: SIDE / 2 }
}

/// Blocks and bytes of a section.
#[derive(Debug, Default, PartialEq)]
pub struct Size {
    pub name: &'static str,
    pub blocks: u64,
    pub bytes: u64,
}

/// Writes the pack `output` if it passes the check, or nothing: one that fails is kept under another name, to look at.
pub fn build(
    published: &Published,
    glo: &Glo,
    plan: &Plan,
    tables: &[Tables],
    output: &Path,
    threads: usize,
) -> Result<([Size; 4], check::Rows)> {
    // (a wrong argument must not cost an archive)
    if output.exists() && !is_pack(output) {
        return Err(format!("{}: is there already, and isn't a pack", output.display()).into());
    }
    let beside = |end: &str| {
        let mut path = output.as_os_str().to_owned();
        path.push(end);
        PathBuf::from(path)
    };
    let part = &beside(".part");
    let file = File::create(part).map_err(|e| format!("{}: {e}", part.display()))?;
    let done = (|| {
        let mut file = BufWriter::new(file);
        let sizes = write(published, glo, plan, tables, &mut file, threads)?;
        file.into_inner()?.sync_all()?;
        let rows = check::check(part, published, plan, threads)?;
        let broken = check::broken(&rows);
        if !broken.is_empty() {
            let failed = beside(".failed");
            std::fs::rename(part, &failed)?;
            return Err(format!("{}\n{} is not to be used", broken.join("\n"), failed.display()).into());
        }
        std::fs::rename(part, output)?;
        Ok((sizes, rows))
    })();
    if done.is_err() {
        let _ = std::fs::remove_file(part);
    }
    done
}

fn is_pack(path: &Path) -> bool {
    let mut end = [0; TRAILER];
    let read = File::open(path).and_then(|mut f| {
        f.seek(SeekFrom::End(-(TRAILER as i64)))?;
        f.read_exact(&mut end)
    });
    read.is_ok() && Trailer::parse(&end).is_some()
}

fn write(
    published: &Published,
    glo: &Glo,
    plan: &Plan,
    tables: &[Tables],
    out: impl Write,
    threads: usize,
) -> Result<[Size; 4]> {
    let mut sizes = SECTIONS.map(|(name, ..)| Size { name, ..Size::default() });
    let mut w = PackWriter::new(out);
    let start = |k: usize, w: &mut PackWriter<_>| {
        let (name, kind, codec) = SECTIONS[k];
        w.section(name, VERSION, kind, codec);
    };
    let mut put = |k: usize, w: &mut PackWriter<_>, key: u64, bytes: &[u8]| {
        sizes[k].blocks += 1;
        sizes[k].bytes += bytes.len() as u64;
        Ok(w.block(key, bytes)?)
    };
    let of_cell = |cell: &Cell, e: &str| format!("cell {}/{}/{}: {e}", place::ZOOM, cell.x, cell.y);

    start(0, &mut w);
    w.meta(bounds_to_bytes(published.area.bounds()));
    put(0, &mut w, 0, &tables::to_bytes(tables))?;

    start(1, &mut w);
    let block = |cell: &Cell| {
        let Some(shape) = cell.samples else { return Ok(None) };
        let places = Places::new(cell.x, cell.y);
        let raw = samples_of(glo, plan, cell, &places, shape)?;
        let block = write::samples(&places, shape, &raw, tables, SAMPLES);
        Ok(Some(block.map_err(|e| of_cell(cell, e))?))
    };
    in_order(&plan.0, threads, block, |cell, b| b.map_or(Ok(()), |b| put(1, &mut w, cell.key(), &b)))?;

    start(2, &mut w);
    let block = |cell: &Cell| {
        let Some((shape, how)) = cell.pixels else { return Ok(None) };
        let raw = pixels_of(published, plan, cell, &Places::new(cell.x, cell.y), shape, how)?;
        let exact = how == How::Exact;
        let block = write::pixels(shape, &raw, tables, if exact { EXACT } else { STEPS }, exact);
        Ok(Some(block.map_err(|e| of_cell(cell, e))?))
    };
    in_order(&plan.0, threads, block, |cell, b| b.map_or(Ok(()), |b| put(2, &mut w, cell.key(), &b)))?;

    start(3, &mut w);
    let block = |zoom: &Zoom| {
        let block = write::pixels(zoom.shape, &zoom.plane(published)?, tables, ZOOMS, true);
        Ok(block.map_err(|e| format!("tiles in {}/{}/{}: {e}", zoom.z - 1, zoom.x, zoom.y))?)
    };
    in_order(&zooms(published, plan, threads)?, threads, block, |zoom, b| put(3, &mut w, zoom.key(), &b))?;
    w.finish()?;
    Ok(sizes)
}
