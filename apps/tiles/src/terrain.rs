//! The terrain archive (Mapterhorn, Terrarium-encoded lossless WebP) with coarser height steps at
//! its deepest zoom, where three quarters of its bytes are and heights come in half metres.
//!
//! Rounding to whole metres would do for the hillshade, but it moves the contour lines on flat
//! land by many pixels. The lines are at multiples of 5 m, and only the heights next to a line
//! decide where it runs. So there are two rules (the measurements: docs/data-sources/terrain.md):
//! - Flat blocks keep 0 and 0.5 m above each multiple of 5 m and 0.5 m below it exactly, and have
//!   steps of a metre between: 0, 0.5, 1.5, 2.5, 3.5, 4.5, 5. No height moves by more than 0.5 m.
//! - Elsewhere a whole metre and the half metre below it get the height between them (99.5 and
//!   100 become 99.75). No height moves by more than 0.25 m, or to the other side of a line:
//!   maplibre-contour and its Kotlin port count a height exactly on a line as below it.

use crate::convert::{self, Job, Result};
use crate::leave_out::{self, Rule};
use crate::pmtiles::Reader;
use libwebp_sys as webp;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

/// The zoom Mapterhorn stores in half-metre steps. Those above it have coarser ones already.
const ZOOM: u8 = 12;
/// In the header: tiles of this type.
pub const WEBP: u8 = 4;
/// libwebp's lossless effort: the next step takes three times as long for 1-2 % (docs/data-sources/terrain.md).
const QUALITY: f32 = 50.0;
const METHOD: i32 = 4;
/// Heights are in units of 1/256 m. Terrarium stores them in R, G and B, from -32768 m up.
pub const METRE: i32 = 256;
const HALF: i32 = METRE / 2;
const ZERO: i32 = 32768 * METRE;
/// Pixels a side of the blocks that are flat or not. (WebP also adapts to blocks.)
const BLOCK: usize = 16;
/// Flat: a quarter of the block's pixels rise by less than a metre over two pixels (about 4 %).
const FLAT_RISE: i32 = METRE;
/// In a flat block: the new height above a multiple of 5 m, for every half metre.
const FLAT_STEPS: [i32; 10] =
    [0, HALF, 3 * HALF, 3 * HALF, 5 * HALF, 5 * HALF, 5 * HALF, 7 * HALF, 7 * HALF, 9 * HALF];
/// In the metadata of a converted archive (download-terrain.sh looks for it).
pub const MARK: &str = r#""owm:height_steps":"coarse""#;
/// Also there: the boxes the archive was cut to. The header only has the one around all of them.
const BOXES: &str = "owm:boxes";

pub fn run(
    input: &Path,
    output: &Path,
    threads: usize,
    leave_out: Option<&Rule>,
    boxes: Option<&str>,
) -> Result<()> {
    let reader = Reader::open(input)?;
    if reader.header().0[99] != WEBP {
        return Err(format!("{}: not WebP tiles", input.display()).into());
    }
    let recipe = format!("terrain 1: z{ZOOM}, webp q{QUALITY} m{METHOD}");
    let metadata = mark(&reader.metadata()?, leave_out, boxes)?;
    let kept = AtomicU64::new(0);
    let job = Job { output, metadata, recipe: &recipe, tiles: None, threads, leave_out };
    convert::run(&job, &reader, |z, _, _, bytes| {
        if z != ZOOM {
            return Ok(bytes.to_vec());
        }
        Ok(coarser(bytes)?.unwrap_or_else(|| {
            kept.fetch_add(1, Ordering::Relaxed);
            bytes.to_vec()
        }))
    })?;
    match kept.into_inner() {
        0 => {}
        n => eprintln!("{n} tiles kept as they were: their heights aren't in half-metre steps"),
    }
    Ok(())
}

/// The metadata object with our mark in front of its other fields.
fn mark(json: &[u8], leave_out: Option<&Rule>, boxes: Option<&str>) -> Result<Vec<u8>> {
    let text = std::str::from_utf8(json)?.trim_start();
    let rest = text.strip_prefix('{').ok_or("the metadata isn't a JSON object")?;
    if text.contains(MARK) {
        return Err("the archive is converted already".into());
    }
    let comma = if rest.trim_start().starts_with('}') { "" } else { "," };
    let areas = leave_out.map(|r| format!(r#","{}":"{}""#, leave_out::KEY, r.text)).unwrap_or_default();
    let boxes = boxes.map(|b| format!(r#","{BOXES}":"{b}""#)).unwrap_or_default();
    Ok(format!("{{{MARK}{areas}{boxes}{comma}{rest}").into_bytes())
}

/// The tile in coarser steps, or None if its heights aren't multiples of half a metre.
fn coarser(bytes: &[u8]) -> Result<Option<Vec<u8>>> {
    let (old, width) = heights(bytes)?;
    coarser_heights(&old, width).map(|new| tile(&new, width)).transpose()
}

/// A tile's heights in units of 1/256 m, and how many are in a row.
pub fn heights(tile: &[u8]) -> Result<(Vec<i32>, usize)> {
    let (rgb, width, _) = decode(tile)?;
    let height = |p: &[u8]| (i32::from(p[0]) << 16 | i32::from(p[1]) << 8 | i32::from(p[2])) - ZERO;
    Ok((rgb.chunks_exact(3).map(height).collect(), width as usize))
}

/// The tile with these heights.
pub fn tile(heights: &[i32], width: usize) -> Result<Vec<u8>> {
    if heights.iter().any(|h| !(-ZERO..ZERO).contains(h)) {
        return Err("a height that no tile can hold".into());
    }
    let rgb: Vec<u8> = heights.iter().flat_map(|h| (h + ZERO).to_be_bytes().into_iter().skip(1)).collect();
    let out = encode(&rgb, width as i32, (heights.len() / width) as i32)?;
    if decode(&out)?.0 != rgb {
        return Err("the new tile doesn't decode to its heights".into());
    }
    Ok(out)
}

/// A tile's heights in the steps of our archive, or None if they aren't multiples of half a metre.
pub fn coarser_heights(old: &[i32], width: usize) -> Option<Vec<i32>> {
    // (-32768 m has nothing below it to merge with)
    let fits = old.iter().all(|h| h % HALF == 0 && *h != -ZERO);
    fits.then(|| merge(old, width, old.len() / width))
}

fn merge(old: &[i32], width: usize, height: usize) -> Vec<i32> {
    let mut new = vec![0; old.len()];
    let at = |x: usize, y: usize| old[y * width + x];
    let steep = |x: usize, y: usize| {
        let dx = at((x + 1).min(width - 1), y) - at(x.saturating_sub(1), y);
        let dy = at(x, (y + 1).min(height - 1)) - at(x, y.saturating_sub(1));
        i64::from(dx).pow(2) + i64::from(dy).pow(2) >= i64::from(FLAT_RISE).pow(2)
    };
    for top in (0..height).step_by(BLOCK) {
        for left in (0..width).step_by(BLOCK) {
            let block = || {
                (top..(top + BLOCK).min(height))
                    .flat_map(|y| (left..(left + BLOCK).min(width)).map(move |x| (x, y)))
            };
            let flat = block().filter(|&(x, y)| !steep(x, y)).count() * 4 >= block().count();
            for (x, y) in block() {
                new[y * width + x] = if flat { flat_step(at(x, y)) } else { slope_step(at(x, y)) };
            }
        }
    }
    new
}

fn flat_step(h: i32) -> i32 {
    let above = h.rem_euclid(5 * METRE);
    h - above + FLAT_STEPS[(above / HALF) as usize]
}

fn slope_step(h: i32) -> i32 {
    -(-h).div_euclid(METRE) * METRE - METRE / 4
}

fn decode(bytes: &[u8]) -> Result<(Vec<u8>, i32, i32)> {
    let (mut width, mut height) = (0, 0);
    // SAFETY: libwebp reads `bytes` only within its length, and writes `rgb` within the size
    // and stride given.
    unsafe {
        if webp::WebPGetInfo(bytes.as_ptr(), bytes.len(), &mut width, &mut height) == 0 {
            return Err("not a WebP image".into());
        }
        let mut rgb = vec![0; width as usize * height as usize * 3];
        if webp::WebPDecodeRGBInto(bytes.as_ptr(), bytes.len(), rgb.as_mut_ptr(), rgb.len(), width * 3)
            .is_null()
        {
            return Err("damaged WebP image".into());
        }
        Ok((rgb, width, height))
    }
}

fn encode(rgb: &[u8], width: i32, height: i32) -> Result<Vec<u8>> {
    image(rgb, width, height, QUALITY, METHOD)
}

/// A lossless WebP image of red, green and blue, with libwebp's `quality` (0 to 100) and `method` (0 to 6) as its
/// effort. A server that draws a tile when it is asked for can't take as long as the archive's build.
pub fn image(rgb: &[u8], width: i32, height: i32, quality: f32, method: i32) -> Result<Vec<u8>> {
    assert_eq!(rgb.len(), width as usize * height as usize * 3);
    // SAFETY: libwebp initialises both structs, `rgb` has the size asserted
    // above, and the writer's memory is copied before it is freed.
    unsafe {
        let mut writer: webp::WebPMemoryWriter = std::mem::zeroed();
        let mut config = webp::WebPConfig::new().map_err(|_| "libwebp has another version")?;
        let mut picture = webp::WebPPicture::new().map_err(|_| "libwebp has another version")?;
        config.lossless = 1;
        config.quality = quality;
        config.method = method;
        picture.use_argb = 1;
        picture.width = width;
        picture.height = height;
        webp::WebPMemoryWriterInit(&mut writer);
        picture.writer = Some(webp::WebPMemoryWrite);
        picture.custom_ptr = (&raw mut writer).cast();
        let ok = webp::WebPPictureImportRGB(&mut picture, rgb.as_ptr(), width * 3) != 0
            && webp::WebPEncode(&config, &mut picture) != 0;
        let out = if ok { std::slice::from_raw_parts(writer.mem, writer.size).to_vec() } else { Vec::new() };
        webp::WebPPictureFree(&mut picture);
        webp::WebPMemoryWriterClear(&mut writer);
        if ok { Ok(out) } else { Err(format!("libwebp: error {:?}", picture.error_code).into()) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn heights_move_little_and_stay_on_their_side_of_the_contour_lines() {
        for h in (-1000..20_000).map(|h| h * HALF) {
            for (new, most) in [(slope_step(h), METRE / 4), (flat_step(h), HALF)] {
                assert!((new - h).abs() <= most, "{h} became {new}");
                for line in [h.div_euclid(5 * METRE), h.div_euclid(5 * METRE) + 1] {
                    assert_eq!(h > line * 5 * METRE, new > line * 5 * METRE, "{h} became {new}");
                }
            }
            let to_line = h.rem_euclid(5 * METRE);
            if [0, HALF, 9 * HALF].contains(&to_line) {
                assert_eq!(flat_step(h), h);
            }
        }
    }

    /// A tile rising by `step` units per row, from sea level.
    fn tile(step: i32) -> Vec<u8> {
        let rgb: Vec<u8> =
            (0..64 * 64).flat_map(|i| (ZERO + i / 64 * step).to_be_bytes()[1..].to_vec()).collect();
        encode(&rgb, 64, 64).unwrap()
    }

    /// The first pixels of the rows, in quarter metres.
    fn rows(bytes: &[u8]) -> Vec<i32> {
        let (rgb, ..) = decode(bytes).unwrap();
        rgb.chunks_exact(3 * 64).map(|p| (i32::from_be_bytes([0, p[0], p[1], p[2]]) - ZERO) / 64).collect()
    }

    #[test]
    fn slopes_get_whole_metre_steps() {
        let new = coarser(&tile(3 * HALF)).unwrap().unwrap();
        // 0, 1.5, 3, 4.5 m
        assert_eq!(rows(&new)[..4], [-1, 7, 11, 19]);
    }

    #[test]
    fn flat_land_is_exact_next_to_a_line() {
        // half a metre every other row
        let rgb: Vec<u8> =
            (0..64 * 64).flat_map(|i| (ZERO + i / 128 * HALF).to_be_bytes()[1..].to_vec()).collect();
        let new = coarser(&encode(&rgb, 64, 64).unwrap()).unwrap().unwrap();
        let every_other: Vec<_> = rows(&new).into_iter().step_by(2).collect();
        assert_eq!(every_other[..13], [0, 2, 6, 6, 10, 10, 10, 14, 14, 18, 20, 22, 26]);
    }

    #[test]
    fn keeps_a_tile_with_finer_steps() {
        assert!(coarser(&tile(METRE / 8)).unwrap().is_none());
    }

    #[test]
    fn marks_the_metadata() {
        assert_eq!(mark(b"{}", None, None).unwrap(), br#"{"owm:height_steps":"coarse"}"#);
        assert_eq!(
            mark(b"{}", None, Some("1,2,3,4;5,6,7,8")).unwrap(),
            br#"{"owm:height_steps":"coarse","owm:boxes":"1,2,3,4;5,6,7,8"}"#
        );
        let marked = mark(br#"{"a":1}"#, None, None).unwrap();
        assert_eq!(marked, br#"{"owm:height_steps":"coarse","a":1}"#);
        assert!(mark(&marked, None, None).is_err());
    }
}
