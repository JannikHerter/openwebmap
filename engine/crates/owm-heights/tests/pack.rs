//! A made-up land with a national model next to GLO-30, written as a pack and read through a store. (Real tiles are
//! in `tools/height-pack/tests`.)

use owm_heights::block::write;
use owm_heights::place::{Places, SIDE, Shape};
use owm_heights::reader::{Heights, SECTIONS, Source};
use owm_heights::tables::{self, Rule, Tables};
use owm_heights::tile::SIZE;
use owm_heights::{METRE, Raw, VERSION, train};
use owm_store::{Dataset, PackWriter, Store, cell, drive, retry};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::sync::LazyLock;

/// Counts what this thread has, and the most it had.
struct Counting;
thread_local!(static MEMORY: Cell<(usize, usize)> = const { Cell::new((0, 0)) });
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let _ = MEMORY.try_with(|m| {
            let now = m.get().0.wrapping_add(l.size());
            m.set((now, m.get().1.max(now)));
        });
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        let _ = MEMORY.try_with(|m| m.set((m.get().0.wrapping_sub(l.size()), m.get().1)));
        unsafe { System.dealloc(p, l) }
    }
}
#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// A cell of zoom 11 across 60 degrees north, in the north-west of its tile of zoom 10.
const CELL: (u32, u32) = (230, 594);

/// Hills, by rows from the north pole and degrees: the same land for every grid. The lowest places are level.
fn land(row: f64, degrees: f64) -> i32 {
    let (x, y) = (degrees * 40.0, row / 60.0);
    ((x.sin() * 90.0 + (y + x / 3.0).cos() * 140.0 + 400.0).max(220.0) * f64::from(METRE)) as i32
}

fn sample(row: i32, column: i32, per_degree: i32) -> i32 {
    land(f64::from(row), f64::from(column) / f64::from(per_degree))
}

/// The land at the pixels of a cell, in half metres.
fn pixels(places: &Places) -> Vec<i32> {
    let half = |h: i32| (h + METRE / 4).div_euclid(METRE / 2) * (METRE / 2);
    let at = |i: usize| {
        let degrees = places.column(i % SIDE, 3600) as f64 / 65536.0 / 3600.0;
        half(land(places.row(i / SIDE) as f64 / 65536.0, degrees))
    };
    (0..SIDE * SIDE).map(at).collect()
}

fn glo(places: &Places) -> Vec<Raw> {
    write::sample_planes(places, Shape::ALL, sample, |_, _, _| false)
}

fn national(places: &Places, shape: Shape, exact: bool) -> Raw {
    let all = pixels(places);
    write::pixel_plane(places, shape, exact, |x, y| all[y * SIDE + x], |_, _| false)
}

const SAMPLES: u8 = 0;
const STEPS: u8 = 1;
const EXACT: u8 = 2;

static TABLES: LazyLock<Vec<Tables>> = LazyLock::new(|| {
    let grid = |step: i32| Rule::Grid { step, offset: 0 };
    let loose = |step: i32| Rule::Loose { step };
    let places = Places::new(CELL.0, CELL.1);
    let corner = Shape::around(1).unwrap();
    let samples = write::sample_planes(&places, corner, sample, |_, _, _| false);
    vec![
        train::train(&samples, [Rule::Contour, grid(24), grid(32), grid(64)], 2),
        train::train(
            &[national(&places, corner, false)],
            [Rule::Contour, loose(24), loose(32), loose(64)],
            2,
        ),
        train::train(
            &[national(&places, corner, true)],
            [Rule::Contour, Rule::Grid { step: METRE, offset: -METRE / 4 }, Rule::Contour, Rule::Contour],
            2,
        ),
    ]
});

/// A block and the tile (column, row, zoom) that is its key.
type Block = ((u32, u32, u32), Vec<u8>);

struct Pack {
    file: Vec<u8>,
    root: u64,
}

impl Pack {
    fn new(version: u16, tables: &[u8], [samples, pixels, zooms]: [&[Block]; 3]) -> Pack {
        let mut file = Vec::new();
        let mut w = PackWriter::new(&mut file);
        let tables = [((0, 0, 0), tables.to_vec())];
        for ((name, kind, codec), blocks) in SECTIONS.into_iter().zip([&tables, samples, pixels, zooms]) {
            w.section(name, version, kind, codec);
            let key =
                |b: &Block| if name == "tables" { 0 } else { cell::from_place(b.0.0, b.0.1, b.0.2).unwrap() };
            let mut keyed: Vec<_> = blocks.iter().map(|b| (key(b), &b.1)).collect();
            keyed.sort();
            keyed.iter().for_each(|(key, bytes)| w.block(*key, bytes).unwrap());
        }
        let root = w.finish().unwrap().root;
        Pack { file, root }
    }

    /// Gives a function that reads a tile: `None` if the pack is damaged.
    fn read<T>(
        &self,
        ask: impl FnOnce(&dyn Fn(u32, u32, u32) -> Option<Option<Vec<i32>>>, &Heights) -> T,
    ) -> T {
        let store = Store::new(1 << 20);
        let heights = Heights::new(Dataset(vec![store.open(self.file.len() as u64, self.root)]));
        let read = |r: owm_store::Range| {
            self.file.get(r.offset as usize..r.offset as usize + r.len).map(<[u8]>::to_vec)
        };
        let tile = |z: u32, x: u32, y: u32| {
            Some(drive(&store, &mut retry(|s| heights.tile(s, z, x, y)), 0, read)?.0)
        };
        ask(&tile, &heights)
    }
}

/// Four cells: the north-western one has samples and in one quarter pixels, the two east and south of it samples,
/// and the last one exact pixels.
fn world() -> Pack {
    let (x, y) = CELL;
    let quarter = Shape::around(2).unwrap();
    let places = |a: u32, b: u32| Places::new(x + a, y + b);
    let samples = |a: u32, b: u32| {
        let places = places(a, b);
        let bytes = write::samples(&places, Shape::ALL, &glo(&places), &TABLES, SAMPLES).unwrap();
        ((x + a, y + b, 11), bytes)
    };
    let raw = national(&places(0, 0), quarter, false);
    let steps = write::pixels(quarter, &raw, &TABLES, STEPS, false).unwrap();
    let raw = national(&places(1, 1), Shape::ALL, true);
    let exact = write::pixels(Shape::ALL, &raw, &TABLES, EXACT, true).unwrap();
    // zoom 9: one of the four tiles in a tile of zoom 8, a plain
    let corner = Shape::around(8).unwrap();
    let plain = write::plain_plane(corner, vec![100 * METRE; SIZE * SIZE]);
    let plain = write::pixels(corner, &plain, &TABLES, STEPS, true).unwrap();
    Pack::new(
        VERSION,
        &tables::to_bytes(&TABLES),
        [
            &[samples(0, 0), samples(1, 0), samples(0, 1)],
            &[((x, y, 11), steps), ((x + 1, y + 1, 11), exact)],
            &[((28, 74, 8), plain)],
        ],
    )
}

#[test]
fn tiles_from_a_pack() {
    let ((x, y), world) = (CELL, world());
    assert_eq!(glo(&Places::new(x, y)).len(), 2, "two parts at 60 degrees");
    world.read(|get, heights| {
        let get = |z, x, y| get(z, x, y).unwrap();
        // the whole tile of zoom 10 from zoom 12, and what the land is there
        let mut tiles: Vec<Vec<i32>> = Vec::new();
        for (row, column) in (0..4).flat_map(|r| (0..4).map(move |c| (r, c))) {
            tiles.push(get(12, 2 * x + column, 2 * y + row).unwrap());
        }
        let ours = |px: usize, py: usize| tiles[py / SIZE * 4 + px / SIZE][py % SIZE * SIZE + px % SIZE];
        let cells = [(0, 0), (1, 0), (0, 1), (1, 1)].map(|(a, b)| pixels(&Places::new(x + a, y + b)));
        let truth = |px: usize, py: usize| cells[py / SIDE * 2 + px / SIDE][py % SIDE * SIDE + px % SIDE];
        // half a step of the steepest class (2 m), and half a metre each for the pixels of both
        for (py, px) in (0..2 * SIDE).flat_map(|py| (0..2 * SIDE).map(move |px| (py, px))) {
            let off = (ours(px, py) - truth(px, py)).abs();
            let most = if px >= SIDE && py >= SIDE { METRE / 2 } else { 3 * METRE };
            assert!(off <= most, "{px} {py}: {off}");
        }
        // no line where cells and sources meet: the step over a border is one like those beside it
        let step = |a: usize, b: usize, along: &dyn Fn(usize, usize) -> i32| {
            (0..2 * SIDE).map(|i| (along(b, i) - along(a, i)).abs()).sum::<i32>()
        };
        for border in [SIZE, SIDE, SIDE + SIZE] {
            let ways: [&dyn Fn(usize, usize) -> i32; 2] = [&ours, &|a, b| ours(b, a)];
            for (k, along) in ways.into_iter().enumerate() {
                let beside = step(border - 2, border - 1, along) + step(border, border + 1, along);
                let across = step(border - 1, border, along);
                assert!(across * 2 < beside * 5 / 4, "{border} {k}: {across}, beside it {beside}");
            }
        }
        for (z, x, y, by) in [(11, x + 1, y + 1, 2), (11, x, y, 2), (10, x / 2, y / 2, 4)] {
            let half = get(z, x, y).unwrap();
            let (x0, y0) = ((x % 2) as usize * SIDE * (by % 4) / 2, (y % 2) as usize * SIDE * (by % 4) / 2);
            for (i, h) in half.iter().enumerate().step_by(97) {
                let mean = truth(x0 + i % SIZE * by + by / 2, y0 + i / SIZE * by + by / 2);
                assert!((h - mean).abs() <= 6 * METRE, "zoom {z}: {h} {mean}");
            }
        }
        // zoom 9 is stored, zoom 8 is made from it, and nothing is anywhere else
        assert_eq!(get(9, 57, 149), Some(vec![100 * METRE; SIZE * SIZE]));
        let above = get(8, 28, 74).unwrap();
        assert_eq!((above[0], above[SIZE * SIZE - 1], above[SIZE / 2]), (0, 100 * METRE, 0));
        for (z, x, y) in [(12, 0, 0), (11, 0, 0), (9, 57, 148), (13, 0, 0), (5, 40, 0), (0, 0, 0)] {
            assert_eq!(get(z, x, y), None);
        }
        let store = Store::new(0);
        let sources = |x, y| heights.cell(&store, x, y).map(|c| [c.source(0, 0), c.source(1, 0)]);
        assert_eq!(sources(x + 1, y + 1), Ok([Source::Pixels; 2]));
    });
}

/// Not random, but as good for this.
fn noise(seed: u64) -> impl Iterator<Item = u8> {
    let mut x = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    std::iter::repeat_with(move || {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        (x >> 32) as u8
    })
}

/// The store checks what it loads. What was written that way, by mistake or on purpose, must not panic (in a
/// debug build an overflow is one), nor take more memory than whole cells of both kinds do.
#[test]
fn hostile_blocks() {
    let (x, y) = (230, 1022); // at the equator: the most samples
    let places = Places::new(x, y);
    let samples = write::samples(&places, Shape::ALL, &glo(&places), &TABLES, SAMPLES).unwrap();
    let raw = national(&places, Shape::ALL, false);
    let pixels = write::pixels(Shape::ALL, &raw, &TABLES, STEPS, false).unwrap();
    let good = tables::to_bytes(&TABLES);
    let all = [(0, 0), (1, 0), (0, 1), (1, 1)].map(|(a, b)| (x + a, y + b, 11));
    // returns whether each tile could be read, and the most memory
    let read = |version: u16, tables: &[u8], samples: &[u8], pixels: &[u8]| {
        let blocks = |bytes: &[u8]| all.map(|place| (place, bytes.to_vec()));
        let zooms = [((x / 4, y / 4, 9), pixels.to_vec())];
        // (zoom 10 from the four cells: its block is next to where the tile is looked for)
        let pack = Pack::new(version, tables, [&blocks(samples), &blocks(pixels), &zooms]);
        let before = MEMORY.get().0;
        MEMORY.set((before, before));
        let tiles = [(10, x / 2 + 4, y / 2), (10, x / 2, y / 2), (9, x / 4, y / 4), (12, 2 * x, 2 * y)];
        let read = pack.read(|get, _| tiles.map(|(z, x, y)| get(z, x, y).is_some()));
        (read, MEMORY.get().1 - before)
    };
    let (fine, most) = read(VERSION, &good, &samples, &pixels);
    assert_eq!(fine, [true; 4]);
    assert!(most < 31_000_000, "{most} bytes");
    assert_eq!(read(VERSION + 1, &good, &samples, &pixels).0, [false; 4]);

    let flip = |bytes: &[u8], k: usize| {
        let mut bad = bytes.to_vec();
        bad[k * 7919 % bytes.len()] ^= 1 << (k % 8);
        bad
    };
    let noisy = |bytes: &[u8], from: usize, seed: u64| {
        let mut bad = bytes.to_vec();
        bad.iter_mut().zip(noise(seed)).skip(from).for_each(|(b, n)| *b = n);
        bad
    };
    let try_all = |tables: &[u8], samples: &[u8], pixels: &[u8]| {
        let (ok, memory) = read(VERSION, tables, samples, pixels);
        assert!(memory <= most, "{memory} bytes");
        ok
    };
    for k in 1..8 {
        assert_ne!(try_all(&good, &flip(&samples, k), &pixels), [true; 4]);
        assert_ne!(try_all(&good, &samples, &flip(&pixels, k)), [true; 4]);
        try_all(&good, &samples[..samples.len() * k / 8], &pixels);
        // (the first byte is right, so that the noise is read)
        try_all(&good, &noisy(&samples, 1, k as u64), &noisy(&pixels, 1, k as u64));
    }
    for bytes in [&[0][..], &[15], &[255, 1, 2], &[6; 40], &[0x0f, 255, 255, 255, 255, 255, 255, 255, 255, 1]]
    {
        assert_eq!(try_all(&good, bytes, bytes), [true, false, false, false]);
    }
    // tables that still look like tables: other weights send heights anywhere
    let size = good.len() / TABLES.len();
    for k in 0..16 {
        let mut bad = flip(&good, k * 13);
        if k % 2 == 0 {
            let weights = (0..TABLES.len()).flat_map(|t| t * size + 20..t * size + 20 + 288);
            weights.zip(noise(k as u64)).for_each(|(i, n)| bad[i] = n);
        }
        try_all(&bad, &samples, &pixels);
    }
    for bad in [&good[..0], &good[..good.len() - 1], &good.repeat(6)] {
        assert_eq!(try_all(bad, &samples, &pixels)[1..], [false; 3]);
    }
}
