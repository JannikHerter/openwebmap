//! The records inside the living store (`owm-living`): made piece by piece, and made again only where OSM's changes
//! can be felt.
//!
//! What is stored is a pure function of the store's OSM data, never of the way it got there. So after an update it is
//! byte for byte what a new computation gives. This rests on `Thing::reach` of the address rules: an object's address
//! depends only on things whose reach meets it.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};

use owm_address::Evidence;
use owm_address::answer::Rules;
use owm_address::geo::{self, Spot};
use owm_address::reach::NEAR;
use owm_address::thing::{self, Group, Id, Thing};
use owm_living::apply::Delta;
use owm_living::blocks::{Index, encode_index, pack, unpack};
use owm_living::bytes::{Reader as Bytes, Writer};
use owm_living::cell::{Bounds, Cell, World};
use owm_living::draw::Reader;
use owm_living::kv::Section;
use owm_living::model::{Kind, ObjId, Pos, Relation, Tags};
use owm_living::places;
use owm_living::store::Store;
use owm_living::tiles;
use serde_json::{Value, json};

use crate::compute::{Knowledge, countries, first_line, lines_of};
use crate::dump;
use crate::importance::Views;
use crate::objects::{Object, Raw, group, id_of};

/// The cells the records are kept and made in: about 6 km wide in Luxembourg. Smaller ones read more around them for
/// each object, larger ones have more to go through for each change.
const PIECE: u8 = 12;
/// More blocks than this are forgotten together.
const MOST: usize = 400;

/// What isn't kept in the store, and has to be the same each time.
pub struct Settings<'a> {
    /// The country of what lies in no country's border. Empty if the region has the border of its country.
    pub home: &'a str,
    pub views: &'a Views,
}

fn broken(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("broken block of {what}"))
}

fn world(b: geo::Bounds) -> Bounds {
    Bounds { min: World { x: b.min.x, y: b.min.y }, max: World { x: b.max.x, y: b.max.y } }
}

fn both(a: geo::Bounds, b: geo::Bounds) -> geo::Bounds {
    let min = |a: Spot, b: Spot| Spot { x: a.x.min(b.x), y: a.y.min(b.y) };
    let max = |a: Spot, b: Spot| Spot { x: a.x.max(b.x), y: a.y.max(b.y) };
    geo::Bounds { min: min(a.min, b.min), max: max(a.max, b.max) }
}

fn home_of(lines: &[Vec<Pos>]) -> Option<Cell> {
    Some(Cell::home(Bounds::of(lines.iter().flatten().map(|p| World::from(*p)))?))
}

/// Where a village is found: everywhere it reaches.
fn settlement_home(raw: &Raw) -> Option<Cell> {
    thing::uses(&thing::Tags::new(raw.tags.iter())).settlement.then(|| raw.object())??.thing.reach().map(world).map(Cell::home)
}

/// Where a relation about a street is: its ways and tagged nodes.
fn street_home(r: &Relation, reader: &mut Reader) -> io::Result<Option<Cell>> {
    let mut spots = vec![];
    for member in &r.members {
        match member.object.kind {
            Kind::Node => {
                let node = reader.node(member.object.id)?.filter(|n| !n.tags.is_empty());
                spots.extend(node.map(|n| World::from(n.pos)));
            }
            Kind::Way => {
                let way = reader.way(member.object.id)?;
                spots.extend(way.iter().flat_map(|w| &w.nodes).filter_map(|n| n.1).map(World::from));
            }
            Kind::Relation => {}
        }
    }
    Ok(Bounds::of(spots).map(Cell::home))
}

fn encode_raws(raws: &BTreeMap<ObjId, Raw>) -> io::Result<Vec<u8>> {
    if raws.is_empty() {
        return Ok(vec![]);
    }
    let mut out = Writer::default();
    for raw in raws.values() {
        out.u((raw.id.kind as u64) << 1 | raw.area as u64);
        out.i(raw.id.id);
        out.u(raw.tags.len() as u64);
        for (k, v) in raw.tags.iter() {
            out.bytes(k.as_bytes());
            out.bytes(v.as_bytes());
        }
        out.u(raw.lines.len() as u64);
        let mut last = Pos { lon: 0, lat: 0 };
        for line in &raw.lines {
            out.u(line.len() as u64);
            for p in line {
                out.i(p.lon as i64 - last.lon as i64);
                out.i(p.lat as i64 - last.lat as i64);
                last = *p;
            }
        }
    }
    pack(&out.0)
}

fn decode_raws(data: &[u8]) -> io::Result<BTreeMap<ObjId, Raw>> {
    let (data, mut raws) = (unpack(data)?, BTreeMap::new());
    let mut r = Bytes::new(&data);
    while !r.is_empty() && r.ok() {
        let head = r.u();
        let kind = [Kind::Node, Kind::Way, Kind::Relation].into_iter().find(|k| *k as u64 == head >> 1);
        let id = ObjId { kind: kind.ok_or_else(|| broken("shapes"))?, id: r.i() };
        let text = |r: &mut Bytes| String::from_utf8_lossy(r.bytes()).into_owned();
        let tags = Tags::new((0..r.count()).map(|_| (text(&mut r), text(&mut r))).collect());
        let mut last = Pos { lon: 0, lat: 0 };
        let mut lines = vec![];
        for _ in 0..r.count() {
            let mut line = vec![];
            for _ in 0..r.count() {
                last.lon = last.lon.wrapping_add(r.i() as i32);
                last.lat = last.lat.wrapping_add(r.i() as i32);
                line.push(last);
            }
            lines.push(line);
        }
        raws.insert(id, Raw { id, tags, lines, area: head & 1 == 1 });
    }
    if r.ok() { Ok(raws) } else { Err(broken("shapes")) }
}

fn raws(store: &Store, section: Section, cell: Cell) -> io::Result<BTreeMap<ObjId, Raw>> {
    store.kv.get((section, cell.0))?.map_or(Ok(BTreeMap::new()), |data| decode_raws(&data))
}

/// The lines of a piece's objects, as they are written.
type Records = BTreeMap<ObjId, Vec<u8>>;

fn encode_records(records: &Records) -> io::Result<Vec<u8>> {
    let mut out = Writer::default();
    for (id, lines) in records {
        out.u(id.kind as u64);
        out.i(id.id);
        out.bytes(lines);
    }
    if out.0.is_empty() { Ok(vec![]) } else { pack(&out.0) }
}

fn records(store: &Store, piece: Cell) -> io::Result<Records> {
    let mut records = Records::new();
    let Some(data) = store.kv.get((Section::Records, piece.0))? else { return Ok(records) };
    let data = unpack(&data)?;
    let mut r = Bytes::new(&data);
    while !r.is_empty() && r.ok() {
        let kind = r.u();
        let kind = [Kind::Node, Kind::Way, Kind::Relation].into_iter().find(|k| *k as u64 == kind);
        let id = ObjId { kind: kind.ok_or_else(|| broken("records"))?, id: r.i() };
        records.insert(id, r.bytes().to_vec());
    }
    if r.ok() { Ok(records) } else { Err(broken("records")) }
}

struct Item {
    object: Object,
    bounds: geo::Bounds,
    reach: Option<geo::Bounds>,
    settlement: bool,
}

impl Item {
    fn new(raw: &Raw) -> Option<Item> {
        let object = raw.object()?;
        let (bounds, reach) = (object.thing.bounds()?, object.thing.reach());
        let settlement = thing::uses(&object.thing.tags).settlement;
        Some(Item { object, bounds, reach, settlement })
    }
}

/// Reads what is near, and keeps what it read.
struct Near<'a> {
    store: &'a Store,
    items: HashMap<(Section, Cell), Rc<Vec<Item>>>,
}

impl Near<'_> {
    fn items(&mut self, section: Section, cell: Cell) -> io::Result<Rc<Vec<Item>>> {
        if let Some(items) = self.items.get(&(section, cell)) {
            return Ok(items.clone());
        }
        let items: Vec<Item> = if section == Section::Objects {
            let block = self.store.objects(cell)?;
            let nodes = block.nodes.values().filter(|n| !n.tags.is_empty());
            let ways = block.ways.values().filter_map(Raw::of_way);
            nodes.map(Raw::of_node).chain(ways).filter_map(|raw| Item::new(&raw)).collect()
        } else {
            raws(self.store, section, cell)?.values().filter_map(Item::new).collect()
        };
        if self.items.len() >= MOST {
            self.items.clear();
        }
        let items = Rc::new(items);
        self.items.insert((section, cell), items.clone());
        Ok(items)
    }

    /// The blocks with everything that can touch `b`.
    fn blocks(&self, section: Section, b: Bounds) -> Vec<Cell> {
        let ranges = Cell::homes_near(b).into_iter();
        let cells = ranges.flat_map(|(first, last)| self.store.kv.numbers(section, first, last)).map(Cell);
        cells.filter(|c| places::reach(*c).meets(b)).collect()
    }

    /// The blocks of the objects whose records are in a piece.
    fn own(&self, piece: Cell) -> Vec<(Section, Cell)> {
        let (first, last) = if piece.parts().0 < PIECE { (piece.0, piece.0) } else { piece.inside() };
        let cells = |s| self.store.kv.numbers(s, first, last).into_iter().map(move |n| (s, Cell(n)));
        cells(Section::Objects).chain(cells(Section::Shapes)).collect()
    }

    /// The records of those of a piece's objects that `which` picks.
    fn ask(
        &mut self,
        piece: Cell,
        settings: &Settings,
        which: impl Fn(&Item) -> bool,
    ) -> io::Result<Records> {
        let mut own = vec![];
        for (section, cell) in self.own(piece) {
            own.push(self.items(section, cell)?);
        }
        let asked: Vec<&Item> =
            own.iter().flat_map(|b| b.iter()).filter(|i| !i.object.rows.is_empty() && which(i)).collect();
        let Some(b) = asked.iter().map(|i| i.bounds).reduce(both) else { return Ok(Records::new()) };
        // a metre is longer in the units of another place: a little more than has to be, then each thing's own reach
        let near = world(b.wider(1.1 * NEAR));
        let mut blocks = vec![];
        for (section, around) in
            [(Section::Objects, near), (Section::Shapes, near), (Section::Settlements, world(b))]
        {
            for cell in self.blocks(section, around) {
                blocks.push((section, self.items(section, cell)?));
            }
        }
        let things = || {
            let all = blocks.iter().flat_map(|(s, b)| b.iter().map(move |i| (*s, i)));
            let felt = all.filter(|(s, i)| {
                i.settlement == (*s == Section::Settlements) && i.reach.is_some_and(|r| r.meets(b))
            });
            felt.map(|(_, i)| &i.object.thing)
        };
        let groups = self.groups(near)?;
        let by_id = things().filter(|t| thing::uses(&t.tags) != WITNESS).map(|t: &Thing| (t.id, &t.tags));
        let know = Knowledge {
            by_id: by_id.collect(),
            evidence: Evidence::new(things(), &groups),
            rules: Rules::default(),
            home: settings.home,
            views: settings.views,
        };
        let mut records = Records::new();
        for item in asked {
            let mut lines = vec![];
            for line in lines_of(&item.object, &know) {
                dump::write(&line, &mut lines)?;
            }
            if !lines.is_empty() {
                records.insert(obj_id(item.object.thing.id), lines);
            }
        }
        Ok(records)
    }

    fn groups(&self, near: Bounds) -> io::Result<Vec<Group>> {
        let mut groups = vec![];
        for cell in self.blocks(Section::Streets, near) {
            for id in self.store.index(Section::Streets, cell.0)?.remove(&0).unwrap_or_default() {
                groups.extend(self.store.relation(id as i64)?.as_ref().and_then(group));
            }
        }
        groups.sort_by_key(|g| g.id);
        Ok(groups)
    }
}

/// Something with an address, which no other is named after.
const WITNESS: thing::Use = thing::Use { area: false, settlement: false, road: false, witness: true };

fn obj_id(id: Id) -> ObjId {
    let (kind, id) = match id {
        Id::Node(id) => (Kind::Node, id),
        Id::Way(id) => (Kind::Way, id),
        Id::Relation(id) => (Kind::Relation, id),
    };
    ObjId { kind, id }
}

/// Does `work` with each of `all` on every core, each core with its own reader. In the order of `all`.
fn on_all_cores<T: Sync, R: Send>(
    store: &Store,
    all: &[T],
    work: impl Fn(&mut Near, &T) -> io::Result<R> + Sync,
) -> io::Result<Vec<R>> {
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    let next = AtomicUsize::new(0);
    let one = || -> io::Result<Vec<(usize, R)>> {
        let mut near = Near { store, items: HashMap::new() };
        let mut done = vec![];
        loop {
            // some neighbours at a time: they read the same around them
            let from = next.fetch_add(8, Ordering::Relaxed);
            for at in from..from + 8 {
                let Some(t) = all.get(at) else { return Ok(done) };
                done.push((at, work(&mut near, t)?));
            }
        }
    };
    let parts = std::thread::scope(|threads| {
        let threads: Vec<_> = (0..cores).map(|_| threads.spawn(one)).collect();
        threads.into_iter().map(|t| t.join().expect("a thread stopped")).collect::<Vec<_>>()
    });
    let mut done = vec![];
    for part in parts {
        done.extend(part?);
    }
    done.sort_by_key(|(at, _)| *at);
    Ok(done.into_iter().map(|(_, r)| r).collect())
}

/// The blocks of relations, villages and streets that change.
#[derive(Default)]
struct Wide {
    raws: BTreeMap<(Section, Cell), BTreeMap<ObjId, Option<Raw>>>,
    streets: BTreeMap<Cell, BTreeMap<u64, bool>>,
}

impl Wide {
    /// `there`: it is there now, or was before.
    fn raw(&mut self, raw: &Raw, there: bool) {
        let shape = (raw.id.kind == Kind::Relation).then(|| home_of(&raw.lines)).flatten();
        let places = [(Section::Shapes, shape), (Section::Settlements, settlement_home(raw))];
        for (section, cell) in places.into_iter().filter_map(|(s, c)| Some((s, c?))) {
            self.raws.entry((section, cell)).or_default().insert(raw.id, there.then(|| raw.clone()));
        }
    }

    fn put(self, store: &mut Store) -> io::Result<()> {
        for ((section, cell), changed) in self.raws {
            let mut block = raws(store, section, cell)?;
            for (id, raw) in changed {
                match raw {
                    Some(raw) => drop(block.insert(id, raw)),
                    None => drop(block.remove(&id)),
                }
            }
            store.kv.put((section, cell.0), encode_raws(&block)?)?;
        }
        for (cell, changed) in self.streets {
            let ids = store.index(Section::Streets, cell.0)?.remove(&0).unwrap_or_default();
            let mut ids: BTreeSet<u64> = ids.into_iter().collect();
            for (id, there) in changed {
                if there { ids.insert(id) } else { ids.remove(&id) };
            }
            let ids: Vec<u64> = ids.into_iter().collect();
            let index = if ids.is_empty() { Index::new() } else { Index::from([(0, ids)]) };
            store.kv.put((Section::Streets, cell.0), encode_index(&index)?)?;
        }
        Ok(())
    }
}

/// Makes all records, for a store that has none.
pub fn build(store: &mut Store, settings: &Settings) -> io::Result<()> {
    let start = std::time::Instant::now();
    let took = |what: &str| eprintln!("{:>7} ms: {what}", start.elapsed().as_millis());
    let numbers = |store: &Store, section| store.kv.numbers(section, 0, u64::MAX);
    let mut wide = Wide::default();
    let mut reader = Reader::new(store, tiles::context());
    for block in numbers(store, Section::Relations) {
        for r in store.relations(block)?.values() {
            if let Some(raw) = Raw::of_relation(r, |way| reader.way(way))?.filter(|r| r.object().is_some()) {
                wide.raw(&raw, true);
            }
            if group(r).is_some()
                && let Some(cell) = street_home(r, &mut reader)?
            {
                wide.streets.entry(cell).or_default().insert(r.id as u64, true);
            }
        }
    }
    took("relations");
    let cells = numbers(store, Section::Objects);
    let settlements = on_all_cores(store, &cells, |near, cell| {
        let block = near.store.objects(Cell(*cell))?;
        let nodes = block.nodes.values().filter(|n| n.tags.has("place")).map(Raw::of_node);
        let ways = block.ways.values().filter(|w| w.tags.has("place")).filter_map(Raw::of_way);
        Ok(nodes.chain(ways).collect::<Vec<_>>())
    })?;
    settlements.iter().flatten().for_each(|raw| wide.raw(raw, true));
    took("settlements");
    wide.put(store)?;
    let cells = [Section::Objects, Section::Shapes].map(|s| numbers(store, s)).concat();
    let pieces: BTreeSet<Cell> = cells.into_iter().map(|c| Cell(c).up_to(PIECE)).collect();
    let pieces: Vec<Cell> = pieces.into_iter().collect();
    let blocks = on_all_cores(store, &pieces, |near, piece| {
        encode_records(&near.ask(*piece, settings, |_| true)?)
    })?;
    took("records");
    for (piece, block) in pieces.iter().zip(blocks) {
        store.kv.put((Section::Records, piece.0), block)?;
    }
    Ok(())
}

/// What an object has instead of its former records. None: it has none any more.
pub struct Changed {
    pub id: ObjId,
    pub before: Option<Vec<u8>>,
    pub now: Option<Vec<u8>>,
}

impl Changed {
    pub fn json(&self) -> io::Result<Value> {
        let is = match (&self.before, &self.now) {
            (None, _) => "added",
            (_, None) => "removed",
            _ => "changed",
        };
        let lines = String::from_utf8_lossy(self.now.as_deref().unwrap_or_default());
        let lines = lines.lines().map(serde_json::from_str).collect::<Result<Vec<Value>, _>>()?;
        let records: Vec<&Value> = lines.iter().flat_map(dump::records).collect();
        Ok(json!({"id": id_of(self.id).to_string(), "is": is, "records": records}))
    }
}

/// What a batch of changes touches.
#[derive(Default)]
struct Touched {
    wide: Wide,
    /// Where the addresses of others can depend on something that changed.
    felt: Vec<geo::Bounds>,
    /// To be asked in any case, by piece. Also what is gone.
    objects: BTreeMap<Cell, BTreeSet<ObjId>>,
}

fn touched(store: &Store, delta: &Delta) -> io::Result<Touched> {
    let mut now = Reader::new(store, tiles::context());
    let mut before = Reader::before(store, tiles::context(), delta);
    let mut ids: BTreeSet<ObjId> = delta.before.keys().copied().collect();
    for id in delta.before.keys().filter(|id| id.kind != Kind::Relation) {
        for parent in [now.parent_ids(*id)?, before.parent_ids(*id)?].concat() {
            ids.insert(ObjId { kind: Kind::Relation, id: parent });
        }
    }
    let mut touched = Touched::default();
    let raw = |reader: &mut Reader, id: ObjId| -> io::Result<Option<Raw>> {
        Ok(match id.kind {
            Kind::Node => reader.node(id.id)?.filter(|n| !n.tags.is_empty()).as_ref().map(Raw::of_node),
            Kind::Way => reader.way(id.id)?.as_ref().and_then(Raw::of_way),
            Kind::Relation => match reader.relation(id.id)? {
                Some(r) => Raw::of_relation(&r, |way| reader.way(way))?,
                None => None,
            },
        })
    };
    for id in ids {
        let (old, new) = (raw(&mut before, id)?, raw(&mut now, id)?);
        if old != new {
            for (raw, there) in [(old, false), (new, true)] {
                let Some((raw, item)) = raw.and_then(|r| Item::new(&r).map(|i| (r, i))) else { continue };
                touched.wide.raw(&raw, there);
                touched.felt.extend(item.reach);
                let piece = home_of(&raw.lines).ok_or_else(|| broken("shapes"))?.up_to(PIECE);
                touched.objects.entry(piece).or_default().insert(id);
            }
        }
        if id.kind != Kind::Relation {
            continue;
        }
        let (old, new) = (before.relation(id.id)?, now.relation(id.id)?);
        let same = old.as_deref().and_then(group) == new.as_deref().and_then(group);
        for (r, reader, there) in [(old, &mut before, false), (new, &mut now, true)] {
            let Some(r) = r.filter(|r| group(r).is_some()) else { continue };
            if let Some(cell) = street_home(&r, reader)? {
                touched.wide.streets.entry(cell).or_default().insert(r.id as u64, there);
            }
            for member in r.members.iter().filter(|_| !same) {
                let cell = raw(reader, member.object)?.and_then(|raw| home_of(&raw.lines));
                if let Some(cell) = cell {
                    touched.objects.entry(cell.up_to(PIECE)).or_default().insert(member.object);
                }
            }
        }
    }
    Ok(touched)
}

/// After `apply`: makes the records again that can be others now. Gives those that are.
pub fn update(store: &mut Store, delta: &Delta, settings: &Settings) -> io::Result<Vec<Changed>> {
    let Touched { wide, felt, objects } = touched(store, delta)?;
    wide.put(store)?;
    let near = Near { store, items: HashMap::new() };
    let mut pieces: BTreeSet<Cell> = objects.keys().copied().collect();
    for b in &felt {
        for section in [Section::Objects, Section::Shapes] {
            pieces.extend(near.blocks(section, world(*b)).into_iter().map(|c| c.up_to(PIECE)));
        }
    }
    let pieces: Vec<Cell> = pieces.into_iter().collect();
    let none = BTreeSet::new();
    let asked = on_all_cores(store, &pieces, |near, piece| {
        let own = objects.get(piece).unwrap_or(&none);
        let around = places::reach(*piece);
        let felt: Vec<geo::Bounds> = felt.iter().copied().filter(|f| world(*f).meets(around)).collect();
        let is = |i: &Item| {
            own.contains(&obj_id(i.object.thing.id)) || felt.iter().any(|f| f.meets(i.bounds))
        };
        let new = near.ask(*piece, settings, is)?;
        let old = records(near.store, *piece)?;
        let mut all = old.clone();
        // (what was asked and has no records now had none before, unless it changed itself)
        own.iter().for_each(|id| drop(all.remove(id)));
        all.extend(new);
        let ids: BTreeSet<ObjId> = old.keys().chain(all.keys()).copied().collect();
        let changed = ids.into_iter().filter(|id| old.get(id) != all.get(id));
        let changed: Vec<Changed> = changed
            .map(|id| Changed { id, before: old.get(&id).cloned(), now: all.get(&id).cloned() })
            .collect();
        Ok((encode_records(&all)?, changed))
    })?;
    // an object that moved to another piece is gone in one and new in the other
    let mut changes: BTreeMap<ObjId, Changed> = BTreeMap::new();
    for (piece, (block, changed)) in pieces.iter().zip(asked) {
        store.kv.put((Section::Records, piece.0), block)?;
        for c in changed {
            let all = changes.entry(c.id).or_insert(Changed { id: c.id, before: None, now: None });
            all.before = c.before.or(all.before.take());
            all.now = c.now.or(all.now.take());
        }
    }
    Ok(changes.into_values().filter(|c| c.before != c.now).collect())
}

/// Writes the store's records as a dump.
pub fn export(store: &Store, mut out: impl io::Write) -> io::Result<()> {
    dump::write(&first_line(), &mut out)?;
    let mut borders: Vec<Relation> = vec![];
    for block in store.kv.numbers(Section::Relations, 0, u64::MAX) {
        borders.extend(store.relations(block)?.into_values().filter(|r| r.tags.get("admin_level") == Some("2")));
    }
    dump::write(&countries(borders.iter()), &mut out)?;
    for piece in store.kv.numbers(Section::Records, 0, u64::MAX) {
        for lines in records(store, Cell(piece))?.values() {
            out.write_all(lines)?;
        }
    }
    Ok(())
}
