//! Where the pixels of a cell lie among the samples of GLO-30. Whole numbers only: every machine has to read
//! the same samples and weigh them the same.
//!
//! A cell is a tile of zoom 11, drawn as 1024 x 1024 pixels of zoom 12. Samples are points on a grid of
//! degrees: 3600 rows per degree, counted from the north pole, and columns counted from 180 W. Towards the
//! poles there are fewer columns per degree, so a cell across 50 or 60 degrees has two parts.

/// Pixels of zoom 12 on a side of a cell.
pub const SIDE: usize = 1024;
/// The zoom whose tiles are the cells.
pub const ZOOM: u32 = 11;
/// Rows of samples per degree.
pub const ROWS: i32 = 3600;
/// Places between samples are in multiples of 1 / 65536 of their distance.
pub const FRACTION: u32 = 16;
/// Pixels of zoom 12 around the earth.
const WORLD: u64 = (SIDE as u64) << ZOOM;

/// Samples per degree in a row.
pub fn columns(row: i32) -> i32 {
    // files of GLO-30 have a square degree each, with the row of their north edge
    let north = 90 - row.div_euclid(ROWS);
    let nearest = if north > 0 { north - 1 } else { -north };
    match nearest {
        ..50 => 3600,
        50..60 => 2400,
        60..70 => 1800,
        70..80 => 1200,
        80..85 => 720,
        _ => 360,
    }
}

/// The place of a pixel's middle, counted from 180 W, at so many samples per degree.
fn column_at(pixel: u64, per_degree: i32) -> i64 {
    // (2 pixel + 1) / (2 WORLD) of 360 degrees; WORLD is 2^21
    (((2 * pixel + 1) * 360 * per_degree as u64) >> (22 - FRACTION)) as i64
}

const ONE: i128 = 1 << 60;
/// pi / 2^60
const PI: i128 = 3_622_009_729_038_561_421;

fn times(a: i128, b: i128) -> i128 {
    (a * b) >> 60
}

/// The place of a height on the mercator plane, `at` / 2^22 from its north edge, in rows from the north pole.
fn row_at(at: u64) -> i64 {
    // u is half of pi (1 - 2y); the latitude is 2 atan(tanh u)
    let south = at > 1 << 21;
    let from_equator = (1i128 << 21) - i128::from(at);
    let u = (PI * from_equator.abs()) >> 22;
    let (mut sinh, mut cosh, mut term) = (0, 0, ONE);
    for n in 0..28 {
        *(if n % 2 == 0 { &mut cosh } else { &mut sinh }) += term;
        term = times(term, u) / (n + 1);
    }
    let mut t = (sinh << 60) / cosh;
    // atan(t) is 2 atan(t / (1 + sqrt(1 + t²))): down to 0.1, where the series is short
    for _ in 0..3 {
        let root = (((ONE + times(t, t)) as u128) << 60).isqrt() as i128;
        t = (t << 60) / (ONE + root);
    }
    let square = times(t, t);
    let (mut sum, mut power) = (0, t);
    for n in 0..12 {
        let part = power / (2 * n + 1);
        sum += if n % 2 == 0 { part } else { -part };
        power = times(power, square);
    }
    // 16 sum is the latitude, and pi are 180 degrees
    let rows = (((16 * sum) << 40) / PI * (180 * i128::from(ROWS))) >> (40 - FRACTION);
    let equator = (90 * i64::from(ROWS)) << FRACTION;
    if south { equator + rows as i64 } else { equator - rows as i64 }
}

/// A rectangle of samples and the rows of pixels that are drawn from it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Part {
    pub per_degree: i32,
    pub first_column: i32,
    pub first_row: i32,
    pub width: usize,
    pub height: usize,
    /// Rows of pixels, from the cell's first one.
    pub pixels: std::ops::Range<usize>,
}

/// A part of a cell in quarters: the pixels from `x`, `y` on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shape {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
}

const HALF: usize = SIDE / 2;

impl Shape {
    pub const ALL: Shape = Shape { x: 0, y: 0, width: SIDE, height: SIDE };

    /// The smallest one with these quarters (bit 0: north-west, 1: north-east, 2: south-west, 3: south-east).
    pub fn around(quarters: u8) -> Option<Shape> {
        let has = |bits: u8| quarters & bits != 0;
        let side =
            |low: bool, high: bool| (if low { 0 } else { HALF }, if low && high { SIDE } else { HALF });
        let ((x, width), (y, height)) = (side(has(5), has(10)), side(has(3), has(12)));
        (quarters & 15 != 0).then_some(Shape { x, y, width, height })
    }

    /// Its quarters, as `around` takes them.
    pub fn quarters(&self) -> u8 {
        (0..4).filter(|q| self.has(q % 2, q / 2)).map(|q| 1 << q).sum()
    }

    /// Whether it has a quarter: the tile of zoom 12 in this column and row of the cell.
    pub fn has(&self, column: usize, row: usize) -> bool {
        (self.x..self.x + self.width).contains(&(column * HALF))
            && (self.y..self.y + self.height).contains(&(row * HALF))
    }
}

/// Where each pixel of a cell's column and row lies among the samples.
pub struct Places {
    x: u32,
    /// rows from the north pole, in units of 1 / 2^FRACTION
    rows: Vec<i64>,
}

impl Places {
    /// For a tile of zoom 11: `x` and `y` are below 2048.
    pub fn new(x: u32, y: u32) -> Places {
        // the latitude bends little: straight lines over 64 pixels are off by less than 1 / 1000 of a row
        const STEP: usize = 64;
        let node = |k: usize| row_at(2 * (u64::from(y) * SIDE as u64 + (k * STEP) as u64) + 1);
        let nodes: Vec<i64> = (0..=SIDE / STEP).map(node).collect();
        let rows = (0..SIDE)
            .map(|i| {
                let (a, b) = (nodes[i / STEP], nodes[i / STEP + 1]);
                a + (b - a) * (i % STEP) as i64 / STEP as i64
            })
            .collect();
        Places { x, rows }
    }

    /// Metres of a pixel, in units of 1 / 16.
    pub fn pixel_size(&self) -> i32 {
        // a row is 30.87 m
        (((self.rows[SIDE - 1] - self.rows[0]) * 494 / (SIDE as i64 - 1)) >> FRACTION) as i32
    }

    pub fn row(&self, pixel: usize) -> i64 {
        self.rows[pixel]
    }

    pub fn column(&self, pixel: usize, per_degree: i32) -> i64 {
        column_at((u64::from(self.x) * SIDE as u64 + pixel as u64) % WORLD, per_degree)
    }

    /// The samples that a shape's pixels are drawn from: one or two parts, north to south.
    pub fn parts(&self, shape: Shape) -> Vec<Part> {
        let whole = |place: i64| (place >> FRACTION) as i32;
        let mut parts: Vec<Part> = Vec::new();
        let (from, to) = (shape.y, shape.y + shape.height);
        let mut start = from;
        for end in from + 1..=to {
            let per_degree = columns(whole(self.rows[start]));
            if end < to && columns(whole(self.rows[end])) == per_degree {
                continue;
            }
            // a pixel needs the sample before it and two more
            let (left, right) = (
                whole(self.column(shape.x, per_degree)),
                whole(self.column(shape.x + shape.width - 1, per_degree)),
            );
            let (top, bottom) = (whole(self.rows[start]), whole(self.rows[end - 1]));
            parts.push(Part {
                per_degree,
                first_column: left - 1,
                first_row: top - 1,
                width: (right - left) as usize + 4,
                height: (bottom - top) as usize + 4,
                pixels: start..end,
            });
            start = end;
        }
        parts
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn latitudes() {
        for k in 0..=400u64 {
            let at = k * ((1 << 22) / 400);
            let y = at as f64 / 4194304.0;
            let lat = (std::f64::consts::PI * (1.0 - 2.0 * y)).sinh().atan().to_degrees();
            let off = (90.0 - lat) * 3600.0 - row_at(at) as f64 / 65536.0;
            assert!(off.abs() < 1e-4, "{lat}: {off}");
        }
        // these bits decide which samples a pixel gets
        assert_eq!(row_at(1_234_567), 7_247_187_917);
    }

    #[test]
    fn fewer_columns_towards_the_poles() {
        let at = |north: i32| columns((90 - north) * ROWS);
        // a square degree has the row of its north edge, and not that of its south edge
        assert_eq!(
            [at(50), at(51), at(60), at(61), at(0), at(-49), at(-50)],
            [3600, 2400, 2400, 1800, 3600, 3600, 2400]
        );
    }

    #[test]
    fn a_cell_across_60_degrees_has_two_parts() {
        let cells: Vec<Vec<Part>> =
            (560..620).map(|y| Places::new(230, y).parts(Shape::ALL)).filter(|p| p.len() > 1).collect();
        assert_eq!(cells.len(), 1);
        let (north, south) = (&cells[0][0], &cells[0][1]);
        assert_eq!((north.per_degree, south.per_degree), (1800, 2400));
        assert_eq!((north.pixels.start, north.pixels.end, south.pixels.end), (0, south.pixels.start, SIDE));
        // both reach over the border: the spline needs the samples around a pixel
        assert!(north.first_row + north.height as i32 > 30 * ROWS && south.first_row < 30 * ROWS);
    }

    #[test]
    fn shapes() {
        assert_eq!(Shape::around(0), None);
        for q in 1..16 {
            // (two in opposite corners give all four)
            let s = Shape::around(q).unwrap();
            assert_eq!(s.quarters() & q, q);
            assert_eq!(Shape::around(s.quarters()), Some(s));
        }
        assert_eq!(Shape::around(6), Some(Shape::ALL));
        assert_eq!(Shape::around(8), Some(Shape { x: 512, y: 512, width: 512, height: 512 }));
    }
}
