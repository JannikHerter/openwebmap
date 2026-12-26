//! Positions and distances. Everything that decides something is computed in whole numbers, or with + - * / and
//! square roots, which every processor rounds alike: the same data has to give the same address on every machine.

/// A position on the web mercator square, 2^32 units wide and high, (0, 0) at the top left. The projection keeps
/// angles, so near a point "closer" is the same as on the ground and needs no trigonometry.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct Spot {
    pub x: u32,
    pub y: u32,
}

/// Metres on the ground per unit at this height of the map. 1 / cosh(t) with cosh as a series: 24 terms are exact to
/// the last bits for every latitude the map has (t ≤ π).
pub fn metres_per_unit(at: Spot) -> f64 {
    const PI: f64 = std::f64::consts::PI;
    const EQUATOR: f64 = 40_075_016.685_578_5;
    let t = PI * (1.0 - f64::from(at.y) / 2_147_483_648.0);
    let (mut term, mut cosh) = (1.0, 1.0);
    for n in 1..=24 {
        term *= t * t / f64::from((2 * n - 1) * (2 * n));
        cosh += term;
    }
    EQUATOR / 4_294_967_296.0 / cosh
}

/// How many units `metres` are here.
pub fn units(at: Spot, metres: f64) -> f64 {
    metres / metres_per_unit(at)
}

/// Squared distance in units.
pub fn distance2(a: Spot, b: Spot) -> f64 {
    let (dx, dy) = (f64::from(a.x) - f64::from(b.x), f64::from(a.y) - f64::from(b.y));
    dx * dx + dy * dy
}

/// Squared distance in units from a point to a piece of a line.
pub fn segment_distance2(p: Spot, a: Spot, b: Spot) -> f64 {
    let (ax, ay) = (f64::from(a.x) - f64::from(p.x), f64::from(a.y) - f64::from(p.y));
    let (dx, dy) = (f64::from(b.x) - f64::from(a.x), f64::from(b.y) - f64::from(a.y));
    let len2 = dx * dx + dy * dy;
    let t = if len2 > 0.0 { (-(ax * dx + ay * dy) / len2).clamp(0.0, 1.0) } else { 0.0 };
    let (x, y) = (ax + t * dx, ay + t * dy);
    x * x + y * y
}

/// Squared distance to a line, or to its one point.
pub fn line_distance2(p: Spot, line: &[Spot]) -> f64 {
    match line {
        [] => f64::INFINITY,
        [only] => distance2(p, *only),
        _ => line.windows(2).map(|w| segment_distance2(p, w[0], w[1])).fold(f64::INFINITY, f64::min),
    }
}

/// Squared distance to the nearest of several lines.
pub fn lines_distance2(p: Spot, lines: &[Vec<Spot>]) -> f64 {
    lines.iter().map(|l| line_distance2(p, l)).fold(f64::INFINITY, f64::min)
}

/// From one end to the other, in units, whichever way it lies: the widest of eight directions, at most 3 % too little.
pub fn length(lines: &[Vec<Spot>]) -> f64 {
    let directions = [(1, 0), (0, 1), (1, 1), (1, -1), (2, 1), (1, 2), (2, -1), (1, -2)];
    let wide = directions.map(|(x, y): (i64, i64)| {
        let along = lines.iter().flatten().map(|p| i64::from(p.x) * x + i64::from(p.y) * y);
        let (min, max) = along.fold((i64::MAX, i64::MIN), |(min, max), v| (min.min(v), max.max(v)));
        max.saturating_sub(min).max(0) as f64 / ((x * x + y * y) as f64).sqrt()
    });
    wide.into_iter().fold(0.0, f64::max)
}

/// Whether a point is on the left of the piece of these lines that is nearest to it.
pub fn is_left(p: Spot, lines: &[Vec<Spot>]) -> bool {
    let pieces = lines.iter().flat_map(|l| l.windows(2));
    let nearest =
        pieces.min_by(|a, b| segment_distance2(p, a[0], a[1]).total_cmp(&segment_distance2(p, b[0], b[1])));
    nearest.is_some_and(|w| {
        let d = |a: u32, b: u32| i128::from(a) - i128::from(b);
        // y grows to the south, so left is where the product is negative
        d(w[1].x, w[0].x) * d(p.y, w[0].y) - d(w[1].y, w[0].y) * d(p.x, w[0].x) < 0
    })
}

/// Whether a ring's edge from `a` to `b` is to the right of `p`: an odd number of them means inside.
fn crosses(a: Spot, b: Spot, p: Spot) -> bool {
    if (a.y > p.y) == (b.y > p.y) {
        return false;
    }
    let (ax, ay, bx, by) = (i128::from(a.x), i128::from(a.y), i128::from(b.x), i128::from(b.y));
    let (px, py) = (i128::from(p.x), i128::from(p.y));
    // px < ax + (py - ay) (bx - ax) / (by - ay)
    let left = (px - ax) * (by - ay);
    let right = (py - ay) * (bx - ax);
    if by > ay { left < right } else { left > right }
}

pub fn inside(rings: &[Vec<Spot>], p: Spot) -> bool {
    rings.iter().flat_map(|r| r.windows(2)).filter(|w| crosses(w[0], w[1], p)).count() % 2 == 1
}

/// Whether an area has all of a line or outline in it, but for less than `near` units: walls that two share are seldom drawn
/// exactly alike.
pub fn covers(area: &[Vec<Spot>], what: &[Vec<Spot>], near: f64) -> bool {
    let near = near * near;
    let has = |p: Spot| inside(area, p) || lines_distance2(p, area) <= near;
    let closed = |ring: &Vec<Spot>| ring.len() > 3 && ring.first() == ring.last();
    // a yard in the middle of it
    let holds = |p: Spot| inside(what, p) && lines_distance2(p, what) > near;
    let every = |lines: &[Vec<Spot>], others: &[Vec<Spot>], fine: &dyn Fn(Spot) -> bool| {
        lines.iter().all(|line| {
            line.iter().all(|p| fine(*p)) && line.windows(2).all(|w| middles(w, others).all(fine))
        })
    };
    every(what, area, &has) && !(what.iter().all(closed) && !every(area, what, &|p| !holds(p)))
}

/// An edge cut where it crosses these lines, and of each part the middle: between two crossings of an outline an edge is all
/// inside or all outside.
fn middles(edge: &[Spot], lines: &[Vec<Spot>]) -> impl Iterator<Item = Spot> {
    let d = |a: u32, b: u32| f64::from(a) - f64::from(b);
    let from = edge[0];
    let (x, y) = (d(edge[1].x, from.x), d(edge[1].y, from.y));
    let mut cuts = vec![0.0, 1.0];
    for e in lines.iter().flat_map(|r| r.windows(2)) {
        let (ex, ey) = (d(e[1].x, e[0].x), d(e[1].y, e[0].y));
        let across = x * ey - y * ex;
        if across != 0.0 {
            let (sx, sy) = (d(e[0].x, from.x), d(e[0].y, from.y));
            cuts.push(((sx * ey - sy * ex) / across).clamp(0.0, 1.0));
        }
    }
    cuts.sort_by(f64::total_cmp);
    let parts: Vec<f64> = cuts.windows(2).map(|c| c[0].midpoint(c[1])).collect();
    let at = |a: u32, by: f64, t: f64| (f64::from(a) + by * t) as u32;
    parts.into_iter().map(move |t| Spot { x: at(from.x, x, t), y: at(from.y, y, t) })
}

/// The edges of an outline, sorted into strips from west to east: whether a point is inside depends only on those in its
/// strip, and a country has hundreds of thousands.
pub struct Outline {
    edges: Vec<(u32, [Spot; 2])>,
}

/// The height of a strip: 2^16 units, about 400 m in Europe.
const STRIP: u32 = 16;

impl Outline {
    pub fn new(rings: &[Vec<Spot>]) -> Outline {
        let mut edges = Vec::new();
        for w in rings.iter().flat_map(|r| r.windows(2)).filter(|w| w[0].y != w[1].y) {
            let (top, bottom) = (w[0].y.min(w[1].y), w[0].y.max(w[1].y));
            edges.extend((top >> STRIP..=bottom >> STRIP).map(|s| (s, [w[0], w[1]])));
        }
        edges.sort_unstable();
        edges.shrink_to_fit();
        Outline { edges }
    }

    pub fn has(&self, p: Spot) -> bool {
        let strip = p.y >> STRIP;
        let from = self.edges.partition_point(|e| e.0 < strip);
        let here = self.edges[from..].iter().take_while(|e| e.0 == strip);
        here.filter(|e| crosses(e.1[0], e.1[1], p)).count() % 2 == 1
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Bounds {
    pub min: Spot,
    pub max: Spot,
}

impl Bounds {
    pub fn of<'a>(spots: impl IntoIterator<Item = &'a Spot>) -> Option<Bounds> {
        let mut spots = spots.into_iter();
        let first = *spots.next()?;
        Some(spots.fold(Bounds { min: first, max: first }, |b, s| Bounds {
            min: Spot { x: b.min.x.min(s.x), y: b.min.y.min(s.y) },
            max: Spot { x: b.max.x.max(s.x), y: b.max.y.max(s.y) },
        }))
    }

    /// The longer side.
    pub fn size(self) -> u32 {
        (self.max.x - self.min.x).max(self.max.y - self.min.y)
    }

    /// The smallest bounds with both in them.
    pub fn and(self, other: Bounds) -> Bounds {
        Bounds {
            min: Spot { x: self.min.x.min(other.min.x), y: self.min.y.min(other.min.y) },
            max: Spot { x: self.max.x.max(other.max.x), y: self.max.y.max(other.max.y) },
        }
    }

    /// What both have in common.
    pub fn common(self, other: Bounds) -> Option<Bounds> {
        let min = Spot { x: self.min.x.max(other.min.x), y: self.min.y.max(other.min.y) };
        let max = Spot { x: self.max.x.min(other.max.x), y: self.max.y.min(other.max.y) };
        (min.x <= max.x && min.y <= max.y).then_some(Bounds { min, max })
    }

    /// Whether the line from `a` to `b` has a point in them.
    pub fn touches(self, a: Spot, b: Spot) -> bool {
        let d = |a: u32, b: u32| i128::from(a) - i128::from(b);
        let side = |x: u32, y: u32| (d(b.x, a.x) * d(y, a.y) - d(b.y, a.y) * d(x, a.x)).signum();
        let Bounds { min, max } = self;
        let corners = [side(min.x, min.y), side(min.x, max.y), side(max.x, min.y), side(max.x, max.y)];
        // all four corners on one side of the line: it passes by
        Bounds::of([&a, &b]).and_then(|line| self.common(line)).is_some()
            && corners.iter().sum::<i128>().abs() < 4
    }

    pub fn has(self, p: Spot) -> bool {
        (self.min.x..=self.max.x).contains(&p.x) && (self.min.y..=self.max.y).contains(&p.y)
    }
}

/// Things by place. Each lies in the squares it touches at the level where it is about as large as a square, so a
/// country costs no more than a house.
#[derive(Default)]
pub struct Grid {
    /// (level, x, y) of a square, and the number of a thing; sorted by [`Grid::close`]. Squares of level n are 2^n
    /// units wide.
    entries: Vec<(u64, u32)>,
    levels: u32,
}

/// The smallest squares: about 100 m in Europe.
const SMALLEST: u32 = 14;

fn square(level: u32, x: u32, y: u32) -> u64 {
    u64::from(level) << 40 | u64::from(x) << 20 | u64::from(y)
}

impl Grid {
    pub fn add(&mut self, b: Bounds, number: u32) {
        let level = (32 - b.size().leading_zeros()).clamp(SMALLEST, 31);
        self.levels |= 1 << level;
        for x in b.min.x >> level..=b.max.x >> level {
            for y in b.min.y >> level..=b.max.y >> level {
                self.entries.push((square(level, x, y), number));
            }
        }
    }

    /// Has to be called after the last [`Grid::add`].
    pub fn close(&mut self) {
        self.entries.sort_unstable();
        self.entries.shrink_to_fit();
    }

    /// The numbers near `p`, each once, ascending: all of those within `reach` units, and some that are farther.
    pub fn near(&self, p: Spot, reach: f64) -> Vec<u32> {
        let reach = reach.clamp(0.0, 4_294_967_295.0) as u32;
        let (min, max) = (
            Spot { x: p.x.saturating_sub(reach), y: p.y.saturating_sub(reach) },
            Spot { x: p.x.saturating_add(reach), y: p.y.saturating_add(reach) },
        );
        let mut found = Vec::new();
        for level in (SMALLEST..32).filter(|l| self.levels >> l & 1 == 1) {
            for x in min.x >> level..=max.x >> level {
                let first = square(level, x, min.y >> level);
                let last = square(level, x, max.y >> level);
                let from = self.entries.partition_point(|e| e.0 < first);
                found.extend(self.entries[from..].iter().take_while(|e| e.0 <= last).map(|e| e.1));
            }
        }
        found.sort_unstable();
        found.dedup();
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metres_agree_with_the_cosine() {
        for y in [0u32, 1 << 30, 1_430_000_000, 1 << 31, 3 << 30, u32::MAX] {
            let t = std::f64::consts::PI * (1.0 - f64::from(y) / 2_147_483_648.0);
            let expected = 40_075_016.685_578_5 / 4_294_967_296.0 / t.cosh();
            assert!((metres_per_unit(Spot { x: 0, y }) / expected - 1.0).abs() < 1e-12);
        }
    }

    #[test]
    fn left_of_a_road_to_the_east_is_the_north() {
        let road = [vec![Spot { x: 0, y: 100 }, Spot { x: 100, y: 100 }]];
        assert!(is_left(Spot { x: 50, y: 90 }, &road));
        assert!(!is_left(Spot { x: 50, y: 110 }, &road));
    }

    #[test]
    fn a_line_is_as_long_in_every_direction() {
        for (x, y) in [(1000, 0), (0, 1000), (707, 707), (866, 500), (966, 259), (259, 966)] {
            for line in [[(0, 0), (x, y)], [(x, 0), (0, y)]] {
                let length = length(&[line.map(|(x, y)| Spot { x, y }).to_vec()]);
                assert!((970.0..1001.0).contains(&length), "{x} {y}: {length}");
            }
        }
        assert_eq!(length(&[]), 0.0);
    }

    #[test]
    fn a_hole_is_outside() {
        let square = |a: u32, b: u32| {
            [(a, a), (b, a), (b, b), (a, b), (a, a)].iter().map(|&(x, y)| Spot { x, y }).collect::<Vec<_>>()
        };
        let rings = [square(0, 100), square(40, 60)];
        assert!(inside(&rings, Spot { x: 20, y: 50 }));
        assert!(!inside(&rings, Spot { x: 50, y: 50 }));
        assert!(!inside(&rings, Spot { x: 150, y: 50 }));
    }

    #[test]
    fn a_house_has_what_is_in_all_of_it() {
        let ring = |corners: &[(u32, u32)]| -> Vec<Spot> {
            corners.iter().chain(&corners[..1]).map(|c| Spot { x: c.0, y: c.1 }).collect()
        };
        let square = |x: u32, y: u32, to: u32| ring(&[(x, y), (to, y), (to, to), (x, to)]);
        // an L, a U on its side, and a house around a yard
        let l = [ring(&[(0, 0), (90, 0), (90, 30), (30, 30), (30, 90), (0, 90)])];
        let u = [ring(&[(0, 0), (90, 0), (90, 30), (30, 30), (30, 60), (90, 60), (90, 90), (0, 90)])];
        let yard = [square(0, 0, 90), square(30, 30, 60)];
        let fits = |house: &[Vec<Spot>], what: Vec<Spot>| covers(house, &[what], 2.0);
        assert!(fits(&l, square(5, 5, 25)));
        assert!(fits(&l, ring(&[(0, 0), (90, 0), (90, 30), (0, 30)])));
        // one that covers the corner, and one between the ends, each with all corners in the house
        assert!(!fits(&l, square(5, 5, 60)));
        assert!(!fits(&l, ring(&[(80, 5), (10, 85), (5, 80)])));
        assert!(!fits(&u, ring(&[(70, 5), (80, 5), (80, 85), (70, 85)])));
        assert!(!fits(&yard, square(10, 10, 80)));
        assert!(fits(&yard, square(5, 5, 25)));
        // a yard is one wherever its outline starts, also if a corner of it is on the wall of what is around it
        for start in 0..4 {
            let mut corners = [(30, 30), (60, 30), (60, 60), (30, 60)];
            corners.rotate_left(start);
            assert!(!fits(
                &[square(0, 0, 90), ring(&corners)],
                ring(&[(29, 10), (80, 10), (80, 80), (29, 80)])
            ));
        }
        // nor does it matter whether a wall of the yard has a point more: a shop around it, just beside its corners
        let shop = ring(&[(29, 29), (61, 29), (61, 140), (29, 140)]);
        let house = ring(&[(0, 0), (90, 0), (90, 150), (0, 150)]);
        for corners in [
            &[(30, 30), (60, 30), (60, 60), (30, 60)][..],
            &[(30, 30), (60, 30), (60, 60), (45, 60), (30, 60)],
        ] {
            assert!(!fits(&[house.clone(), ring(corners)], shop.clone()));
        }
        // a line that ends outside
        assert!(!covers(&l, &[vec![Spot { x: 20, y: 20 }, Spot { x: 20, y: 95 }]], 2.0));
        // walls that are drawn a little apart
        assert!(fits(&l, ring(&[(0, 0), (91, 1), (91, 31), (0, 29)])));
        assert!(!fits(&l, ring(&[(0, 0), (95, 0), (95, 30), (0, 30)])));
        // a road through the notch
        assert!(!covers(&l, &[vec![Spot { x: 80, y: 20 }, Spot { x: 20, y: 80 }]], 2.0));
    }

    #[test]
    fn strips_say_the_same_as_all_edges() {
        // a star over many strips, with corners at uneven places
        let corner =
            |n: u32| Spot { x: (1 << 20) + n * 77_777 % 900_001, y: (1 << 20) + n * 123_457 % 1_000_003 };
        let mut ring: Vec<Spot> = (0..40).map(corner).collect();
        ring.push(corner(0));
        let rings = [ring];
        let outline = Outline::new(&rings);
        let spots = (0..2000)
            .map(|n| Spot { x: (1 << 20) + n * 7919 % 1_000_003, y: (1 << 20) + n * 104_729 % 1_000_003 });
        let found = spots.filter(|p| {
            assert_eq!(outline.has(*p), inside(&rings, *p), "{p:?}");
            outline.has(*p)
        });
        assert!((100..1900).contains(&found.count()));
    }
}
