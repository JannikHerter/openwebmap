//! The build's own binary records (sort runs and temporary files; nothing of it is in the
//! index): lengths and small numbers as varints, texts as length and bytes.

use std::io;

pub fn put_varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

pub fn get_varint(b: &[u8], at: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for shift in (0..64).step_by(7) {
        let x = *b.get(*at)?;
        *at += 1;
        v |= ((x & 0x7F) as u64) << shift;
        if x < 0x80 {
            return Some(v);
        }
    }
    None
}

pub fn put_str(out: &mut Vec<u8>, s: &str) {
    put_varint(out, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
}

/// 0 for None, else the length + 1
pub fn put_opt_str(out: &mut Vec<u8>, s: Option<&str>) {
    match s {
        None => out.push(0),
        Some(s) => {
            put_varint(out, s.len() as u64 + 1);
            out.extend_from_slice(s.as_bytes());
        }
    }
}

/// Coordinates: the dumps write 7 decimals, which fit an i32 without loss; any other number
/// keeps its 8 bytes.
pub fn put_point(out: &mut Vec<u8>, lon: f64, lat: f64) {
    let exact = |v: f64| {
        let i = crate::store::enc_coord(v);
        (crate::store::dec_coord(i).to_bits() == v.to_bits()).then_some(i)
    };
    match (exact(lon), exact(lat)) {
        (Some(x), Some(y)) => {
            out.push(0);
            out.extend_from_slice(&x.to_le_bytes());
            out.extend_from_slice(&y.to_le_bytes());
        }
        _ => {
            out.push(1);
            out.extend_from_slice(&lon.to_le_bytes());
            out.extend_from_slice(&lat.to_le_bytes());
        }
    }
}

/// Reads what the functions above wrote.
pub struct Reader<'a> {
    b: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    pub fn new(b: &'a [u8]) -> Reader<'a> {
        Reader { b, at: 0 }
    }

    pub fn bytes(&mut self, n: usize) -> io::Result<&'a [u8]> {
        let r = self.at.checked_add(n).and_then(|end| self.b.get(self.at..end)).ok_or_else(damaged)?;
        self.at += n;
        Ok(r)
    }

    pub fn u8(&mut self) -> io::Result<u8> {
        Ok(self.bytes(1)?[0])
    }

    pub fn varint(&mut self) -> io::Result<u64> {
        get_varint(self.b, &mut self.at).ok_or_else(damaged)
    }

    pub fn u32(&mut self) -> io::Result<u32> {
        u32::try_from(self.varint()?).map_err(|_| damaged())
    }

    pub fn f64(&mut self) -> io::Result<f64> {
        Ok(f64::from_le_bytes(self.bytes(8)?.try_into().unwrap()))
    }

    pub fn str(&mut self) -> io::Result<&'a str> {
        let n = self.varint()? as usize;
        std::str::from_utf8(self.bytes(n)?).map_err(|_| damaged())
    }

    pub fn opt_str(&mut self) -> io::Result<Option<&'a str>> {
        match self.varint()? as usize {
            0 => Ok(None),
            n => Ok(Some(std::str::from_utf8(self.bytes(n - 1)?).map_err(|_| damaged())?)),
        }
    }

    pub fn point(&mut self) -> io::Result<(f64, f64)> {
        if self.u8()? == 0 {
            let mut i = || Ok::<_, io::Error>(i32::from_le_bytes(self.bytes(4)?.try_into().unwrap()));
            let (x, y) = (i()?, i()?);
            return Ok((crate::store::dec_coord(x), crate::store::dec_coord(y)));
        }
        Ok((self.f64()?, self.f64()?))
    }
}

fn damaged() -> io::Error {
    io::Error::other("damaged record in a temporary file")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_it_wrote() {
        let mut b = Vec::new();
        let points = [(6.5006704, 49.8048151), (-0.0, 1.0), (13.123456789, -90.0), (179.9999999, 0.1)];
        for (x, y) in points {
            put_point(&mut b, x, y);
        }
        put_varint(&mut b, 0);
        put_varint(&mut b, u64::MAX);
        put_str(&mut b, "Straße");
        put_opt_str(&mut b, None);
        put_opt_str(&mut b, Some(""));
        put_opt_str(&mut b, Some("7a"));
        let mut r = Reader::new(&b);
        for (x, y) in points {
            let (a, b) = r.point().unwrap();
            assert_eq!((a.to_bits(), b.to_bits()), (x.to_bits(), y.to_bits()));
        }
        assert_eq!((r.varint().unwrap(), r.varint().unwrap()), (0, u64::MAX));
        assert_eq!(r.str().unwrap(), "Straße");
        assert_eq!((r.opt_str().unwrap(), r.opt_str().unwrap()), (None, Some("")));
        assert_eq!(r.opt_str().unwrap(), Some("7a"));
        assert!(r.u8().is_err(), "the end");
    }
}
