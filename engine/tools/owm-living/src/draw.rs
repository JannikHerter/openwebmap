//! What an OSM object looks like on the map: its features (from the schema) with their shapes. Also as it was
//! before a change, to know what has to be drawn again.

use std::cell::OnceCell;
use std::collections::{BTreeSet, HashMap};
use std::io;
use std::rc::Rc;

use crate::apply::Delta;
use crate::base::Base;
use crate::blocks::{INDEX_IDS, Index, Objects, RELATION_IDS, Relations, parents_block};
use crate::cell::{Bounds, Cell, World};
use crate::far::{self, Entries};
use crate::feature::{Feature, Geom, Parent, Shape, Source};
use crate::geometry::{self, Path, Polygon};
use crate::kv::Section;
use crate::model::{Kind, Node, ObjId, Object, Relation, Tags, Way};
use crate::places::{from_entry, is_area, is_parent, reach};
use crate::schema::{self, Context};
use crate::store::{Store, position_in};
use crate::tile::pixels;

/// The deepest zoom of the tiles.
pub const MAX_ZOOM: u8 = 15;

#[derive(Clone, PartialEq, Debug)]
pub enum Form {
    Point(World),
    Line(Rc<Path>),
    Area(Rc<Vec<Polygon>>),
}

/// A feature, where it is, and the first zoom it is drawn at.
#[derive(Clone, PartialEq, Debug)]
pub struct Drawing {
    pub feature: Feature,
    pub form: Form,
    pub from_zoom: u8,
}

/// A relation that says how a way is drawn, and the way's role in it.
pub type ParentOf = (Rc<Relation>, String);

/// One object of a cell, drawn when a tile first needs it.
pub struct Item {
    pub id: ObjId,
    pub bounds: Bounds,
    drawings: OnceCell<Rc<Vec<Drawing>>>,
}

/// Everything that can be on the map out of one cell.
pub struct Listing {
    pub items: Vec<Item>,
    objects: Rc<Objects>,
    parents: HashMap<i64, Vec<ParentOf>>,
}

/// Reads the store for drawing, now or before a change, and keeps what it read.
pub struct Reader<'a> {
    /// What isn't from OSM's objects, for tiles.
    pub base: Option<&'a Base>,
    pub store: &'a Store,
    /// What wasn't drawn, because it is a mistake (`MOST_TILES`).
    pub too_large: BTreeSet<ObjId>,
    context: Context<'a>,
    before: Option<&'a Delta>,
    /// For `before`: who was whose parent among the relations that changed.
    old_parents: HashMap<ObjId, Vec<i64>>,
    objects: Cache<Cell, Objects>,
    way_cells: Cache<u64, Index>,
    parents: Cache<u64, Index>,
    relations: Cache<u64, Relations>,
    listings: Cache<Cell, Listing>,
    far: Cache<u64, Entries>,
    apart: Cache<u64, Apart>,
}

/// A block of what is kept apart: the object, its how manieth drawing it is, where, and the drawing.
pub type Apart = Vec<(ObjId, u32, Bounds, Rc<Drawing>)>;

/// What was read, by where it was. When it is more than `most` bytes all of it is thrown away, so that a long run
/// doesn't fill the memory: each thread that draws has several of these. (Keeping what was used last was no faster.)
pub(crate) struct Cache<K, V> {
    map: HashMap<K, Rc<V>>,
    size: usize,
    most: usize,
}

const MOST: usize = 128 << 20;
/// What a tile of zoom 12 in a city lists takes up to about 160 MB (Luxembourg), and the closer tiles in it need it
/// again.
const MOST_LISTED: usize = 256 << 20;

impl<K: std::hash::Hash + Eq + Copy, V> Cache<K, V> {
    pub(crate) fn new(most: usize) -> Cache<K, V> {
        Cache { map: HashMap::new(), size: 0, most }
    }

    /// `size`: about how many bytes a value takes in memory.
    pub(crate) fn get(
        &mut self,
        key: K,
        read: impl FnOnce() -> io::Result<V>,
        size: impl FnOnce(&V) -> usize,
    ) -> io::Result<Rc<V>> {
        if let Some(v) = self.map.get(&key) {
            return Ok(v.clone());
        }
        let v = Rc::new(read()?);
        // an empty one takes its place in the map too, and most of the planet's changes are about blocks we don't have
        let size = size(&v) + 100;
        if self.size + size > self.most {
            self.map.clear();
            self.size = 0;
        }
        self.size += size;
        self.map.insert(key, v.clone());
        Ok(v)
    }
}

fn size_of_tags(tags: &Tags) -> usize {
    // two strings of their own, mostly short
    tags.len() * 100
}

pub(crate) fn size_of_objects(o: &Objects) -> usize {
    let nodes = o.nodes.values().map(|n| 80 + size_of_tags(&n.tags));
    nodes.chain(o.ways.values().map(|w| 100 + size_of_tags(&w.tags) + 24 * w.nodes.len())).sum()
}

pub(crate) fn size_of_index(index: &Index) -> usize {
    index.values().map(|list| 60 + 8 * list.len()).sum()
}

fn size_of_relations(relations: &Relations) -> usize {
    relations.values().map(|r| 100 + size_of_tags(&r.tags) + 60 * r.members.len()).sum()
}

fn size_of_drawing(d: &Drawing) -> usize {
    300 + 100 * d.feature.attrs.len() + size_of::<World>() * corners(&d.form)
}

impl<'a> Reader<'a> {
    pub fn new(store: &'a Store, context: Context<'a>) -> Reader<'a> {
        Reader {
            base: None,
            store,
            too_large: BTreeSet::new(),
            context,
            before: None,
            old_parents: HashMap::new(),
            objects: Cache::new(MOST),
            way_cells: Cache::new(MOST),
            parents: Cache::new(MOST),
            relations: Cache::new(MOST),
            listings: Cache::new(MOST_LISTED),
            far: Cache::new(MOST),
            apart: Cache::new(MOST),
        }
    }

    /// The store as it was before `delta`.
    pub fn before(store: &'a Store, context: Context<'a>, delta: &'a Delta) -> Reader<'a> {
        let mut reader = Reader::new(store, context);
        reader.before = Some(delta);
        for object in delta.before.values().flatten() {
            if let Object::Relation(r) = object {
                for member in &r.members {
                    reader.old_parents.entry(member.object).or_default().push(r.id);
                }
            }
        }
        reader
    }

    fn objects(&mut self, cell: Cell) -> io::Result<Rc<Objects>> {
        self.objects.get(cell, || self.store.objects(cell), size_of_objects)
    }

    pub fn way(&mut self, id: i64) -> io::Result<Option<Way>> {
        if let Some(old) = self.before.and_then(|d| d.before.get(&ObjId { kind: Kind::Way, id })) {
            return Ok(match old {
                Some(Object::Way(way)) => Some(way.clone()),
                _ => None,
            });
        }
        let block = (id / INDEX_IDS) as u64;
        let index =
            self.way_cells.get(block, || self.store.index(Section::WayCells, block), size_of_index)?;
        let Some(cell) = index.get(&id).and_then(|c| c.first()) else { return Ok(None) };
        Ok(self.objects(Cell(*cell))?.ways.get(&id).cloned())
    }

    pub fn node(&mut self, id: i64) -> io::Result<Option<Node>> {
        if let Some(old) = self.before.and_then(|d| d.before.get(&ObjId { kind: Kind::Node, id })) {
            return Ok(match old {
                Some(Object::Node(node)) => Some(node.clone()),
                _ => None,
            });
        }
        let mut found = None;
        for cell in self.store.node_cells(id)? {
            let objects = self.objects(cell)?;
            if let Some(node) = objects.nodes.get(&id) {
                return Ok(Some(node.clone()));
            }
            found = found.or_else(|| position_in(&objects, id));
        }
        Ok(found.map(|pos| Node { id, version: 0, pos, tags: Default::default() }))
    }

    pub fn relation(&mut self, id: i64) -> io::Result<Option<Rc<Relation>>> {
        if let Some(old) = self.before.and_then(|d| d.before.get(&ObjId { kind: Kind::Relation, id })) {
            return Ok(match old {
                Some(Object::Relation(relation)) => Some(Rc::new(relation.clone())),
                _ => None,
            });
        }
        let block = (id / RELATION_IDS) as u64;
        let relations = self.relations.get(block, || self.store.relations(block), size_of_relations)?;
        Ok(relations.get(&id).cloned().map(Rc::new))
    }

    /// The ids of the relations an object is a member of.
    pub fn parent_ids(&mut self, id: ObjId) -> io::Result<Vec<i64>> {
        let block = parents_block(id);
        let index = self.parents.get(block, || self.store.index(Section::Parents, block), size_of_index)?;
        let mut ids: Vec<i64> = index.get(&id.id).into_iter().flatten().map(|id| *id as i64).collect();
        if let Some(delta) = self.before {
            ids.retain(|&id| !delta.before.contains_key(&ObjId { kind: Kind::Relation, id }));
            ids.extend(self.old_parents.get(&id).into_iter().flatten());
            ids.sort_unstable();
            ids.dedup();
        }
        Ok(ids)
    }

    /// An object's drawings. It looks up everything it needs, for an object here and there; a tile takes
    /// `listing`.
    pub fn draw(&mut self, id: ObjId) -> io::Result<Vec<Drawing>> {
        match id.kind {
            Kind::Node => Ok(self.node(id.id)?.map(|n| self.draw_node(&n)).unwrap_or_default()),
            Kind::Way => {
                let Some(way) = self.way(id.id)? else { return Ok(Vec::new()) };
                let mut parents = Vec::new();
                for parent in self.parent_ids(id)? {
                    if let Some(relation) = self.relation(parent)?.filter(|r| is_parent(r)) {
                        parents.extend(roles(&relation, id).map(|role| (relation.clone(), role)));
                    }
                }
                Ok(self.draw_way(&way, &parents))
            }
            Kind::Relation => match self.relation(id.id)? {
                Some(relation) => self.draw_relation(&relation),
                None => Ok(Vec::new()),
            },
        }
    }

    fn draw_node(&self, node: &Node) -> Vec<Drawing> {
        if node.tags.is_empty() {
            return Vec::new();
        }
        let source = Source {
            id: ObjId { kind: Kind::Node, id: node.id },
            tags: &node.tags,
            shape: Shape::Point,
            parents: &[],
            country: None,
            area: 0.0,
            envelope_area: 0.0,
            length: 0.0,
        };
        let at = World::from(node.pos);
        self.drawings(&source, |geom| (geom == Geom::Point).then_some(Form::Point(at)))
    }

    fn draw_way(&mut self, way: &Way, parents: &[ParentOf]) -> Vec<Drawing> {
        if way.tags.is_empty() && parents.is_empty() {
            return Vec::new();
        }
        let lines: Vec<Path> = geometry::lines(way).collect();
        if is_too_large(&[], &lines) {
            self.too_large.insert(ObjId { kind: Kind::Way, id: way.id });
            return Vec::new();
        }
        lines.into_iter().flat_map(|line| self.draw_line(way, Rc::new(line), parents)).collect()
    }

    /// `line`: all of the way, or a part of it if some of its points aren't known.
    fn draw_line(&mut self, way: &Way, line: Rc<Path>, parents: &[ParentOf]) -> Vec<Drawing> {
        let closed = geometry::is_closed(way) && geometry::area2(&line) != 0;
        let shape = Shape::Way {
            line: !closed || !way.tags.is("area", &["yes"]),
            polygon: closed && !way.tags.is("area", &["no"]),
        };
        let area = if closed { geometry::polygons(vec![line.to_vec()]) } else { Vec::new() };
        let area = Rc::new(area);
        let parents: Vec<Parent> =
            parents.iter().map(|(r, role)| Parent { id: r.id, tags: &r.tags, role }).collect();
        let source = Source {
            id: ObjId { kind: Kind::Way, id: way.id },
            tags: &way.tags,
            shape,
            parents: &parents,
            country: None,
            area: share(area_of(&area)),
            envelope_area: geometry::bounds(&line).map_or(0.0, envelope),
            length: geometry::length(&line) / WORLD,
        };
        if is_too_large(&area, &[]) {
            self.too_large.insert(source.id);
            return Vec::new();
        }
        self.drawings(&source, |geom| match geom {
            Geom::Line => Some(Form::Line(line.clone())),
            other => area_form(other, &area),
        })
    }

    fn draw_relation(&mut self, relation: &Relation) -> io::Result<Vec<Drawing>> {
        if !is_area(relation) {
            return Ok(Vec::new());
        }
        let mut ids: Vec<i64> =
            relation.members.iter().filter(|m| m.object.kind == Kind::Way).map(|m| m.object.id).collect();
        ids.sort_unstable();
        ids.dedup();
        let mut ways = Vec::with_capacity(ids.len());
        for id in ids {
            ways.extend(self.way(id)?);
        }
        let area = Rc::new(geometry::polygons(geometry::rings(&ways.iter().collect::<Vec<_>>())));
        let Some(around) = area.iter().filter_map(|p| geometry::bounds(&p.outer)).reduce(Bounds::with) else {
            return Ok(Vec::new());
        };
        let source = Source {
            id: ObjId { kind: Kind::Relation, id: relation.id },
            tags: &relation.tags,
            shape: Shape::MultiPolygon,
            parents: &[],
            country: None,
            area: share(area_of(&area)),
            envelope_area: envelope(around),
            length: 0.0,
        };
        if is_too_large(&area, &[]) {
            self.too_large.insert(source.id);
            return Ok(Vec::new());
        }
        Ok(self.drawings(&source, |geom| area_form(geom, &area)))
    }

    fn drawings(&self, source: &Source, form: impl Fn(Geom) -> Option<Form>) -> Vec<Drawing> {
        schema::features(source, &self.context)
            .into_iter()
            .filter_map(|feature| {
                let form = form(feature.geom)?;
                let from_zoom = first_zoom(&feature, &form)?;
                Some(Drawing { feature, form, from_zoom })
            })
            .collect()
    }

    pub fn far(&mut self, block: u64) -> io::Result<Rc<Entries>> {
        self.far.get(
            block,
            || far::read(self.store, block),
            |entries| entries.values().map(|d| size_of_drawing(d)).sum(),
        )
    }

    pub fn apart(&mut self, block: u64) -> io::Result<Rc<Apart>> {
        let read = || -> io::Result<Apart> {
            let entries = far::read(self.store, block)?;
            Ok(entries.into_iter().filter_map(|((id, n), d)| Some((id, n, bounds(&d.form)?, d))).collect())
        };
        self.apart.get(block, read, |list| list.iter().map(|a| size_of_drawing(&a.3)).sum())
    }

    /// The cells that can have something in a box. Only for the store as it is now.
    pub fn cells_near(&self, b: Bounds) -> Vec<Cell> {
        let mut cells = BTreeSet::new();
        for (first, last) in Cell::homes_near(b) {
            for section in [Section::Objects, Section::CellRelations] {
                cells.extend(self.store.kv.numbers(section, first, last).into_iter().map(Cell));
            }
        }
        cells.into_iter().filter(|c| reach(*c).meets(b)).collect()
    }

    /// What a cell has for the map. Only for the store as it is now.
    pub fn listing(&mut self, cell: Cell) -> io::Result<Rc<Listing>> {
        if let Some(listing) = self.listings.map.get(&cell) {
            return Ok(listing.clone());
        }
        let objects = self.objects(cell)?;
        let mut items = Vec::new();
        let mut parents: HashMap<i64, Vec<ParentOf>> = HashMap::new();
        for entry in self.store.relations_in(cell)? {
            let (id, home) = from_entry(entry);
            let Some(relation) = self.relation(id)? else { continue };
            if home {
                // where it is follows from its cell: its shape is only put together when a tile needs it
                items.push(Item {
                    id: ObjId { kind: Kind::Relation, id },
                    bounds: reach(cell),
                    drawings: OnceCell::new(),
                });
                continue;
            }
            for member in relation.members.iter().filter(|m| m.object.kind == Kind::Way) {
                if objects.ways.contains_key(&member.object.id) {
                    parents
                        .entry(member.object.id)
                        .or_default()
                        .push((relation.clone(), member.role.clone()));
                }
            }
        }
        for list in parents.values_mut() {
            list.sort_by_key(|p| p.0.id);
        }
        for node in objects.nodes.values().filter(|n| !n.tags.is_empty()) {
            let at = World::from(node.pos);
            let bounds = Bounds { min: at, max: at };
            items.push(Item {
                id: ObjId { kind: Kind::Node, id: node.id },
                bounds,
                drawings: OnceCell::new(),
            });
        }
        for way in objects.ways.values().filter(|w| !w.tags.is_empty() || parents.contains_key(&w.id)) {
            let bounds = Bounds::of(way.nodes.iter().filter_map(|n| n.1).map(World::from));
            if let Some(bounds) = bounds {
                items.push(Item {
                    id: ObjId { kind: Kind::Way, id: way.id },
                    bounds,
                    drawings: OnceCell::new(),
                });
            }
        }
        // with room for the drawings, which come later
        let size = |l: &Listing| 4 * size_of_objects(&l.objects);
        self.listings.get(cell, || Ok(Listing { items, objects, parents }), size)
    }

    pub fn item_drawings(&mut self, listing: &Listing, item: &Item) -> io::Result<Rc<Vec<Drawing>>> {
        if let Some(drawings) = item.drawings.get() {
            return Ok(drawings.clone());
        }
        let drawings = match item.id.kind {
            Kind::Node => {
                listing.objects.nodes.get(&item.id.id).map(|n| self.draw_node(n)).unwrap_or_default()
            }
            Kind::Way => {
                let parents = listing.parents.get(&item.id.id).map_or(&[][..], |p| p);
                listing.objects.ways.get(&item.id.id).map(|w| self.draw_way(w, parents)).unwrap_or_default()
            }
            Kind::Relation => self.draw(item.id)?,
        };
        Ok(item.drawings.get_or_init(|| Rc::new(drawings)).clone())
    }
}

/// The roles an object has in a relation: it can be in there twice.
fn roles(r: &Relation, id: ObjId) -> impl Iterator<Item = String> {
    r.members.iter().filter(move |m| m.object == id).map(|m| m.role.clone())
}

fn area_form(geom: Geom, area: &Rc<Vec<Polygon>>) -> Option<Form> {
    match geom {
        Geom::Polygon if !area.is_empty() => Some(Form::Area(area.clone())),
        Geom::Centroid => geometry::centroid(area).map(Form::Point),
        Geom::PointOnSurface => geometry::point_on_surface(area).map(Form::Point),
        Geom::InnermostPoint => geometry::innermost_point(area).map(Form::Point),
        Geom::Polygon | Geom::Point | Geom::Line => None,
    }
}

pub fn bounds(form: &Form) -> Option<Bounds> {
    match form {
        Form::Point(at) => Some(Bounds { min: *at, max: *at }),
        Form::Line(line) => geometry::bounds(line),
        Form::Area(area) => area.iter().filter_map(|p| geometry::bounds(&p.outer)).reduce(Bounds::with),
    }
}

pub fn corners(form: &Form) -> usize {
    match form {
        Form::Point(_) => 1,
        Form::Line(line) => line.len(),
        Form::Area(area) => area.iter().flat_map(Polygon::rings).map(Vec::len).sum(),
    }
}

/// The world's width in world units.
const WORLD: f64 = 4_294_967_296.0;

/// A step of a tile's grid, in pixels of a 256 px tile.
const STEP: f64 = 256.0 / 4096.0;

/// Square world units as a share of the world.
fn share(area: f64) -> f64 {
    area / (WORLD * WORLD)
}

/// An area or a line in so many tiles of the deepest zoom is a mistake or vandalism: one that covers a continent, or
/// goes from its one end to the other again and again. The tiles would take the memory and hours, so such a thing
/// isn't drawn. Real ones are far from it: Svalbard's largest nature reserve, where the map is stretched the most, is
/// in about 1.2 million.
const MOST_TILES: f64 = 4.0 * (1 << 20) as f64;

/// It only looks at the thing itself, so that a store that took changes leaves out the same ones as a new one.
fn is_too_large(area: &[Polygon], lines: &[Path]) -> bool {
    /// How long and high a tile is.
    const SIDE: f64 = WORLD / (1u32 << MAX_ZOOM) as f64;
    // a line goes through up to two tiles for each side of one
    let paths = area.iter().flat_map(Polygon::rings).chain(lines);
    let edges = 2.0 * paths.map(|p| geometry::length(p)).sum::<f64>() / SIDE;
    if edges > MOST_TILES {
        return true;
    }
    // what is filled is in the box around it: nearly everything is clear with that
    let box_of =
        |p: &Polygon| geometry::bounds(&p.outer).map_or(0.0, envelope) * (WORLD / SIDE) * (WORLD / SIDE);
    if edges + area.iter().map(box_of).sum::<f64>() <= MOST_TILES {
        return false;
    }
    // a hole can be left out later (`is_kept`), and then what is around it is filled: it counts like the rest
    let filled = area.iter().flat_map(Polygon::rings).map(|r| geometry::filled(r, SIDE as u32) / SIDE);
    edges + filled.sum::<f64>() > MOST_TILES
}

fn envelope(b: Bounds) -> f64 {
    share((b.max.x - b.min.x) as f64 * (b.max.y - b.min.y) as f64)
}

fn area_of(polygons: &[Polygon]) -> f64 {
    let area = |r: &Path| geometry::area2(r).unsigned_abs() as f64 / 2.0;
    polygons.iter().map(|p| area(&p.outer) - p.holes.iter().map(area).sum::<f64>()).sum()
}

/// How far simplifying may move a line at a zoom, in pixels.
pub fn tolerance_of(feature: &Feature, z: u8) -> f64 {
    // at the deepest zoom a step of the tile's grid
    if z == MAX_ZOOM { STEP } else { feature.tolerance }
}

/// Whether a line or a ring of an area is large enough to be drawn at a zoom. Like Planetiler: each ring for
/// itself, holes too, measured after simplifying all of it (`GeometryCoordinateSequences.extractGroups`).
pub fn is_kept(feature: &Feature, path: &[World], area: bool, z: u8) -> bool {
    if feature.min_size == 0.0 && (!area || z < MAX_ZOOM) {
        return true;
    }
    let limit = pixels(z, if z == MAX_ZOOM { STEP } else { feature.min_size });
    let limit = if area { limit * limit } else { limit };
    let size = |path: &[World]| match area {
        true => geometry::area2(path).unsigned_abs() as f64 / 2.0,
        false => geometry::length(path),
    };
    let tolerance = pixels(z, tolerance_of(feature, z));
    // simplifying changes the size by less than this: most are clear without
    let (all, change) = (size(path), if area { tolerance * geometry::length(path) } else { f64::INFINITY });
    if all - change >= limit {
        return true;
    }
    if all + if area { change } else { 0.0 } < limit {
        return false;
    }
    size(&geometry::simplify(path, tolerance)) >= limit
}

/// The first zoom a feature is drawn at: the schema's, or later while the thing is too small to see.
fn first_zoom(feature: &Feature, form: &Form) -> Option<u8> {
    let visible = |z: u8| match form {
        Form::Point(_) => true,
        Form::Line(line) => is_kept(feature, line, false, z),
        Form::Area(area) => area.iter().any(|p| is_kept(feature, &p.outer, true, z)),
    };
    (feature.min_zoom..=feature.max_zoom.min(MAX_ZOOM)).find(|z| visible(*z))
}
