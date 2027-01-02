//! Tiles come back, compared by a parser that shares nothing with the coder.

use map_pack::compare::same;
use map_pack::{check::check, open_mvt, pack, tables};
use openwebmap_tiles::pmtiles::{Entry, HEADER_BYTES, directory, gzip, zoom_start};
use owm_map::{Tables, decode, encode, plain};
use std::path::{Path, PathBuf};

const REAL: [&[u8]; 2] = [
    include_bytes!("../../../crates/owm-map/testdata/15-16179-12053.mvt"),
    include_bytes!("../../../crates/owm-map/testdata/15-17237-10390.mvt"),
];

// MVT by hand

fn put(out: &mut Vec<u8>, mut v: u64) {
    while v > 127 {
        out.push(v as u8 | 128);
        v >>= 7;
    }
    out.push(v as u8);
}
fn number(out: &mut Vec<u8>, field: u64, v: u64) {
    put(out, field << 3);
    put(out, v);
}
fn bytes(out: &mut Vec<u8>, field: u64, b: &[u8]) {
    put(out, field << 3 | 2);
    put(out, b.len() as u64);
    out.extend_from_slice(b);
}
fn message(field: u64, v: u64) -> Vec<u8> {
    let mut b = vec![];
    number(&mut b, field, v);
    b
}
fn text(s: &str) -> Vec<u8> {
    let mut b = vec![];
    bytes(&mut b, 1, s.as_bytes());
    b
}
fn double(v: f64) -> Vec<u8> {
    [&[3 << 3 | 1], &v.to_le_bytes()[..]].concat()
}
fn sint(v: i64) -> Vec<u8> {
    message(6, (v << 1 ^ v >> 63) as u64)
}

#[derive(Clone)]
struct Feature {
    id: Option<u64>,
    kind: u64,
    tags: Vec<(&'static str, Vec<u8>)>,
    parts: Vec<Vec<[i32; 2]>>,
}

fn geometry(f: &Feature) -> Vec<u8> {
    let mut g = vec![];
    let mut at = [0, 0];
    for part in &f.parts {
        let first = if f.kind == 1 { part.len() } else { 1 };
        for (command, points) in [(1, &part[..first]), (2, &part[first..])] {
            if points.is_empty() {
                continue;
            }
            put(&mut g, (points.len() as u64) << 3 | command);
            for &p in points {
                for k in 0..2 {
                    let d = p[k] - at[k];
                    put(&mut g, u64::from((d << 1 ^ d >> 31) as u32));
                }
                at = p;
            }
        }
        if f.kind == 3 {
            g.push(15);
        }
    }
    g
}

fn layer(name: &str, features: &[Feature]) -> Vec<u8> {
    let mut b = vec![];
    bytes(&mut b, 1, name.as_bytes());
    let mut lists = vec![];
    for f in features {
        let mut m = vec![];
        if let Some(id) = f.id {
            number(&mut m, 1, id);
        }
        let mut tags = vec![];
        for (key, value) in &f.tags {
            // (never the same entry twice: a layer may repeat them)
            let n = lists.len() as u64;
            put(&mut tags, n);
            put(&mut tags, n);
            lists.push((*key, value.clone()));
        }
        bytes(&mut m, 2, &tags);
        number(&mut m, 3, f.kind);
        bytes(&mut m, 4, &geometry(f));
        bytes(&mut b, 2, &m);
    }
    for (key, value) in &lists {
        bytes(&mut b, 3, key.as_bytes());
        bytes(&mut b, 4, value);
    }
    number(&mut b, 5, 4096);
    number(&mut b, 15, 2);
    b
}

fn tile(layers: &[Vec<u8>]) -> Vec<u8> {
    let mut t = vec![];
    layers.iter().for_each(|l| bytes(&mut t, 3, l));
    t
}

struct Dice(u64);
impl Dice {
    fn roll(&mut self, n: u64) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) % n
    }
    fn pick<T: Clone>(&mut self, list: &[T]) -> T {
        list[self.roll(list.len() as u64) as usize].clone()
    }
}

/// A tile of everything that is allowed, likely or not.
fn wild(seed: u64) -> Vec<u8> {
    let mut d = Dice(seed);
    let ids = [0, 1, 2, 1 << 44, (1 << 44) + 7, (2 << 44) + 1, (3 << 44) + 123_456_789, 1 << 59, u64::MAX];
    let mut values = vec![
        ("kind", text("park")),
        ("kind", text("building")),
        ("kind", message(5, 3)),
        ("name", text("Ulm")),
        ("name", text("")),
        ("name", text("Café 東京")),
        ("name", text("a\0b")),
        ("name:de", text("Neu-Ulm")),
        ("name:de", message(7, 1)),
        ("ref", text("B 10")),
        ("shield_text", text("A 8;A 7")),
        ("sort_key", message(5, 7)),
        ("odd", [&[2 << 3 | 5], &1.5f32.to_le_bytes()[..]].concat()),
        ("odd", message(4, u64::MAX)),
        ("population", sint(1 << 40)),
    ];
    values.extend(
        ["7", "12", "13a", "012", "0", "12 b", "", "999999", "1000000", "3-5"]
            .map(|h| ("addr_housenumber", text(h))),
    );
    let heights =
        [5.0, 8.0, 0.0, -0.0, 3.2, 12.34, 1.0 / 3.0, -4.0, 1e9, 1e300, f64::NAN, f64::INFINITY, 38.0];
    values.extend(heights.map(|h| ("height", double(h))));
    values.extend([0, 1, 385, -1, 1 << 29, 1 << 30, i64::MIN].map(|v| ("sort_key", sint(v))));
    let layers =
        ["boundaries", "buildings", "earth", "landcover", "landuse", "places", "pois", "roads", "water"];
    let mut known: Vec<[i32; 2]> = vec![[0, 0]];
    let layers = layers.map(|name| {
        let mut features: Vec<Feature> = vec![];
        for _ in 0..d.roll(30) {
            let far = d.pick(&[3, 40, 4096, 65536]);
            let mut point = |d: &mut Dice| match d.roll(3) {
                0 => d.pick(&known),
                _ => {
                    known.push([0; 2].map(|_: i32| d.roll(2 * far + 1) as i32 - far as i32));
                    known[known.len() - 1]
                }
            };
            let kind = 1 + d.roll(3);
            let mut parts: Vec<Vec<[i32; 2]>> = vec![];
            for _ in 0..if kind == 1 { 1 } else { 1 + d.roll(3) } {
                parts.push((0..1 + d.roll(9)).map(|_| point(&mut d)).collect());
            }
            if d.roll(2) == 0 {
                // a house, turned somehow
                let ([x, y], a, b, t) = (point(&mut d), 9 + d.roll(60) as i32, 20, d.roll(9) as i32);
                let [x, y] = [x, y].map(|v| v.clamp(-65000, 65000));
                parts = vec![vec![[x, y], [x + a, y + t], [x + a - t / 2, y + t + b], [x - t / 2, y + b]]];
            }
            if d.roll(3) == 0
                && let Some(f) = features.last()
            {
                // something in the middle of the feature before
                let p = &f.parts[0];
                let n = p.len() as i32;
                parts = vec![vec![[0, 1].map(|k| p.iter().map(|p| p[k]).sum::<i32>() / n)]];
            }
            let mut tags: Vec<(&str, Vec<u8>)> = vec![];
            for _ in 0..d.roll(5) {
                let tag = d.pick(&values);
                if tags.iter().all(|t| t.0 != tag.0) {
                    tags.push(tag);
                }
            }
            let id = (d.roll(4) > 0).then(|| d.pick(&ids).wrapping_add(d.roll(3)));
            let kind = if parts.len() > 1 && kind == 1 { 2 } else { kind };
            features.push(Feature { id, kind, tags, parts });
        }
        layer(name, &features)
    });
    tile(&layers)
}

#[test]
fn tiles_come_back() {
    let wild: Vec<Vec<u8>> = (1..60).map(wild).collect();
    let all: Vec<&[u8]> = REAL.into_iter().chain(wild.iter().map(|t| &t[..])).collect();
    // with tables that know them, know others, or know nothing
    for known in [&all[..], &all[..2], &all[..0]] {
        let (tables, refused) = Tables::train(known.iter().copied());
        assert_eq!(refused, 0);
        for tile in &all {
            let packed = encode(&tables, tile).unwrap();
            same(tile, &decode(&tables, &packed).unwrap()).unwrap();
        }
    }
}

fn some_feature() -> Feature {
    let ring = vec![[0, 0], [9, 0], [9, 9]];
    Feature {
        id: Some(7),
        kind: 3,
        tags: vec![("kind", text("park")), ("sort_key", sint(5))],
        parts: vec![ring],
    }
}

/// A tile with one layer whose bytes were changed.
fn changed(change: impl FnOnce(&mut Vec<u8>)) -> Vec<u8> {
    let mut l = layer("landuse", &[some_feature()]);
    change(&mut l);
    tile(&[l])
}

#[test]
fn what_doesnt_fit_is_refused_and_kept_plain() {
    let (tables, _) = Tables::train(REAL.into_iter());
    let one = |change: &dyn Fn(&mut Feature)| {
        let mut f = some_feature();
        change(&mut f);
        tile(&[layer("landuse", &[f])])
    };
    let with_geometry = |g: &[u8]| {
        let mut f = message(3, 2);
        bytes(&mut f, 4, g);
        changed(|l| bytes(l, 2, &f))
    };
    let odd = [
        ("an unknown layer", tile(&[layer("trees", &[])])),
        ("the layers aren't in order", tile(&[layer("water", &[]), layer("earth", &[])])),
        ("the layers aren't in order", tile(&[layer("water", &[]), layer("water", &[])])),
        ("a layer of another version or extent", changed(|l| number(l, 5, 8192))),
        ("a layer of another version or extent", changed(|l| number(l, 15, 1))),
        ("an unknown field in a layer", changed(|l| number(l, 9, 1))),
        ("something other than a layer", message(3, 1)),
        ("a feature of unknown type", one(&|f| f.kind = 4)),
        ("an attribute twice", one(&|f| f.tags.push(("kind", text("wood"))))),
        ("a 0 in an attribute's name", one(&|f| f.tags.push(("a\0", text("wood"))))),
        ("a point far outside the tile", one(&|f| f.parts[0][1] = [65537, 0])),
        ("a point far outside the tile", with_geometry(&[9, 255, 255, 255, 255, 15, 0])),
        // a line in two commands, nothing, a ring in a line
        ("an unusual geometry", with_geometry(&[9, 0, 0, 10, 2, 2, 10, 2, 2])),
        ("the tile is cut off", with_geometry(&[])),
        ("an unusual geometry", with_geometry(&[9, 0, 0, 15])),
    ];
    for (why, tile) in odd {
        assert_eq!(encode(&tables, &tile), Err(why));
        let kept = decode(&tables, &plain(&tile)).unwrap();
        assert_eq!(kept, tile);
        same(&tile, &kept).unwrap();
    }
}

#[test]
fn the_comparison_sees_every_difference() {
    let good = changed(|_| ());
    same(&good, &good).unwrap();
    let differences: [&dyn Fn(&mut Feature); 9] = [
        &|f| f.id = None,
        &|f| f.id = Some(8),
        &|f| f.kind = 2,
        &|f| f.tags[1].1 = message(5, 5),
        &|f| f.tags[1].1 = sint(6),
        &|f| f.tags[0].0 = "kinds",
        &|f| _ = f.tags.pop(),
        &|f| f.parts[0][1] = [9, 1],
        &|f| f.parts.push(vec![[0, 0]]),
    ];
    for change in differences {
        let mut f = some_feature();
        change(&mut f);
        assert!(same(&good, &tile(&[layer("landuse", &[f])])).is_err());
    }
    let mut other = some_feature();
    other.id = None;
    let [ab, ba] =
        [[some_feature(), other.clone()], [other, some_feature()]].map(|f| tile(&[layer("earth", &f)]));
    assert!(same(&ab, &ba).is_err());
    assert!(same(&good, &tile(&[layer("earth", &[some_feature()])])).is_err());
    assert!(same(&good, &changed(|l| number(l, 5, 4095))).is_err());
    // the order of attributes says nothing
    let mut f = some_feature();
    f.tags.reverse();
    same(&good, &tile(&[layer("landuse", &[f])])).unwrap();
}

/// A folder that goes away again.
struct Dir(PathBuf);
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// An archive of these tiles: (id, how many the same, which).
fn archive(path: &Path, tiles: &[Vec<u8>], entries: &[(u64, u32, usize)]) {
    let packed: Vec<Vec<u8>> = tiles.iter().map(|t| gzip(t).unwrap()).collect();
    let offset = |i: usize| packed[..i].iter().map(|t| t.len() as u64).sum();
    let entries: Vec<Entry> = entries
        .iter()
        .map(|&(tile_id, run_length, i)| Entry {
            tile_id,
            run_length,
            offset: offset(i),
            length: packed[i].len() as u32,
        })
        .collect();
    let (root, metadata, data) =
        (directory(&entries).unwrap(), gzip(br#"{"name":"test"}"#).unwrap(), packed.concat());
    let mut h = [0; HEADER_BYTES];
    h[..8].copy_from_slice(b"PMTiles\x03");
    let mut at = HEADER_BYTES as u64;
    for (field, length) in [(8, root.len()), (24, metadata.len()), (40, 0), (56, data.len())] {
        h[field..field + 8].copy_from_slice(&at.to_le_bytes());
        h[field + 8..field + 16].copy_from_slice(&(length as u64).to_le_bytes());
        at += length as u64;
    }
    h[96..100].copy_from_slice(&[1, 2, 2, 1]);
    h[101] = 15;
    std::fs::write(path, [&h[..], &root, &metadata, &data].concat()).unwrap();
}

#[test]
fn an_archive_comes_back() {
    let dir = Dir(std::env::temp_dir().join(format!("map-pack-{}", std::process::id())));
    std::fs::create_dir_all(&dir.0).unwrap();
    let [input, other, short, output] =
        ["in", "other", "short", "out"].map(|n| dir.0.join(format!("{n}.pmtiles")));
    let sea = tile(&[layer("water", &[some_feature()])]);
    let odd = tile(&[layer("trees", &[some_feature()])]);
    let mark = b"owm:coarser".to_vec();
    let mut tiles = vec![sea, REAL[0].to_vec(), REAL[1].to_vec(), odd, mark, wild(1)];
    // sea that goes on into the next zoom, and is there again later
    let start = zoom_start(15);
    let entries = [
        (start - 2, 5, 0),
        (start + 9, 1, 1),
        (start + 10, 1, 2),
        (start + 20, 3, 0),
        (start + 30, 2, 3),
        (start + 40, 3, 4),
        (start + 50, 1, 5),
    ];
    archive(&input, &tiles, &entries);
    archive(&short, &tiles, &entries[..6]);
    tiles[2] = tiles[1].clone();
    archive(&other, &tiles, &entries);

    let reader = open_mvt(&input).unwrap();
    let files = tables::train(&reader).unwrap();
    assert_eq!(files.iter().map(|f| f.zooms).collect::<Vec<_>>(), [(14, 14), (15, 15)]);
    let kept = pack(&reader, &output, &files, 2).unwrap();
    assert_eq!(
        kept.into_iter().collect::<Vec<_>>(),
        [("a field of unknown type", 1), ("an unknown layer", 1)]
    );
    let (count, zooms) = check(&reader, &output, 2).unwrap();
    assert_eq!(count, 16);
    // the sea of zoom 15 is compared twice: as the first one there, and as one that was there already
    assert_eq!(zooms.iter().map(|(z, v)| (*z, v.times.len())).collect::<Vec<_>>(), [(14, 1), (15, 6)]);
    let stored: u64 = zooms.values().map(|z| z.before).sum();
    assert_eq!(stored, reader.header().data().1);

    let fails = |path: &Path| check(&open_mvt(path).unwrap(), &output, 2).err().unwrap().to_string();
    assert!(fails(&other).starts_with("tile 15/"));
    assert!(fails(&short).starts_with("only one archive has the tile (15, "));
    // another content of the tables
    let tables = dir.0.join(&files[1].name);
    let mut bytes = std::fs::read(&tables).unwrap();
    *bytes.last_mut().unwrap() ^= 1;
    std::fs::write(&tables, bytes).unwrap();
    assert!(check(&reader, &output, 2).is_err());
    assert!(open_mvt(&output).is_err());

    // sea only, from zoom 12 on: zoom 13 has nothing but the end of a run, zoom 14 nothing but bytes met before
    let entries = [(zoom_start(12), 1, 1), (zoom_start(13) - 2, 5, 0), (zoom_start(14) + 7, 1, 0)];
    archive(&input, &tiles, &entries);
    let reader = open_mvt(&input).unwrap();
    let files = tables::train(&reader).unwrap();
    assert_eq!(files.iter().map(|f| f.zooms).collect::<Vec<_>>(), [(0, 12), (13, 13), (14, 14)]);
    pack(&reader, &output, &files, 2).unwrap();
    assert_eq!(check(&reader, &output, 2).unwrap().0, 7);
}
