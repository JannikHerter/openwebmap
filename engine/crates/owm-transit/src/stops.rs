//! Stops in blocks of [`STOPS`], numbered along a curve that keeps neighbours together.

use owm_store::Reader;

/// Stops per block.
pub const STOPS: u32 = 256;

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
        // names of neighbours begin alike
        let same = r.count()?;
        let more = r.count()?;
        let more = std::str::from_utf8(r.take(more)?).ok()?;
        last.name = format!("{}{more}", last.name.get(..same)?);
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
        let mut same = s.name.bytes().zip(last.name.bytes()).take_while(|(a, b)| a == b).count();
        while !s.name.is_char_boundary(same) {
            same -= 1;
        }
        put_varint(&mut out, same as u64);
        for text in [&s.name[same..], &s.platform] {
            put_varint(&mut out, text.len() as u64);
            out.extend_from_slice(text.as_bytes());
        }
        last = s;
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
        };
        let stops =
            [stop("Zürich HB", "31", 4737800, 4), stop("Zürüch", "", 4737799, 5), stop("", "A", -1, 0)];
        let bytes = write(&stops);
        assert_eq!(read(&bytes).unwrap(), stops);
        (0..bytes.len()).for_each(|i| assert_eq!(read(&bytes[..i]), None));
    }
}
