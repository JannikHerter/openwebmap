//! Where on the map something is: positions in web mercator as integers, and the square cells the store
//! is cut into.

use crate::model::Pos;

/// The deepest cells: about 1.5 km wide in Luxembourg, the same squares as the map's tiles of zoom 14.
pub const DEEPEST: u8 = 14;

/// A position on the web mercator square, 2^32 units wide and high, (0, 0) at the top left.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub struct World {
    pub x: u32,
    pub y: u32,
}

impl From<Pos> for World {
    fn from(p: Pos) -> World {
        // 360 degrees are 2^32 units. In whole numbers, so exact
        let x = (((p.lon as i64 + 1_800_000_000).clamp(0, 3_599_999_999) as u64) << 32) / 3_600_000_000;
        // `libm` and not the standard library, which asks the system: every machine has to get the same
        let lat = (p.lat as f64 / 1e7).clamp(-85.051_128_779, 85.051_128_779).to_radians();
        let y = 0.5 - libm::asinh(libm::tan(lat)) / (2.0 * std::f64::consts::PI);
        World { x: x as u32, y: (y * 4_294_967_296.0).clamp(0.0, 4_294_967_295.0) as u32 }
    }
}

impl From<World> for Pos {
    /// The nearest position that OSM can write.
    fn from(w: World) -> Pos {
        // (without a sign: from 34.7 degrees east on the product is larger than an i64 can be)
        let lon = ((w.x as u64 * 3_600_000_000 + (1 << 31)) >> 32) as i64 - 1_800_000_000;
        let y = 2.0 * std::f64::consts::PI * (0.5 - w.y as f64 / 4_294_967_296.0);
        let lat = libm::atan(libm::sinh(y)).to_degrees();
        Pos { lon: lon as i32, lat: (lat * 1e7).round() as i32 }
    }
}

/// A box around positions, borders included.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Bounds {
    pub min: World,
    pub max: World,
}

impl Bounds {
    pub fn of(positions: impl IntoIterator<Item = World>) -> Option<Bounds> {
        positions.into_iter().fold(None, |bounds: Option<Bounds>, p| {
            Some(match bounds {
                None => Bounds { min: p, max: p },
                Some(b) => Bounds {
                    min: World { x: b.min.x.min(p.x), y: b.min.y.min(p.y) },
                    max: World { x: b.max.x.max(p.x), y: b.max.y.max(p.y) },
                },
            })
        })
    }

    pub fn meets(self, o: Bounds) -> bool {
        self.min.x <= o.max.x && self.max.x >= o.min.x && self.min.y <= o.max.y && self.max.y >= o.min.y
    }

    pub fn with(self, o: Bounds) -> Bounds {
        Bounds::of([self.min, self.max, o.min, o.max]).unwrap_or(self)
    }
}

/// One square of the map, `level` halvings deep. As a number it sorts along the Z curve, each cell
/// between its four children, so that what is close on the map is mostly close in a file.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct Cell(pub u64);

impl Cell {
    pub fn new(level: u8, x: u32, y: u32) -> Cell {
        let level = level.min(DEEPEST);
        Cell(((spread(x) | spread(y) << 1) << 1 | 1) << (2 * (DEEPEST - level)))
    }

    /// Level, x and y.
    pub fn parts(self) -> (u8, u32, u32) {
        let up = self.0.trailing_zeros() as u8 / 2;
        let z = self.0 >> (2 * up + 1);
        (DEEPEST.saturating_sub(up), gather(z), gather(z >> 1))
    }

    /// The one cell something with these bounds is stored in: at the deepest level whose cells are
    /// larger than it, the cell of its top left corner. So it lies in that cell or
    /// reaches into the next one to the right or below, and never further.
    pub fn home(b: Bounds) -> Cell {
        let size = (b.max.x - b.min.x).max(b.max.y - b.min.y);
        let level = (size.leading_zeros() as u8).min(DEEPEST);
        if level == 0 {
            return Cell::new(0, 0, 0);
        }
        Cell::new(level, b.min.x >> (32 - level), b.min.y >> (32 - level))
    }

    /// The cell of at most this level that it is in.
    pub fn up_to(self, level: u8) -> Cell {
        let (own, x, y) = self.parts();
        let up = own.saturating_sub(level);
        Cell::new(own - up, x >> up, y >> up)
    }

    /// The first and the last number of the cells in this one, itself included.
    pub fn inside(self) -> (u64, u64) {
        let below = (self.0 & self.0.wrapping_neg()) - 1;
        (self.0 - below, self.0 + below)
    }

    /// Where every cell is that can be the home of something that touches `b`: ranges of cell numbers, first
    /// and last. The many small cells of a large box aren't listed one by one, as most of them are
    /// empty: for the whole world they would be 268 million.
    pub fn homes_near(b: Bounds) -> Vec<(u64, u64)> {
        let size = (b.max.x - b.min.x).max(b.max.y - b.min.y);
        // the deepest level where the box is no wider than about two cells
        let last = (size.leading_zeros() as u8 + 1).min(DEEPEST);
        let mut ranges = vec![(Cell::new(0, 0, 0).0, Cell::new(0, 0, 0).0)];
        for level in 1..=last {
            let at = |v: u32| v >> (32 - level);
            for y in at(b.min.y).saturating_sub(1)..=at(b.max.y) {
                for x in at(b.min.x).saturating_sub(1)..=at(b.max.x) {
                    let cell = Cell::new(level, x, y);
                    ranges.push(if level == last { cell.inside() } else { (cell.0, cell.0) });
                }
            }
        }
        ranges
    }
}

/// Puts a zero bit before every bit.
fn spread(v: u32) -> u64 {
    let mut v = v as u64;
    v = (v | v << 16) & 0x0000_ffff_0000_ffff;
    v = (v | v << 8) & 0x00ff_00ff_00ff_00ff;
    v = (v | v << 4) & 0x0f0f_0f0f_0f0f_0f0f;
    v = (v | v << 2) & 0x3333_3333_3333_3333;
    (v | v << 1) & 0x5555_5555_5555_5555
}

/// Takes every other bit.
fn gather(v: u64) -> u32 {
    let mut v = v & 0x5555_5555_5555_5555;
    v = (v | v >> 1) & 0x3333_3333_3333_3333;
    v = (v | v >> 2) & 0x0f0f_0f0f_0f0f_0f0f;
    v = (v | v >> 4) & 0x00ff_00ff_00ff_00ff;
    v = (v | v >> 8) & 0x0000_ffff_0000_ffff;
    (v | v >> 16) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_land_in_the_right_tile() {
        // tile numbers from https://wiki.openstreetmap.org/wiki/Slippy_map_tilenames: Luxembourg's Place d'Armes
        let w = World::from(Pos { lon: 61_300_000, lat: 496_110_000 });
        assert_eq!((w.x >> 18, w.y >> 18), (8470, 5583));
        let corner = World::from(Pos { lon: -1_800_000_000, lat: 900_000_000 });
        assert_eq!(corner.x, 0);
        assert!(corner.y < 2, "{corner:?}");
        assert!(World::from(Pos { lon: 1_800_000_000, lat: 0 }).x >= u32::MAX - 2);
    }

    #[test]
    fn positions_come_back_everywhere() {
        for lon in (-180..180).step_by(5) {
            for lat in (-85..=85).step_by(5) {
                let pos = Pos { lon: lon * 10_000_000, lat: lat * 10_000_000 };
                let back = Pos::from(World::from(pos));
                let near = (back.lon - pos.lon).abs() <= 1 && (back.lat - pos.lat).abs() <= 1;
                assert!(near, "{pos:?} came back as {back:?}");
            }
        }
        // 180 degrees would be 2^32: the last position before it, 2 cm away
        assert_eq!(Pos::from(World::from(Pos { lon: 1_800_000_000, lat: 0 })).lon, 1_799_999_998);
    }

    #[test]
    fn cells_are_numbers_and_back() {
        for (level, x, y) in [(0, 0, 0), (1, 1, 0), (14, 8470, 5583), (14, 16383, 16383), (7, 66, 43)] {
            assert_eq!(Cell::new(level, x, y).parts(), (level, x, y));
        }
    }

    #[test]
    fn a_search_in_a_large_box_stays_short() {
        let world = Bounds { min: World { x: 0, y: 0 }, max: World { x: u32::MAX, y: u32::MAX } };
        assert!(Cell::homes_near(world).len() < 10);
    }

    #[test]
    fn a_search_finds_every_home() {
        // things of many sizes, and a box that touches each: its homes_near must include the thing's home
        let mut seed = 1u64;
        let mut random = |max: u64| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) % max
        };
        for _ in 0..2000 {
            let size = 1u64 << random(31);
            let (x, y) = (random((1 << 32) - size), random((1 << 32) - size));
            let thing = Bounds {
                min: World { x: x as u32, y: y as u32 },
                max: World { x: (x + random(size)) as u32, y: (y + random(size)) as u32 },
            };
            let query = Bounds { min: thing.max, max: thing.max };
            let home = Cell::home(thing).0;
            assert!(Cell::homes_near(query).iter().any(|r| r.0 <= home && home <= r.1), "{thing:?}");
        }
    }
}
