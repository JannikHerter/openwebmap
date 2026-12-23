//! A query whose matches are collected once and then shared by its clones.
//!
//! tantivy's fuzzy query walks the word list with an automaton and reads the postings of every
//! word that fits, each time it is used. The typo search asks for the same words up to three
//! times, everywhere and in the map cells around the user, and on an index of all of Europe that
//! is most of its time.

use std::sync::{Arc, Mutex};

use tantivy::index::{SegmentId, SegmentReader};
use tantivy::query::{ConstScorer, EnableScoring, Explanation, Query, Scorer, Weight};
use tantivy::{DocId, DocSet, Score, TERMINATED, TantivyError};

type Matches = Arc<Mutex<Vec<(SegmentId, Arc<Vec<DocId>>)>>>;

#[derive(Clone, Debug)]
pub struct Once<Q> {
    query: Q,
    /// the matching documents of the segments asked so far, ascending
    matches: Matches,
}

impl<Q: Query> Once<Q> {
    pub fn new(query: Q) -> Once<Q> {
        Once { query, matches: Matches::default() }
    }
}

impl<Q: Query + Clone> Query for Once<Q> {
    fn weight(&self, scoring: EnableScoring<'_>) -> tantivy::Result<Box<dyn Weight>> {
        Ok(Box::new(OnceWeight { weight: self.query.weight(scoring)?, matches: self.matches.clone() }))
    }
}

struct OnceWeight {
    weight: Box<dyn Weight>,
    matches: Matches,
}

impl Weight for OnceWeight {
    fn scorer(&self, segment: &SegmentReader, boost: Score) -> tantivy::Result<Box<dyn Scorer>> {
        let id = segment.segment_id();
        let mut matches = self.matches.lock().unwrap();
        let docs = match matches.iter().find(|m| m.0 == id) {
            Some((_, docs)) => docs.clone(),
            None => {
                let mut scorer = self.weight.scorer(segment, boost)?;
                let mut docs = Vec::new();
                let mut doc = scorer.doc();
                while doc != TERMINATED {
                    docs.push(doc);
                    doc = scorer.advance();
                }
                let docs = Arc::new(docs);
                matches.push((id, docs.clone()));
                docs
            }
        };
        Ok(Box::new(ConstScorer::new(Docs { docs, at: 0 }, boost)))
    }

    fn explain(&self, _: &SegmentReader, _: DocId) -> tantivy::Result<Explanation> {
        Err(TantivyError::InvalidArgument("not needed".into()))
    }
}

struct Docs {
    docs: Arc<Vec<DocId>>,
    at: usize,
}

impl DocSet for Docs {
    fn advance(&mut self) -> DocId {
        self.at += 1;
        self.doc()
    }

    fn seek(&mut self, target: DocId) -> DocId {
        // steps that double: a target is mostly near
        let rest = self.docs.get(self.at..).unwrap_or(&[]);
        let mut step = 1;
        while rest.get(step).is_some_and(|d| *d < target) {
            step *= 2;
        }
        let (from, to) = (step / 2, rest.len().min(step + 1));
        self.at += from + rest[from.min(to)..to].partition_point(|d| *d < target);
        self.doc()
    }

    fn doc(&self) -> DocId {
        self.docs.get(self.at).copied().unwrap_or(TERMINATED)
    }

    fn size_hint(&self) -> u32 {
        self.docs.len() as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeks_like_a_scan() {
        let docs: Arc<Vec<DocId>> = Arc::new(
            (0..400)
                .map(|i| i * i % 1009 + i * 7)
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .collect(),
        );
        for step in [1, 2, 3, 10, 97, 5000] {
            let mut d = Docs { docs: docs.clone(), at: 0 };
            let mut target = 0;
            while d.doc() != TERMINATED {
                target = target.max(d.doc()) + step;
                let want = docs.iter().copied().find(|x| *x >= target).unwrap_or(TERMINATED);
                assert_eq!(d.seek(target), want);
            }
            assert_eq!(d.seek(target + 1), TERMINATED);
            assert_eq!(d.advance(), TERMINATED);
        }
        assert_eq!(Docs { docs: Arc::default(), at: 0 }.seek(3), TERMINATED);
    }
}
