//! The archive of all tiles: also of those the store doesn't have, because nothing but the ocean is there.

use std::path::{Path, PathBuf};

use owm_living::apply::apply;
use owm_living::base::Base;
use owm_living::bytes::Writer;
use owm_living::cell::World;
use owm_living::far;
use owm_living::feature::{Layer, Value};
use owm_living::kv::{Section, TilesFrom};
use owm_living::model::{Node, Object, Pos, Tags};
use owm_living::mvt::{LayerWriter, Shape};
use owm_living::osc::Change;
use owm_living::places;
use owm_living::pmtiles::export;
use owm_living::store::Store;
use owm_living::tile::TileId;
use owm_living::tiles;

/// Everything of a kind.
fn covered(layer: Layer, kind: &str) -> Vec<u8> {
    let mut writer = LayerWriter::default();
    let kind = Value::Str(kind.into());
    let square = vec![(0, 0), (4096, 0), (4096, 4096), (0, 4096), (0, 0)];
    writer.add(0, [("kind", &kind)].into_iter(), &Shape::Polygons(vec![vec![square]]));
    let mut tile = Writer::default();
    writer.finish(layer, &mut tile);
    tiles::pack(&tile.0)
}

/// Tiles, entries and contents, as the header says it.
fn numbers(archive: &Path) -> [u64; 3] {
    let head = std::fs::read(archive).unwrap();
    [72, 80, 88].map(|at| u64::from_le_bytes(*head[at..].first_chunk().unwrap()))
}

#[test]
fn an_archive_has_the_ocean_too() {
    let dir: PathBuf = std::env::temp_dir().join(format!("owm-living-export-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // an ocean of one tile of zoom 12, with all that is in it, a wood in one corner of it, and nothing around it
    let (x, y) = (2117, 1388);
    let close = |x15: u32, y15: u32| TileId { z: 15, x: (x << 3) + x15, y: (y << 3) + y15 };
    let mut world = Store::open(&dir.join("world")).unwrap();
    for z in 12..=15 {
        let n = 1 << (z - 12);
        for (dx, dy) in (0..n).flat_map(|dx| (0..n).map(move |dy| (dx, dy))) {
            let tile = TileId { z, x: x * n + dx, y: y * n + dy };
            let wood = tile == close(7, 7);
            let data =
                if wood { covered(Layer::Landcover, "forest") } else { covered(Layer::Water, "ocean") };
            world.kv.put((Section::Tiles, tile.number()), data).unwrap();
        }
    }
    let everywhere = [-180.0, -85.0, 180.0, 85.0];
    let ocean = dir.join("ocean.pmtiles");
    export(&world, None, &ocean, everywhere).unwrap();
    // each zoom is one run, but for the last one: the wood is in between
    assert_eq!(numbers(&ocean), [85, 6, 2]);

    // a café on an island in it
    let base = Base::open(&ocean).unwrap();
    let mut store = Store::open(&dir.join("store")).unwrap();
    let from = Some((base.fingerprint, ocean.display().to_string()));
    store.kv.tiles = Some(TilesFrom { format: tiles::FORMAT, first_zoom: 12, base: from });
    let middle = close(3, 3).window(-(1 << 16)).bounds().min;
    // where that is in degrees: a position further north has a smaller y
    let find = |is_before: &dyn Fn(i32) -> bool, range: std::ops::Range<i32>| -> i32 {
        let (mut from, mut to) = (range.start, range.end);
        while to - from > 1 {
            let at = from + (to - from) / 2;
            *(if is_before(at) { &mut from } else { &mut to }) = at;
        }
        from
    };
    let lon = find(&|lon| World::from(Pos { lon, lat: 0 }).x < middle.x, 0..100_000_000);
    let lat = find(&|lat| World::from(Pos { lon: 0, lat }).y > middle.y, 0..800_000_000);
    let pos = Pos { lon, lat };
    let tags = Tags::new(vec![("amenity".into(), "cafe".into()), ("name".into(), "Zur Insel".into())]);
    let delta =
        apply(&mut store, vec![Change::Set(Object::Node(Node { id: 1, version: 1, pos, tags }))]).unwrap();
    places::update(&mut store, &delta).unwrap();
    far::build(&mut store, tiles::context(), 1 << 20).unwrap();
    tiles::build(&mut store, Some(&base), 12..=15, 1 << 20).unwrap();
    store.kv.commit().unwrap();
    let own = store.kv.keys().iter().filter(|k| k.0 == Section::Tiles).count() as u64;
    assert!(own > 0 && own < 85, "{own}");

    let degrees = |p: Pos| (p.lon as f64 / 1e7, p.lat as f64 / 1e7);
    let kinds = |archive: &Base, tile: TileId| -> Vec<Layer> {
        archive.features(tile).unwrap().into_iter().map(|(layer, _)| layer).collect()
    };
    // all of it: as many tiles as the ocean has, the café's among them as they are in the store
    let map = dir.join("map.pmtiles");
    export(&store, Some(&base), &map, everywhere).unwrap();
    assert_eq!(numbers(&map)[0], 85);
    let archive = Base::open(&map).unwrap();
    assert_eq!(kinds(&archive, close(0, 0)), [Layer::Water]);
    assert_eq!(kinds(&archive, close(3, 3)), [Layer::Water]);
    assert_eq!(kinds(&archive, close(7, 7)), [Layer::Landcover]);
    assert_eq!(kinds(&archive, TileId { z: 12, x, y }), [Layer::Water]);
    assert_eq!(kinds(&archive, TileId { z: 12, x: x + 1, y }), []);
    // only a box around the café: what is outside isn't there, however far a run goes
    let (lon, lat) = degrees(pos);
    export(&store, Some(&base), &map, [lon - 1e-5, lat - 1e-5, lon + 1e-5, lat + 1e-5]).unwrap();
    let archive = Base::open(&map).unwrap();
    let there = |tile: TileId| archive.find(tile.number()).unwrap().0.is_some();
    assert!(there(close(3, 3)) && !there(close(0, 0)) && !there(close(7, 7)));
    assert_eq!(numbers(&map)[0], 4, "one of each zoom");
    std::fs::remove_dir_all(dir).unwrap();
}
