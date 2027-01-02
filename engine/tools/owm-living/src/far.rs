//! The map from far away. A tile of zoom 5 is a sixth of Germany: put together from every object there it would
//! take minutes. So what is drawn on the outer zooms is kept a second time, simplified, in large cells:
//! one set of blocks for a few zooms each. The closer zooms are drawn from the objects themselves, but for what
//! would make every tile read far beyond its edges: areas that are relations (a forest or a nature park is hundreds
//! of ways from all over a province) and names that are drawn far out of their tile. They are kept here as they are,
//! put together, in a set of their own (`APART`).
//!
//! A simplified shape depends on its object alone, and the block it is in on that shape alone. So this is
//! brought up to date like everything else, and most edits don't change it at all.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::ops::RangeInclusive;
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Mutex, PoisonError};

use crate::blocks::{Strings, broken, columns, pack, unpack};
use crate::bytes::{Reader, Writer};
use crate::cell::{Bounds, Cell, World};
use crate::dirty::Changed;
use crate::draw::{self, Drawing, Form, MAX_ZOOM};
use crate::feature::{Attr, Feature, Geom, LabelGrid, Layer, Value};
use crate::geometry::{self, Path, Polygon};
use crate::kv::{Key, Section};
use crate::model::{Kind, ObjId};
use crate::schema::Context;
use crate::sorter::Sorter;
use crate::store::Store;
use crate::threads;
use crate::tile::{NARROW_BUFFER, buffer_at, pixels};

/// The last zoom of each set, and the level of its cells: four to a tile of that zoom. Larger ones pack a little
/// better, but an edit writes a whole one again.
const BANDS: [(u8, u8); 4] = [(3, 4), (6, 7), (9, 10), (11, 12)];
/// From here on tiles are drawn from the objects.
pub const NEAR: u8 = 12;
/// The set after those, for the close zooms.
const APART: usize = BANDS.len();
/// The level of its cells: a few things each in a town, and a tile of the last zoom still reads few cells.
const APART_LEVEL: u8 = 13;
/// Of what a tile's own simplifying may move a line, so much may already be gone here.
const TOLERANCE: f64 = 0.25;

/// A drawing in a block, with the object it belongs to and its place among that object's drawings.
pub type Entries = BTreeMap<(ObjId, u32), Rc<Drawing>>;

/// The set that has a zoom.
pub fn band_of(z: u8) -> Option<usize> {
    BANDS.iter().position(|b| z <= b.0)
}

pub fn zooms(band: usize) -> RangeInclusive<u8> {
    let first = band.checked_sub(1).map_or(0, |b| BANDS[b].0 + 1);
    first..=BANDS[band].0
}

fn number(band: usize, cell: u64) -> u64 {
    (band as u64) << 32 | cell
}

/// Whether tiles of the close zooms have a drawing from here and not from its object.
pub fn is_apart(object: ObjId, feature: &Feature) -> bool {
    object.kind == Kind::Relation || (NEAR..=MAX_ZOOM).any(|z| buffer_at(feature, z) > NARROW_BUFFER)
}

/// An object's drawing as a set has it, if it has it.
fn kept(object: ObjId, drawing: &Drawing, set: usize) -> Option<Drawing> {
    if set == APART {
        let is_in = drawing.feature.max_zoom >= NEAR && is_apart(object, &drawing.feature);
        return is_in.then(|| drawing.clone());
    }
    simplified(drawing, set)
}

/// The drawing as a band has it, if it is on any of its zooms.
fn simplified(drawing: &Drawing, band: usize) -> Option<Drawing> {
    let zooms = zooms(band);
    if drawing.from_zoom > *zooms.end() || drawing.feature.max_zoom < *zooms.start() {
        return None;
    }
    let tolerance = pixels(*zooms.end(), drawing.feature.tolerance * TOLERANCE);
    let form = match &drawing.form {
        Form::Point(at) => Form::Point(*at),
        Form::Line(line) => Form::Line(Rc::new(geometry::simplify(line, tolerance))),
        Form::Area(area) => {
            let ring = |r: &Path| {
                let ring = geometry::simplify(&geometry::from_first_corner(r), tolerance);
                (ring.len() >= 4 && geometry::area2(&ring) != 0).then_some(ring)
            };
            let polygons: Vec<Polygon> = area
                .iter()
                .filter_map(|p| {
                    Some(Polygon { outer: ring(&p.outer)?, holes: p.holes.iter().filter_map(ring).collect() })
                })
                .collect();
            if polygons.is_empty() {
                return None;
            }
            Form::Area(Rc::new(polygons))
        }
    };
    Some(Drawing { feature: drawing.feature.clone(), form, from_zoom: drawing.from_zoom })
}

/// How a drawing looks on which zooms.
pub fn views(drawing: &Drawing) -> Vec<(RangeInclusive<u8>, Drawing)> {
    let mut views: Vec<_> =
        (0..BANDS.len()).filter_map(|b| Some((zooms(b), simplified(drawing, b)?))).collect();
    if drawing.feature.max_zoom >= NEAR {
        views.push((NEAR..=MAX_ZOOM, drawing.clone()));
    }
    views
}

/// An object's drawings as a tile of this zoom reads them, each with its place among them.
pub fn at_zoom(drawings: &[Drawing], z: u8) -> Vec<(usize, Drawing)> {
    let drawings = drawings.iter().enumerate();
    match band_of(z) {
        Some(band) => drawings.filter_map(|(n, d)| Some((n, simplified(d, band)?))).collect(),
        None => drawings.map(|(n, d)| (n, d.clone())).collect(),
    }
}

/// The block a simplified drawing is in.
fn block(band: usize, drawing: &Drawing) -> Option<Key> {
    let level = BANDS.get(band).map_or(APART_LEVEL, |b| b.1);
    let cell = Cell::home(draw::bounds(&drawing.form)?).up_to(level);
    Some((Section::Far, number(band, cell.0)))
}

/// For a new store, after its relations are listed. `memory`: about how many bytes to use.
pub fn build(store: &mut Store, context: Context, memory: usize) -> io::Result<()> {
    let mut cells: BTreeSet<u64> = store.kv.numbers(Section::Objects, 0, u64::MAX).into_iter().collect();
    cells.extend(store.kv.numbers(Section::CellRelations, 0, u64::MAX));
    let cells: Vec<u64> = cells.into_iter().collect();
    let shares: Vec<_> = cells.chunks((cells.len() / 1000).clamp(1, 1000)).collect();
    let threads = threads::count();
    // parts of blocks, as many times as the memory was full: by block, then in turn. A block is the same whatever
    // its parts are, so it doesn't matter which thread is faster
    let parts = Mutex::new(Sorter::new(store.kv.dir(), memory / 2));
    let turn = AtomicU64::new(0);
    let put_away = |blocks: &mut BTreeMap<Key, Entries>| -> io::Result<()> {
        let turn = turn.fetch_add(1, Relaxed);
        for ((_, number), entries) in std::mem::take(blocks) {
            let data = encode(&entries)?;
            parts.lock().unwrap_or_else(PoisonError::into_inner).push((number, turn), &data)?;
        }
        Ok(())
    };
    threads::share(shares.len(), |next| {
        let mut blocks: BTreeMap<Key, Entries> = BTreeMap::new();
        let mut corners = 0;
        let mut reader = draw::Reader::new(store, context);
        while let Some(share) = next() {
            for cell in shares[share] {
                let listing = reader.listing(Cell(*cell))?;
                for item in &listing.items {
                    for (n, drawing) in reader.item_drawings(&listing, item)?.iter().enumerate() {
                        for band in 0..=APART {
                            let Some(drawing) = kept(item.id, drawing, band) else { continue };
                            if let Some(key) = block(band, &drawing) {
                                corners += 1 + draw::corners(&drawing.form);
                                blocks.entry(key).or_default().insert((item.id, n as u32), Rc::new(drawing));
                            }
                        }
                    }
                }
                if corners * size_of::<World>() > memory / 8 / threads {
                    put_away(&mut blocks)?;
                    corners = 0;
                }
            }
        }
        put_away(&mut blocks)
    })?;
    // some blocks at a time, each with its parts
    let mut open: Vec<(u64, Vec<Vec<u8>>)> = Vec::new();
    let mut size = 0;
    for part in parts.into_inner().unwrap_or_else(PoisonError::into_inner).sorted()? {
        let ((number, _), data) = part?;
        if open.last().is_none_or(|last| last.0 != number) {
            if size > memory / 32 {
                put_together(store, &std::mem::take(&mut open))?;
                store.kv.relieve(memory / 4)?;
                size = 0;
            }
            open.push((number, Vec::new()));
        }
        size += data.len();
        if let Some(last) = open.last_mut() {
            last.1.push(data);
        }
    }
    put_together(store, &open)
}

fn put_together(store: &mut Store, blocks: &[(u64, Vec<Vec<u8>>)]) -> io::Result<()> {
    let one = |parts: &[Vec<u8>]| match parts {
        [all] => Ok(all.clone()),
        parts => {
            let mut entries = Entries::new();
            for part in parts {
                entries.extend(decode(part)?);
            }
            encode(&entries)
        }
    };
    let done = threads::share(blocks.len(), |next| {
        let mut done = Vec::new();
        while let Some(n) = next() {
            done.push((blocks[n].0, one(&blocks[n].1)?));
        }
        Ok(done)
    })?;
    for (number, data) in done.into_iter().flatten() {
        store.kv.put((Section::Far, number), data)?;
    }
    Ok(())
}

/// After a change: takes the old drawings out and puts the new ones in.
pub fn update(store: &mut Store, changed: &[Changed]) -> io::Result<()> {
    type Edits = (Vec<(ObjId, u32)>, Entries);
    let mut edits: BTreeMap<Key, Edits> = BTreeMap::new();
    for c in changed {
        for band in 0..=APART {
            for (n, drawing) in c.old.iter().enumerate() {
                if let Some(key) = kept(c.object, drawing, band).and_then(|d| block(band, &d)) {
                    edits.entry(key).or_default().0.push((c.object, n as u32));
                }
            }
            for (n, drawing) in c.new.iter().enumerate() {
                let Some(drawing) = kept(c.object, drawing, band) else { continue };
                if let Some(key) = block(band, &drawing) {
                    edits.entry(key).or_default().1.insert((c.object, n as u32), Rc::new(drawing));
                }
            }
        }
    }
    for (key, (gone, new)) in edits {
        let mut entries = read(store, key.1)?;
        for id in gone {
            entries.remove(&id);
        }
        entries.extend(new);
        store.kv.put(key, encode(&entries)?)?;
    }
    Ok(())
}

pub fn read(store: &Store, number: u64) -> io::Result<Entries> {
    match store.kv.get((Section::Far, number))? {
        Some(data) => decode(&data),
        None => Ok(Entries::new()),
    }
}

/// The blocks that can have something in a box.
pub fn blocks_near(store: &Store, band: usize, b: Bounds) -> Vec<u64> {
    let numbers = |(first, last)| store.kv.numbers(Section::Far, number(band, first), number(band, last));
    let mut blocks: Vec<u64> = Cell::homes_near(b).into_iter().flat_map(numbers).collect();
    blocks.sort_unstable();
    blocks.dedup();
    blocks
}

/// The blocks of what is kept apart and can be in a box.
pub fn apart_near(store: &Store, b: Bounds) -> Vec<u64> {
    blocks_near(store, APART, b)
}

/// All blocks of a set.
pub fn blocks(store: &Store, band: usize) -> Vec<u64> {
    store.kv.numbers(Section::Far, number(band, 0), number(band, u32::MAX as u64))
}

const LAYERS: [Layer; 10] = [
    Layer::Boundaries,
    Layer::Buildings,
    Layer::Earth,
    Layer::Landcover,
    Layer::Landuse,
    Layer::Places,
    Layer::Pois,
    Layer::Roads,
    Layer::Transit,
    Layer::Water,
];
const GEOMS: [Geom; 6] =
    [Geom::Point, Geom::Line, Geom::Polygon, Geom::Centroid, Geom::PointOnSurface, Geom::InnermostPoint];
const GRIDS: [Option<LabelGrid>; 3] = [None, Some(LabelGrid::Places), Some(LabelGrid::Pois)];
const KINDS: [Kind; 3] = [Kind::Node, Kind::Way, Kind::Relation];

fn at<T: PartialEq>(list: &[T], value: &T) -> u64 {
    list.iter().position(|v| v == value).unwrap_or_default() as u64
}

fn encode(entries: &Entries) -> io::Result<Vec<u8>> {
    if entries.is_empty() {
        return Ok(Vec::new());
    }
    let texts = entries.values().flat_map(|d| &d.feature.attrs).flat_map(|a| {
        let value = match &a.value {
            Value::Str(s) => Some(s.as_str()),
            _ => None,
        };
        [Some(&*a.key), value].into_iter().flatten()
    });
    let strings = Strings::new(texts);
    let [mut head, mut list, mut rules, mut attrs, mut paths, mut xs, mut ys] =
        std::array::from_fn(|_| Writer::default());
    strings.write(&mut head);
    let float = |w: &mut Writer, v: f64| w.0.extend(v.to_le_bytes());
    let (mut last_id, mut last) = (0, (0i64, 0i64));
    for ((object, n), d) in entries {
        let f = &d.feature;
        list.u(at(&KINDS, &object.kind) | (*n as u64) << 2);
        list.i(object.id - last_id);
        last_id = object.id;
        list.u(f.id);
        list.i(f.sort_key as i64);
        rules.0.extend([at(&LAYERS, &f.layer) as u8, at(&GEOMS, &f.geom) as u8, at(&GRIDS, &f.grid) as u8]);
        rules.0.extend([f.min_zoom, f.max_zoom, d.from_zoom]);
        [f.buffer, f.min_size, f.tolerance].into_iter().for_each(|v| float(&mut rules, v));
        attrs.u(f.attrs.len() as u64);
        for a in &f.attrs {
            attrs.u(strings.number(&a.key));
            attrs.0.push(a.min_zoom);
            match &a.value {
                Value::Str(s) => {
                    attrs.0.push(0);
                    attrs.u(strings.number(s));
                }
                Value::Int(v) => {
                    attrs.0.push(1);
                    attrs.i(*v);
                }
                Value::Double(v) => {
                    attrs.0.push(2);
                    float(&mut attrs, *v);
                }
                Value::Bool(v) => attrs.0.extend([3, *v as u8]),
            }
        }
        let mut path = |points: &[World]| {
            paths.u(points.len() as u64);
            for p in points {
                xs.i(p.x as i64 - last.0);
                ys.i(p.y as i64 - last.1);
                last = (p.x as i64, p.y as i64);
            }
        };
        match &d.form {
            Form::Point(p) => path(&[*p]),
            Form::Line(line) => path(line),
            Form::Area(area) => {
                head.u(area.len() as u64);
                for polygon in area.iter() {
                    head.u(polygon.holes.len() as u64);
                    // the last point is the first one again
                    polygon.rings().for_each(|r| path(&r[..r.len() - 1]));
                }
            }
        }
    }
    pack(&columns(&[head, list, rules, attrs, paths, xs, ys]))
}

fn decode(data: &[u8]) -> io::Result<Entries> {
    let data = unpack(data)?;
    let mut all = Reader::new(&data);
    let mut parts: [Reader; 7] = std::array::from_fn(|_| Reader::new(all.bytes()));
    let [head, list, rules, attrs, paths, xs, ys] = &mut parts;
    let strings = Strings::read(head)?;
    let float = |r: &mut Reader| f64::from_le_bytes(*r.take(8).first_chunk().unwrap_or(&[0; 8]));
    let byte = |r: &mut Reader| r.take(1).first().copied().unwrap_or(0);
    let mut entries = Entries::new();
    let (mut id, mut last) = (0i64, (0i64, 0i64));
    while !list.is_empty() {
        let first = list.u();
        id = id.wrapping_add(list.i());
        let kind = *KINDS.get((first & 3) as usize).ok_or_else(broken)?;
        let key = (ObjId { kind, id }, (first >> 2) as u32);
        let (feature_id, sort_key) = (list.u(), list.i() as i32);
        let layer = *LAYERS.get(byte(rules) as usize).ok_or_else(broken)?;
        let geom = *GEOMS.get(byte(rules) as usize).ok_or_else(broken)?;
        let grid = *GRIDS.get(byte(rules) as usize).ok_or_else(broken)?;
        let mut feature = Feature::new(layer, geom);
        (feature.id, feature.sort_key, feature.grid) = (feature_id, sort_key, grid);
        (feature.min_zoom, feature.max_zoom) = (byte(rules), byte(rules));
        let from_zoom = byte(rules);
        (feature.buffer, feature.min_size, feature.tolerance) = (float(rules), float(rules), float(rules));
        for _ in 0..attrs.count() {
            let key = strings.get(attrs.u());
            let min_zoom = byte(attrs);
            let value = match byte(attrs) {
                0 => Value::Str(strings.get(attrs.u())),
                1 => Value::Int(attrs.i()),
                2 => Value::Double(float(attrs)),
                _ => Value::Bool(byte(attrs) != 0),
            };
            feature.attrs.push(Attr { key: key.into(), value, min_zoom });
        }
        let mut path = |closed: bool| -> io::Result<Path> {
            let n = paths.u() as usize;
            if n == 0 || n > data.len() {
                return Err(broken());
            }
            let mut points = Path::with_capacity(n + 1);
            for _ in 0..n {
                last = (last.0.wrapping_add(xs.i()), last.1.wrapping_add(ys.i()));
                points.push(World { x: last.0 as u32, y: last.1 as u32 });
            }
            if closed {
                points.push(points[0]);
            }
            Ok(points)
        };
        let form = match geom {
            Geom::Line => Form::Line(Rc::new(path(false)?)),
            Geom::Polygon => {
                let mut area = Vec::new();
                for _ in 0..head.count() {
                    let holes = head.u();
                    let outer = path(true)?;
                    let holes = (0..holes).map(|_| path(true)).collect::<io::Result<_>>()?;
                    area.push(Polygon { outer, holes });
                }
                Form::Area(Rc::new(area))
            }
            _ => Form::Point(path(false)?[0]),
        };
        entries.insert(key, Rc::new(Drawing { feature, form, from_zoom }));
    }
    if !all.ok() || !parts.iter().all(|p| p.ok()) {
        return Err(broken());
    }
    Ok(entries)
}
