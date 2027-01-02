//! A made-up region with an archive and a file of GLO-30, from the tables to the check. Everything here works out
//! places and zooms by itself, in floating point: a mistake in the packer's geometry would show.

use height_pack::check::{self, Kind, broken};
use height_pack::glo::Glo;
use height_pack::plan::{National, Plan};
use height_pack::published::{Area, Published};
use height_pack::{build, train};
use openwebmap_tiles::pmtiles::{Entry, HEADER_BYTES, directory, gzip, tile_id};
use openwebmap_tiles::terrain;
use owm_heights::reader;
use owm_store::{Root, Trailer};
use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::path::{Path, PathBuf};

const SIZE: usize = 512;
/// The tile of zoom 8 with the region, near 80.7 degrees north: GLO-30 has few columns there, and small files.
const REGION: (u32, u32) = (135, 26);
/// Its square degree.
const SQUARE: &str = "Copernicus_DSM_COG_10_N80_00_E010_00_DEM";
/// Flat land and slopes of the 3DEP model (testdata/README.md).
const REAL: &[u8] = include_bytes!("../testdata/12-439-1187.webp");

/// A folder that is gone after the test.
struct Folder(PathBuf);
impl Folder {
    fn new(name: &str) -> Folder {
        let folder = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{name}-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        Folder(folder)
    }
    fn files(&self) -> Vec<String> {
        let all = std::fs::read_dir(&self.0).unwrap();
        let mut all: Vec<_> = all.map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
        all.sort();
        all
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Metres at a place: a plain in the north, hills in the south. Without edges, which samples can't have.
fn land(lon: f64, lat: f64) -> f64 {
    let high = ((80.6 - lat) * 1500.0).max(0.0);
    ((lon * 90.0).sin() * 0.7 + (lat * 500.0).cos()) * high + 200.0
}

fn latitude(y: f64, z: u8) -> f64 {
    (PI * (1.0 - 2.0 * y / f64::from(1u32 << z))).sinh().atan().to_degrees()
}

/// The land in half metres and units of 1/256 m, as a published tile of zoom 12 has it.
fn drawn(x: u32, y: u32) -> Vec<i32> {
    let at = |tile: u32, pixel: usize| f64::from(tile) + (pixel as f64 + 0.5) / SIZE as f64;
    let mut out = Vec::new();
    for row in 0..SIZE {
        let lat = latitude(at(y, row), 12);
        out.extend(
            (0..SIZE).map(|c| (land(at(x, c) / 4096.0 * 360.0 - 180.0, lat) * 2.0).round() as i32 * 128),
        );
    }
    out
}

type Tiles = BTreeMap<(u8, u32, u32), Vec<i32>>;

/// The zooms above 12, down to 0: whole metres, halves to the even one.
fn pyramid(mut tiles: Tiles) -> Tiles {
    for z in (0..12u8).rev() {
        let mut new = Tiles::new();
        for ((_, x, y), below) in tiles.iter().filter(|t| t.0.0 == z + 1) {
            let tile = new.entry((z, x / 2, y / 2)).or_insert_with(|| vec![0; SIZE * SIZE]);
            let (left, top) = (*x as usize % 2 * SIZE / 2, *y as usize % 2 * SIZE / 2);
            for (row, column) in (0..SIZE / 2).flat_map(|r| (0..SIZE / 2).map(move |c| (r, c))) {
                let at = |r: usize, c: usize| f64::from(below[(2 * row + r) * SIZE + 2 * column + c]) / 256.0;
                let mean = (at(0, 0) + at(0, 1) + at(1, 0) + at(1, 1)) / 4.0;
                tile[(top + row) * SIZE + left + column] = mean.round_ties_even() as i32 * 256;
            }
        }
        tiles.append(&mut new);
    }
    tiles
}

fn write_archive(path: &Path, tiles: &Tiles) {
    let mut sorted: Vec<_> =
        tiles.iter().map(|((z, x, y), heights)| (tile_id(*z, *x, *y), heights)).collect();
    sorted.sort();
    let (mut data, mut entries) = (Vec::new(), Vec::new());
    for (id, heights) in sorted {
        let bytes = terrain::tile(heights, SIZE).unwrap();
        let (offset, length) = (data.len() as u64, bytes.len() as u32);
        entries.push(Entry { tile_id: id, offset, length, run_length: 1 });
        data.extend(bytes);
    }
    let (root, metadata) = (directory(&entries).unwrap(), gzip(b"{}").unwrap());
    let mut head = vec![0; HEADER_BYTES];
    head[..8].copy_from_slice(b"PMTiles\x03");
    let mut at = HEADER_BYTES as u64;
    for (k, length) in [root.len(), metadata.len(), 0, data.len()].into_iter().enumerate() {
        head[8 + 16 * k..][..8].copy_from_slice(&at.to_le_bytes());
        head[16 + 16 * k..][..8].copy_from_slice(&(length as u64).to_le_bytes());
        at += length as u64;
    }
    // in order, gzip, tiles as they are, WebP, zooms 0 to 12
    head[96..102].copy_from_slice(&[1, 2, 1, 4, 0, 12]);
    for (k, v) in region().into_iter().enumerate() {
        head[102 + 4 * k..][..4].copy_from_slice(&((v * 1e7) as i32).to_le_bytes());
    }
    std::fs::write(path, [head, root, metadata, data].concat()).unwrap();
}

/// A box a little inside the region: west, south, east, north.
fn region() -> [f64; 4] {
    let (x, y) = (f64::from(REGION.0), f64::from(REGION.1));
    let west = x / 256.0 * 360.0 - 180.0;
    [west + 0.01, latitude(y + 1.0, 8) + 0.01, west + 1.39, latitude(y, 8) - 0.01]
}

fn area() -> Area {
    let sides = region().map(|v| v.to_string());
    Area::parse(&sides.join(",")).unwrap()
}

/// A file as the public bucket has them: blocks of 1024 x 1024, deflated, with predictor 3.
fn write_square(path: &Path, higher: f64) {
    const WIDTH: usize = 720;
    const BLOCK: usize = 1024;
    let mut blocks = Vec::new();
    for top in (0..3600).step_by(BLOCK) {
        let mut raw = vec![0u8; BLOCK * BLOCK * 4];
        for (row, line) in raw.as_chunks_mut::<{ BLOCK * 4 }>().0.iter_mut().enumerate().take(3600 - top) {
            let lat = 81.0 - (top + row) as f64 / 3600.0;
            for column in 0..WIDTH {
                let v = (land(10.0 + column as f64 / WIDTH as f64, lat) + higher) as f32;
                v.to_be_bytes().into_iter().enumerate().for_each(|(k, b)| line[k * BLOCK + column] = b);
            }
            for i in (1..line.len()).rev() {
                line[i] = line[i].wrapping_sub(line[i - 1]);
            }
        }
        blocks.push(miniz_oxide::deflate::compress_to_vec_zlib(&raw, 1));
    }
    // the header, 10 tags, the lists of the blocks' places and sizes, the blocks
    let lists = 8 + 2 + 10 * 12 + 4;
    let count = blocks.len() as u32;
    let mut at = lists + 8 * count;
    let mut places = Vec::new();
    for b in &blocks {
        places.push(at);
        at += b.len() as u32;
    }
    let mut out = b"II*\0\x08\0\0\0\x0a\0".to_vec();
    let one = |tag: u16, v: u32| (tag, 4u16, 1, v);
    let tags = [
        one(256, WIDTH as u32),
        one(257, 3600),
        one(258, 32),
        one(259, 8),
        one(317, 3),
        one(322, BLOCK as u32),
        one(323, BLOCK as u32),
        (324, 4, count, lists),
        (325, 4, count, lists + 4 * count),
        one(339, 3),
    ];
    for (tag, kind, count, value) in tags {
        out.extend([tag.to_le_bytes(), kind.to_le_bytes()].concat());
        out.extend([count.to_le_bytes(), value.to_le_bytes()].concat());
    }
    out.extend([0; 4]);
    places.iter().for_each(|p| out.extend(p.to_le_bytes()));
    blocks.iter().for_each(|b| out.extend((b.len() as u32).to_le_bytes()));
    out.extend(blocks.concat());
    std::fs::write(path, out).unwrap();
}

/// Of three cells side by side and below: the first is drawn from GLO-30, the second in its west from a national model,
/// the third is real and exact.
const NATIONAL: &str = "# the west of the second cell, and the third
12/2170/418 steps
12/2170/419 steps
11/1084/210 exact";

#[test]
fn from_the_sources_to_the_check() {
    let folder = Folder::new("region");
    let path = |name: &str| folder.0.join(name);
    std::fs::create_dir(path("glo")).unwrap();
    write_square(&path(&format!("glo/{SQUARE}.tif")), 0.0);
    std::fs::write(path("glo/tileList.txt"), format!("{SQUARE}\n")).unwrap();

    let mut tiles = Tiles::new();
    for (x, y) in [(1084, 209), (1085, 209)] {
        for (x, y) in [(2 * x, 2 * y), (2 * x + 1, 2 * y), (2 * x, 2 * y + 1), (2 * x + 1, 2 * y + 1)] {
            tiles.insert((12, x, y), drawn(x, y));
        }
    }
    let real = terrain::heights(REAL).unwrap().0;
    tiles.insert((12, 2168, 420), real);
    let tiles = pyramid(tiles);
    write_archive(&path("terrain.pmtiles"), &tiles);

    let published = Published::open(&path("terrain.pmtiles"), area()).unwrap();
    let glo = Glo::open(&path("glo")).unwrap();
    let plan = Plan::new(&published, &National::parse(NATIONAL).unwrap()).unwrap();
    assert_eq!(plan.0.len(), 3);
    plan.need_samples(&published, &glo).unwrap();
    let (tables, from) = train::train(&published, &glo, &plan, 2).unwrap();
    assert_eq!(from, [2, 2, 2, 10]);

    let pack = path("heights.pack");
    let (sizes, _) = build::build(&published, &glo, &plan, &tables, &pack, 1).unwrap();
    // zoom 10 as it has national heights, 8, 6, 4 and 2, as each is the mean of the one below, and 1 for zoom 0
    assert_eq!(sizes.map(|s| s.blocks), [1, 2, 2, 6]);
    let bytes = std::fs::read(&pack).unwrap();
    build::build(&published, &glo, &plan, &tables, &pack, 3).unwrap();
    assert!(std::fs::read(&pack).unwrap() == bytes, "other bytes with other threads");

    // the pack says where its tiles end: with the tile of zoom 8 that the box is in
    let root = Trailer::parse(&bytes).unwrap().root as usize;
    let [west, south, east, north] = reader::bounds(&Root::parse(&bytes[root..]).unwrap()).unwrap();
    let inside = region();
    assert!(west < inside[0] && south < inside[1] && inside[2] < east && inside[3] < north);
    let edges = [(REGION.0, west), (REGION.0 + 1, east)];
    assert!(edges.iter().all(|&(x, side)| (f64::from(x) / 256.0 * 360.0 - 180.0 - side).abs() < 1e-6));
    assert!((latitude(f64::from(REGION.1), 8) - north).abs() < 1e-6);

    let rows = check::check(&pack, &published, &plan, 2).unwrap();
    assert_eq!(broken(&rows), [""; 0]);
    let tiles_of = |kind: Kind, z: u8| rows.get(&(kind, z)).map_or(0, |r| r.tiles);
    assert_eq!(
        [Kind::Glo, Kind::Steps, Kind::Exact, Kind::ExactToday].map(|k| tiles_of(k, 12)),
        [6, 2, 1, 1]
    );
    // (all tiles of zoom 9 count, those without land too)
    assert_eq!([8, 9, 10].map(|z| tiles_of(Kind::Stored, z)), [1, 4, 2]);
    assert_eq!(rows[&(Kind::Exact, 12)].most(), 0.5, "today's steps");

    // the check sees heights that aren't the published ones, and names the tile
    let mut other = tiles.clone();
    other.get_mut(&(12, 2169, 419)).unwrap().iter_mut().take(2000).for_each(|h| *h += 5 * 256);
    write_archive(&path("other.pmtiles"), &other);
    let other = Published::open(&path("other.pmtiles"), area()).unwrap();
    let broken = broken(&check::check(&pack, &other, &plan, 1).unwrap());
    assert!(broken.len() == 1 && broken[0].contains("12/2169/419"), "{broken:?}");
    // … a pack of another list, and a damaged one
    let all_glo = Plan::new(&published, &National::default()).unwrap();
    assert!(check::check(&pack, &published, &all_glo, 1).is_err());
    let mut damaged = bytes.clone();
    damaged[bytes.len() / 2] ^= 1;
    std::fs::write(path("damaged.pack"), damaged).unwrap();
    assert!(check::check(&path("damaged.pack"), &published, &plan, 1).is_err());

    // what goes wrong leaves nothing behind, and the pack that was there
    let before = folder.files();
    let archive = path("terrain.pmtiles");
    assert!(build::build(&published, &glo, &plan, &tables, &archive, 1).is_err(), "over an archive");
    std::fs::remove_file(path(&format!("glo/{SQUARE}.tif"))).unwrap();
    let glo = Glo::open(&path("glo")).unwrap();
    assert!(plan.need_samples(&published, &glo).unwrap_err().to_string().contains(SQUARE));
    for name in ["heights.pack", "new.pack"] {
        let failed = build::build(&published, &glo, &plan, &tables, &path(name), 2);
        assert!(failed.unwrap_err().to_string().contains(SQUARE));
    }
    assert_eq!(folder.files(), before);
    assert!(std::fs::read(&pack).unwrap() == bytes);
    // land that GLO-30 doesn't have on its list: the message has the lines that keep it as published
    std::fs::write(path("glo/tileList.txt"), SQUARE.replace("N80", "N10")).unwrap();
    let nothing = Glo::open(&path("glo")).unwrap();
    let lines = plan.need_samples(&published, &nothing).unwrap_err().to_string();
    let lines: Vec<&str> = lines.lines().filter(|l| l.ends_with(" exact")).collect();
    assert!(lines.len() == 6 && lines.contains(&"12/2168/418 exact"), "{lines:?}");
    let all = National::parse(&format!("{NATIONAL}\n{}", lines.join("\n"))).unwrap();
    Plan::new(&published, &all).unwrap().need_samples(&published, &nothing).unwrap();
    std::fs::write(path("glo/tileList.txt"), "\n").unwrap();
    assert!(Glo::open(&path("glo")).is_err(), "an empty list");
    // a pack that fails the check doesn't take the place of the one that was there
    std::fs::write(path("glo/tileList.txt"), SQUARE).unwrap();
    write_square(&path(&format!("glo/{SQUARE}.tif")), 10.0);
    let higher = Glo::open(&path("glo")).unwrap();
    assert!(build::build(&published, &higher, &plan, &tables, &pack, 2).is_err());
    assert!(std::fs::read(&pack).unwrap() == bytes && path("heights.pack.failed").exists());
    assert!(!path("heights.pack.part").exists());
    // a box that the archive doesn't have
    assert!(Published::open(&archive, Area::parse("9,80.6,12,80.7").unwrap()).is_err());
}

#[test]
fn land_beside_the_squares_that_are_there() {
    let folder = Folder::new("beside");
    let path = |name: &str| folder.0.join(name);
    std::fs::create_dir(path("glo")).unwrap();
    write_square(&path(&format!("glo/{SQUARE}.tif")), 0.0);
    std::fs::write(path("glo/tileList.txt"), SQUARE).unwrap();
    let glo = Glo::open(&path("glo")).unwrap();
    // the tile across 10 degrees east, where the square begins
    let (x, y) = (2161, 419);
    let border = ((190.0 / 360.0 * 4096.0 - f64::from(x)) * SIZE as f64) as usize;
    let missing = |west: &dyn Fn(usize) -> i32| {
        let mut tile = drawn(x, y);
        for line in tile.as_chunks_mut::<SIZE>().0 {
            line[..border].iter_mut().enumerate().for_each(|(i, h)| *h = west(i) * 256);
        }
        write_archive(&path("terrain.pmtiles"), &pyramid(Tiles::from([((12, x, y), tile)])));
        let published = Published::open(&path("terrain.pmtiles"), area()).unwrap();
        let plan = Plan::new(&published, &National::default()).unwrap();
        plan.need_samples(&published, &glo).err().map(|e| e.to_string())
    };
    assert_eq!(missing(&|_| 0), None);
    // (heights reach a little over the edge)
    assert_eq!(missing(&|i| i32::from(i + 2 >= border)), None);
    // … but not higher than what is beside it
    let island = missing(&|i| 1000 * i32::from(i + 2 >= border)).unwrap();
    assert!(island.starts_with("12/2161/419 exact"), "{island}");
    assert!(missing(&|i| -i32::from(i + 2 >= border)).is_some(), "below 0, beside a hill");
    // one pixel wide, and one metre high
    let error = missing(&|i| i32::from(i == 100)).unwrap();
    assert!(error.starts_with("12/2161/419 exact\n1 tiles"), "{error}");

    // the tile across 11 degrees, where the square ends, with its three neighbours in the cell: the line that the
    // message asks for is enough, though the samples around the three are around this one too
    let mut tiles = Tiles::new();
    for (x, y) in [(2172, 418), (2173, 418), (2172, 419), (2173, 419)] {
        let mut tile = drawn(x, y);
        let border = ((191.0 / 360.0 * 4096.0 - 2173.0) * SIZE as f64) as usize;
        if (x, y) == (2173, 419) {
            tile.as_chunks_mut::<SIZE>().0.iter_mut().for_each(|line| line[border..].fill(0));
        }
        tiles.insert((12, x, y), tile);
    }
    write_archive(&path("terrain.pmtiles"), &pyramid(tiles));
    let published = Published::open(&path("terrain.pmtiles"), area()).unwrap();
    let need = |list: &str| {
        let plan = Plan::new(&published, &National::parse(list).unwrap()).unwrap();
        plan.need_samples(&published, &glo)
    };
    let error = need("").unwrap_err().to_string();
    assert!(error.starts_with("12/2173/418 exact\n1 tiles"), "{error}");
    need("12/2173/418 exact").unwrap();
}
