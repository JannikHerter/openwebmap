//! Words by which the server finds a place and which are in no field of it: the dump's "context",
//! the names of further areas around it. A school in Romershoven is found with "Bilzen", the town
//! the village belongs to since. The index only has them as words of its text index, so they are
//! those words of an address that the address doesn't explain.

use std::collections::HashMap;
use std::io;

use openwebmap_geocoder::engine::Engine;
use owm_search::countries::indexed_names;
use owm_search::pack::place::postcode_words;
use owm_search::text;
use tantivy::schema::IndexRecordOption;
use tantivy::{DocSet, TERMINATED};

/// The words of each place, as the number of a list of words (0: none).
pub struct Context {
    of: Vec<u32>,
    lists: Vec<String>,
}

impl Context {
    /// The words of a place, sorted, with spaces between them.
    pub fn of(&self, i: u32) -> &str {
        &self.lists[self.of[i as usize] as usize]
    }

    pub fn note(&self) -> String {
        let some = self.of.iter().filter(|i| **i > 0).count();
        format!("{some} places with further words, {} lists of them", self.lists.len() - 1)
    }
}

/// FNV-1a: words are compared by this number, there are too many to keep.
fn hash(word: &str) -> u32 {
    word.bytes().fold(0x811c_9dc5, |h, b| (h ^ b as u32).wrapping_mul(0x0100_0193))
}

/// `docs`: the index's ids of the places, ascending.
pub fn read(e: &Engine, docs: &[u32]) -> io::Result<Context> {
    // what each address explains, and the names of each place's street
    let mut addresses: HashMap<([u32; 5], Option<String>, u16), u32> = HashMap::new();
    let mut explained: Vec<Box<[u32]>> = Vec::new();
    let mut address: Vec<u32> = Vec::with_capacity(docs.len());
    let (mut street, mut ends): (Vec<u32>, Vec<u32>) = (Vec::new(), Vec::with_capacity(docs.len()));
    let mut parts: HashMap<u32, Vec<u32>> = HashMap::new();
    let country: Vec<Vec<u32>> = e
        .meta
        .country_codes
        .iter()
        .map(|cc| {
            let names = e.meta.countries.get(cc).map(|n| indexed_names(&e.meta, cc, n)).unwrap_or_default();
            names.values().chain([cc]).flat_map(|n| text::words(n)).map(|w| hash(&w)).collect()
        })
        .collect();
    for id in docs {
        let d = e.doc(*id).unwrap();
        let info = e.info(&d).unwrap_or_default();
        street.extend(info.s.iter().flat_map(|s| s.values()).flat_map(|n| text::words(n)).map(|w| hash(&w)));
        ends.push(street.len() as u32);
        let key = (info.a, info.pc, d.doc.country);
        let next = addresses.len() as u32;
        address.push(*addresses.entry(key).or_insert_with_key(|(a, pc, cc)| {
            let mut all: Vec<u32> = country[*cc as usize].clone();
            all.extend(pc.iter().flat_map(|pc| postcode_words(pc)).map(|w| hash(&w)));
            for p in a.iter().filter(|p| **p != 0) {
                all.extend(
                    parts
                        .entry(*p)
                        .or_insert_with(|| {
                            let names = e.part(*p).unwrap_or_default();
                            names.values().flat_map(|n| text::words(n)).map(|w| hash(&w)).collect()
                        })
                        .iter(),
                );
            }
            all.sort_unstable();
            all.dedup();
            explained.push(all.into());
            next
        }));
    }
    drop((addresses, parts));

    // the words left over
    let mut words: Vec<String> = Vec::new();
    let mut found: Vec<(u32, u32)> = Vec::new();
    for seg in e.searcher().segment_readers() {
        let ids = seg.fast_fields().u64("id").map_err(io::Error::other)?;
        let index = seg.inverted_index(e.fields.cf).map_err(io::Error::other)?;
        let mut terms = index.terms().stream()?;
        while let Some((term, info)) = terms.next() {
            let Ok(word) = std::str::from_utf8(term) else { continue };
            // (the pack stores them in one string)
            if text::words(word) != [word] {
                continue;
            }
            let (h, before) = (hash(word), found.len());
            let mut postings = index.read_postings_from_terminfo(info, IndexRecordOption::Basic)?;
            while postings.doc() != TERMINATED {
                let i = ids.first(postings.doc()).and_then(|id| docs.binary_search(&(id as u32)).ok());
                if let Some(i) = i {
                    let from = if i == 0 { 0 } else { ends[i - 1] };
                    let of_street = &street[from as usize..ends[i] as usize];
                    if explained[address[i] as usize].binary_search(&h).is_err() && !of_street.contains(&h) {
                        found.push((i as u32, words.len() as u32));
                    }
                }
                postings.advance();
            }
            if found.len() > before {
                words.push(word.to_string());
            }
        }
    }
    drop((explained, address, street, ends));
    found.sort_unstable();
    let mut numbers: HashMap<Vec<u32>, u32> = HashMap::new();
    let mut out = Context { of: vec![0; docs.len()], lists: vec![String::new()] };
    for group in found.chunk_by(|a, b| a.0 == b.0) {
        let list: Vec<u32> = group.iter().map(|g| g.1).collect();
        let text = |list: &Vec<u32>| {
            let mut own: Vec<&str> = list.iter().map(|w| words[*w as usize].as_str()).collect();
            own.sort_unstable();
            own.dedup();
            own.join(" ")
        };
        let number = *numbers.entry(list).or_insert_with_key(|list| {
            out.lists.push(text(list));
            out.lists.len() as u32 - 1
        });
        out.of[group[0].0 as usize] = number;
    }
    Ok(out)
}
