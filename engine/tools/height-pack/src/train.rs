//! Tables from cells spread over an area. The same inputs give the same tables.

use crate::RULES;
use crate::build::{Zoom, pixels_of, samples_of};
use crate::glo::Glo;
use crate::plan::{Cell, How, Plan};
use crate::published::{Published, shape_of};
use crate::work::{each, spread};
use openwebmap_tiles::convert::Result;
use owm_heights::Raw;
use owm_heights::place::Places;
use owm_heights::reader::STORED_ZOOM;
use owm_heights::tables::Tables;
use owm_heights::train;

/// Cells to learn from. (One of pixels has several times as many heights as one of samples.)
const SAMPLES: usize = 56;
const PIXELS: usize = 24;
const ZOOMS: usize = 30;
const ROUNDS: usize = 7;

/// Returns how many cells each kind of tables is from, too: tables without any know nothing.
pub fn train(
    published: &Published,
    glo: &Glo,
    plan: &Plan,
    threads: usize,
) -> Result<(Vec<Tables>, [usize; 4])> {
    let with = |f: fn(&Cell) -> bool| plan.0.iter().filter(|c| f(c)).collect::<Vec<_>>();
    let cells = with(|c| c.samples.is_some());
    let cells: Vec<&&Cell> = spread(&cells, SAMPLES).collect();
    let samples = each(&cells, threads, |c| {
        samples_of(glo, plan, c, &Places::new(c.x, c.y), c.samples.expect("samples"))
    })?;

    let national = with(|c| c.pixels.is_some());
    let national: Vec<&&Cell> = spread(&national, PIXELS).collect();
    // (for both kinds, whatever the list says: tables are for more than one list)
    let pixels = |how: How| {
        each(&national, threads, |c| {
            let shape = c.pixels.expect("pixels").0;
            pixels_of(published, plan, c, &Places::new(c.x, c.y), shape, how)
        })
    };

    let mut zooms = Vec::new();
    for z in published.min_zoom.max(1)..=STORED_ZOOM as u8 {
        for (x, y) in published.area.tiles(z - 1) {
            let shape = shape_of(|a, b| Ok(!published.is_sea(z, 2 * x + a as u32, 2 * y + b as u32)?))?;
            zooms.extend(shape.map(|shape| Zoom { z, x, y, shape }));
        }
    }
    let zooms: Vec<&Zoom> = spread(&zooms, ZOOMS).collect();
    let zooms = each(&zooms, threads, |z| z.plane(published))?;

    let counts = [cells.len(), national.len(), national.len(), zooms.len()];
    let all: [Vec<Raw>; 4] =
        [samples.into_iter().flatten().collect(), pixels(How::Steps)?, pixels(How::Exact)?, zooms];
    let jobs: Vec<_> = all.iter().zip(RULES).collect();
    let tables = each(&jobs, threads, |(raw, rules)| Ok(train::train(raw, *rules, ROUNDS)))?;
    Ok((tables, counts))
}
