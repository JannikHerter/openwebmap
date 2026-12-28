//! Documents that match at least some of several queries ("at least two of these three words").

use tantivy::index::SegmentReader;
use tantivy::query::{ConstScorer, EmptyScorer, EnableScoring, Explanation, Query, Scorer, Weight};
use tantivy::{DocId, DocSet, Score, TERMINATED, TantivyError, Term};

/// The same matches as `BooleanQuery::with_minimum_required_clauses`, which reads every document
/// of every part. In "An der Burg Seülz" those are all places with a word like "der" or "burg",
/// 93 % of the search's work on an index of Europe. Whatever has two of three words has one of
/// the two rarest, so only those are read, and the common one is asked about their documents.
#[derive(Debug)]
pub struct AtLeast {
    pub min: usize,
    pub parts: Vec<Box<dyn Query>>,
}

impl Clone for AtLeast {
    fn clone(&self) -> AtLeast {
        AtLeast { min: self.min, parts: self.parts.iter().map(|q| q.box_clone()).collect() }
    }
}

impl Query for AtLeast {
    fn weight(&self, scoring: EnableScoring<'_>) -> tantivy::Result<Box<dyn Weight>> {
        let parts = self.parts.iter().map(|q| q.weight(scoring)).collect::<tantivy::Result<_>>()?;
        Ok(Box::new(AtLeastWeight { min: self.min, parts }))
    }

    fn query_terms<'a>(&'a self, visitor: &mut dyn FnMut(&'a Term, bool)) {
        self.parts.iter().for_each(|q| q.query_terms(visitor));
    }
}

struct AtLeastWeight {
    min: usize,
    parts: Vec<Box<dyn Weight>>,
}

impl Weight for AtLeastWeight {
    fn scorer(&self, segment: &SegmentReader, boost: Score) -> tantivy::Result<Box<dyn Scorer>> {
        let mut parts = Vec::with_capacity(self.parts.len());
        for w in &self.parts {
            let part = w.scorer(segment, boost)?;
            if part.doc() != TERMINATED {
                parts.push(part);
            }
        }
        if parts.len() < self.min {
            return Ok(Box::new(EmptyScorer));
        }
        Ok(Box::new(ConstScorer::new(Counted::new(self.min, parts), boost)))
    }

    fn explain(&self, _: &SegmentReader, _: DocId) -> tantivy::Result<Explanation> {
        Err(TantivyError::InvalidArgument("not needed".into()))
    }
}

struct Counted<T> {
    min: usize,
    /// the rarest first
    parts: Vec<T>,
    /// a match has at least one of the first `leads` parts
    leads: usize,
    doc: DocId,
}

impl<T: DocSet> Counted<T> {
    fn new(min: usize, mut parts: Vec<T>) -> Counted<T> {
        let min = min.max(1);
        parts.sort_by_key(|p| p.cost());
        let mut c = Counted { min, leads: parts.len() + 1 - min, parts, doc: 0 };
        c.doc = c.next(0);
        c
    }

    /// The first document from `target` on that one of the leading parts has.
    fn lead(&mut self, target: DocId) -> DocId {
        self.parts[..self.leads].iter_mut().map(|p| reach(p, target)).min().unwrap_or(TERMINATED)
    }

    /// Whether enough parts have `doc`, which the leading ones have reached.
    fn enough(&mut self, doc: DocId) -> bool {
        let mut n = self.parts[..self.leads].iter().filter(|p| p.doc() == doc).count();
        for i in self.leads..self.parts.len() {
            if n >= self.min || n + self.parts.len() - i < self.min {
                break;
            }
            n += usize::from(reach(&mut self.parts[i], doc) == doc);
        }
        n >= self.min
    }

    /// The first match from `target` on.
    fn next(&mut self, target: DocId) -> DocId {
        let mut doc = self.lead(target);
        while doc != TERMINATED && !self.enough(doc) {
            doc = self.lead(doc + 1);
        }
        doc
    }
}

/// The part's first document from `target` on (a part may be past it already).
fn reach<T: DocSet>(part: &mut T, target: DocId) -> DocId {
    if part.doc() < target { part.seek(target) } else { part.doc() }
}

impl<T: DocSet> DocSet for Counted<T> {
    fn advance(&mut self) -> DocId {
        if self.doc != TERMINATED {
            self.doc = self.next(self.doc + 1);
        }
        self.doc
    }

    fn seek(&mut self, target: DocId) -> DocId {
        if target > self.doc {
            self.doc = self.next(target);
        }
        self.doc
    }

    fn doc(&self) -> DocId {
        self.doc
    }

    fn size_hint(&self) -> u32 {
        self.parts[..self.leads].iter().map(|p| p.size_hint()).fold(0, u32::saturating_add)
    }

    fn cost(&self) -> u64 {
        self.parts[..self.leads].iter().map(|p| p.cost()).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    struct Docs(Vec<DocId>, usize);

    impl DocSet for Docs {
        fn advance(&mut self) -> DocId {
            self.1 += 1;
            self.doc()
        }
        fn doc(&self) -> DocId {
            self.0.get(self.1).copied().unwrap_or(TERMINATED)
        }
        fn size_hint(&self) -> u32 {
            self.0.len() as u32
        }
    }

    fn counted(min: usize) -> Counted<Docs> {
        let steps: [(u32, usize); 4] = [(3, 2), (0, 5), (7, 11), (15, 90)];
        Counted::new(min, steps.iter().map(|&(from, s)| Docs((from..2000).step_by(s).collect(), 0)).collect())
    }

    #[test]
    fn counts_like_a_scan() {
        for min in 1..=4 {
            let parts = counted(min).parts;
            let all: BTreeSet<DocId> =
                (0..2000).filter(|d| parts.iter().filter(|p| p.0.contains(d)).count() >= min).collect();
            assert!(!all.is_empty());
            let next = |target: DocId| all.range(target..).next().copied().unwrap_or(TERMINATED);
            for seed in 1..100u32 {
                let mut c = counted(min);
                let mut random = seed;
                assert_eq!(c.doc(), next(0));
                while c.doc() != TERMINATED {
                    random = random.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                    let (from, step) = (c.doc(), 1 + (random >> 16) % 40);
                    if random >> 8 & 1 == 0 {
                        assert_eq!(c.advance(), next(from + 1));
                    } else {
                        assert_eq!(c.seek(from + step), next(from + step));
                    }
                }
                assert_eq!(c.advance(), TERMINATED);
            }
        }
    }
}
