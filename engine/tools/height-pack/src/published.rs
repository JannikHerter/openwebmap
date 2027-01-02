//! Mapterhorn's tiles, read with the code of `apps/tiles`.

use openwebmap_tiles::convert::Result;
use openwebmap_tiles::pmtiles::{Entry, Reader, tile_id, zxy};
use openwebmap_tiles::terrain;
use owm_heights::METRE;
use owm_heights::place::Shape;
use owm_heights::tile::SIZE;
use std::collections::HashMap;
use std::f64::consts::PI;
use std::ops::Range;
use std::path::Path;
use std::sync::Mutex;

/// The zoom with the heights that all others are made from.
pub const ZOOM: u8 = 12;
/// An area is made of whole tiles of this zoom.
const AREA_ZOOM: u8 = 8;
/// A tile without any height is smaller than this. (Mapterhorn's have less than 60 bytes.)
const SEA_BYTES: u32 = 200;

/// The tile of a zoom at a place, not limited to those there are.
fn tile_at(z: u8, lon: f64, lat: f64) -> (f64, f64) {
    let sin = lat.to_radians().sin();
    let y = 0.5 - ((1. + sin) / (1. - sin)).ln() / (4. * PI);
    ((lon / 360. + 0.5) * f64::from(1u32 << z), y * f64::from(1u32 << z))
}

/// Tiles of zoom 8.
#[derive(Clone, Debug, PartialEq)]
pub struct Area {
    x: Range<u32>,
    y: Range<u32>,
}

impl Area {
    /// The tiles that a box touches: `west,south,east,north` in degrees.
    pub fn parse(text: &str) -> Result<Area> {
        let wrong = || format!("{text}: not a box of west,south,east,north in degrees, west before east");
        let sides: Vec<f64> = text.split(',').map(str::parse).collect::<std::result::Result<_, _>>()?;
        let [west, south, east, north] = sides[..] else { return Err(wrong().into()) };
        if !(-180. <= west && west < east && east <= 180. && -90. <= south && south < north && north <= 90.) {
            return Err(wrong().into());
        }
        let (left, top) = tile_at(AREA_ZOOM, west, north.min(89.));
        let (right, bottom) = tile_at(AREA_ZOOM, east, south.max(-89.));
        // (a box that ends at a tile's edge doesn't touch the next one)
        const NEAR: f64 = 1e-6;
        let side = |from: f64, to: f64| {
            let most = 1 << AREA_ZOOM;
            let from = ((from + NEAR).max(0.) as u32).min(most - 1);
            from..((to - NEAR).ceil().max(0.) as u32).clamp(from + 1, most)
        };
        Ok(Area { x: side(left, right), y: side(top, bottom) })
    }

    /// Columns and rows of the tiles of a zoom that are in it, or that it is in.
    pub fn at(&self, z: u8) -> (Range<u32>, Range<u32>) {
        let scale = |r: &Range<u32>| match z.checked_sub(AREA_ZOOM) {
            Some(down) => r.start << down..r.end << down,
            None => {
                let up = AREA_ZOOM - z;
                r.start >> up..((r.end - 1) >> up) + 1
            }
        };
        (scale(&self.x), scale(&self.y))
    }

    pub fn tiles(&self, z: u8) -> Vec<(u32, u32)> {
        let (x, y) = self.at(z);
        y.flat_map(|y| x.clone().map(move |x| (x, y))).collect()
    }

    /// Where its tiles end: west, south, east, north in degrees.
    pub fn bounds(&self) -> [f64; 4] {
        let part = |v: u32| f64::from(v) / f64::from(1 << AREA_ZOOM);
        let longitude = |x: u32| part(x) * 360. - 180.;
        let latitude = |y: u32| (PI * (1. - 2. * part(y))).sinh().atan().to_degrees();
        [longitude(self.x.start), latitude(self.y.end), longitude(self.x.end), latitude(self.y.start)]
    }

    pub fn is_world(&self) -> bool {
        self.at(AREA_ZOOM) == (0..1 << AREA_ZOOM, 0..1 << AREA_ZOOM)
    }

    fn has(&self, z: u8, x: u32, y: u32) -> bool {
        let (columns, rows) = self.at(z);
        columns.contains(&x) && rows.contains(&y)
    }
}

pub struct Published {
    reader: Reader,
    pub area: Area,
    /// The lowest zoom there is.
    pub min_zoom: u8,
    /// Those of the area (and a few more), by their id.
    entries: Vec<Entry>,
    /// Whether the small tiles are the sea, by where their bytes are: most share them.
    seas: Mutex<HashMap<u64, bool>>,
}

impl Published {
    pub fn open(path: &Path, area: Area) -> Result<Published> {
        let reader = Reader::open(path)?;
        let wrong = |what: String| Err(format!("{}: {what}", path.display()).into());
        let header = &reader.header().0;
        let (min_zoom, max_zoom) = (header[100], header[101]);
        if header[99] != terrain::WEBP || max_zoom < ZOOM {
            return wrong(format!("not terrain tiles up to zoom {ZOOM}"));
        }
        if String::from_utf8_lossy(&reader.metadata()?).contains(terrain::MARK) {
            return wrong("its heights have coarser steps already; the pack needs Mapterhorn's own".into());
        }
        // what is outside the archive would look like the sea
        let degrees = |at: usize| f64::from(i32::from_le_bytes(*header[at..].first_chunk().unwrap())) / 1e7;
        let (left, top) = tile_at(ZOOM, degrees(102), degrees(114).min(89.));
        let (right, bottom) = tile_at(ZOOM, degrees(110), degrees(106).max(-89.));
        let (x, y) = area.at(ZOOM);
        let within = |from: f64, to: f64, r: Range<u32>| {
            (from.max(0.) as u32) <= r.start && to >= f64::from(r.end - 1).min(4095.)
        };
        if !within(left, right, x) || !within(top, bottom, y) {
            return wrong(format!("doesn't have all tiles of zoom {AREA_ZOOM} that the box touches"));
        }
        let mut entries = Vec::new();
        for e in reader.entries() {
            let e = e?;
            let (z, x, y) = zxy(e.tile_id);
            if e.run_length > 1 || z <= ZOOM && area.has(z, x, y) {
                entries.push(e);
            }
        }
        if !entries.is_sorted_by_key(|e| e.tile_id) {
            return wrong("its directory isn't in order".into());
        }
        Ok(Published { reader, area, min_zoom, entries, seas: Mutex::default() })
    }

    fn entry(&self, z: u8, x: u32, y: u32) -> Option<&Entry> {
        let id = tile_id(z, x, y);
        let after = self.entries.partition_point(|e| e.tile_id <= id);
        let e = &self.entries[after.checked_sub(1)?];
        (id - e.tile_id < u64::from(e.run_length)).then_some(e)
    }

    /// How many bytes a tile has.
    pub fn bytes(&self, z: u8, x: u32, y: u32) -> u64 {
        self.entry(z, x, y).map_or(0, |e| e.length.into())
    }

    /// Whether there is no tile, or one that is 0 everywhere.
    pub fn is_sea(&self, z: u8, x: u32, y: u32) -> Result<bool> {
        let Some(e) = self.entry(z, x, y) else { return Ok(true) };
        if e.length > SEA_BYTES {
            return Ok(false);
        }
        if let Some(sea) = self.seas.lock().unwrap().get(&e.offset) {
            return Ok(*sea);
        }
        let sea = self.heights(z, x, y)?.iter().all(|h| *h == 0);
        self.seas.lock().unwrap().insert(e.offset, sea);
        Ok(sea)
    }

    /// In units of 1/256 m. The sea where there is no tile.
    pub fn heights(&self, z: u8, x: u32, y: u32) -> Result<Vec<i32>> {
        let Some(e) = self.entry(z, x, y) else { return Ok(vec![0; SIZE * SIZE]) };
        let (heights, width) =
            terrain::heights(&self.reader.read(e)?).map_err(|e| format!("{z}/{x}/{y}: {e}"))?;
        if width != SIZE || heights.len() != SIZE * SIZE {
            return Err(format!("{z}/{x}/{y}: not {SIZE} x {SIZE} pixels").into());
        }
        Ok(heights)
    }

    /// The tiles of a shape in the tile `x`, `y` of the zoom before `z`, side by side and in the units of the pack.
    /// `step` is in those units too: what all heights have to be a multiple of, or are rounded to.
    pub fn square(&self, z: u8, x: u32, y: u32, shape: Shape, step: i32, exact: bool) -> Result<Vec<i32>> {
        let mut out = vec![0; shape.width * shape.height];
        let unit = terrain::METRE / METRE * step;
        for (column, row) in quarters().filter(|q| shape.has(q.0, q.1)) {
            let (x, y) = (2 * x + column as u32, 2 * y + row as u32);
            let tile = self.heights(z, x, y)?;
            if exact && tile.iter().any(|h| h % unit != 0) {
                return Err(format!("{z}/{x}/{y}: its heights have finer steps than Mapterhorn's").into());
            }
            for (k, line) in tile.as_chunks::<SIZE>().0.iter().enumerate() {
                let at = (row * SIZE + k - shape.y) * shape.width + column * SIZE - shape.x;
                for (to, h) in out[at..at + SIZE].iter_mut().zip(line) {
                    *to = (h + unit / 2).div_euclid(unit) * step;
                }
            }
        }
        Ok(out)
    }
}

/// Column and row of the four tiles in a tile, by the bits of a [`Shape`]'s quarters.
pub fn quarters() -> impl Iterator<Item = (usize, usize)> {
    (0..4).map(|q| (q % 2, q / 2))
}

/// The smallest shape with the quarters for which `f` holds.
pub fn shape_of(mut f: impl FnMut(usize, usize) -> Result<bool>) -> Result<Option<Shape>> {
    let mut mask = 0;
    for (k, (column, row)) in quarters().enumerate() {
        mask |= u8::from(f(column, row)?) << k;
    }
    Ok(Shape::around(mask))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boxes() {
        let area = |text: &str| Area::parse(text).map(|a| a.at(8)).map_err(|e| e.to_string());
        assert_eq!(area("-180,-90,180,90"), Ok((0..256, 0..256)));
        assert!(Area::parse("-180,-90,180,90").unwrap().is_world());
        // the edges of the tile 8/128/127 (0 to 1.40625 degrees), and a place within it
        assert_eq!(area("0,0,1.40625,1.40610887"), Ok((128..129, 127..128)));
        assert_eq!(area("0.1,0.1,0.2,0.2"), Ok((128..129, 127..128)));
        assert_eq!(area("-0.1,-0.1,1.5,0.2"), Ok((127..130, 127..129)));
        for bad in ["1,2,3", "10,0,5,1", "170,0,190,1", "0,5,1,4", "a,b,c,d", "0,0,NaN,1"] {
            assert!(area(bad).is_err(), "{bad}");
        }
        let small = Area::parse("0.1,0.1,0.2,0.2").unwrap();
        assert_eq!(small.at(12), (2048..2064, 2032..2048));
        assert_eq!(small.at(1), (1..2, 0..1));
    }
}
