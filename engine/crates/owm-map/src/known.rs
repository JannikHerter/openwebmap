//! The points a tile has so far, by their place: a line often runs along another one, such as the edge of a wood
//! along a road.

use crate::geometry::Point;

const NONE: u32 = u32::MAX;
/// Slots looked at for a place. A table that is at most half full hardly ever needs so many; a tile made
/// to need more would take forever.
const PROBES: usize = 64;
/// Earlier points looked at in one place.
const OLDER: usize = 6;

/// Where a line can go on: at the points before and after `at` on earlier lines.
#[derive(Clone, Copy, Default)]
pub struct Ways {
    pub points: [Point; 4],
    pub count: usize,
    /// Each one's number and whether it is reached in the earlier line's own direction.
    runs: [Run; 4],
}
pub type Run = (u32, bool);

#[derive(Default)]
pub struct Known {
    /// Open addressing: the latest point of a place.
    table: Vec<u32>,
    /// Per point: the one before it in the same place, and its neighbours in its line.
    older: Vec<u32>,
    next: Vec<u32>,
    previous: Vec<u32>,
}

impl Known {
    /// For fewer than `2^bits` points.
    pub fn start(&mut self, bits: u32) {
        self.table.clear();
        self.table.resize(2 << bits, NONE);
        self.older.clear();
        self.next.clear();
        self.previous.clear();
    }

    /// The slot with a place's latest point, or the free one for it.
    #[inline]
    fn slot(&self, points: &[Point], p: Point) -> Option<usize> {
        let mask = self.table.len() - 1;
        let hash = (p[0] as u32 & 0xffff | (p[1] as u32) << 16).wrapping_mul(0x9E37_79B1) >> 12;
        let slots = (hash as usize..).take(PROBES).map(|s| s & mask);
        slots.into_iter().find(|&s| self.table[s] == NONE || points[self.table[s] as usize] == p)
    }

    /// The latest point in a place.
    #[inline]
    pub fn find(&self, points: &[Point], p: Point) -> Option<u32> {
        let i = self.table[self.slot(points, p)?];
        (i != NONE).then_some(i)
    }

    /// All points from `from` on are a line, or a ring.
    pub fn add_line(&mut self, points: &[Point], from: usize, ring: bool) {
        let (first, last) = (from as u32, points.len() as u32 - 1);
        for i in first..=last {
            self.previous.push(if i > first {
                i - 1
            } else if ring {
                last
            } else {
                NONE
            });
            self.next.push(if i < last {
                i + 1
            } else if ring {
                first
            } else {
                NONE
            });
            let slot = self.slot(points, points[i as usize]);
            self.older.push(slot.map_or(NONE, |s| std::mem::replace(&mut self.table[s], i)));
        }
    }

    /// Points that no line goes along.
    pub fn skip(&mut self, count: usize) {
        for list in [&mut self.older, &mut self.next, &mut self.previous] {
            list.resize(list.len() + count, NONE);
        }
    }

    /// Where earlier lines go from the point `at`, first the one we are `on`; not back to where we came from.
    #[inline]
    pub fn ways(&self, points: &[Point], at: Point, came: Option<Point>, on: Option<Run>) -> Ways {
        let mut ways = Ways::default();
        let mut add = |i: u32, forward: bool| {
            let to = if forward { self.next[i as usize] } else { self.previous[i as usize] };
            if to == NONE || ways.count == 4 {
                return;
            }
            let p = points[to as usize];
            if p != at && Some(p) != came && !ways.points[..ways.count].contains(&p) {
                ways.points[ways.count] = p;
                ways.runs[ways.count] = (to, forward);
                ways.count += 1;
            }
        };
        if let Some((i, forward)) = on {
            add(i, forward);
        }
        let mut here = self.find(points, at);
        for _ in 0..OLDER {
            let Some(i) = here else { break };
            add(i, false);
            add(i, true);
            here = Some(self.older[i as usize]).filter(|&i| i != NONE);
        }
        ways
    }
}

impl Ways {
    /// The point of way `k` and the run it is on. `None` if there are fewer.
    pub fn take(&self, k: usize) -> Option<(Point, Run)> {
        (k < self.count).then(|| (self.points[k], self.runs[k]))
    }
}
