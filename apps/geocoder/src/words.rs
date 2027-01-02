//! Words with a typo: the words of the index within a few edits of one, and their documents.

use std::collections::VecDeque;
use std::io;
use std::sync::{Arc, Mutex};

use tantivy::directory::{CompositeFile, OwnedBytes};
use tantivy::index::{SegmentComponent, SegmentId, SegmentReader};
use tantivy::postings::TermInfo;
use tantivy::query::{ConstScorer, EnableScoring, Explanation, FuzzyTermQuery, Query, Scorer, Weight};
use tantivy::schema::{Field, IndexRecordOption};
use tantivy::{DocId, DocSet, HasLen, Index, Score, TERMINATED, TantivyError, Term};
use tantivy_fst::Automaton;
use tantivy_fst::raw::{CompiledAddr, Fst};

use crate::ahead::{self, side_by_side, want_all};
use crate::engine::postings_start;
use crate::query::{Docs, Union};
use crate::text;

/// The word lists of some fields, as tantivy wrote them (they stay in its mapped file).
///
/// tantivy's own fuzzy query walks a list with an automaton, but it reads the node of every next
/// letter before it asks the automaton whether a word can go on that way. Most can't: on an index
/// of Europe that was most of the typo search's work.
pub struct WordLists {
    /// (and the bytes of each)
    lists: Vec<(SegmentId, Field, Fst<OwnedBytes>, OwnedBytes)>,
    /// per segment and field: the documents of all its words
    documents: Vec<(SegmentId, Field, OwnedBytes)>,
    /// the last words looked up, the newest last: a search asks for the same ones again (for a
    /// house, then for any place), and so does the next letter's
    recent: Mutex<VecDeque<(Key, Arc<Found>)>>,
}

/// What was looked up: where, the word, the edits, and whether only its start has to fit.
type Key = (SegmentId, Field, String, u8, bool);

/// Words kept in `WordLists::recent`, more than a search has, and the documents one may have (1 MB).
const RECENT: usize = 32;
const RECENT_DOCS: usize = 250_000;

impl WordLists {
    pub fn open(index: &Index, fields: &[Field]) -> tantivy::Result<WordLists> {
        let (mut lists, mut documents) = (Vec::new(), Vec::new());
        for segment in index.searchable_segments()? {
            let file = CompositeFile::open(&segment.open_read(SegmentComponent::Postings)?)?;
            for (field, _) in index.schema().fields() {
                // (after the number of words in all documents)
                if let Some(all) = file.open_read(field).filter(|all| all.len() >= size_of::<u64>()) {
                    documents.push((segment.id(), field, all.split(size_of::<u64>()).1.read_bytes()?));
                }
            }
            let file = CompositeFile::open(&segment.open_read(SegmentComponent::Terms)?)?;
            for &field in fields {
                let Some(file) = file.open_read(field) else { continue };
                // the list, where its words' documents are, and how long that is (u64) before a
                // version and a type (u32 each), which tantivy has checked
                let (rest, end) = file.split_from_end(16);
                let end = end.read_bytes()?;
                let places = end.first_chunk().map_or(0, |n| u64::from_le_bytes(*n)) as usize;
                let list = rest.split_from_end(places).0.read_bytes()?;
                lists.push((segment.id(), field, Fst::new(list.clone()).map_err(io::Error::other)?, list));
            }
        }
        Ok(WordLists { lists, documents, recent: Default::default() })
    }

    /// The documents of all words of a field: a word's are at its `TermInfo.postings_range`.
    pub fn documents(&self, segment: SegmentId, field: Field) -> Option<&OwnedBytes> {
        self.documents.iter().find(|d| (d.0, d.1) == (segment, field)).map(|d| &d.2)
    }
}

/// The words of a list that an automaton accepts.
#[derive(Default)]
struct Accepted {
    words: Vec<Vec<u8>>,
    /// every word that starts with one of these too
    starts: Vec<Vec<u8>>,
}

/// A node of a word list that `walk` still has to read.
struct Open<S> {
    node: CompiledAddr,
    /// its letter and the one before, in `walk`'s `letters`
    letter: usize,
    /// so many letters are the typed word's, if all are
    typed: Option<usize>,
    state: S,
}

/// The words that `automaton` accepts, without those that start with `typed`. Reads only nodes that
/// can still lead to one, all of a length at once: they are spread over the list, and from the disk
/// each on its own would be a wait, thousands for a word.
fn walk<A: Automaton>(list: &Fst<OwnedBytes>, bytes: &[u8], automaton: &A, typed: &[u8]) -> Accepted
where
    A::State: Clone + PartialEq,
{
    /// A node ends at its address. Most have a few transitions of some bytes.
    const NODE: usize = 64;
    let mut accepted = Accepted::default();
    // the letters so far, each with the place of the one before (0: none)
    let mut letters = vec![(0, 0)];
    let word = |letters: &[(usize, u8)], mut at: usize| {
        let mut word = Vec::new();
        while at > 0 {
            word.push(letters[at].1);
            at = letters[at].0;
        }
        word.reverse();
        word
    };
    let mut open =
        vec![Open { node: list.root().addr(), letter: 0, typed: Some(0), state: automaton.start() }];
    let mut now = Vec::new();
    while !open.is_empty() {
        want_all(&open, |o| bytes.get((o.node + 1).saturating_sub(NODE)..=o.node).unwrap_or(&[]));
        std::mem::swap(&mut open, &mut now);
        for Open { node, letter, typed: same, state } in now.drain(..) {
            if same == Some(typed.len()) {
                continue;
            }
            let node = list.node(node);
            if automaton.is_match(&state) {
                // whatever comes next
                if (0..128).all(|b| automaton.accept(&state, b) == state) {
                    accepted.starts.push(word(&letters, letter));
                    continue;
                }
                if node.is_final() {
                    accepted.words.push(word(&letters, letter));
                }
            }
            for next in node.transitions() {
                let state = automaton.accept(&state, next.inp);
                if automaton.can_match(&state) {
                    letters.push((letter, next.inp));
                    let typed = same.filter(|n| typed[*n] == next.inp).map(|n| n + 1);
                    open.push(Open { node: next.addr, letter: letters.len() - 1, typed, state });
                }
            }
        }
    }
    accepted
}

/// Documents with a word within `max` edits of `word` (a swap of neighbours is one), or with
/// `start` one that starts with such a word. Not those with a word that starts with `word` itself
/// (`text::prefix_term`): the typo search asks for them anyway, and they are the most ("Berlin").
///
/// Its clones share what they found.
#[derive(Clone)]
pub struct Fuzzy {
    lists: Arc<WordLists>,
    field: Field,
    word: String,
    max: u8,
    start: bool,
    found: Arc<Mutex<Vec<(SegmentId, Arc<Found>)>>>,
}

/// The documents of the words that fit.
struct Found {
    /// of the rarer words, ascending
    docs: Arc<Vec<DocId>>,
    /// the most frequent words: their documents are only read as far as they are asked for
    frequent: Vec<TermInfo>,
}

/// So many words at most are `Found::frequent`, from so many documents on.
const FREQUENT: (usize, u32) = (8, 4096);

impl Fuzzy {
    pub fn new(lists: Arc<WordLists>, field: Field, word: &str, max: u8, start: bool) -> Fuzzy {
        Fuzzy { lists, field, word: word.to_string(), max, start, found: Default::default() }
    }

    /// The documents, from this query's clones, the last searches or the index.
    fn found(&self, segment: &SegmentReader) -> tantivy::Result<Arc<Found>> {
        let id = segment.segment_id();
        let mut own = self.found.lock().unwrap();
        if let Some((_, found)) = own.iter().find(|f| f.0 == id) {
            return Ok(found.clone());
        }
        let key = (id, self.field, self.word.clone(), self.max, self.start);
        let recent = self.lists.recent.lock().unwrap().iter().find(|r| r.0 == key).map(|r| r.1.clone());
        let found = match recent {
            Some(found) => found,
            None => {
                let found = Arc::new(self.find(segment)?);
                if found.docs.len() <= RECENT_DOCS {
                    let mut recent = self.lists.recent.lock().unwrap();
                    if recent.len() == RECENT {
                        recent.pop_front();
                    }
                    recent.push_back((key, found.clone()));
                }
                found
            }
        };
        own.push((id, found.clone()));
        Ok(found)
    }

    fn find(&self, segment: &SegmentReader) -> tantivy::Result<Found> {
        let term = Term::from_field_text(self.field, &self.word);
        let query = match self.start {
            true => FuzzyTermQuery::new_prefix(term, self.max, true),
            false => FuzzyTermQuery::new(term, self.max, true),
        };
        let typed = text::prefix_term(&self.word).as_bytes();
        let place = (segment.segment_id(), self.field);
        let accepted = match self.lists.lists.iter().find(|l| (l.0, l.1) == place) {
            Some((.., list, bytes)) => walk(list, bytes, &query.automaton()?, typed),
            None => Accepted::default(),
        };
        let postings = segment.inverted_index(self.field)?;
        // where the documents of each word are: hundreds of places too
        let words = |some: &&[Vec<u8>]| -> tantivy::Result<Vec<TermInfo>> {
            let found = some.iter().map(|word| postings.terms().get(word)).collect::<io::Result<Vec<_>>>()?;
            Ok(found.into_iter().flatten().collect())
        };
        let some: Vec<&[Vec<u8>]> = accepted.words.chunks(16).collect();
        let found = if ahead::cold() { side_by_side(&some, words) } else { some.iter().map(words).collect() };
        let mut terms: Vec<TermInfo> = Vec::with_capacity(accepted.words.len());
        for some in found {
            terms.extend(some?);
        }
        for start in &accepted.starts {
            // (no byte of a letter is 255)
            let end = [start, &[255][..]].concat();
            let mut words = postings.terms().range().ge(start).lt(end).into_stream()?;
            while words.advance() {
                if !words.key().starts_with(typed) {
                    terms.push(words.value().clone());
                }
            }
        }
        terms.sort_unstable_by_key(|t| std::cmp::Reverse(t.doc_freq));
        let n = terms.iter().take(FREQUENT.0).take_while(|t| t.doc_freq >= FREQUENT.1).count();
        let rare = terms.split_off(n);
        // (kept in `WordLists::recent`, without the room for the others)
        terms.shrink_to_fit();
        // hundreds of words, each with a few documents somewhere else
        if let Some(all) = self.lists.documents(place.0, place.1) {
            want_all(&terms.iter().chain(&rare).collect::<Vec<_>>(), |t| postings_start(all, t));
        }
        let docs = merged(segment.max_doc(), rare.iter().map(|t| t.doc_freq as usize).sum(), |add| {
            for t in &rare {
                let mut block = postings.read_block_postings_from_terminfo(t, IndexRecordOption::Basic)?;
                while !block.docs().is_empty() {
                    add(block.docs());
                    block.advance();
                }
            }
            Ok(())
        })?;
        Ok(Found { docs: Arc::new(docs), frequent: terms })
    }
}

/// The documents that `read` gives in pieces, `n` with repeats, ascending: sorted if they are few,
/// else with a bit for every document of the segment.
fn merged(
    max_doc: DocId,
    n: usize,
    read: impl FnOnce(&mut dyn FnMut(&[DocId])) -> tantivy::Result<()>,
) -> tantivy::Result<Vec<DocId>> {
    let mut docs = Vec::new();
    if n < max_doc as usize / 1024 {
        docs.reserve_exact(n);
        read(&mut |more| docs.extend_from_slice(more))?;
        docs.sort_unstable();
        docs.dedup();
        return Ok(docs);
    }
    let mut bits = vec![0u64; max_doc as usize / 64 + 1];
    read(&mut |more| more.iter().for_each(|d| bits[*d as usize / 64] |= 1 << (d % 64)))?;
    docs.reserve_exact(bits.iter().map(|b| b.count_ones() as usize).sum());
    for (i, mut b) in (0..).step_by(64).zip(bits) {
        while b != 0 {
            docs.push(i + b.trailing_zeros());
            b &= b - 1;
        }
    }
    Ok(docs)
}

impl std::fmt::Debug for Fuzzy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Fuzzy({:?}, {:?}, {}, {})", self.field, self.word, self.max, self.start)
    }
}

impl Query for Fuzzy {
    fn weight(&self, _: EnableScoring<'_>) -> tantivy::Result<Box<dyn Weight>> {
        Ok(Box::new(self.clone()))
    }
}

impl Weight for Fuzzy {
    fn scorer(&self, segment: &SegmentReader, boost: Score) -> tantivy::Result<Box<dyn Scorer>> {
        let found = self.found(segment)?;
        let postings = segment.inverted_index(self.field)?;
        let mut parts: Vec<Box<dyn DocSet>> = vec![Box::new(Docs::new(found.docs.clone()))];
        for t in &found.frequent {
            parts.push(Box::new(postings.read_postings_from_terminfo(t, IndexRecordOption::Basic)?));
        }
        parts.retain(|p| p.doc() != TERMINATED);
        Ok(Box::new(ConstScorer::new(Union::new(parts), boost)))
    }

    fn explain(&self, _: &SegmentReader, _: DocId) -> tantivy::Result<Explanation> {
        Err(TantivyError::InvalidArgument("not needed".into()))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use tantivy::collector::DocSetCollector;
    use tantivy::query::DfaWrapper;
    use tantivy::schema::{STRING, Schema};
    use tantivy::{IndexWriter, TantivyDocument};

    use super::*;

    /// Every word of up to five of these letters is a document, some several times.
    fn index() -> (Index, Field) {
        let mut schema = Schema::builder();
        let field = schema.add_text_field("w", STRING);
        let index = Index::create_in_ram(schema.build());
        let mut writer: IndexWriter = index.writer_with_num_threads(1, 15_000_000).unwrap();
        let mut words = vec![String::new()];
        let mut from = 0;
        for _ in 0..5 {
            let to = words.len();
            for i in from..to {
                words.extend(["a", "b", "é", "ж"].map(|c| words[i].clone() + c));
            }
            from = to;
        }
        for (i, word) in words.iter().enumerate().skip(1) {
            for _ in 0..1 + i % 3 {
                let mut doc = TantivyDocument::default();
                doc.add_text(field, word);
                writer.add_document(doc).unwrap();
            }
        }
        // (so frequent that its documents aren't read ahead)
        for _ in 0..FREQUENT.1 {
            let mut doc = TantivyDocument::default();
            doc.add_text(field, "abab");
            writer.add_document(doc).unwrap();
        }
        writer.commit().unwrap();
        (index, field)
    }

    #[test]
    fn finds_what_tantivy_finds() {
        let (index, field) = index();
        let searcher = index.reader().unwrap().searcher();
        let lists = Arc::new(WordLists::open(&index, &[field]).unwrap());
        let ask = |q: &dyn Query| -> BTreeSet<_> {
            searcher.search(q, &DocSetCollector).unwrap().into_iter().collect()
        };
        for word in ["abé", "abжb", "baba", "ééaжb", "xyz", "abab"] {
            let term = Term::from_field_text(field, word);
            let typed = ask(&FuzzyTermQuery::new_prefix(term.clone(), 0, true));
            for (max, start) in [(1, false), (2, false), (1, true)] {
                let mut all = ask(&match start {
                    true => FuzzyTermQuery::new_prefix(term.clone(), max, true),
                    false => FuzzyTermQuery::new(term.clone(), max, true),
                });
                let found = ask(&Fuzzy::new(lists.clone(), field, word, max, start));
                all.retain(|d| !typed.contains(d));
                assert_eq!(found, all, "{word} {max} {start}");
            }
        }
    }

    /// Reading the other nodes made the typo search on an index of Europe four times as slow.
    #[test]
    fn reads_no_node_without_a_match() {
        /// The walk asks whether a word it is at fits, once for each node it reads.
        struct Watched(DfaWrapper);
        impl Automaton for Watched {
            type State = u32;
            fn start(&self) -> u32 {
                self.0.start()
            }
            fn is_match(&self, state: &u32) -> bool {
                assert!(self.0.can_match(state));
                self.0.is_match(state)
            }
            fn can_match(&self, state: &u32) -> bool {
                self.0.can_match(state)
            }
            fn accept(&self, state: &u32, byte: u8) -> u32 {
                self.0.accept(state, byte)
            }
        }
        let (index, field) = index();
        let lists = WordLists::open(&index, &[field]).unwrap();
        let query = FuzzyTermQuery::new(Term::from_field_text(field, "abжb"), 1, true);
        let accepted =
            walk(&lists.lists[0].2, &lists.lists[0].3, &Watched(query.automaton().unwrap()), b"ab\xd0\xb6b");
        assert!(!accepted.words.is_empty());
    }

    #[test]
    fn looks_a_word_up_once() {
        let (index, field) = index();
        let searcher = index.reader().unwrap().searcher();
        let lists = Arc::new(WordLists::open(&index, &[field]).unwrap());
        let segment = searcher.segment_reader(0);
        let find =
            |word: &str, max| Fuzzy::new(lists.clone(), field, word, max, false).found(segment).unwrap();
        let first = find("abжb", 1);
        assert!(Arc::ptr_eq(&first, &find("abжb", 1)));
        assert!(!Arc::ptr_eq(&first, &find("abжb", 2)));
        for i in 0..RECENT {
            find(&format!("a{i}"), 1);
        }
        assert_eq!(lists.recent.lock().unwrap().len(), RECENT);
        assert!(!Arc::ptr_eq(&first, &find("abжb", 1)));
    }

    #[test]
    fn merges_few_and_many() {
        let pieces: [&[DocId]; 3] = [&[3, 70, 9000], &[0, 70, 128], &[9999]];
        // (sorted, then with bits: from 10,000 / 1024 on)
        for n in [7, 10] {
            let read = |add: &mut dyn FnMut(&[DocId])| {
                pieces.iter().for_each(|p| add(p));
                Ok(())
            };
            assert_eq!(merged(10_000, n, read).unwrap(), [0, 3, 70, 128, 9000, 9999]);
        }
    }
}
