//! Steps between points, in integers: every processor must get the same ones.

/// In a tile's own units, 4096 to its side.
pub type Point = [i32; 2];

/// No coordinate is further from 0. A tile's edge has some points outside, but not many tiles away.
pub const FURTHEST: i32 = 1 << 16;
/// No step is longer. (Lengths read from a file are cut to this: then nothing here can overflow.)
pub const LONGEST: i32 = 2 * FURTHEST;

pub fn add(a: Point, b: Point) -> Point {
    [a[0] + b[0], a[1] + b[1]]
}
pub fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

/// The larger part of a step.
pub fn reach(v: Point) -> u32 {
    v[0].unsigned_abs().max(v[1].unsigned_abs())
}

/// A small difference, each part -1, 0 or 1, as one number below 9.
pub fn small(d: Point) -> Option<u32> {
    (reach(d) <= 1).then(|| ((d[0] + 1) * 3 + d[1] + 1) as u32)
}
/// (Any number is a step: damaged tiles have all of them.)
pub fn from_small(k: u32) -> Point {
    [k as i32 / 3 - 1, k as i32 % 3 - 1]
}

/// In which of eight directions a step goes (45 degrees each), its larger and its smaller part.
#[inline]
pub fn sector([x, y]: Point) -> (u32, i32, i32) {
    let (w, h) = (x.abs(), y.abs());
    let sector = match (w >= h, x > 0, y > 0) {
        (true, true, _) if y >= 0 => 0,
        (true, true, _) => 7,
        (true, false, true) => 3,
        (true, false, false) => 4,
        (false, true, true) => 1,
        (false, false, true) => 2,
        (false, _, false) if x < 0 => 5,
        (false, _, false) => 6,
    };
    (sector, w.max(h), w.min(h))
}
#[inline]
pub fn from_sector(sector: u32, large: i32, small: i32) -> Point {
    match sector {
        0 => [large, small],
        1 => [small, large],
        2 => [-small, large],
        3 => [-large, small],
        4 => [-large, -small],
        5 => [-small, -large],
        6 => [small, -large],
        _ => [large, -small],
    }
}

/// `a / b`, to the nearest, halves away from 0. `b` is above 0.
fn divide(a: i64, b: i64) -> i64 {
    (2 * a.abs() + b) / (2 * b) * a.signum()
}

/// A step seen from a direction: how far along it (counted on the direction's larger part), and how far beside it.
#[inline]
pub fn along(direction: Point, v: Point) -> (i32, i32) {
    let k = usize::from(direction[0].abs() < direction[1].abs());
    let far = v[k] * direction[k].signum();
    (far, v[1 - k] - beside(direction, k, far))
}
#[inline]
pub fn from_along(direction: Point, far: i32, off: i32) -> Point {
    let k = usize::from(direction[0].abs() < direction[1].abs());
    let mut v = [0; 2];
    v[k] = far * direction[k].signum();
    v[1 - k] = off + beside(direction, k, far);
    v
}
#[inline]
fn beside(direction: Point, k: usize, far: i32) -> i32 {
    let size = i64::from(direction[k].abs().max(1));
    divide(i64::from(far) * i64::from(direction[1 - k]), size) as i32
}

/// Left, right, straight on, back.
#[inline]
pub fn turned([x, y]: Point, turn: u32) -> Point {
    match turn {
        0 => [-y, x],
        1 => [y, -x],
        2 => [x, y],
        _ => [-x, -y],
    }
}

/// Where a ring's last corner is if it has a right angle there and at its start: `at` is the corner before with the
/// step `before` to it, `first` the first step from `start`.
pub fn last_corner(at: Point, before: Point, start: Point, first: Point) -> Option<Point> {
    let wide = |[x, y]: Point| [i64::from(x), i64::from(y)];
    let cross = |a: [i64; 2], b: [i64; 2]| a[0] * b[1] - a[1] * b[0];
    let (u, v) = (wide(turned(before, 0)), wide(turned(first, 0)));
    let determinant = cross(u, v);
    if determinant == 0 {
        return None;
    }
    let size = determinant.abs();
    let far = cross(wide(sub(start, at)), v) * determinant.signum();
    let corner = |k: usize| divide(far * u[k], size).checked_add(i64::from(at[k]));
    let q = [corner(0)?, corner(1)?];
    (q[0].abs().max(q[1].abs()) <= i64::from(FURTHEST)).then(|| q.map(|v| v as i32))
}

/// The centre of gravity of an area.
pub fn centroid<'a>(rings: impl Iterator<Item = &'a [Point]>) -> Point {
    let mut origin = None;
    let (mut area, mut sum) = (0i64, [0i64; 2]);
    for ring in rings {
        let o = *origin.get_or_insert(ring[0]);
        let mut p = sub(ring[ring.len() - 1], o).map(i64::from);
        for &q in ring {
            let q = sub(q, o).map(i64::from);
            let part = p[0] * q[1] - q[0] * p[1];
            area += part;
            // (a damaged tile's can wrap)
            sum = [0, 1].map(|k| sum[k].wrapping_add(part * (p[k] + q[k])));
            p = q;
        }
    }
    let origin = origin.unwrap_or_default();
    if area == 0 {
        return origin;
    }
    let most = i64::from(LONGEST);
    let off = sum.map(|s| divide(s.clamp(-1 << 60, 1 << 60) * area.signum(), 3 * area.abs()));
    add(origin, off.map(|v| v.clamp(-most, most) as i32))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_come_back() {
        let far = [-LONGEST, -4099, -300, -7, -1, 0, 1, 2, 5, 77, 4096, LONGEST];
        for v in far.iter().flat_map(|&x| far.map(|y| [x, y])) {
            let (s, large, small) = sector(v);
            assert!(large >= small && small >= 0);
            assert_eq!(from_sector(s, large, small), v);
            for direction in far.iter().flat_map(|&x| far.map(|y| [x, y])).filter(|&d| d != [0, 0]) {
                let (t, r) = along(direction, v);
                assert_eq!(from_along(direction, t, r), v);
            }
        }
        for k in 0..9 {
            assert_eq!(small(from_small(k)), Some(k));
        }
    }

    #[test]
    fn a_house_is_guessed() {
        // a rectangle, a little turned
        let ring = [[100, 100], [140, 110], [135, 130], [95, 120]];
        assert_eq!(last_corner(ring[2], [-5, 20], ring[0], [40, 10]), Some(ring[3]));
        assert_eq!(centroid([&ring[..]].into_iter()), [118, 115]);
        assert_eq!(last_corner([0, 0], [5, 5], [9, 9], [-5, -5]), None);
        // the furthest there is
        let f = FURTHEST;
        let ring = [[-f, -f], [f, -f], [f, f], [-f, f]];
        assert_eq!(centroid(std::iter::repeat_n(&ring[..], 10)), [0, 0]);
        // (wrong for ever more of them, but always the same)
        centroid(std::iter::repeat_n(&ring[..], 5000));
        last_corner([f, f], [2 * f, 2 * f - 1], [-f, -f], [2 * f, 2 * f]);
    }
}
