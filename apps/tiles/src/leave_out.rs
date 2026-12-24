//! Leaves the deep tiles of some areas out, where the map is only there to look around: a tile
//! below `zoom` that touches none of the areas with full detail becomes a mark, and the apps enlarge
//! the coarser tile there (docs/map-style.md#tiles-left-out). All marks share one copy of the bytes.

use crate::convert::Result;
use crate::pmtiles::{Area, Entry, Reader, area_ids, gzip, zoom_of, zoom_start};
use std::collections::HashSet;
use std::ops::Range;

/// As in packages/shared/src/coarser-tile.ts, where the apps read it.
const COARSER_TILE: &[u8] = b"owm:coarser";
/// In the metadata of an archive with marks (scripts/data/coarser-tiles.sh looks for it).
pub const KEY: &str = "owm:coarser_tiles";

/// `<zoom>:<west,south,east,north>[;<west,south,east,north>…]`: the deepest zoom that is whole, and
/// the areas that are at every zoom.
pub struct Rule {
    pub text: String,
    zoom: u8,
    detail: Vec<Area>,
}

impl Rule {
    pub fn parse(text: &str) -> Result<Rule> {
        let bad = || format!("not <zoom>:<west,south,east,north>[;…]: {text}");
        let (zoom, areas) = text.split_once(':').ok_or_else(bad)?;
        let area = |text: &str| -> Result<Area> {
            let sides: Vec<f64> = text.split(',').map(str::parse).collect::<std::result::Result<_, _>>()?;
            let area: Area = sides.try_into().map_err(|_| bad())?;
            let [w, s, e, n] = area;
            if w < e && s < n { Ok(area) } else { Err(bad().into()) }
        };
        let detail = areas.split(';').map(area).collect::<Result<_>>()?;
        Ok(Rule { text: text.to_owned(), zoom: zoom.parse().map_err(|_| bad())?, detail })
    }
}

/// A rule for one archive.
pub struct LeaveOut {
    zoom: u8,
    /// The ids that stay whatever is above them.
    kept: Vec<Range<u64>>,
    /// The tiles of `zoom` the archive has.
    coarse: HashSet<u64>,
    pub mark: Vec<u8>,
}

impl LeaveOut {
    pub fn new(rule: &Rule, reader: &Reader) -> Result<LeaveOut> {
        let [min, max] = [reader.header().0[100], reader.header().0[101]];
        if !(min..max).contains(&rule.zoom) {
            return Err(format!("nothing to leave out: zooms {min} to {max}, whole to {}", rule.zoom).into());
        }
        let mut coarse = HashSet::new();
        let deep = zoom_start(rule.zoom + 1);
        for e in reader.entries() {
            let e = e?;
            if e.tile_id >= deep {
                break;
            }
            let ids = e.tile_id.max(zoom_start(rule.zoom))..e.tile_id + u64::from(e.run_length);
            coarse.extend(ids);
        }
        let mut ids: Vec<_> = rule.detail.iter().flat_map(|a| area_ids(*a, rule.zoom + 1, max)).collect();
        ids.sort_by_key(|r| r.start);
        let mut kept = vec![0..deep];
        for r in ids {
            match kept.last_mut() {
                Some(last) if r.start <= last.end => last.end = last.end.max(r.end),
                _ => kept.push(r),
            }
        }
        // 1: not packed
        let mark = if reader.header().0[98] == 1 { COARSER_TILE.to_vec() } else { gzip(COARSER_TILE)? };
        Ok(LeaveOut { zoom: rule.zoom, kept, coarse, mark })
    }

    /// The entry in pieces, in order: what stays, and what is left out.
    fn pieces(&self, e: &Entry, out: &mut Vec<Piece>) {
        let end = e.tile_id + u64::from(e.run_length);
        let mut id = e.tile_id;
        let mut kept = self.kept[self.kept.partition_point(|r| r.end <= id)..].iter().peekable();
        while id < end {
            let (to, leave) = match kept.peek() {
                Some(r) if r.start <= id => {
                    let to = r.end.min(end);
                    kept.next();
                    (to, false)
                }
                next => {
                    // The curve goes through all tiles below one of `zoom` before the next one's.
                    let z = zoom_of(id);
                    let below = 2 * (z - self.zoom);
                    let above = (id - zoom_start(z)) >> below;
                    let to = zoom_start(z) + ((above + 1) << below);
                    let to = next.map_or(to, |r| r.start.min(to)).min(end);
                    // (without a tile to enlarge it stays)
                    (to, self.coarse.contains(&(zoom_start(self.zoom) + above)))
                }
            };
            let entry = Entry { tile_id: id, run_length: (to - id) as u32, ..*e };
            match out.last_mut() {
                Some(p) if p.left_out == leave && !leave => p.entry.run_length += entry.run_length,
                _ => out.push(Piece { entry, left_out: leave }),
            }
            id = to;
        }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Piece {
    pub entry: Entry,
    pub left_out: bool,
}

/// The archive's entries, cut where the rule changes. Neighbours that are left out are one piece:
/// there are millions.
pub fn pieces<'a>(
    entries: impl Iterator<Item = Result<Entry>> + Send + 'a,
    rule: Option<&'a LeaveOut>,
) -> impl Iterator<Item = Result<Piece>> + Send + 'a {
    let mut entries = entries.fuse();
    let mut ready = std::collections::VecDeque::<Piece>::new();
    let mut cut = Vec::new();
    std::iter::from_fn(move || {
        loop {
            // the last one may go on in the next entry
            match ready.front() {
                Some(p) if ready.len() > 1 || !p.left_out => return ready.pop_front().map(Ok),
                _ => {}
            }
            let Some(next) = entries.next() else { return ready.pop_front().map(Ok) };
            match (next, rule) {
                (Err(e), _) => return Some(Err(e)),
                (Ok(entry), None) => ready.push_back(Piece { entry, left_out: false }),
                (Ok(entry), Some(rule)) => rule.pieces(&entry, &mut cut),
            }
            for p in cut.drain(..) {
                match ready.back_mut() {
                    Some(last)
                        if last.left_out
                            && p.left_out
                            && last.entry.tile_id + u64::from(last.entry.run_length) == p.entry.tile_id =>
                    {
                        last.entry.run_length += p.entry.run_length;
                    }
                    _ => ready.push_back(p),
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(zoom: u8, kept: &[Range<u64>], coarse: &[u64]) -> LeaveOut {
        let mut all = vec![0..zoom_start(zoom + 1)];
        all.extend_from_slice(kept);
        LeaveOut { zoom, kept: all, coarse: coarse.iter().copied().collect(), mark: vec![] }
    }

    fn told(rule: &LeaveOut, entries: &[(u64, u32)]) -> Vec<(u64, u32, bool)> {
        let entries = entries.iter().enumerate().map(|(i, &(tile_id, run_length))| {
            Ok(Entry { tile_id, offset: i as u64, length: 1, run_length })
        });
        pieces(entries, Some(rule))
            .map(|p| p.unwrap())
            .map(|p| (p.entry.tile_id, p.entry.run_length, p.left_out))
            .collect()
    }

    #[test]
    fn cuts_runs_where_the_rule_changes() {
        // zoom 1 is ids 1 to 4, zoom 2 is 5 to 20: four below each tile of zoom 1
        let r = rule(1, &[9..11], &[1, 2, 4]);
        assert_eq!(
            told(&r, &[(0, 21)]),
            // 5-8 below 1; 9-10 are kept; 11-12 below 2; nothing above 13-16; 17-20 below 4
            [(0, 5, false), (5, 4, true), (9, 2, false), (11, 2, true), (13, 4, false), (17, 4, true)]
        );
        // single tiles: marks next to each other are one piece, a gap in the archive stays one
        assert_eq!(
            told(&r, &[(4, 1), (5, 1), (6, 1), (8, 1), (9, 1), (10, 1), (12, 1), (13, 1), (17, 1)]),
            [
                (4, 1, false),
                (5, 2, true),
                (8, 1, true),
                (9, 1, false),
                (10, 1, false),
                (12, 1, true),
                (13, 1, false),
                (17, 1, true)
            ]
        );
    }

    #[test]
    fn without_a_rule_nothing_changes() {
        let e = Entry { tile_id: 7, offset: 1, length: 2, run_length: 3 };
        let all: Vec<_> = pieces([Ok(e)].into_iter(), None).map(|p| p.unwrap()).collect();
        assert_eq!(all, [Piece { entry: e, left_out: false }]);
    }

    #[test]
    fn reads_a_rule_and_refuses_others() {
        let r = Rule::parse("10:-24.6,34.5,34.7,71.2;25.1,35.3,45.4,42.7").unwrap();
        assert_eq!((r.zoom, r.detail.len(), r.detail[0]), (10, 2, [-24.6, 34.5, 34.7, 71.2]));
        for bad in ["", "10", "10:", "x:1,2,3,4", "10:1,2,3", "10:3,2,1,4", "10:1,2,3,4;"] {
            assert!(Rule::parse(bad).is_err(), "{bad}");
        }
    }
}
