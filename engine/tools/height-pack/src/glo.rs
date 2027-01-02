//! Copernicus GLO-30: files of a square degree each, TIFFs with deflated blocks of floats.
//!
//! The folder has them under the names of the public bucket (`copernicus-dem-30m`), side by side, and the bucket's
//! `tileList.txt`: a square that isn't on the list is sea, one that is and has no file is an error.

use openwebmap_tiles::convert::Result;
use owm_heights::{METRE, MOST, place};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Square degrees kept in memory: 52 MB each up to 50 degrees north and south, less towards the poles.
const KEPT: usize = 8;

/// The heights of a square degree in the units of the pack.
struct Degree {
    width: usize,
    heights: Vec<i32>,
}

/// `None` if it isn't such a file, or a damaged one.
fn read(b: &[u8]) -> Option<Degree> {
    let short = |at: usize| Some(usize::from(u16::from_le_bytes(*b.get(at..)?.first_chunk()?)));
    let long = |at: usize| Some(u32::from_le_bytes(*b.get(at..)?.first_chunk()?) as usize);
    // classic TIFF, little endian
    if b.get(..4)? != b"II*\0" {
        return None;
    }
    let directory = long(4)?;
    let mut tags: HashMap<usize, Vec<usize>> = HashMap::new();
    for i in 0..short(directory)? {
        let at = directory + 2 + 12 * i;
        let (tag, kind, count) = (short(at)?, short(at + 2)?, long(at + 4)?);
        let size = match kind {
            3 => 2,
            4 => 4,
            _ => continue,
        };
        if count > b.len() / size {
            return None;
        }
        let from = if size * count > 4 { long(at + 8)? } else { at + 8 };
        let values = (0..count).map(|k| if size == 2 { short(from + 2 * k) } else { long(from + 4 * k) });
        tags.insert(tag, values.collect::<Option<_>>()?);
    }
    let one = |tag: usize| tags.get(&tag).and_then(|v| v.first().copied());
    let (width, height, wide, high) = (one(256)?, one(257)?, one(322)?, one(323)?);
    let predictor = one(317).unwrap_or(1);
    let deflated = matches!(one(259)?, 8 | 32946);
    // one float of 32 bits per sample
    let floats = one(258)? == 32 && one(339)? == 3 && one(277).unwrap_or(1) == 1;
    let sizes = height == place::ROWS as usize
        && (1..=3600).contains(&width)
        && [wide, high].iter().all(|s| (1..=4096).contains(s));
    if !deflated || !floats || !sizes || !matches!(predictor, 1 | 3) {
        return None;
    }
    let mut heights = vec![0; width * height];
    let across = width.div_ceil(wide);
    let (offsets, lengths) = (tags.get(&324)?, tags.get(&325)?);
    if offsets.len() != across * height.div_ceil(high) || lengths.len() != offsets.len() {
        return None;
    }
    let bytes = wide * high * 4;
    for (k, (&at, &len)) in offsets.iter().zip(lengths).enumerate() {
        let packed = b.get(at..)?.get(..len)?;
        let mut raw = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(packed, bytes).ok()?;
        for y in 0..high {
            let row = raw.get_mut(y * wide * 4..(y + 1) * wide * 4)?;
            if predictor == 3 {
                // the first bytes of all floats, then the second ones …, each as a difference to the one before
                for i in 1..row.len() {
                    row[i] = row[i].wrapping_add(row[i - 1]);
                }
            }
            for x in 0..wide {
                let (column, line) = (k % across * wide + x, k / across * high + y);
                if column < width && line < height {
                    let v = if predictor == 3 {
                        f32::from_be_bytes([row[x], row[wide + x], row[2 * wide + x], row[3 * wide + x]])
                    } else {
                        f32::from_le_bytes(*row[4 * x..].first_chunk()?)
                    };
                    // (-32767 often stands for no height)
                    if v.is_nan() || v.abs() >= (MOST / METRE) as f32 {
                        return None;
                    }
                    heights[line * width + column] = (v * METRE as f32).round() as i32;
                }
            }
        }
    }
    Some(Degree { width, heights })
}

/// By its south and west side in degrees.
pub type Square = (i32, i32);

fn name((south, west): Square) -> String {
    let (ns, ew) = (if south < 0 { 'S' } else { 'N' }, if west < 0 { 'W' } else { 'E' });
    format!("Copernicus_DSM_COG_10_{ns}{:02}_00_{ew}{:03}_00_DEM", south.abs(), west.abs())
}

/// The square with a sample; columns go on around the earth.
pub fn square(row: i32, column: i32, per_degree: i32) -> Square {
    (89 - row.div_euclid(place::ROWS), column.div_euclid(per_degree).rem_euclid(360) - 180)
}

pub struct Glo {
    folder: PathBuf,
    list: HashSet<String>,
    /// The last ones used, the newest at the end.
    kept: Mutex<Vec<(Square, Arc<Degree>)>>,
}

impl Glo {
    pub fn open(folder: &Path) -> Result<Glo> {
        let path = folder.join("tileList.txt");
        let list = std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let list: HashSet<String> = list
            .lines()
            .map(|l| l.trim().trim_end_matches(".tif").into())
            .filter(|l: &String| !l.is_empty())
            .collect();
        if list.is_empty() || !list.iter().all(|l| l.starts_with("Copernicus_DSM_COG_10_")) {
            return Err(format!("{}: not the list of GLO-30", path.display()).into());
        }
        Ok(Glo { folder: folder.into(), list, kept: Mutex::default() })
    }

    /// Whether there are heights of a square, by the list.
    pub fn has(&self, square: Square) -> bool {
        self.list.contains(&name(square))
    }

    /// An error if a file of these squares isn't in the folder but should be: better now than after hours.
    pub fn need(&self, squares: &BTreeSet<Square>) -> Result<()> {
        let paths = squares.iter().filter(|s| self.has(**s)).map(|s| self.path(*s));
        let missing: Vec<PathBuf> = paths.filter(|p| !p.is_file()).collect();
        let Some(first) = missing.first() else { return Ok(()) };
        Err(format!("{} files of GLO-30 are missing, {} for one", missing.len(), first.display()).into())
    }

    fn path(&self, square: Square) -> PathBuf {
        self.folder.join(format!("{}.tif", name(square)))
    }

    /// `None`: the sea.
    fn degree(&self, square: Square) -> Result<Option<Arc<Degree>>> {
        if !self.has(square) {
            return Ok(None);
        }
        // (locked while a file is read: the others most likely want the same one)
        let mut kept = self.kept.lock().unwrap();
        let degree = match kept.iter().position(|k| k.0 == square) {
            Some(i) => kept.remove(i).1,
            None => {
                let path = self.path(square);
                let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
                let degree = read(&bytes).filter(|d| {
                    let row = (89 - square.0) * place::ROWS;
                    d.width == place::columns(row) as usize
                });
                let wrong = || format!("{}: damaged, or not a file of GLO-30", path.display());
                if kept.len() >= KEPT {
                    kept.remove(0);
                }
                Arc::new(degree.ok_or_else(wrong)?)
            }
        };
        kept.push((square, degree.clone()));
        Ok(Some(degree))
    }

    /// Heights of a window: rows from the north pole, columns from 180 W. Rows that have other columns per degree
    /// are drawn anew with a cubic through four samples.
    pub fn window(&self, per_degree: i32, x: Range<i32>, y: Range<i32>) -> Result<Window> {
        let mut heights = Vec::with_capacity(x.len() * y.len());
        for r in y.clone() {
            let own = place::columns(r);
            // the row in its own columns
            let scale = |c: i32| i64::from(c) * i64::from(own);
            let from = scale(x.start).div_euclid(per_degree.into()) as i32 - 1;
            let to = scale(x.end).div_euclid(per_degree.into()) as i32 + 3;
            let mut row = Vec::with_capacity((to - from) as usize);
            let mut c = from;
            while c < to {
                let end = to.min((c.div_euclid(own) + 1) * own);
                let count = (end - c) as usize;
                match self.degree(square(r, c, own))? {
                    None => row.resize(row.len() + count, 0),
                    Some(d) => {
                        let at = r.rem_euclid(place::ROWS) as usize * d.width + c.rem_euclid(own) as usize;
                        row.extend_from_slice(&d.heights[at..at + count]);
                    }
                }
                c = end;
            }
            for c in x.clone() {
                let whole = scale(c).div_euclid(per_degree.into()) as i32;
                let rest = scale(c).rem_euclid(per_degree.into()) as f64 / f64::from(per_degree);
                let k = (whole - from) as usize;
                heights.push(if rest == 0.0 {
                    row[k]
                } else {
                    let [a, b, c, d] = [row[k - 1], row[k], row[k + 1], row[k + 2]].map(f64::from);
                    let bend = 2.0 * a - 5.0 * b + 4.0 * c - d + rest * (3.0 * (b - c) + d - a);
                    (b + 0.5 * rest * (c - a + rest * bend)).round() as i32
                });
            }
        }
        Ok(Window { x, y, heights })
    }
}

pub struct Window {
    x: Range<i32>,
    y: Range<i32>,
    heights: Vec<i32>,
}

impl Window {
    /// The nearest one that it has.
    pub fn at(&self, row: i32, column: i32) -> i32 {
        let x = (column.clamp(self.x.start, self.x.end - 1) - self.x.start) as usize;
        let y = (row.clamp(self.y.start, self.y.end - 1) - self.y.start) as usize;
        self.heights[y * self.x.len() + x]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_of_squares() {
        assert_eq!(name(square(0, 0, 360)), "Copernicus_DSM_COG_10_N89_00_W180_00_DEM");
        assert_eq!(name(square(90 * 3600, 180 * 3600, 3600)), "Copernicus_DSM_COG_10_S01_00_E000_00_DEM");
        assert_eq!(name(square(31 * 3600, 42 * 2400, 2400)), "Copernicus_DSM_COG_10_N58_00_W138_00_DEM");
        assert_eq!(square(0, -1, 360), square(0, 360 * 360 - 1, 360));
    }

    #[test]
    fn other_files_are_refused() {
        for bytes in [&b""[..], b"II*\0", b"II*\0\x08\0\0\0\xff\xff", b"MM\0*\0\0\0\x08", &[0xff; 200]] {
            assert!(read(bytes).is_none());
        }
    }
}
