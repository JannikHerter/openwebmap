//! What only a place on the screen needs: its website, phone number, description, the ids that
//! other collections have for it. These tags are long and a place stands under each of its words,
//! so they aren't there but once, in the area's own blocks. A search doesn't load them for the
//! thousands of places it compares, only for those it answers with.
//!
//! An area's places have consecutive ids, and every [`IN_BLOCK`] of them share a block. The area's
//! header has the link to the list of these blocks' links.

use owm_store::{Link, Reader};

use super::place::{Shared, keyed, names};
use crate::model::Names;

/// Ids of a block. One is loaded for each place that is shown.
pub const IN_BLOCK: u32 = 32;

/// The block of a place that has any, by its number after the area's first one. `list`: where the list
/// was, the blocks follow it. `end`: where the area's last block ends (what is behind it is another area's).
pub fn link(bytes: &[u8], list: Link, number: u32, end: u64) -> Option<Link> {
    let mut r = Reader(bytes);
    let mut at = list.at.checked_add(list.len as u64)?;
    let block = (number / IN_BLOCK) as usize;
    for i in 0..r.count()? {
        // (a length of 0: no place there has any)
        let len: u32 = r.varint()?.try_into().ok()?;
        if i == block {
            return (len > 0 && at.checked_add(len as u64)? <= end).then_some(Link { at, len });
        }
        at = at.checked_add(len as u64)?;
    }
    None
}

/// The tags of that place in its block.
pub fn tags(bytes: &[u8], number: u32, shared: &Shared) -> Option<Names> {
    let mut r = Reader(bytes);
    let n = r.count().filter(|n| *n <= IN_BLOCK as usize)?;
    for i in r.take(n)? {
        let tags = names(&keyed(&mut r, shared.extra_keys.len())?, &shared.extra_keys)?;
        if *i as u32 == number % IN_BLOCK {
            return Some(tags);
        }
    }
    None
}

#[cfg(feature = "write")]
pub mod write {
    use owm_store::put_varint;

    use super::super::place::write::put_tags;
    use super::*;

    /// A block: (number after the area's first place, all its extra tags).
    pub fn block(places: &[(u32, &Names)], shared: &Shared) -> Vec<u8> {
        let mut out = Vec::new();
        put_varint(&mut out, places.len() as u64);
        out.extend(places.iter().map(|p| (p.0 % IN_BLOCK) as u8));
        for (_, tags) in places {
            put_tags(&mut out, tags, shared, false);
        }
        out
    }

    /// The list of an area's blocks: the length of each.
    pub fn list(blocks: &[u32]) -> Vec<u8> {
        let mut out = Vec::new();
        put_varint(&mut out, blocks.len() as u64);
        for len in blocks {
            put_varint(&mut out, *len as u64);
        }
        out
    }
}
