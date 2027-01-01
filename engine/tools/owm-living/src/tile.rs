//! One vector tile out of the store. A tile is a function of what lies inside its window (the tile and its
//! buffer) and of nothing else, so that a change only touches the tiles that see it. That is why shapes
//! are cut first and simplified after: the other way round, a node moved here could change a
//! line a hundred tiles away.

use std::collections::{BTreeMap, HashMap};
use std::io;

use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay::Overlay;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::i_float::int::angle::Angle;
use i_overlay::i_float::int::point::IntPoint;
use i_overlay::mesh::int::outline::offset::IntOutlineOffset;
use i_overlay::mesh::int::style::{IntLineJoin, IntOutlineStyle};

use crate::base::{Base, Ready};
use crate::bytes::Writer;
use crate::cell::World;
use crate::draw::{Drawing, Form, MAX_ZOOM, Reader, is_kept, tolerance_of};
use crate::far;
use crate::feature::{Attr, Feature, Layer};
use crate::geometry::{self, Path, Polygon, Window};
use crate::lines::{self, Rules};
use crate::model::{Kind, ObjId};
use crate::mvt::{self, EXTENT, LayerWriter, Point, Shape};
use crate::schema::post::{self, Step};

/// The widest buffer the schema has, in pixels (names of lakes).
const WIDEST_BUFFER: f64 = 128.0;
/// Nearly everything has at most this one. Reading as far as the widest for all would be four times the tile.
pub const NARROW_BUFFER: f64 = 8.0;
/// Tile steps per pixel.
const STEPS: f64 = EXTENT as f64 / 256.0;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct TileId {
    pub z: u8,
    pub x: u32,
    pub y: u32,
}

impl TileId {
    pub fn children(self) -> [TileId; 4] {
        let (z, x, y) = (self.z + 1, self.x * 2, self.y * 2);
        [(x, y), (x + 1, y), (x, y + 1), (x + 1, y + 1)].map(|(x, y)| TileId { z, x, y })
    }

    pub fn window(self, buffer: i64) -> Window {
        Window::tile(self.z, self.x, self.y, buffer)
    }

    /// Its number in a PMTiles archive: the zooms one after the other, each along a Hilbert curve.
    pub fn number(self) -> u64 {
        let (mut x, mut y, mut d) = (self.x as u64, self.y as u64, 0u64);
        for i in (0..self.z).rev() {
            let s = 1u64 << i;
            let (rx, ry) = (x >> i & 1, y >> i & 1);
            d += s * s * ((3 * rx) ^ ry);
            if ry == 0 {
                if rx == 1 {
                    (x, y) = (s.wrapping_sub(1).wrapping_sub(x), s.wrapping_sub(1).wrapping_sub(y));
                }
                (x, y) = (y, x);
            }
            x &= s.wrapping_sub(1);
            y &= s.wrapping_sub(1);
        }
        ((1u64 << (2 * self.z)) - 1) / 3 + d
    }

    pub fn from_number(number: u64) -> TileId {
        let z = ((63 - (3 * number + 1).leading_zeros()) / 2) as u8;
        let mut t = number - ((1u64 << (2 * z)) - 1) / 3;
        let (mut x, mut y) = (0u64, 0u64);
        for i in 0..z {
            let s = 1u64 << i;
            let (rx, ry) = (1 & (t / 2), 1 & (t ^ (t / 2)));
            if ry == 0 {
                if rx == 1 {
                    (x, y) = (s - 1 - x, s - 1 - y);
                }
                (x, y) = (y, x);
            }
            x += s * rx;
            y += s * ry;
            t /= 4;
        }
        TileId { z, x: x as u32, y: y as u32 }
    }
}

/// Pixels of a 256 px tile in world units.
pub fn pixels(z: u8, pixels: f64) -> f64 {
    pixels * (1u64 << (32 - z)) as f64 / 256.0
}

/// How far out of a tile a feature is drawn, in pixels.
pub fn buffer_at(feature: &Feature, z: u8) -> f64 {
    feature.grid.and_then(|grid| grid.buffer_at(z)).unwrap_or(feature.buffer)
}

pub fn buffer_of(feature: &Feature, z: u8) -> i64 {
    pixels(z, buffer_at(feature, z)) as i64
}

/// A feature inside the tile.
#[derive(PartialEq)]
struct Item {
    /// Its place in the layer: sort key, then the object.
    order: (i32, ObjId, usize),
    id: u64,
    attrs: Vec<Attr>,
    shape: Shape,
}

impl Item {
    /// What the items of a layer are sorted by. The parts of a road with gaps (`geometry::lines`) by where they are in
    /// this tile, and not by which comes first: that can change far away from here, where no tile sees it.
    fn place(&self) -> (i32, ObjId, Option<&[Vec<Point>]>, usize) {
        let lines = match &self.shape {
            Shape::Lines(lines) => Some(&lines[..]),
            _ => None,
        };
        (self.order.0, self.order.1, lines, self.order.2)
    }
}

/// Where a point competes with others for a place: the square of the grid, and how many stay there.
type Square = (u64, u64, u32);

/// What a tile gets of a drawing, and all it gets to know of it.
#[derive(PartialEq)]
struct Given {
    layer: Layer,
    square: Option<Square>,
    item: Item,
}

fn is_on(drawing: &Drawing, z: u8) -> bool {
    (drawing.from_zoom..=drawing.feature.max_zoom).contains(&z)
}

fn attrs_at(feature: &Feature, z: u8) -> impl Iterator<Item = &Attr> {
    feature.attrs.iter().filter(move |a| a.min_zoom <= z)
}

/// `n`: its place among the object's drawings.
fn given(object: ObjId, n: usize, drawing: &Drawing, tile: TileId) -> Option<Given> {
    let feature = &drawing.feature;
    if !is_on(drawing, tile.z) {
        return None;
    }
    let shape = cut(drawing, tile)?;
    let square = match (feature.grid.and_then(|grid| grid.at(tile.z)), &drawing.form) {
        (Some(grid), Form::Point(at)) if grid.size > 0.0 && grid.limit > 0 => {
            let size = pixels(tile.z, grid.size) as u64;
            Some((at.x as u64 / size, at.y as u64 / size, grid.limit))
        }
        _ => None,
    };
    let attrs = attrs_at(feature, tile.z).cloned().collect();
    let item = Item { order: (feature.sort_key, object, n), id: feature.id, attrs, shape };
    Some(Given { layer: feature.layer, square, item })
}

/// Whether a tile is given the same of an object before and after a change: then it needn't be drawn again. A yes
/// is certain, a no isn't always. The drawings are those of the tile's zoom, by their place.
pub fn is_given_the_same(
    object: ObjId,
    old: &[(usize, Drawing)],
    new: &[(usize, Drawing)],
    tile: TileId,
) -> bool {
    let on = |list: &'_ [(usize, Drawing)]| -> Vec<usize> {
        (0..list.len()).filter(|i| is_on(&list[*i].1, tile.z)).collect()
    };
    let (was, is) = (on(old), on(new));
    let pairs = || was.iter().zip(&is).map(|(a, b)| (&old[*a], &new[*b]));
    // what a look at the attributes says needs no cutting: a forest with another name can have thousands of tiles
    let alike = |((n, a), (m, b)): (&(usize, Drawing), &(usize, Drawing))| {
        let head = |d: &Drawing| (d.feature.layer, d.feature.id, d.feature.sort_key);
        n == m && head(a) == head(b) && attrs_at(&a.feature, tile.z).eq(attrs_at(&b.feature, tile.z))
    };
    was.len() == is.len()
        && pairs().all(alike)
        && pairs().all(|((n, a), (_, b))| given(object, *n, a, tile) == given(object, *n, b, tile))
}

/// The tile, uncompressed. Empty if no object of the store is in it: then the base's own tile is the right one,
/// if it has one, and it needn't be kept here.
pub fn render(reader: &mut Reader, tile: TileId) -> io::Result<Vec<u8>> {
    let wide = tile.window(pixels(tile.z, WIDEST_BUFFER) as i64);
    let mut layers: BTreeMap<Layer, Vec<Item>> = BTreeMap::new();
    let mut points: Vec<(Layer, Square, Item)> = Vec::new();
    let mut add = |object: ObjId, n: usize, drawing: &Drawing| match given(object, n, drawing, tile) {
        Some(Given { layer, square: Some(square), item }) => points.push((layer, square, item)),
        Some(Given { layer, square: None, item }) => layers.entry(layer).or_default().push(item),
        None => {}
    };
    if let Some(band) = far::band_of(tile.z) {
        for block in far::blocks_near(reader.store, band, wide.bounds()) {
            for ((object, n), drawing) in reader.far(block)?.iter() {
                add(*object, *n as usize, drawing);
            }
        }
    } else {
        let narrow = tile.window(pixels(tile.z, NARROW_BUFFER) as i64);
        for cell in reader.cells_near(narrow.bounds()) {
            let listing = reader.listing(cell)?;
            let items = listing.items.iter().filter(|i| i.id.kind != Kind::Relation);
            for item in items.filter(|i| narrow.touches(i.bounds)) {
                for (n, drawing) in reader.item_drawings(&listing, item)?.iter().enumerate() {
                    if !far::is_apart(item.id, &drawing.feature) {
                        add(item.id, n, drawing);
                    }
                }
            }
        }
        for block in far::apart_near(reader.store, wide.bounds()) {
            for (object, n, _, drawing) in reader.apart(block)?.iter().filter(|a| wide.touches(a.2)) {
                add(*object, *n as usize, drawing);
            }
        }
    }
    for (layer, item) in thin_out(points) {
        layers.entry(layer).or_default().push(item);
    }
    if layers.is_empty() {
        return Ok(Vec::new());
    }
    write(layers, reader.base, tile)
}

/// A tile where nothing is but the ocean and the landcover. `render` gives none there: the store doesn't keep what
/// no change can change.
pub fn without_objects(base: &Base, tile: TileId) -> io::Result<Vec<u8>> {
    write(BTreeMap::new(), Some(base), tile)
}

fn write(mut layers: BTreeMap<Layer, Vec<Item>>, base: Option<&Base>, tile: TileId) -> io::Result<Vec<u8>> {
    let mut ready: BTreeMap<Layer, Vec<Ready>> = match base {
        Some(base) => base.features(tile)?.into_iter().collect(),
        None => BTreeMap::new(),
    };
    for layer in ready.keys() {
        layers.entry(*layer).or_default();
    }
    let mut out = Writer::default();
    for (layer, mut items) in layers {
        items.sort_by(|a, b| a.place().cmp(&b.place()));
        for step in post::post(layer, tile.z) {
            items = run_step(step, layer, tile.z, items);
        }
        let mut writer = LayerWriter::default();
        for r in ready.remove(&layer).unwrap_or_default() {
            writer.add_ready(r.id, r.attrs.iter().map(|a| (&*a.key, &a.value)), &r.geometry, r.kind);
        }
        for item in &items {
            writer.add(item.id, item.attrs.iter().map(|a| (&*a.key, &a.value)), &item.shape);
        }
        if !writer.is_empty() {
            writer.finish(layer, &mut out);
        }
    }
    Ok(out.0)
}

/// Label grids: in each square of the grid only the most important points stay. The squares are the same
/// ones in every tile.
fn thin_out(mut points: Vec<(Layer, Square, Item)>) -> Vec<(Layer, Item)> {
    points.sort_by_key(|p| (p.0, p.2.order));
    let mut seen: HashMap<(Layer, u64, u64), u32> = HashMap::new();
    let mut out = Vec::new();
    for (layer, (x, y, limit), item) in points {
        let count = seen.entry((layer, x, y)).or_default();
        *count += 1;
        if *count <= limit {
            out.push((layer, item));
        }
    }
    out
}

/// A drawing's part in the tile, in the tile's steps.
fn cut(drawing: &Drawing, tile: TileId) -> Option<Shape> {
    let z = tile.z;
    let window = tile.window(buffer_of(&drawing.feature, z));
    let shift = 20 - z as u32;
    let origin = tile.window(0).min;
    let step = |p: &World| -> Point {
        let at = |v: u32, o: i64| ((v as i64 - o + (1i64 << shift >> 1)) >> shift) as i32;
        (at(p.x, origin.0), at(p.y, origin.1))
    };
    let tolerance = pixels(z, tolerance_of(&drawing.feature, z));
    let steps = |path: &[World]| -> Vec<Point> {
        let mut points: Vec<Point> = geometry::simplify(path, tolerance).iter().map(step).collect();
        points.dedup();
        points
    };
    match &drawing.form {
        Form::Point(p) => window.has(*p).then(|| Shape::Points(vec![step(p)])),
        Form::Line(line) => {
            // rounded twice, as Planetiler does: it keeps lines on zoom 15's grid at first
            let finer = MAX_ZOOM as u32 - z as u32;
            let at = |v: u32, o: i64| {
                let fine = (v as i64 - o + (1i64 << (shift - finer) >> 1)) >> (shift - finer);
                ((fine + (1i64 << finer >> 1)) >> finer) as i32
            };
            let steps = |path: &[World]| -> Vec<Point> {
                let path = geometry::simplify(path, tolerance);
                let mut points: Vec<Point> =
                    path.iter().map(|p| (at(p.x, origin.0), at(p.y, origin.1))).collect();
                points.dedup();
                points
            };
            let mut lines: Vec<Vec<Point>> =
                geometry::clip_line(line, &window).iter().map(|part| steps(part)).collect();
            lines.retain(|l| l.len() >= 2);
            // by place and not along the way, of which this tile only sees a part
            lines.sort_unstable();
            (!lines.is_empty()).then_some(Shape::Lines(lines))
        }
        Form::Area(area) => {
            let mut polygons: Vec<Vec<Vec<Point>>> = Vec::new();
            for polygon in clip_area(area, &drawing.feature, &window, z).iter() {
                let mut rings = polygon.rings().map(|r| steps(&geometry::from_first_corner(r)));
                let Some(outer) = rings.next().filter(|r| r.len() >= 4 && mvt::area2(r) != 0) else {
                    continue;
                };
                let mut holes: Vec<_> = rings.filter(|r| r.len() >= 4 && mvt::area2(r) != 0).collect();
                holes.sort_unstable();
                polygons.push(std::iter::once(outer).chain(holes).collect());
            }
            polygons.sort_unstable();
            (!polygons.is_empty()).then_some(Shape::Polygons(polygons))
        }
    }
}

/// The part of an area inside a window, of those of its rings that are large enough.
///
/// `clip_ring` leaves lines along the window's sides that go there and back, and where they are depends on
/// what the ring does outside of the window. Putting all rings together again removes them. That is done for an
/// area that lies in the window too, though it needs no cut: which ring is a hole of which, where rings start, and
/// lines there and back would otherwise be drawn, and `dirty.rs` relies on only what is filled being drawn.
fn clip_area(area: &[Polygon], feature: &Feature, window: &Window, z: u8) -> Vec<Polygon> {
    // only the first zooms' windows are too large for 32 bits
    let shift = 4u32.saturating_sub(z as u32);
    let rings: Vec<Vec<IntPoint<i32>>> = area
        .iter()
        .flat_map(Polygon::rings)
        .filter(|ring| geometry::bounds(ring).is_some_and(|b| window.touches(b)))
        .filter(|ring| is_kept(feature, ring, true, z))
        .map(|ring| {
            let ring = geometry::clip_ring(ring, window);
            let at = |v: u32, min: i64| ((v as i64 - min) >> shift) as i32;
            let corner = |p: &World| IntPoint::new(at(p.x, window.min.0), at(p.y, window.min.1));
            ring[..ring.len().saturating_sub(1)].iter().map(corner).collect()
        })
        .filter(|r: &Vec<_>| r.len() >= 3)
        .collect();
    if rings.is_empty() {
        return Vec::new();
    }
    let back = |ring: Vec<IntPoint<i32>>| -> Path {
        let at = |v: i32, min: i64| (((v as i64) << shift) + min).clamp(0, u32::MAX as i64) as u32;
        let mut ring: Path =
            ring.iter().map(|p| World { x: at(p.x, window.min.0), y: at(p.y, window.min.1) }).collect();
        ring.extend(ring.first().copied());
        ring
    };
    let shapes = Overlay::<i32>::from_subj(&rings).overlay(OverlayRule::Subject, FillRule::EvenOdd);
    let polygons = shapes.into_iter().filter_map(|shape| {
        let mut rings = shape.into_iter().map(back);
        Some(Polygon { outer: rings.next()?, holes: rings.collect() })
    });
    polygons.collect()
}

fn run_step(step: Step, layer: Layer, z: u8, mut items: Vec<Item>) -> Vec<Item> {
    match step {
        Step::ChangeAttrs => items.iter_mut().for_each(|i| post::change_attrs(layer, z, &mut i.attrs)),
        Step::UniqueAddresses => return post::unique_addresses(items, |i| &mut i.attrs),
        Step::FilterArea { min_area } => items.retain(|i| match &i.shape {
            Shape::Polygons(polygons) => envelope(polygons) >= min_area,
            _ => true,
        }),
        Step::LinkSimplify { main, link } => drop_loose_links(&mut items, main, link),
        Step::MergeLines { min_length, tolerance } => {
            return merge(
                items,
                |i| matches!(i.shape, Shape::Lines(_)),
                |shapes| merge_lines(shapes, min_length, tolerance),
            );
        }
        Step::MergePolygons { min_area, min_hole_area, min_distance, buffer } => {
            return merge(
                items,
                |i| matches!(i.shape, Shape::Polygons(_)),
                |shapes| merge_polygons(shapes, min_area, min_hole_area, min_distance, buffer),
            );
        }
    }
    items
}

/// The bounding box's area in square pixels.
fn envelope(polygons: &[Vec<Vec<Point>>]) -> f64 {
    let points = || polygons.iter().flat_map(|p| p.first()).flatten();
    let range = |of: fn(&Point) -> i32| {
        let (min, max) = points().map(of).fold((i32::MAX, i32::MIN), |(a, b), v| (a.min(v), b.max(v)));
        (max as i64 - min as i64).max(0) as f64 / STEPS
    };
    range(|p| p.0) * range(|p| p.1)
}

fn drop_loose_links(items: &mut Vec<Item>, main: &str, link: &str) {
    let class = |i: &Item| {
        i.attrs.iter().find(|a| a.key == "pm:highway").and_then(|a| match &a.value {
            crate::feature::Value::Str(s) if s == main => Some(true),
            crate::feature::Value::Str(s) if s == link => Some(false),
            _ => None,
        })
    };
    let lines = |i: &Item| match &i.shape {
        Shape::Lines(lines) => lines.clone(),
        _ => Vec::new(),
    };
    let mut degree: HashMap<Point, u32> = HashMap::new();
    for item in items.iter() {
        for line in lines(item) {
            let counted: Vec<Point> = match class(item) {
                Some(true) => line,
                Some(false) => [line.first(), line.last()].into_iter().flatten().copied().collect(),
                None => continue,
            };
            counted.into_iter().for_each(|p| *degree.entry(p).or_default() += 1);
        }
    }
    let joined = |p: Option<&Point>| p.is_some_and(|p| degree.get(p).is_some_and(|d| *d >= 2));
    items.retain(|i| {
        class(i) != Some(false) || lines(i).iter().all(|l| joined(l.first()) && joined(l.last()))
    });
}

/// Puts the shapes of items with the same attributes together. What isn't merged comes first.
fn merge(
    items: Vec<Item>,
    wanted: impl Fn(&Item) -> bool,
    together: impl Fn(Vec<Shape>) -> Option<Shape>,
) -> Vec<Item> {
    let (wanted, mut out): (Vec<Item>, Vec<Item>) = items.into_iter().partition(wanted);
    let mut groups: Vec<Vec<Item>> = Vec::new();
    let mut group_of: HashMap<Vec<u8>, usize> = HashMap::new();
    for item in wanted {
        let mut key = Writer::default();
        for attr in &item.attrs {
            key.bytes(attr.key.as_bytes());
            key.bytes(&mvt::encode_value(&attr.value));
        }
        let at = *group_of.entry(key.0).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[at].push(item);
    }
    for group in groups {
        let several = group.len() > 1;
        let mut shapes = Vec::with_capacity(group.len());
        let mut first = None;
        for item in group {
            shapes.push(item.shape);
            first.get_or_insert((item.order, item.id, item.attrs));
        }
        if let (Some((order, id, attrs)), Some(shape)) = (first, together(shapes)) {
            out.push(Item { order, id: if several { post::merged_id(id) } else { id }, attrs, shape });
        }
    }
    out
}

pub fn world(p: &Point) -> World {
    // room for the buffer left of the tile: the tile's steps become positions on a sheet of their own
    World { x: (p.0 + (1 << 24)) as u32, y: (p.1 + (1 << 24)) as u32 }
}

pub fn point(p: &World) -> Point {
    (p.x as i32 - (1 << 24), p.y as i32 - (1 << 24))
}

fn merge_lines(shapes: Vec<Shape>, min_length: f64, tolerance: f64) -> Option<Shape> {
    let mut lines: Vec<Vec<Point>> = Vec::new();
    for shape in shapes {
        if let Shape::Lines(more) = shape {
            lines.extend(more);
        }
    }
    let rules = Rules {
        min_length: min_length * STEPS,
        min_stub: min_length.min(0.5) * STEPS,
        tolerance: tolerance * STEPS,
    };
    let mut out: Vec<Vec<Point>> = lines::join(&lines, rules);
    // where they start along a curve that fills the tile, as in Planetiler: neighbours pack better
    let place = |p: Point| {
        let zigzag = |v: i32| (v << 1 ^ v >> 31) as u32 & 0x7fff;
        TileId { z: 15, x: zigzag(p.0), y: zigzag(p.1) }.number()
    };
    out.sort_by_key(|line| place(line[0]));
    (!out.is_empty()).then_some(Shape::Lines(out))
}

/// Joining works on a grid so many times finer than the tile's, because growing and shrinking round twice.
const FINER: i32 = 16;

type Rings = Vec<Vec<IntPoint<i32>>>;

/// Joins polygons that touch or nearly do: those less than `min_distance` apart grow by `buffer`, become one
/// where they meet, and shrink again. In whole numbers, so that every machine gets the same.
fn merge_polygons(
    shapes: Vec<Shape>,
    min_area: f64,
    min_hole_area: f64,
    min_distance: f64,
    buffer: f64,
) -> Option<Shape> {
    let mut polygons: Vec<Vec<Vec<Point>>> = Vec::new();
    for shape in shapes {
        if let Shape::Polygons(more) = shape {
            polygons.extend(more);
        }
    }
    let grow = (buffer * STEPS) as i32 * FINER;
    // corners stay corners (those of 30 degrees and more), or a small house would come back smaller
    let style =
        |by: i32| IntOutlineStyle::new(by).line_join(IntLineJoin::Miter(Angle::from_bits(u32::MAX / 12)));
    let area = |ring: &[Point]| mvt::area2(ring).unsigned_abs() as f64 / 2.0 / (STEPS * STEPS);
    let mut out: Vec<Vec<Vec<Point>>> = Vec::new();
    for group in groups_within(&polygons, min_distance * STEPS) {
        let joined: Vec<Vec<Vec<Point>>> = if let [alone] = group[..] {
            vec![polygons[alone].clone()]
        } else {
            // outer rings one way round and holes the other, as growing needs them
            let mut shapes: Vec<Rings> = Vec::new();
            for &at in &group {
                let rings: Rings = polygons[at].iter().map(|r| open_ring(r)).collect();
                shapes.extend(Overlay::from_subj(&rings).overlay(OverlayRule::Subject, FillRule::EvenOdd));
            }
            let union = Overlay::from_subj(&shapes).overlay(OverlayRule::Subject, FillRule::NonZero);
            let grown = union.outline(&style(grow)).and_then(|grown| grown.outline(&style(-grow)));
            let joined = grown.unwrap_or(union);
            joined.iter().map(|p| p.iter().map(|r| closed_ring(r)).collect()).collect()
        };
        if envelope(&joined) < min_area {
            continue;
        }
        for polygon in joined {
            let mut rings = polygon.into_iter();
            let Some(outer) = rings.next().filter(|r| r.len() >= 4 && area(r) >= min_area) else { continue };
            let mut holes: Vec<_> = rings.filter(|r| r.len() >= 4 && area(r) >= min_hole_area).collect();
            holes.sort_unstable();
            out.push(std::iter::once(outer).chain(holes).collect());
        }
    }
    out.sort_unstable();
    (!out.is_empty()).then_some(Shape::Polygons(out))
}

/// Groups of polygons in which each has another one at most so many steps away.
fn groups_within(polygons: &[Vec<Vec<Point>>], distance: f64) -> Vec<Vec<usize>> {
    let boxes: Vec<[i32; 4]> = polygons
        .iter()
        .map(|p| {
            p.iter().flatten().fold([i32::MAX, i32::MAX, i32::MIN, i32::MIN], |b, p| {
                [b[0].min(p.0), b[1].min(p.1), b[2].max(p.0), b[3].max(p.1)]
            })
        })
        .collect();
    // each polygon points to an earlier one of its group, the first one to itself
    let mut group: Vec<usize> = (0..polygons.len()).collect();
    fn first(group: &mut [usize], mut at: usize) -> usize {
        while group[at] != at {
            group[at] = group[group[at]];
            at = group[at];
        }
        at
    }
    let mut order = group.clone();
    order.sort_by_key(|&p| boxes[p]);
    let far = distance.ceil() as i32;
    for (n, &a) in order.iter().enumerate() {
        for &b in order[n + 1..].iter().take_while(|&&b| boxes[b][0] <= boxes[a][2] + far) {
            if boxes[b][1] > boxes[a][3] + far || boxes[a][1] > boxes[b][3] + far {
                continue;
            }
            let (x, y) = (first(&mut group, a), first(&mut group, b));
            if x != y && near(&polygons[a], &polygons[b], distance) {
                group[x.max(y)] = x.min(y);
            }
        }
    }
    let mut groups: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for at in 0..polygons.len() {
        groups.entry(first(&mut group, at)).or_default().push(at);
    }
    groups.into_values().collect()
}

/// Whether two polygons are at most `distance` apart.
fn near(a: &[Vec<Point>], b: &[Vec<Point>], distance: f64) -> bool {
    let edges = |p: &[Vec<Point>]| -> Vec<(World, World)> {
        p.iter().flat_map(|r| r.windows(2)).map(|s| (world(&s[0]), world(&s[1]))).collect()
    };
    let (ea, eb) = (edges(a), edges(b));
    let inside = |p: &[Vec<Point>], edges: &[(World, World)]| {
        p.first().and_then(|r| r.first()).is_some_and(|p| {
            edges.iter().fold(false, |inside, e| inside ^ geometry::crosses(e.0, e.1, world(p)))
        })
    };
    let limit = distance * distance;
    ea.iter().any(|x| eb.iter().any(|y| geometry::segments_distance2(*x, *y) <= limit))
        || inside(a, &eb)
        || inside(b, &ea)
}

fn open_ring(ring: &[Point]) -> Vec<IntPoint<i32>> {
    ring[..ring.len().saturating_sub(1)].iter().map(|p| IntPoint::new(p.0 * FINER, p.1 * FINER)).collect()
}

fn closed_ring(ring: &[IntPoint<i32>]) -> Vec<Point> {
    let mut points: Vec<Point> = {
        let coarse = |v: i32| (v + FINER / 2).div_euclid(FINER);
        ring.iter().map(|p| (coarse(p.x), coarse(p.y))).collect()
    };
    points.dedup();
    let first = points.iter().enumerate().min_by_key(|(_, p)| **p).map_or(0, |(at, _)| at);
    points.rotate_left(first);
    points.extend(points.first().copied());
    points.dedup();
    points
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tile_numbers_are_those_of_pmtiles() {
        // https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
        for (z, x, y, number) in
            [(0, 0, 0, 0), (1, 0, 0, 1), (1, 0, 1, 2), (1, 1, 1, 3), (1, 1, 0, 4), (2, 0, 0, 5)]
        {
            assert_eq!(TileId { z, x, y }.number(), number, "{z}/{x}/{y}");
        }
        assert_eq!(TileId { z: 12, x: 3423, y: 1763 }.number(), 19_078_479);
        for n in (0..2_000_000).step_by(977) {
            assert_eq!(TileId::from_number(n).number(), n);
        }
    }

    #[test]
    fn close_houses_become_one_block() {
        let house = |x: i32| {
            Shape::Polygons(vec![vec![vec![(x, 0), (x + 100, 0), (x + 100, 100), (x, 100), (x, 0)]]])
        };
        let count = |shape: Option<Shape>| match shape {
            Some(Shape::Polygons(p)) => p.len(),
            _ => 0,
        };
        assert_eq!(count(merge_polygons(vec![house(0), house(104)], 1.0, 1.0, 0.5, 0.5)), 1);
        // growing by half a pixel each they would meet, but they are more than half a pixel apart
        assert_eq!(count(merge_polygons(vec![house(0), house(112)], 1.0, 1.0, 0.5, 0.5)), 2);
    }
}
