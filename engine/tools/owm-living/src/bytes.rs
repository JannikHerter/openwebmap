//! Reading and writing variable-length numbers: small ones take one byte. OSM's PBF files use the same
//! encoding as our blocks, so both read with this.

/// Writes into a growing buffer.
#[derive(Default)]
pub struct Writer(pub Vec<u8>);

impl Writer {
    pub fn u(&mut self, mut v: u64) {
        while v >= 0x80 {
            self.0.push(v as u8 | 0x80);
            v >>= 7;
        }
        self.0.push(v as u8);
    }

    /// Signed: small numbers of either sign stay small ("zigzag").
    pub fn i(&mut self, v: i64) {
        self.u(((v << 1) ^ (v >> 63)) as u64);
    }

    pub fn bytes(&mut self, v: &[u8]) {
        self.u(v.len() as u64);
        self.0.extend_from_slice(v);
    }
}

/// Reads a buffer from the front. Past its end or in a broken one it says so and gives zeros, so that a
/// caller checks once at the end (`ok`) instead of after every number.
#[derive(Clone, Copy)]
pub struct Reader<'a> {
    data: &'a [u8],
    broken: bool,
}

impl<'a> Reader<'a> {
    pub fn new(data: &'a [u8]) -> Reader<'a> {
        Reader { data, broken: false }
    }

    pub fn is_empty(&self) -> bool {
        self.data.is_empty()
    }

    /// Nothing was read past the end.
    pub fn ok(&self) -> bool {
        !self.broken
    }

    pub fn u(&mut self) -> u64 {
        let mut v = 0u64;
        for (i, &b) in self.data.iter().enumerate().take(10) {
            v |= ((b & 0x7f) as u64) << (7 * i);
            if b < 0x80 {
                self.data = &self.data[i + 1..];
                return v;
            }
        }
        self.fail();
        0
    }

    pub fn i(&mut self) -> i64 {
        let v = self.u();
        (v >> 1) as i64 ^ -((v & 1) as i64)
    }

    /// A count of things that follow. Each takes at least a byte, so a larger one is an error, and
    /// not a reason to ask for all the memory there is.
    pub fn count(&mut self) -> usize {
        let n = self.u();
        if n > self.data.len() as u64 {
            self.fail();
            return 0;
        }
        n as usize
    }

    pub fn bytes(&mut self) -> &'a [u8] {
        let n = self.count();
        self.take(n)
    }

    pub fn take(&mut self, n: usize) -> &'a [u8] {
        if n > self.data.len() {
            self.fail();
            return &[];
        }
        let (head, rest) = self.data.split_at(n);
        self.data = rest;
        head
    }

    fn fail(&mut self) {
        self.broken = true;
        self.data = &[];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_come_back() {
        let unsigned = [0, 1, 127, 128, 300, u32::MAX as u64, u64::MAX];
        let signed = [0, -1, 1, 63, -64, 64, i64::MIN, i64::MAX];
        let mut w = Writer::default();
        unsigned.iter().for_each(|&v| w.u(v));
        signed.iter().for_each(|&v| w.i(v));
        w.bytes(b"abc");
        let mut r = Reader::new(&w.0);
        unsigned.iter().for_each(|&v| assert_eq!(r.u(), v));
        signed.iter().for_each(|&v| assert_eq!(r.i(), v));
        assert_eq!(r.bytes(), b"abc");
        assert!(r.is_empty() && r.ok());
    }

    #[test]
    fn broken_data_is_noticed() {
        let mut r = Reader::new(&[0x80, 0x80]);
        assert_eq!(r.u(), 0);
        assert!(!r.ok());
        let mut r = Reader::new(&[200, 1, 5]);
        assert_eq!(r.count(), 0, "200 things don't fit into one byte");
        assert!(!r.ok());
    }
}
