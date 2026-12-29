//! How often people read about a place. It comes from QRank (https://qrank.toolforge.org, CC0): the page views of a year
//! for each Wikidata item, all of Wikipedia's languages together. How important that makes a place, and one nobody
//! wrote about, is for the address rules to say (`owm_address::importance`).

use std::collections::{BTreeMap, HashMap};
use std::io::{self, BufRead};
use std::sync::Mutex;

use owm_address::thing::Tags;
use owm_living::blocks::{pack, unpack};
use owm_living::bytes::{Reader, Writer};
use owm_living::kv::Section;
use owm_living::store::Store;

/// Postcodes aren't objects, so the rules have no number for them: between a hamlet and a village, as in the dumps.
pub const POSTCODE: f64 = 0.1;

/// So many items are in a block of the store.
const ITEMS: u64 = 1 << 12;
/// More blocks than this are forgotten together.
const MOST: usize = 400;

/// Views by Wikidata item.
pub enum Views<'a> {
    /// Of those that were asked for.
    Table(BTreeMap<u64, u64>),
    /// Of all, in a store. And what was read of it.
    Store(&'a Store, Mutex<HashMap<u64, Vec<(u64, u64)>>>),
}

fn item(id: &str) -> Option<u64> {
    id.trim().strip_prefix('Q')?.parse().ok()
}

/// The first item of a `wikidata` tag, which can be a list.
pub fn first_item(tag: &str) -> Option<u64> {
    tag.split(';').find_map(item)
}

/// QRank's lines, "Q64,123456", after the first.
fn rows(file: impl BufRead) -> impl Iterator<Item = io::Result<(u64, u64)>> {
    file.lines().skip(1).map(|line| {
        let line = line?;
        let row = line.split_once(',').and_then(|(q, n)| Some((item(q)?, n.trim().parse().ok()?)));
        row.ok_or_else(|| io::Error::other(format!("no line of QRank: {line:?}")))
    })
}

/// Keeps QRank's whole table in the store, in place of an older one. All 34 million items: with the next edit a place
/// can get any of them. The records are gone then, they were made with the older one.
pub fn keep(store: &mut Store, file: impl BufRead) -> io::Result<()> {
    let mut all = rows(file).collect::<io::Result<Vec<_>>>()?;
    if all.is_empty() {
        return Err(io::Error::other("no page views in the file"));
    }
    all.sort_unstable();
    (store.kv.records, store.kv.prepared) = (None, None);
    let old = store.kv.numbers(Section::Views, 0, u64::MAX);
    // (one commit: whoever stops this halfway has the older table and its records)
    old.into_iter().try_for_each(|n| store.kv.put((Section::Views, n), vec![]))?;
    for block in all.chunk_by(|a, b| a.0 / ITEMS == b.0 / ITEMS) {
        let (mut out, mut last) = (Writer::default(), 0);
        for (item, views) in block {
            out.u(item % ITEMS - last);
            out.u(*views);
            last = item % ITEMS;
        }
        store.kv.put((Section::Views, block[0].0 / ITEMS), pack(&out.0)?)?;
    }
    store.kv.commit()?;
    Ok(())
}

fn read(store: &Store, block: u64) -> io::Result<Vec<(u64, u64)>> {
    let Some(data) = store.kv.get((Section::Views, block))? else { return Ok(vec![]) };
    let data = unpack(&data)?;
    let (mut r, mut all, mut last) = (Reader::new(&data), vec![], block * ITEMS);
    while !r.is_empty() {
        last += r.u();
        all.push((last, r.u()));
    }
    if r.ok() { Ok(all) } else { Err(io::Error::other("broken block of page views")) }
}

impl<'a> Views<'a> {
    pub fn kept(store: &'a Store) -> Views<'a> {
        Views::Store(store, Mutex::default())
    }

    /// `wanted`: only these are read from the file.
    pub fn read(wanted: impl Iterator<Item = u64>, file: impl BufRead) -> io::Result<Views<'a>> {
        let mut views: BTreeMap<u64, u64> = wanted.map(|q| (q, 0)).collect();
        for row in rows(file) {
            let (q, n) = row?;
            views.entry(q).and_modify(|v| *v = n);
        }
        Ok(Views::Table(views))
    }

    fn get(&self, item: u64) -> io::Result<Option<u64>> {
        let (store, blocks) = match self {
            Views::Table(all) => return Ok(all.get(&item).copied()),
            Views::Store(store, blocks) => (store, blocks),
        };
        let mut blocks = blocks.lock().unwrap();
        let block = item / ITEMS;
        if !blocks.contains_key(&block) {
            if blocks.len() >= MOST {
                blocks.clear();
            }
            blocks.insert(block, read(store, block)?);
        }
        let all = &blocks[&block];
        Ok(all.binary_search_by_key(&item, |v| v.0).ok().map(|n| all[n].1))
    }

    /// Of an object with these tags.
    pub fn importance(&self, tags: &Tags) -> io::Result<f64> {
        let views = tags.get("wikidata").and_then(first_item).map(|q| self.get(q)).transpose()?;
        Ok(owm_address::importance::importance(tags, views.flatten()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = "Entity,QRank\nQ64,1000000\nQ142398602,70000\nQ7,5\nQ4095,20\nQ4096,3000000\n";

    #[test]
    fn a_store_says_the_same_as_the_file() {
        let dir = std::env::temp_dir().join(format!("owm-views-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut store = Store::open(&dir).unwrap();
        keep(&mut store, "Entity,QRank\nQ64,1\nQ9000,1\n".as_bytes()).unwrap();
        keep(&mut store, FILE.as_bytes()).unwrap();
        let store = Store::open(&dir).unwrap();
        let (kept, table) = (Views::kept(&store), Views::read([64, 4096, 5].into_iter(), FILE.as_bytes()));
        let views = |v: &Views, items: &[u64]| -> Vec<u64> {
            items.iter().map(|q| v.get(*q).unwrap().unwrap_or(0)).collect()
        };
        assert_eq!(views(&kept, &[7, 64, 4095, 4096, 142398602]), [5, 1_000_000, 20, 3_000_000, 70_000]);
        assert_eq!(views(&kept, &[5, 9000, 500_000_000]), [0; 3], "not in there, and only in the older one");
        assert_eq!(views(&table.unwrap(), &[64, 4096, 5, 7]), [1_000_000, 3_000_000, 0, 0]);
        let city = |q: &'static str| Tags::new([("place", "city"), ("wikidata", q)]);
        assert!(kept.importance(&city("x; Q64")).unwrap() > kept.importance(&city("Q7")).unwrap());
        assert!(keep(&mut Store::open(&dir).unwrap(), "Entity\nQ1".as_bytes()).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
