//! Where a place is shown: a point on it, near its middle.

use owm_living::model::Pos;

fn at(lon: f64, lat: f64) -> Pos {
    Pos { lon: lon.round() as i32, lat: lat.round() as i32 }
}

/// The corners that lie furthest out: west and south, east and north.
pub fn bounds(lines: &[Vec<Pos>]) -> Option<(Pos, Pos)> {
    let all = || lines.iter().flatten();
    let min = Pos { lon: all().map(|p| p.lon).min()?, lat: all().map(|p| p.lat).min()? };
    Some((min, Pos { lon: all().map(|p| p.lon).max()?, lat: all().map(|p| p.lat).max()? }))
}

/// Half way along the longest of the lines.
pub fn of_lines(lines: &[Vec<Pos>]) -> Option<Pos> {
    let first = lines.iter().flatten().next()?;
    // (a degree of longitude is shorter in the north. `libm`: the same on every machine)
    let narrow = libm::cos((first.lat as f64 / 1e7).to_radians());
    let step = |s: &[Pos]| {
        libm::hypot((s[1].lon as f64 - s[0].lon as f64) * narrow, s[1].lat as f64 - s[0].lat as f64)
    };
    let long = |l: &Vec<Pos>| l.windows(2).map(step).sum::<f64>();
    // (of two that are as long, the first)
    let (length, line) = lines.iter().map(|l| (long(l), l)).rev().max_by(|a, b| a.0.total_cmp(&b.0))?;
    let mut left = length / 2.0;
    for s in line.windows(2) {
        let d = step(s);
        if d >= left && d > 0.0 {
            let part = left / d;
            let on = |a: i32, b: i32| a as f64 + (b as f64 - a as f64) * part;
            return Some(at(on(s[0].lon, s[1].lon), on(s[0].lat, s[1].lat)));
        }
        left -= d;
    }
    line.first().copied()
}

/// Twice the area of a ring, and its center of gravity.
fn weigh(ring: &[Pos]) -> Option<(f64, f64, f64)> {
    // (from its first corner, so that the numbers stay small)
    let from = *ring.first()?;
    let near = |p: Pos| ((p.lon as f64 - from.lon as f64), (p.lat as f64 - from.lat as f64));
    let (mut area, mut x, mut y) = (0.0, 0.0, 0.0);
    for s in ring.windows(2) {
        let ((ax, ay), (bx, by)) = (near(s[0]), near(s[1]));
        let cross = ax * by - bx * ay;
        area += cross;
        x += (ax + bx) * cross;
        y += (ay + by) * cross;
    }
    (area != 0.0).then(|| (area.abs(), from.lon as f64 + x / area / 3.0, from.lat as f64 + y / area / 3.0))
}

/// How large a ring is, to compare it with others.
pub fn size(ring: &[Pos]) -> i128 {
    let cross =
        |a: Pos, b: Pos| i128::from(a.lon) * i128::from(b.lat) - i128::from(b.lon) * i128::from(a.lat);
    ring.windows(2).map(|s| cross(s[0], s[1])).sum::<i128>().abs()
}

/// The center of gravity of the largest ring. If that isn't on the area (a bend, a yard), the middle of the widest
/// piece of the area to its west and east.
pub fn of_area(rings: &[Vec<Pos>]) -> Option<Pos> {
    let largest = rings.iter().filter_map(|r| weigh(r)).rev().max_by(|a, b| a.0.total_cmp(&b.0));
    let Some((_, lon, lat)) = largest else { return of_lines(rings) };
    // where the area's borders cross this latitude
    let mut cross: Vec<f64> = vec![];
    for s in rings.iter().flat_map(|r| r.windows(2)) {
        let (a, b) = (s[0].lat as f64, s[1].lat as f64);
        if (a <= lat) != (b <= lat) {
            cross.push(s[0].lon as f64 + (s[1].lon as f64 - s[0].lon as f64) * (lat - a) / (b - a));
        }
    }
    cross.sort_by(f64::total_cmp);
    let pieces = || cross.chunks_exact(2).map(|c| (c[0], c[1]));
    if pieces().any(|(west, east)| (west..=east).contains(&lon)) {
        return Some(at(lon, lat));
    }
    let widest = pieces().rev().max_by(|a, b| (a.1 - a.0).total_cmp(&(b.1 - b.0)));
    Some(widest.map_or(at(lon, lat), |(west, east)| at((west + east) / 2.0, lat)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(all: &[(i32, i32)]) -> Vec<Pos> {
        all.iter().map(|&(lon, lat)| Pos { lon, lat }).collect()
    }

    #[test]
    fn a_street_is_shown_half_way_along() {
        let street = line(&[(0, 0), (100, 0), (100, 300)]);
        assert_eq!(of_lines(&[line(&[(0, 0), (5, 0)]), street]), Some(Pos { lon: 100, lat: 100 }));
    }

    #[test]
    fn an_area_is_shown_on_itself() {
        let square = line(&[(0, 0), (90, 0), (90, 90), (0, 90), (0, 0)]);
        assert_eq!(of_area(&[square.clone()]), Some(Pos { lon: 45, lat: 45 }));
        // a yard in the middle, a little to the west
        let yard = line(&[(20, 20), (60, 20), (60, 70), (20, 70), (20, 20)]);
        assert_eq!(of_area(&[square, yard]), Some(Pos { lon: 75, lat: 45 }));
    }
}
