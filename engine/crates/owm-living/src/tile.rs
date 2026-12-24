//! One vector tile out of the store. A tile is a function of what lies inside its window (the tile and its
//! buffer) and of nothing else, so that a change only touches the tiles that see it. That is why shapes
//! are cut first and simplified after: the other way round, a node moved here could change a
//! line a hundred tiles away.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
use std::io;

use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay::Overlay;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::i_float::int::point::IntPoint;
use i_overlay::mesh::int::outline::offset::IntOutlineOffset;
use i_overlay::mesh::int::style::IntOutlineStyle;

use crate::base::Ready;
use crate::bytes::Writer;
use crate::cell::World;
use crate::draw::{Drawing, Form, MAX_ZOOM, Reader};
use crate::feature::{Attr, Feature, Grid, Layer};
use crate::geometry::{self, Path, Polygon, Window};
use crate::model::ObjId;
use crate::mvt::{self, EXTENT, LayerWriter, Point, Shape};
use crate::schema::post::{self, Step};

/// The widest buffer the schema has, in pixels (names of lakes).
const WIDEST_BUFFER: f64 = 128.0;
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

pub fn buffer_of(feature: &Feature, z: u8) -> i64 {
    pixels(z, feature.buffer_at.and_then(|at| at(z)).unwrap_or(feature.buffer)) as i64
}

/// A feature inside the tile.
struct Item {
    /// Its place in the layer: sort key, then the object.
    order: (i32, ObjId, usize),
    id: u64,
    attrs: Vec<Attr>,
    shape: Shape,
}

/// The tile, uncompressed; empty if there is nothing in it.
pub fn render(reader: &mut Reader, tile: TileId) -> io::Result<Vec<u8>> {
    let wide = tile.window(pixels(tile.z, WIDEST_BUFFER) as i64);
    let mut layers: BTreeMap<Layer, Vec<Item>> = BTreeMap::new();
    let mut points: Vec<(Layer, Grid, World, Item)> = Vec::new();
    for cell in reader.cells_near(wide.bounds()) {
        let listing = reader.listing(cell)?;
        for object in listing.items.iter().filter(|i| wide.touches(i.bounds)) {
            let drawings = reader.item_drawings(&listing, object)?;
            for (n, drawing) in drawings.iter().enumerate() {
                let feature = &drawing.feature;
                if tile.z < drawing.from_zoom || tile.z > feature.max_zoom {
                    continue;
                }
                let Some(shape) = cut(drawing, tile) else { continue };
                let attrs = feature.attrs.iter().filter(|a| a.min_zoom <= tile.z).cloned().collect();
                let item = Item { order: (feature.sort_key, object.id, n), id: feature.id, attrs, shape };
                match (feature.grid.and_then(|grid| grid(tile.z)), &drawing.form) {
                    (Some(grid), Form::Point(at)) => points.push((feature.layer, grid, *at, item)),
                    _ => layers.entry(feature.layer).or_default().push(item),
                }
            }
        }
    }
    for (layer, item) in thin_out(points, tile.z) {
        layers.entry(layer).or_default().push(item);
    }
    let mut ready: BTreeMap<Layer, Vec<Ready>> = match reader.base {
        Some(base) => base.features(tile)?.into_iter().collect(),
        None => BTreeMap::new(),
    };
    for layer in ready.keys() {
        layers.entry(*layer).or_default();
    }
    let mut out = Writer::default();
    for (layer, mut items) in layers {
        items.sort_by_key(|i| i.order);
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
fn thin_out(mut points: Vec<(Layer, Grid, World, Item)>, z: u8) -> Vec<(Layer, Item)> {
    points.sort_by_key(|p| (p.0, p.3.order));
    let mut seen: HashMap<(Layer, u64, u64), u32> = HashMap::new();
    let mut out = Vec::new();
    for (layer, grid, at, item) in points {
        if grid.size > 0.0 && grid.limit > 0 {
            let size = pixels(z, grid.size) as u64;
            let count = seen.entry((layer, at.x as u64 / size, at.y as u64 / size)).or_default();
            *count += 1;
            if *count > grid.limit {
                continue;
            }
        }
        out.push((layer, item));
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
    let tolerance = if z == MAX_ZOOM { 1.0 / STEPS } else { drawing.feature.tolerance };
    let tolerance = pixels(z, tolerance);
    let steps = |path: &[World]| -> Vec<Point> {
        let mut points: Vec<Point> = geometry::simplify(path, tolerance).iter().map(step).collect();
        points.dedup();
        points
    };
    match &drawing.form {
        Form::Point(p) => window.has(*p).then(|| Shape::Points(vec![step(p)])),
        Form::Line(line) => {
            let mut lines: Vec<Vec<Point>> =
                geometry::clip_line(line, &window).iter().map(|part| steps(part)).collect();
            lines.retain(|l| l.len() >= 2);
            // by place and not along the way, of which this tile only sees a part
            lines.sort_unstable();
            (!lines.is_empty()).then_some(Shape::Lines(lines))
        }
        Form::Area(area) => {
            let mut polygons: Vec<Vec<Vec<Point>>> = Vec::new();
            for polygon in clip_area(area, &window, z).iter() {
                let mut rings = polygon.rings().map(|r| steps(&from_first_corner(r)));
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

/// The part of an area inside a window.
///
/// `clip_ring` leaves lines along the window's sides that go there and back, and where they are depends on
/// what the ring does outside of the window. Putting all rings together again removes them.
fn clip_area<'a>(area: &'a [Polygon], window: &Window, z: u8) -> Cow<'a, [Polygon]> {
    if area.iter().all(|p| geometry::bounds(&p.outer).is_some_and(|b| window.holds(b))) {
        return Cow::Borrowed(area);
    }
    // only the first zooms' windows are too large for 32 bits
    let shift = 4u32.saturating_sub(z as u32);
    let rings: Vec<Vec<IntPoint<i32>>> = area
        .iter()
        .flat_map(Polygon::rings)
        .map(|ring| {
            let ring = geometry::clip_ring(ring, window);
            let at = |v: u32, min: i64| ((v as i64 - min) >> shift) as i32;
            let corner = |p: &World| IntPoint::new(at(p.x, window.min.0), at(p.y, window.min.1));
            ring[..ring.len().saturating_sub(1)].iter().map(corner).collect()
        })
        .filter(|r: &Vec<_>| r.len() >= 3)
        .collect();
    if rings.is_empty() {
        return Cow::Owned(Vec::new());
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
    Cow::Owned(polygons.collect())
}

/// A ring from its smallest corner on, clockwise: where the way starts says nothing about the shape.
fn from_first_corner(ring: &[World]) -> Path {
    let mut ring = ring.to_vec();
    if ring.len() < 4 {
        return ring;
    }
    ring.pop();
    let first = ring.iter().enumerate().min_by_key(|(_, p)| **p).map_or(0, |(at, _)| at);
    ring.rotate_left(first);
    ring.push(ring[0]);
    if geometry::area2(&ring) < 0 {
        ring.reverse();
    }
    ring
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
        Step::MergeLines { min_length, tolerance, buffer } => {
            return merge(
                items,
                |i| matches!(i.shape, Shape::Lines(_)),
                |shapes| merge_lines(shapes, min_length, tolerance, buffer),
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

fn world(p: &Point) -> World {
    // room for the buffer left of the tile: the tile's steps become positions on a sheet of their own
    World { x: (p.0 + (1 << 24)) as u32, y: (p.1 + (1 << 24)) as u32 }
}

fn point(p: &World) -> Point {
    (p.x as i32 - (1 << 24), p.y as i32 - (1 << 24))
}

fn merge_lines(shapes: Vec<Shape>, min_length: f64, tolerance: f64, buffer: f64) -> Option<Shape> {
    let mut lines: Vec<Vec<Point>> = Vec::new();
    for shape in shapes {
        if let Shape::Lines(more) = shape {
            lines.extend(more);
        }
    }
    let lines = join_lines(lines);
    let edge = (1i64 << 24) - (buffer * STEPS) as i64;
    let far = (1i64 << 24) + EXTENT as i64 + (buffer * STEPS) as i64;
    let window = Window { min: (edge, edge), max: (far, far) };
    let mut out: Vec<Vec<Point>> = Vec::new();
    for line in lines {
        let line: Path = line.iter().map(world).collect();
        if geometry::length(&line) < min_length * STEPS {
            continue;
        }
        for part in geometry::clip_line(&geometry::simplify(&line, tolerance * STEPS), &window) {
            out.push(part.iter().map(point).collect());
        }
    }
    (!out.is_empty()).then_some(Shape::Lines(out))
}

/// Joins lines at every point where exactly two ends meet.
fn join_lines(lines: Vec<Vec<Point>>) -> Vec<Vec<Point>> {
    let mut ends: BTreeMap<Point, Vec<usize>> = BTreeMap::new();
    for (at, line) in lines.iter().enumerate() {
        for end in [line.first(), line.last()].into_iter().flatten() {
            ends.entry(*end).or_default().push(at);
        }
    }
    let mut used = vec![false; lines.len()];
    let mut out = Vec::new();
    // from the ends of chains first, then what is left: closed loops
    for pass in 0..2 {
        for start in 0..lines.len() {
            let (Some(first), Some(last)) = (lines[start].first(), lines[start].last()) else { continue };
            let is_end = |p: &Point| ends.get(p).is_none_or(|e| e.len() != 2);
            if used[start] || (pass == 0 && !is_end(first) && !is_end(last)) {
                continue;
            }
            used[start] = true;
            let mut path = lines[start].clone();
            if pass == 0 && !is_end(first) {
                path.reverse();
            }
            while let Some(end) = path.last().copied() {
                let Some(list) = ends.get(&end).filter(|e| e.len() == 2) else { break };
                let Some(&next) = list.iter().find(|n| !used[**n]) else { break };
                used[next] = true;
                let line = &lines[next];
                if line.first() == Some(&end) {
                    path.extend(&line[1..]);
                } else {
                    path.extend(line.iter().rev().skip(1));
                }
            }
            out.push(path);
        }
    }
    out
}

/// Joins polygons that touch or nearly do. In whole numbers, so that every machine gets the same.
fn merge_polygons(
    shapes: Vec<Shape>,
    min_area: f64,
    min_hole_area: f64,
    min_distance: f64,
    buffer: f64,
) -> Option<Shape> {
    let several = shapes.len() > 1;
    let mut polygons: Vec<Vec<Vec<IntPoint<i32>>>> = Vec::new();
    for shape in shapes {
        if let Shape::Polygons(more) = shape {
            for polygon in more {
                polygons.push(polygon.iter().map(|r| open_ring(r)).collect());
            }
        }
    }
    let union = |shapes: &Vec<Vec<Vec<IntPoint<i32>>>>| {
        Overlay::<i32>::from_subj(shapes).overlay(OverlayRule::Subject, FillRule::NonZero)
    };
    // outer rings one way round and holes the other, as the outline needs them
    let mut joined = Vec::new();
    for polygon in &polygons {
        joined.extend(Overlay::<i32>::from_subj(polygon).overlay(OverlayRule::Subject, FillRule::EvenOdd));
    }
    let grow = (min_distance.min(buffer) * STEPS / 2.0 * 2.0) as i32;
    if several && grow > 0 {
        let grown = joined.outline(&IntOutlineStyle::new(grow)).unwrap_or_else(|_| joined.clone());
        joined = grown.outline(&IntOutlineStyle::new(-grow)).unwrap_or(grown);
    } else if several {
        joined = union(&joined);
    }
    let step_area = STEPS * STEPS;
    let area = |ring: &Vec<Point>| mvt::area2(ring).unsigned_abs() as f64 / 2.0 / step_area;
    let mut out: Vec<Vec<Vec<Point>>> = Vec::new();
    for polygon in joined {
        let mut rings = polygon.iter().map(|r| closed_ring(r));
        let Some(outer) = rings.next().filter(|r| r.len() >= 4 && area(r) >= min_area) else { continue };
        let mut holes: Vec<_> = rings.filter(|r| r.len() >= 4 && area(r) >= min_hole_area).collect();
        holes.sort_unstable();
        out.push(std::iter::once(outer).chain(holes).collect());
    }
    out.sort_unstable();
    (!out.is_empty()).then_some(Shape::Polygons(out))
}

fn open_ring(ring: &[Point]) -> Vec<IntPoint<i32>> {
    ring[..ring.len().saturating_sub(1)].iter().map(|p| IntPoint::new(p.0, p.1)).collect()
}

fn closed_ring(ring: &[IntPoint<i32>]) -> Vec<Point> {
    let mut points: Vec<Point> = ring.iter().map(|p| (p.x, p.y)).collect();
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
    fn lines_join_where_two_ends_meet() {
        let joined = join_lines(vec![
            vec![(0, 0), (10, 0)],
            vec![(20, 0), (10, 0)],
            vec![(20, 0), (30, 5)],
            vec![(20, 0), (30, -5)],
        ]);
        assert_eq!(
            joined,
            vec![vec![(0, 0), (10, 0), (20, 0)], vec![(20, 0), (30, 5)], vec![(20, 0), (30, -5)],]
        );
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
        assert_eq!(count(merge_polygons(vec![house(0), house(150)], 1.0, 1.0, 0.5, 0.5)), 2);
    }
}
