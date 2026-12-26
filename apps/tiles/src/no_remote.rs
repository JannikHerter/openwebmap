//! Stands in for remote.rs when it is built without the `remote` feature: there never is a remote archive.

use crate::convert::Result;
use std::collections::HashMap;
use std::ops::Range;

pub enum Remote {}

impl Remote {
    pub fn open(url: &str, _: usize) -> Result<(Remote, Vec<u8>)> {
        Err(format!("{url}: built without the feature `remote`").into())
    }
    pub fn etag(&self) -> &str {
        match *self {}
    }
    pub fn traffic(&self) -> (u64, u64) {
        match *self {}
    }
    pub fn bytes(&self, _: Range<u64>) -> Result<Vec<u8>> {
        match *self {}
    }
    pub fn parts(&self, _: Vec<Range<u64>>) -> Result<HashMap<u64, Vec<u8>>> {
        match *self {}
    }
}

pub enum Stream {}

impl Stream {
    pub fn new(remote: &Remote, _: impl Iterator<Item = Result<Range<u64>>>) -> Result<Stream> {
        match *remote {}
    }
    pub fn take(&mut self, _: Range<u64>) -> Result<Vec<u8>> {
        match *self {}
    }
}
