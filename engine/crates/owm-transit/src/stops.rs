//! Stops in blocks of [`STOPS`], numbered along a curve that keeps neighbours together.

use owm_store::Reader;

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

/// The stops of one block that lie in one square: block, and south, west, north, east in hundredths of a degree from the square's corner.
pub type Part = (u32, [u8; 4]);

/// Key of the square of one degree with this corner.
pub fn square(lat: i32, lon: i32) -> u64 {
    ((lat + 90).clamp(0, 180) * 360 + (lon + 180).clamp(0, 359)) as u64
}

pub fn read_square(bytes: &[u8]) -> Option<Vec<Part>> {
    let mut r = Reader(bytes);
    let mut block = 0u32;
    (0..r.count()?)
        .map(|_| {
            block = block.checked_add(r.varint()?.try_into().ok()?)?;
            Some((block, [r.u8()?, r.u8()?, r.u8()?, r.u8()?]))
        })
        .collect()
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

/// The squares of a block of stops with their parts.
#[cfg(feature = "write")]
pub fn squares(block: u32, stops: &[Stop]) -> std::collections::BTreeMap<u64, Part> {
    let mut out = std::collections::BTreeMap::new();
    for s in stops.iter().filter(|s| s.classes != 0) {
        let split = |v: i32| (v.div_euclid(100_000), (v.rem_euclid(100_000) / 1000) as u8);
        let ((lat, y), (lon, x)) = (split(s.lat), split(s.lon));
        let (_, a) = out.entry(square(lat, lon)).or_insert((block, [y, x, y + 1, x + 1]));
        *a = [a[0].min(y), a[1].min(x), a[2].max(y + 1), a[3].max(x + 1)];
    }
    out
}

#[cfg(feature = "write")]
pub fn write_square(parts: &[Part]) -> Vec<u8> {
    let mut out = Vec::new();
    owm_store::put_varint(&mut out, parts.len() as u64);
    let mut last = 0;
    for (block, area) in parts {
        owm_store::put_varint(&mut out, (block - last) as u64);
        out.extend(area);
        last = *block;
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
