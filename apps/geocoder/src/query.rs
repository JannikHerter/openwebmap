//! Queries that read less than tantivy's own do on a large index. Both give the same matches.

use std::sync::{Arc, Mutex};

use tantivy::index::{SegmentId, SegmentReader};
use tantivy::query::{ConstScorer, EmptyScorer, EnableScoring, Explanation, Query, Scorer, Weight};
use tantivy::{DocId, DocSet, Score, TERMINATED, TantivyError};

/// Documents that match any of some queries, like a boolean query of `Should` clauses.
///
/// tantivy's union collects the matches of the next 4,096 documents, which is good for reading
/// them all. Here it is mostly one side of an intersection ("de" in the name or the address,
/// within some map cells) that is asked for one document after another, far apart: then every
/// question decodes the whole stretch, and a common word costs as much as reading all of its
/// postings. This one only moves its parts to the document asked for.
#[derive(Debug)]
pub struct Any(pub Vec<Box<dyn Query>>);

impl Clone for Any {
    fn clone(&self) -> Any {
        Any(self.0.iter().map(|q| q.box_clone()).collect())
    }
}

impl Query for Any {
    fn weight(&self, scoring: EnableScoring<'_>) -> tantivy::Result<Box<dyn Weight>> {
        Ok(Box::new(AnyWeight(self.0.iter().map(|q| q.weight(scoring)).collect::<tantivy::Result<_>>()?)))
    }
}

struct AnyWeight(Vec<Box<dyn Weight>>);

impl Weight for AnyWeight {
    fn scorer(&self, segment: &SegmentReader, boost: Score) -> tantivy::Result<Box<dyn Scorer>> {
        let mut parts = Vec::with_capacity(self.0.len());
        for w in &self.0 {
            let part = w.scorer(segment, boost)?;
            if part.doc() != TERMINATED {
                parts.push(part);
            }
        }
        Ok(match parts.len() {
            0 => Box::new(EmptyScorer),
            1 => parts.remove(0),
            _ => Box::new(ConstScorer::new(Union::new(parts), boost)),
        })
    }

    fn explain(&self, _: &SegmentReader, _: DocId) -> tantivy::Result<Explanation> {
        Err(TantivyError::InvalidArgument("not needed".into()))
    }
}

struct Union<T> {
    parts: Vec<T>,
    /// the document each part is at
    at: Vec<DocId>,
    doc: DocId,
}

impl<T: DocSet> Union<T> {
    fn new(parts: Vec<T>) -> Union<T> {
        let at: Vec<DocId> = parts.iter().map(|p| p.doc()).collect();
        let doc = at.iter().copied().min().unwrap_or(TERMINATED);
        Union { parts, at, doc }
    }
}

impl<T: DocSet> DocSet for Union<T> {
    fn advance(&mut self) -> DocId {
        if self.doc == TERMINATED {
            return TERMINATED;
        }
        let mut next = TERMINATED;
        for (part, at) in self.parts.iter_mut().zip(&mut self.at) {
            if *at == self.doc {
                *at = part.advance();
            }
            next = next.min(*at);
        }
        self.doc = next;
        next
    }

    fn seek(&mut self, target: DocId) -> DocId {
        if target > self.doc {
            let mut next = TERMINATED;
            for (part, at) in self.parts.iter_mut().zip(&mut self.at) {
                if *at < target {
                    *at = part.seek(target);
                }
                next = next.min(*at);
            }
            self.doc = next;
        }
        self.doc
    }

    fn doc(&self) -> DocId {
        self.doc
    }

    fn size_hint(&self) -> u32 {
        self.parts.iter().map(|p| p.size_hint()).fold(0, u32::saturating_add)
    }

    fn cost(&self) -> u64 {
        self.parts.iter().map(|p| p.cost()).sum()
    }
}

/// A query whose matches are collected once and then shared by its clones.
///
/// tantivy's fuzzy query walks the word list with an automaton and reads the postings of every
/// word that fits, each time it is used. The typo search asks for the same words up to three
/// times: everywhere, and in the map cells around the user.
#[derive(Clone, Debug)]
pub struct Once<Q> {
    query: Q,
    /// the matching documents of the segments asked so far, ascending
    matches: Matches,
}

type Matches = Arc<Mutex<Vec<(SegmentId, Arc<Vec<DocId>>)>>>;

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

    #[test]
    fn union_like_a_set() {
        let docs = |step: u32, from: u32| Docs {
            docs: Arc::new((from..2000).step_by(step as usize).collect()),
            at: 0,
        };
        let steps = [(7, 3), (13, 0), (90, 61), (1500, 400)];
        let all: std::collections::BTreeSet<DocId> =
            steps.iter().flat_map(|&(s, f)| docs(s, f).docs.to_vec()).collect();
        let next = |target: DocId| all.range(target..).next().copied().unwrap_or(TERMINATED);
        for seed in 1..200u32 {
            let mut u = Union::new(steps.iter().map(|&(s, f)| docs(s, f)).collect());
            let mut random = seed;
            assert_eq!(u.doc(), 0);
            while u.doc() != TERMINATED {
                random = random.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                let (from, step) = (u.doc(), 1 + (random >> 16) % 40);
                if random >> 8 & 1 == 0 {
                    assert_eq!(u.advance(), next(from + 1));
                } else {
                    assert_eq!(u.seek(from + step), next(from + step));
                }
            }
        }
    }
}
