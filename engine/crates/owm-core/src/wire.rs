//! How requests and answers cross the boundary: values one after the other, little-endian,
//! texts and lists with their length in front (u32). The hosts have the same few lines:
//! `apps/web/src/engine/wire.ts`, `core/engine/Wire.kt`.

/// Reads a request. A request that ends early gives `None`.
pub struct Reader<'a>(pub &'a [u8]);

impl<'a> Reader<'a> {
    fn take<const N: usize>(&mut self) -> Option<[u8; N]> {
        let (head, rest) = self.0.split_first_chunk::<N>()?;
        self.0 = rest;
        Some(*head)
    }

    pub fn u8(&mut self) -> Option<u8> {
        self.take::<1>().map(|[b]| b)
    }

    pub fn i32(&mut self) -> Option<i32> {
        self.take().map(i32::from_le_bytes)
    }

    /// The length of a list or a text.
    pub fn count(&mut self) -> Option<usize> {
        self.i32().and_then(|n| usize::try_from(n).ok())
    }

    pub fn f64(&mut self) -> Option<f64> {
        self.take().map(f64::from_le_bytes)
    }

    pub fn list<T>(&mut self, mut read: impl FnMut(&mut Self) -> Option<T>) -> Option<Vec<T>> {
        let count = self.count()?;
        // (a wrong length ends at the end of the request, not of the memory)
        let mut list = Vec::with_capacity(count.min(self.0.len()));
        for _ in 0..count {
            list.push(read(self)?);
        }
        Some(list)
    }

    /// A number that may be missing: NaN.
    pub fn maybe(&mut self) -> Option<Option<f64>> {
        self.f64().map(|value| Some(value).filter(|v| !v.is_nan()))
    }

    pub fn text(&mut self) -> Option<&'a str> {
        self.bytes().and_then(|text| str::from_utf8(text).ok())
    }

    /// A text that is only compared: searching and cutting a `str` costs a module several kB.
    pub fn bytes(&mut self) -> Option<&'a [u8]> {
        let len = self.count()?;
        let (text, rest) = self.0.split_at_checked(len)?;
        self.0 = rest;
        Some(text)
    }
}

/// Writes an answer.
#[derive(Default)]
pub struct Writer(pub Vec<u8>);

impl Writer {
    pub fn u8(&mut self, value: u8) {
        self.0.push(value);
    }

    pub fn i32(&mut self, value: i32) {
        self.0.extend_from_slice(&value.to_le_bytes());
    }

    pub fn f64(&mut self, value: f64) {
        self.0.extend_from_slice(&value.to_le_bytes());
    }

    pub fn count(&mut self, value: usize) {
        self.i32(value as i32);
    }

    pub fn text(&mut self, value: &str) {
        self.count(value.len());
        self.0.extend_from_slice(value.as_bytes());
    }
}
