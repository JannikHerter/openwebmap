//! The documents of a query whose words' documents come from the disk.
//!
//! tantivy intersects one document at a time: the rare word's next one, then the block of the
//! common word's list that may have it, and so on. In memory that is the fastest way. From the disk
//! each block is a wait, hundreds in the list of a common word. Here a batch of the rare word's
//! documents is taken, all blocks that may have them are asked for, and then they are looked up.

use tantivy::directory::OwnedBytes;
use tantivy::postings::TermInfo;
use tantivy::query::Scorer;
use tantivy::{DocId, TERMINATED};

use crate::ahead::want;
use crate::engine::postings_start;

/// Documents per block of a word's list, as tantivy writes them.
const BLOCK: usize = 128;
/// Documents looked up together from the disk: at first, as the first few are often enough, and at most.
const BATCH: (usize, usize) = (32, 256);

/// A word's documents: a table of its full blocks (each the last document, u32, and the bits per
/// document, u8), then the blocks. Only read to ask for them ahead: what is in them is tantivy's to
/// say, so a mistake here would cost time, not answers.
pub struct List {
    bytes: OwnedBytes,
    /// where the table goes on, and where it ends
    table: (usize, usize),
    /// where the current block starts
    block: usize,
    /// up to here the disk was asked
    asked: usize,
}

impl List {
    /// `field`: the documents of all words of its field.
    pub fn new(field: &OwnedBytes, word: &TermInfo) -> Option<List> {
        let start = postings_start(field, word).len();
        if start >= word.postings_range.len() {
            return None;
        }
        let bytes = field.slice(word.postings_range.clone());
        // (after the table's length, whose last byte has the top bit)
        let table = bytes.iter().take(10).position(|b| b & 128 != 0)? + 1;
        let end = table + word.doc_freq as usize / BLOCK * 5;
        (end < bytes.len()).then_some(List { bytes, table: (table, end), block: end, asked: start })
    }

    /// Asks the disk for the blocks that may have these documents (ascending, and after those of
    /// the last call).
    fn want(&mut self, docs: &[DocId]) {
        for &doc in docs {
            while self.table.0 < self.table.1 {
                let Some(&[a, b, c, d, bits]) = self.bytes[self.table.0..].first_chunk() else { return };
                if u32::from_le_bytes([a, b, c, d]) >= doc {
                    break;
                }
                self.table.0 += 5;
                self.block += (bits & 31) as usize * BLOCK / 8;
            }
            // (a block has at most 31 bits per document)
            let end = (self.block + 31 * BLOCK / 8).min(self.bytes.len());
            if end > self.asked {
                let from = self.block.max(self.asked).min(end);
                want(&self.bytes[from..end]);
                self.asked = end;
            }
        }
    }
}

/// One condition of a query.
pub struct Condition {
    pub scorer: Box<dyn Scorer>,
    /// its documents have to match, or else must not
    pub must: bool,
    /// its words with long lists
    pub lists: Vec<List>,
}

/// The first `k` documents that fit all conditions. In memory (not `cold`) it takes one at a time. That
/// almost never needs a page which the batches didn't, so what was asked before doesn't wait for the disk again.
pub fn first_k(mut conditions: Vec<Condition>, k: usize, cold: bool) -> Vec<DocId> {
    // the rarest first, what must not match last
    conditions.sort_by_key(|c| (!c.must, c.scorer.cost()));
    let Some((rarest, others)) = conditions.split_first_mut().filter(|c| c.0.must) else { return Vec::new() };
    let (mut found, mut batch) = (Vec::new(), Vec::with_capacity(BATCH.1));
    let mut size = if cold { BATCH.0 } else { 1 };
    let mut doc = rarest.scorer.doc();
    while doc != TERMINATED && found.len() < k {
        batch.clear();
        while doc != TERMINATED && batch.len() < size {
            batch.push(doc);
            doc = rarest.scorer.advance();
        }
        for c in others.iter_mut() {
            c.lists.iter_mut().for_each(|l| l.want(&batch));
            batch.retain(|&doc| {
                if c.scorer.doc() < doc {
                    c.scorer.seek(doc);
                }
                (c.scorer.doc() == doc) == c.must
            });
        }
        found.extend(&batch);
        if cold {
            size = (size * 2).min(BATCH.1);
        }
        // on from where all others are (or nowhere, if the list of one has ended)
        let others = others.iter().filter(|c| c.must).map(|c| c.scorer.doc()).max();
        if let Some(target) = others.filter(|target| *target > doc) {
            doc = if target == TERMINATED { TERMINATED } else { rarest.scorer.seek(target) };
        }
    }
    found.truncate(k);
    found
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tantivy::query::{BooleanQuery, EnableScoring, Occur, Query, TermQuery};
    use tantivy::schema::{Field, IndexRecordOption, STRING, Schema, TextFieldIndexing, TextOptions};
    use tantivy::{Index, IndexWriter, TantivyDocument, Term};

    use super::*;
    use crate::query::Any;
    use crate::words::WordLists;

    /// Document i has the word "n" for every n of `EVERY` that divides it.
    const EVERY: [u32; 6] = [1, 2, 3, 7, 50, 1000];
    const DOCS: u32 = 256_000;

    fn index() -> (Index, Field) {
        let mut schema = Schema::builder();
        let words = TextFieldIndexing::default().set_tokenizer("raw").set_fieldnorms(false);
        let words = words.set_index_option(IndexRecordOption::Basic);
        let field = schema.add_text_field("w", TextOptions::from(STRING).set_indexing_options(words));
        let index = Index::create_in_ram(schema.build());
        let mut writer: IndexWriter = index.writer_with_num_threads(1, 100_000_000).unwrap();
        for i in 0..DOCS {
            let mut doc = TantivyDocument::default();
            EVERY.iter().filter(|n| i % **n == 0).for_each(|n| doc.add_text(field, n.to_string()));
            writer.add_document(doc).unwrap();
        }
        writer.commit().unwrap();
        (index, field)
    }

    #[test]
    fn finds_what_tantivy_finds() {
        let (index, field) = index();
        let searcher = index.reader().unwrap().searcher();
        let segment = searcher.segment_reader(0);
        let lists = Arc::new(WordLists::open(&index, &[field]).unwrap());
        let all = lists.documents(segment.segment_id(), field).unwrap();
        let info = |n: u32| {
            let term = Term::from_field_text(field, &n.to_string());
            segment.inverted_index(field).unwrap().get_term_info(&term).unwrap().unwrap()
        };
        let word = |n: u32| -> Box<dyn Query> {
            Box::new(TermQuery::new(Term::from_field_text(field, &n.to_string()), IndexRecordOption::Basic))
        };

        // the table of a list leads to its blocks: after the last document nothing of it is left
        let mut list = List::new(all, &info(3)).unwrap();
        list.want(&[5, 130, 4000]);
        assert_eq!(list.table.1 - list.table.0, (DOCS as usize / 3 / BLOCK - 4000 / 3 / BLOCK) * 5);
        list.want(&[DOCS]);
        assert_eq!(list.table.0, list.table.1);
        assert!(List::new(all, &info(1000)).is_none(), "short enough to be read at once");

        let scoring = EnableScoring::disabled_from_searcher(&searcher);
        use Occur::{Must, MustNot};
        for clauses in [
            vec![(Must, word(1)), (Must, word(2))],
            vec![(Must, word(3)), (MustNot, word(2)), (Must, word(1))],
            vec![(Must, word(1000)), (Must, word(1)), (Must, word(3))],
            vec![(Must, word(7)), (Must, Box::new(Any(vec![word(50), word(3)])) as Box<dyn Query>)],
            vec![(Must, word(5)), (Must, word(1))],
            vec![(MustNot, word(1))],
        ] {
            let query = BooleanQuery::new(clauses);
            let mut scorer = query.weight(scoring).unwrap().scorer(segment, 1.0).unwrap();
            let mut want = Vec::new();
            while scorer.doc() != TERMINATED {
                want.push(scorer.doc());
                scorer.advance();
            }
            for (k, cold) in [1, 60, 300, usize::MAX].into_iter().flat_map(|k| [(k, true), (k, false)]) {
                let conditions = query.clauses().iter().map(|(occur, q)| {
                    let mut lists = Vec::new();
                    q.query_terms(&mut |t, _| {
                        let index = segment.inverted_index(field).unwrap();
                        lists.extend(index.get_term_info(t).unwrap().and_then(|info| List::new(all, &info)));
                    });
                    let scorer = q.weight(scoring).unwrap().scorer(segment, 1.0).unwrap();
                    Condition { scorer, must: *occur == Must, lists }
                });
                let found = first_k(conditions.collect(), k, cold);
                assert_eq!(found, want[..k.min(want.len())], "{query:?}");
            }
        }
    }
}
