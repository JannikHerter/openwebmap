//! Stops in blocks of [`STOPS`], numbered along a curve that keeps neighbours together.

use owm_store::Reader;
use owm_store::cell::{self, Key};

use crate::block::few;

/// Stops per block.
pub const STOPS: u32 = 256;

/// Longest name in bytes. Each one may repeat the one before it, so a few damaged bytes could ask for gigabytes.
const NAME: usize = 1000;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Stop {
    pub name: String,
    /// platform or track, if the timetable names it
    pub platform: String,
    /// degrees times 100,000
    pub lat: i32,
    pub lon: i32,
    /// leaf cell
    pub cell: u32,
    /// number of the first stop of its station
    pub station: u32,
    /// one bit per class of vehicle that stops here: none at a station itself, they do at its platforms
    pub classes: u32,
}

/// The level of the map cells that `Patch`es are kept in.
pub const LEVEL: u32 = 6;

/// Where the stops with service are that share a block and a leaf cell. South, west, north and east in hundredths of a degree.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Patch {
    pub block: u32,
    pub cell: u32,
    pub area: [i32; 4],
}

/// The map cells whose blocks of patches an area like `Patch::area` needs: about 400 km wide, few enough that a
/// directory of all of Europe's comes with the pack's root.
pub fn squares([south, west, north, east]: [i32; 4]) -> impl Iterator<Item = Key> {
    let at = |lon: i32, lat: i32| {
        let (x, y) = cell::mercator(lon.clamp(-18_000, 18_000) * 100_000, lat.clamp(-9_000, 9_000) * 100_000);
        (x >> (32 - LEVEL), y >> (32 - LEVEL))
    };
    let ((left, top), (right, bottom)) = (at(west, north), at(east, south));
    (top..=bottom).flat_map(move |y| (left..=right).filter_map(move |x| cell::from_place(x, y, LEVEL)))
}

pub fn read_patches(bytes: &[u8]) -> Option<Vec<Patch>> {
    let mut r = Reader(bytes);
    let count = few(r.count()?, &r)?;
    let (mut block, mut cell, mut south, mut west) = (0u32, 0i64, 0i64, 0i64);
    let one = |_| {
        block = block.checked_add(r.varint()?.try_into().ok()?)?;
        for v in [&mut cell, &mut south, &mut west] {
            *v = v.checked_add(r.signed()?).filter(|v| v.abs() <= i32::MAX as i64)?;
        }
        let north = south.checked_add(r.varint()?.try_into().ok()?)?;
        let east = west.checked_add(r.varint()?.try_into().ok()?)?;
        let area = [south as i32, west as i32, north.try_into().ok()?, east.try_into().ok()?];
        Some(Patch { block, cell: cell.try_into().ok()?, area })
    };
    (0..count).map(one).collect()
}

/// Metres between two places given in degrees times 100,000. Right within 1 % for a few kilometres.
pub fn metres(a: (i32, i32), b: (i32, i32)) -> i32 {
    // cosine of the latitude by its series: the same bits on every device
    let x = (a.0 as f64 + b.0 as f64) / 2.0 / 1e5 * std::f64::consts::PI / 180.0;
    let x = x * x;
    let cos = 1.0 - x / 2.0 * (1.0 - x / 12.0 * (1.0 - x / 30.0));
    let (dy, dx) = ((a.0 as f64 - b.0 as f64) * 1.112, (a.1 as f64 - b.1 as f64) * 1.112 * cos);
    (dy * dy + dx * dx).sqrt() as i32
}

pub fn read(bytes: &[u8]) -> Option<Vec<Stop>> {
    let mut r = Reader(bytes);
    let mut out: Vec<Stop> = Vec::new();
    let mut last = Stop::default();
    for _ in 0..r.count()?.min(STOPS as usize) {
        let near = |last: i32, r: &mut Reader| -> Option<i32> {
            (last as i64).checked_add(r.signed()?)?.try_into().ok()
        };
        last.lat = near(last.lat, &mut r)?;
        last.lon = near(last.lon, &mut r)?;
        last.cell = near(last.cell as i32, &mut r)?.try_into().ok()?;
        last.station = near(last.station as i32, &mut r)?.try_into().ok()?;
        last.classes = r.varint()?.try_into().ok()?;
        // names of neighbours begin alike
        let same = r.count()?;
        let more = r.count()?;
        let more = std::str::from_utf8(r.take(more)?).ok()?;
        if !last.name.is_char_boundary(same) {
            return None;
        }
        last.name.truncate(same);
        last.name.push_str(more);
        if last.name.len() > NAME {
            return None;
        }
        let n = r.count()?;
        last.platform = std::str::from_utf8(r.take(n)?).ok()?.into();
        out.push(last.clone());
    }
    Some(out)
}

#[cfg(feature = "write")]
pub fn write(stops: &[Stop]) -> Vec<u8> {
    use owm_store::{put_varint, zigzag};
    let mut out = Vec::new();
    put_varint(&mut out, stops.len() as u64);
    let mut last = &Stop::default();
    for s in stops {
        for (a, b) in [
            (s.lat, last.lat),
            (s.lon, last.lon),
            (s.cell as i32, last.cell as i32),
            (s.station as i32, last.station as i32),
        ] {
            put_varint(&mut out, zigzag(a as i64 - b as i64));
        }
        put_varint(&mut out, s.classes as u64);
        let up_to = |mut i: usize| {
            while !s.name.is_char_boundary(i) {
                i -= 1;
            }
            i
        };
        let end = up_to(s.name.len().min(NAME));
        let same =
            s.name[..end].bytes().zip(last.name.bytes().take(NAME)).take_while(|(a, b)| a == b).count();
        let same = up_to(same);
        put_varint(&mut out, same as u64);
        for text in [&s.name[same..end], &s.platform] {
            put_varint(&mut out, text.len() as u64);
            out.extend_from_slice(text.as_bytes());
        }
        last = s;
    }
    out
}

/// The patches of a block of stops, for each square they are in.
#[cfg(feature = "write")]
pub fn patches(block: u32, stops: &[Stop]) -> impl Iterator<Item = (Key, Patch)> {
    let mut out = std::collections::BTreeMap::new();
    for s in stops.iter().filter(|s| s.classes != 0) {
        let (y, x) = (s.lat.div_euclid(1000), s.lon.div_euclid(1000));
        let a = out.entry(s.cell).or_insert([y, x, y + 1, x + 1]);
        *a = [a[0].min(y), a[1].min(x), a[2].max(y + 1), a[3].max(x + 1)];
    }
    out.into_iter().flat_map(move |(cell, a)| {
        let patch = Patch { block, cell, area: a };
        squares(a).map(move |s| (s, patch))
    })
}

#[cfg(feature = "write")]
pub fn write_patches(patches: &[Patch]) -> Vec<u8> {
    use owm_store::{put_varint, zigzag};
    let mut out = Vec::new();
    put_varint(&mut out, patches.len() as u64);
    let mut last = Patch { block: 0, cell: 0, area: [0; 4] };
    for p in patches {
        put_varint(&mut out, (p.block - last.block) as u64);
        for (a, b) in
            [(p.cell as i32, last.cell as i32), (p.area[0], last.area[0]), (p.area[1], last.area[1])]
        {
            put_varint(&mut out, zigzag(a as i64 - b as i64));
        }
        put_varint(&mut out, (p.area[2] - p.area[0]) as u64);
        put_varint(&mut out, (p.area[3] - p.area[1]) as u64);
        last = *p;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_come_back_as_they_were_written() {
        let stop = |name: &str, platform: &str, lat, station| Stop {
            name: name.into(),
            platform: platform.into(),
            lat,
            lon: -lat,
            cell: 900 - station,
            station,
            classes: 1 << station,
        };
        let stops =
            [stop("Zürich HB", "31", 4737800, 4), stop("Zürüch", "", 4737799, 5), stop("", "A", -1, 0)];
        let bytes = write(&stops);
        assert_eq!(read(&bytes).unwrap(), stops);
        (0..bytes.len()).for_each(|i| assert_eq!(read(&bytes[..i]), None));
    }
}
