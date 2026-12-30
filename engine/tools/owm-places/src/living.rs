//! The records inside the living store (`owm-living`): made piece by piece, and made again only where OSM's changes
//! can be felt.
//!
//! What is stored is a pure function of the store's OSM data, never of the way it got there. So after an update it is
//! byte for byte what a new computation gives. This rests on `change::felt` of the address rules, which says where the
//! addresses of others can differ after an object changed.

use std::collections::hash_map::{Entry, RandomState};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::hash::BuildHasher;
use std::io;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{channel, sync_channel};
use std::sync::{Arc, Mutex};

use owm_address::answer::Rules;
use owm_address::country::Role;
use owm_address::geo::{self, Spot};
use owm_address::postcodes::Home;
use owm_address::reach::{NEAR, SEAT};
use owm_address::thing::{self, Group, Id, Thing};
use owm_address::{Evidence, Named, change};
use owm_living::apply::Delta;
use owm_living::blocks::{Index, encode_index, pack, unpack};
use owm_living::bytes::{Reader as Bytes, Writer};
use owm_living::cell::{Bounds, Cell, World};
use owm_living::draw::Reader;
use owm_living::follow::Part;
use owm_living::kv::{PackWriter, Section};
use owm_living::model::{Kind, ObjId, Pos, Relation, Tags};
use owm_living::places;
use owm_living::store::Store;
use owm_living::tiles;
use serde_json::{Value, json};

use crate::compute::{Knowledge, countries, first_line, postcode};
use crate::dump;
use crate::importance::Views;
use crate::middle;
use crate::objects::{Object, Raw, group, id_of};
use crate::postcodes::{Key, Place, Stated, Sum, Town, TownSum};

/// The cells the records are kept and made in: about 6 km wide in Luxembourg. Smaller ones read more around them for
/// each object, larger ones have more to go through for each change.
const PIECE: u8 = 12;
/// Another number whenever this program or the rules write other records for the same data: a store with older ones
/// has to be built again, not updated.
pub const VERSION: u32 = 37;
/// The lowest bits of a preparation's number say the version of the program that made it.
const VERSION_BITS: u64 = 0xffff;
/// So many results for each core can wait for one before them that takes long (`on_all_cores`), and so many are taken at a time.
const AHEAD: usize = 64;
const TOGETHER: usize = 8;
/// More blocks than this are forgotten together.
const MOST: usize = 400;

/// What isn't kept in the store, and has to be the same each time.
pub struct Settings<'a> {
    /// The country of what lies in no country's border. Empty if the region has the border of its country.
    pub home: &'a str,
}

fn broken(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("broken block of {what}"))
}

fn kind(number: u64) -> io::Result<Kind> {
    let mut all = [Kind::Node, Kind::Way, Kind::Relation].into_iter();
    all.find(|k| *k as u64 == number).ok_or_else(|| broken("objects"))
}

fn text(r: &mut Bytes) -> String {
    String::from_utf8_lossy(r.bytes()).into_owned()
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
    Item::new(raw).filter(|i| i.settlement).map(|i| Cell::home(world(i.reach)))
}

/// The blocks an object is in besides its own cell's: that of relations, and that of villages.
fn wide_homes(raw: &Raw) -> impl Iterator<Item = (Section, Cell)> {
    let shape = (raw.id.kind == Kind::Relation && raw.object().is_some()).then(|| home_of(&raw.lines));
    let homes = [(Section::Shapes, shape.flatten()), (Section::Settlements, settlement_home(raw))];
    homes.into_iter().filter_map(|(section, cell)| Some((section, cell?)))
}

fn raw_of(reader: &mut Reader, id: ObjId) -> io::Result<Option<Raw>> {
    Ok(match id.kind {
        Kind::Node => reader.node(id.id)?.filter(|n| !n.tags.is_empty()).as_ref().map(Raw::of_node),
        Kind::Way => reader.way(id.id)?.as_ref().and_then(Raw::of_way),
        Kind::Relation => match reader.relation(id.id)? {
            Some(r) => Raw::of_relation(&r, |way| reader.way(way))?,
            None => None,
        },
    })
}

fn tags_of(reader: &mut Reader, id: ObjId) -> io::Result<Option<thing::Tags>> {
    let tags = |tags: &Tags| thing::Tags::new(tags.iter());
    Ok(match id.kind {
        Kind::Node => reader.node(id.id)?.map(|n| tags(&n.tags)),
        Kind::Way => reader.way(id.id)?.map(|w| tags(&w.tags)),
        Kind::Relation => reader.relation(id.id)?.map(|r| tags(&r.tags)),
    })
}

/// Where a relation about a street is: its ways, tagged nodes and houses with yards.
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
            Kind::Relation => {
                let area = reader.relation(member.object.id)?;
                let raw = area.map(|r| Raw::of_relation(&r, |way| reader.way(way))).transpose()?.flatten();
                spots.extend(raw.iter().flat_map(|raw| raw.lines.iter().flatten()).map(|p| World::from(*p)));
            }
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
        let id = ObjId { kind: kind(head >> 1)?, id: r.i() };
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

/// What a piece has: its objects with what is written about them.
type Records = BTreeMap<ObjId, Written>;

/// Stands where a record has no postcode and can get its town's (`owm_address::postcodes::fill`). That happens when it is
/// written out: the postcode of a town can change with an edit far away. No text of OSM's has this letter.
pub const NO_POSTCODE: &str = "\u{1}";
/// The same as it is in a line, and in the store.
const IN_LINE: &str = r#","postcode":"\u0001""#;
const IN_STORE: char = '\u{1}';
/// Stand for the addresses.
const ADDRESS: [char; 2] = ['\0', '\u{2}'];

/// About an object: its lines, the postcode it was counted for, and what can still get one.
#[derive(Default, PartialEq)]
pub struct Written {
    /// `"address":{…}` as it is in the lines, and the second one if there is. Most of a line is that, in every language there
    /// is, and the houses of a place have the same: a block has each only once.
    addresses: [Arc<str>; 2],
    /// The lines with `ADDRESS` in their place, which no line has, and a one where a postcode is missing.
    rest: Arc<str>,
    stated: Option<Stated>,
    /// Of each record without a postcode the places whose postcode it can get: of the first that has one.
    pub silent: Vec<Vec<Town>>,
}

impl Written {
    pub fn new(lines: &[Value], stated: Option<Stated>, silent: Vec<Vec<Town>>) -> io::Result<Written> {
        let mut text = vec![];
        lines.iter().try_for_each(|line| dump::write(line, &mut text))?;
        let mut rest = String::from_utf8(text).map_err(io::Error::other)?;
        let mut all = lines.iter().flat_map(dump::records).filter_map(|r| r.get("address")).peekable();
        let first = all.peek().copied();
        let addresses = [first, all.find(|a| Some(*a) != first)]
            .map(|a| a.map_or(String::new(), |a| format!("\"address\":{a}")));
        for (address, letter) in addresses.iter().zip(ADDRESS).filter(|(a, _)| !a.is_empty()) {
            rest = rest.replace(address, letter.encode_utf8(&mut [0; 1]));
        }
        let addresses = addresses.map(Arc::from);
        let rest = if silent.is_empty() { rest } else { rest.replace(IN_LINE, &IN_STORE.to_string()) };
        Ok(Written { addresses, rest: rest.into(), stated, silent })
    }

    /// Its lines, where `code` gives the postcode of a town or a municipality.
    pub fn lines(&self, mut code: impl FnMut(&Town) -> io::Result<Option<String>>) -> io::Result<String> {
        let [first, second] = &self.addresses;
        let all = self.rest.replace(ADDRESS[0], first).replace(ADDRESS[1], second);
        if self.silent.is_empty() {
            return Ok(all);
        }
        let mut parts = all.split(IN_STORE);
        let mut out = parts.next().unwrap_or_default().to_owned();
        for (part, places) in parts.zip(&self.silent) {
            for place in places {
                if let Some(code) = code(place)? {
                    out.push_str(&format!(",\"postcode\":{}", Value::from(code)));
                    break;
                }
            }
            out.push_str(part);
        }
        Ok(out)
    }
}

/// The lines of the postcodes whose middle is in a piece.
type Postcodes = BTreeMap<Key, (Spot, Vec<u8>)>;

fn write_key(out: &mut Writer, key: &Key, at: Spot) {
    out.bytes(key.0.as_bytes());
    out.bytes(key.1.as_bytes());
    out.u(at.x as u64);
    out.u(at.y as u64);
}

fn read_key(r: &mut Bytes) -> (Key, Spot) {
    let key = (text(r), text(r));
    (key, Spot { x: r.u() as u32, y: r.u() as u32 })
}

/// Those that a postcode's houses can be in.
const ROLES: [Role; 4] = [Role::Country, Role::State, Role::County, Role::Municipality];

fn write_named(out: &mut Writer, named: &Named) {
    match named {
        Named::Text(text) => {
            out.u(0);
            out.bytes(text.as_bytes());
        }
        Named::Object(id) => {
            let id = obj_id(*id);
            out.u(1 + id.kind as u64);
            out.i(id.id);
        }
    }
}

fn read_named(r: &mut Bytes) -> io::Result<Named> {
    Ok(match r.u() {
        0 => Named::Text(text(r)),
        n => Named::Object(id_of(ObjId { kind: kind(n - 1)?, id: r.i() })),
    })
}

fn write_home(out: &mut Writer, home: &Home) {
    out.u(home.town.is_some() as u64);
    home.town.iter().for_each(|town| write_named(out, town));
    out.u(home.parts.len() as u64);
    for (role, part) in &home.parts {
        out.u(ROLES.iter().position(|r| r == role).expect("a home has only large parts") as u64);
        write_named(out, part);
    }
}

fn read_home(r: &mut Bytes) -> io::Result<Home> {
    let town = if r.u() == 1 { Some(read_named(r)?) } else { None };
    let part = |r: &mut Bytes| {
        let role = ROLES.get(r.u() as usize).ok_or_else(|| broken("postcodes"))?;
        Ok((*role, read_named(r)?))
    };
    Ok(Home { town, parts: (0..r.count()).map(|_| part(r)).collect::<io::Result<_>>()? })
}

fn encode_records(piece: Cell, records: &Records) -> io::Result<Vec<u8>> {
    if records.is_empty() {
        return Ok(vec![]);
    }
    // the addresses, the homes and the places that postcodes come from in the order they come, then the objects with the numbers of theirs
    let (mut numbers, mut places) = (HashMap::<&str, usize>::new(), BTreeMap::<&Home, usize>::new());
    let (mut addresses, mut homes, mut out) = (vec![], vec![], Writer::default());
    let (mut lack, mut lacked) = (BTreeMap::<&Vec<Town>, usize>::new(), vec![]);
    for written in records.values() {
        for address in &written.addresses {
            numbers.entry(address).or_insert_with(|| {
                addresses.push(address);
                addresses.len() - 1
            });
        }
        if let Some(Stated { home, .. }) = &written.stated {
            places.entry(home).or_insert_with(|| {
                homes.push(home);
                homes.len() - 1
            });
        }
        for places in &written.silent {
            lack.entry(places).or_insert_with(|| {
                lacked.push(places);
                lacked.len() - 1
            });
        }
    }
    out.u(addresses.len() as u64);
    addresses.into_iter().for_each(|a| out.bytes(a.as_bytes()));
    out.u(homes.len() as u64);
    homes.into_iter().for_each(|h| write_home(&mut out, h));
    out.u(lacked.len() as u64);
    for places in lacked {
        out.u(places.len() as u64);
        places.iter().for_each(|t| write_town(&mut out, t));
    }
    for (id, written) in records {
        let silent = !written.silent.is_empty();
        out.u((id.kind as u64) << 2 | (silent as u64) << 1 | written.stated.is_some() as u64);
        out.i(id.id);
        written.addresses.iter().for_each(|a| out.u(numbers[&**a] as u64));
        out.bytes(written.rest.as_bytes());
        if let Some(Stated { key, place: Place { at, size }, home }) = &written.stated {
            write_key(&mut out, key, *at);
            size.iter().for_each(|v| out.u(*v as u64));
            out.u(places[home] as u64);
        }
        if silent {
            out.u(written.silent.len() as u64);
            written.silent.iter().for_each(|places| out.u(lack[places] as u64));
        }
    }
    pack(&out.0).map_err(|e| io::Error::other(format!("records of piece {}: {e}", piece.0)))
}

fn read_records(store: &Store, piece: u64) -> io::Result<Records> {
    store.kv.get((Section::Records, piece))?.map_or(Ok(Records::new()), |block| decode_records(&block))
}

fn decode_records(block: &[u8]) -> io::Result<Records> {
    let mut records = Records::new();
    let data = unpack(block)?;
    let mut r = Bytes::new(&data);
    // (another letter in place of a broken one would be written back, and nobody would see it)
    let text = |bytes: &[u8]| std::str::from_utf8(bytes).map(Arc::<str>::from).map_err(|_| broken("records"));
    let addresses = (0..r.count()).map(|_| text(r.bytes())).collect::<io::Result<Vec<_>>>()?;
    let homes = (0..r.count()).map(|_| read_home(&mut r)).collect::<io::Result<Vec<_>>>()?;
    let places = |r: &mut Bytes| (0..r.count()).map(|_| read_town(r)).collect::<io::Result<Vec<_>>>();
    let lacked = (0..r.count()).map(|_| places(&mut r)).collect::<io::Result<Vec<_>>>()?;
    while !r.is_empty() && r.ok() {
        let head = r.u();
        let id = ObjId { kind: kind(head >> 2)?, id: r.i() };
        let mut address = || addresses.get(r.u() as usize).cloned().ok_or_else(|| broken("records"));
        let addresses = [address()?, address()?];
        let rest = text(r.bytes())?;
        let stated = if head & 1 == 1 {
            let (key, at) = read_key(&mut r);
            let place = Place { at, size: [r.u() as u32, r.u() as u32] };
            let home = homes.get(r.u() as usize).cloned().ok_or_else(|| broken("records"))?;
            Some(Stated { key, place, home })
        } else {
            None
        };
        let places = |n: u64| lacked.get(n as usize).cloned().ok_or_else(|| broken("records"));
        let count = if head & 2 == 2 { r.count() } else { 0 };
        let silent = (0..count).map(|_| places(r.u())).collect::<io::Result<Vec<_>>>()?;
        if rest.matches(IN_STORE).count() != silent.len() {
            return Err(broken("records"));
        }
        records.insert(id, Written { addresses, rest, stated, silent });
    }
    if r.ok() { Ok(records) } else { Err(broken("records")) }
}

fn encode_postcodes(postcodes: &Postcodes) -> io::Result<Vec<u8>> {
    if postcodes.is_empty() {
        return Ok(vec![]);
    }
    let mut out = Writer::default();
    for (key, (at, line)) in postcodes {
        write_key(&mut out, key, *at);
        out.bytes(line);
    }
    pack(&out.0)
}

fn read_postcodes(store: &Store, piece: u64) -> io::Result<Postcodes> {
    let mut postcodes = Postcodes::new();
    let Some(data) = store.kv.get((Section::PostcodeRecords, piece))? else { return Ok(postcodes) };
    let data = unpack(&data)?;
    let mut r = Bytes::new(&data);
    while !r.is_empty() && r.ok() {
        let (key, at) = read_key(&mut r);
        postcodes.insert(key, (at, r.bytes().to_vec()));
    }
    if r.ok() { Ok(postcodes) } else { Err(broken("postcodes")) }
}

/// The block a postcode is counted in: those of a country that start alike.
fn postcode_block((country, code): &Key) -> u64 {
    let letters = country.bytes().chain([0; 2]).take(2).chain(code.bytes().chain([0; 3]).take(3));
    letters.fold(0, |all, b| all << 8 | b as u64)
}

pub type Sums = BTreeMap<Key, Sum>;

fn read_sums(store: &Store, block: u64) -> io::Result<Sums> {
    store.kv.get((Section::Postcodes, block))?.map_or(Ok(Sums::new()), |data| decode_sums(&data))
}

pub fn decode_sums(data: &[u8]) -> io::Result<Sums> {
    let mut sums = Sums::new();
    let data = unpack(data)?;
    let mut r = Bytes::new(&data);
    while !r.is_empty() && r.ok() {
        let key = (text(&mut r), text(&mut r));
        let (count, x, y) = (r.u(), r.u(), r.u());
        let mut large = || (r.u() as u128) << 64 | r.u() as u128;
        let (xx, yy) = (large(), large());
        let home = |r: &mut Bytes| Ok((read_home(r)?, r.u()));
        let homes = (0..r.count()).map(|_| home(&mut r)).collect::<io::Result<_>>()?;
        sums.insert(key, Sum { count, x, y, xx, yy, homes });
    }
    if r.ok() { Ok(sums) } else { Err(broken("postcodes")) }
}

pub fn encode_sums<'a>(sums: impl Iterator<Item = (&'a Key, &'a Sum)>) -> io::Result<Vec<u8>> {
    let mut out = Writer::default();
    for ((country, code), sum) in sums {
        out.bytes(country.as_bytes());
        out.bytes(code.as_bytes());
        [sum.count, sum.x, sum.y].into_iter().for_each(|v| out.u(v));
        for v in [sum.xx, sum.yy] {
            out.u((v >> 64) as u64);
            out.u(v as u64);
        }
        out.u(sum.homes.len() as u64);
        for (home, n) in &sum.homes {
            write_home(&mut out, home);
            out.u(*n);
        }
    }
    if out.0.is_empty() { Ok(vec![]) } else { pack(&out.0) }
}

fn write_town(out: &mut Writer, (country, name): &Town) {
    out.bytes(country.as_bytes());
    write_named(out, name);
}

fn read_town(r: &mut Bytes) -> io::Result<Town> {
    Ok((text(r), read_named(r)?))
}

pub type Towns = BTreeMap<Town, TownSum>;

/// The block a town is counted in: its name's or number's hash (FNV-1a), so that each has about as many.
fn town_block(town: &Town) -> u64 {
    let mut out = Writer::default();
    write_town(&mut out, town);
    let hash =
        out.0.iter().fold(0xcbf2_9ce4_8422_2325, |h: u64, b| (h ^ *b as u64).wrapping_mul(0x100_0000_01b3));
    hash % if cfg!(test) { 4 } else { 4096 }
}

pub fn encode_towns<'a>(towns: impl Iterator<Item = (&'a Town, &'a TownSum)>) -> io::Result<Vec<u8>> {
    let mut out = Writer::default();
    for (town, sum) in towns {
        write_town(&mut out, town);
        out.u(sum.codes.len() as u64);
        for (code, n) in &sum.codes {
            out.bytes(code.as_bytes());
            out.u(*n);
        }
        out.u(sum.silent.len() as u64);
        for (piece, n) in &sum.silent {
            out.u(*piece);
            out.u(*n);
        }
    }
    if out.0.is_empty() { Ok(vec![]) } else { pack(&out.0) }
}

pub fn decode_towns(data: &[u8]) -> io::Result<Towns> {
    let (data, mut towns) = (unpack(data)?, Towns::new());
    let mut r = Bytes::new(&data);
    while !r.is_empty() && r.ok() {
        let town = read_town(&mut r)?;
        let codes = (0..r.count()).map(|_| (text(&mut r), r.u())).collect();
        let silent = (0..r.count()).map(|_| (r.u(), r.u())).collect();
        towns.insert(town, TownSum { codes, silent });
    }
    if r.ok() { Ok(towns) } else { Err(broken("towns")) }
}

fn read_towns(store: &Store, block: u64) -> io::Result<Towns> {
    store.kv.get((Section::Towns, block))?.map_or(Ok(Towns::new()), |data| decode_towns(&data))
}

/// The postcodes of towns, each block of them read once.
struct TownCodes<'a> {
    store: &'a Store,
    blocks: HashMap<u64, BTreeMap<Town, String>>,
}

impl<'a> TownCodes<'a> {
    fn new(store: &'a Store) -> TownCodes<'a> {
        TownCodes { store, blocks: HashMap::new() }
    }

    fn of(&mut self, town: &Town) -> io::Result<Option<String>> {
        let codes = match self.blocks.entry(town_block(town)) {
            Entry::Occupied(e) => e.into_mut(),
            Entry::Vacant(e) => {
                let towns = read_towns(self.store, *e.key())?.into_iter();
                e.insert(towns.filter_map(|(town, sum)| Some((town, sum.code()?.to_owned()))).collect())
            }
        };
        Ok(codes.get(town).cloned())
    }
}

/// What records say together, for postcodes and for towns.
#[derive(Default)]
pub struct Counted {
    pub postcodes: Sums,
    pub towns: Towns,
}

impl Counted {
    /// `by`: 1, or -1 to take it out again.
    pub fn count(&mut self, piece: Cell, written: &Written, by: i64) {
        if let Some(one) = &written.stated {
            let sum = self.postcodes.entry(one.key.clone()).or_default();
            let count = if by > 0 { Sum::add } else { Sum::remove };
            count(sum, one);
            let (country, code) = &one.key;
            for place in one.home.places() {
                self.towns.entry((country.clone(), place)).or_default().has(code, by);
            }
        }
        for town in written.silent.iter().flatten() {
            self.towns.entry(town.clone()).or_default().lacks(piece.0, by);
        }
    }

    pub fn join(&mut self, other: Counted) {
        other.postcodes.into_iter().for_each(|(k, sum)| self.postcodes.entry(k).or_default().join(&sum));
        other.towns.into_iter().for_each(|(k, sum)| self.towns.entry(k).or_default().join(sum));
    }
}

/// Something others' addresses can depend on, and where.
struct Item {
    thing: Thing,
    reach: geo::Bounds,
    settlement: bool,
}

impl Item {
    fn new(raw: &Raw) -> Option<Item> {
        let thing = raw.evidence()?;
        let settlement = thing::uses(&thing.tags).settlement;
        Some(Item { reach: thing.reach()?, settlement, thing })
    }
}

/// What an update asks again of a piece.
struct Again<'a> {
    objects: &'a BTreeSet<ObjId>,
    felt: Vec<geo::Bounds>,
    /// Borders ask here too.
    towns: Vec<geo::Bounds>,
}

impl Again<'_> {
    /// Whether it can be one of them, told from its box alone.
    fn may_have(&self, raw: &Raw) -> bool {
        self.objects.contains(&raw.id)
            || middle::bounds(&raw.lines)
                .and_then(|(a, b)| Bounds::of([a.into(), b.into()]))
                .is_some_and(|b| self.felt(raw).any(|f| world(*f).meets(b)))
    }

    fn has(&self, raw: &Raw, looks_at: geo::Bounds) -> bool {
        self.objects.contains(&raw.id) || self.felt(raw).any(|f| f.meets(looks_at))
    }

    fn felt(&self, raw: &Raw) -> impl Iterator<Item = &geo::Bounds> {
        self.felt.iter().chain(self.towns.iter().filter(|_| raw.tags.has("boundary")))
    }
}

/// Reads what is near, and keeps what it read.
struct Near<'a> {
    store: &'a Store,
    reader: Reader<'a>,
    items: HashMap<(Section, Cell), Rc<Vec<Item>>>,
    views: Views<'a>,
}

impl<'a> Near<'a> {
    fn new(store: &'a Store) -> Near<'a> {
        let reader = Reader::new(store, tiles::context());
        Near { store, reader, items: HashMap::new(), views: Views::kept(store) }
    }

    fn items(&mut self, section: Section, cell: Cell) -> io::Result<Rc<Vec<Item>>> {
        if let Some(items) = self.items.get(&(section, cell)) {
            return Ok(items.clone());
        }
        let items: Vec<Item> = self.raws(section, cell)?.iter().filter_map(Item::new).collect();
        if self.items.len() >= MOST {
            self.items.clear();
        }
        let items = Rc::new(items);
        self.items.insert((section, cell), items.clone());
        Ok(items)
    }

    fn raws(&self, section: Section, cell: Cell) -> io::Result<Vec<Raw>> {
        if section != Section::Objects {
            return Ok(raws(self.store, section, cell)?.into_values().collect());
        }
        let block = self.store.objects(cell)?;
        let nodes = block.nodes.values().filter(|n| !n.tags.is_empty()).map(Raw::of_node);
        Ok(nodes.chain(block.ways.values().filter_map(Raw::of_way)).collect())
    }

    /// The blocks with everything that can touch `b`.
    fn blocks(&self, section: Section, b: Bounds) -> Vec<Cell> {
        let ranges = Cell::homes_near(b).into_iter();
        let cells = ranges.flat_map(|(first, last)| self.store.kv.numbers(section, first, last)).map(Cell);
        cells.filter(|c| places::reach(*c).meets(b)).collect()
    }

    /// Where the addresses of others can differ after `old` became `new`.
    fn felt(&mut self, old: Option<&Thing>, new: Option<&Thing>) -> io::Result<Vec<geo::Bounds>> {
        if old.map(written) != new.map(written) {
            return Ok([old, new].into_iter().flatten().filter_map(Thing::reach).collect());
        }
        // a border that runs elsewhere: the rules want to know what lies there
        let boxes = change::changed(old, new);
        let mut there = BTreeSet::new();
        for section in [Section::Objects, Section::Shapes, Section::Settlements] {
            let blocks = boxes.iter().flat_map(|b| self.blocks(section, world(*b)));
            there.extend(blocks.map(|cell| (section, cell)));
        }
        let there: Vec<_> = there.into_iter().collect();
        let mut felt = change::felt(old, new, []);
        // (not all at once: along the border of a country that is much)
        for some in there.chunks(MOST / 4) {
            let some: Vec<_> =
                some.iter().map(|(s, cell)| self.items(*s, *cell)).collect::<Result<_, _>>()?;
            felt.extend(change::felt(old, new, some.iter().flat_map(|items| items.iter()).map(|i| &i.thing)));
        }
        Ok(felt)
    }

    /// The blocks of the objects whose records are in a piece.
    fn own(&self, piece: Cell) -> Vec<(Section, Cell)> {
        let (first, last) = if piece.parts().0 < PIECE { (piece.0, piece.0) } else { piece.inside() };
        let cells = |s| self.store.kv.numbers(s, first, last).into_iter().map(move |n| (s, Cell(n)));
        cells(Section::Objects).chain(cells(Section::Shapes)).collect()
    }

    /// Calls `then` with all that has to be known to ask about something that looks at `b`.
    fn know<R>(
        &mut self,
        b: geo::Bounds,
        settings: &Settings,
        then: impl FnOnce(&Knowledge) -> io::Result<R>,
    ) -> io::Result<R> {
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
            let felt = all.filter(|(s, i)| i.settlement == (*s == Section::Settlements) && i.reach.meets(b));
            felt.map(|(_, i)| &i.thing)
        };
        // only villages, borders and streets are parts of an address
        let named = things().filter(|t| {
            let u = thing::uses(&t.tags);
            u.area || u.settlement || u.road
        });
        let know = Knowledge {
            by_id: named.map(|t| (t.id, t)).collect(),
            evidence: Evidence::new(things(), &self.groups(near)?),
            rules: Rules::default(),
            home: settings.home,
            views: &self.views,
        };
        then(&know)
    }

    /// What is written about a piece's objects: all of them, or some again. Also about whom nothing is written.
    fn ask(&mut self, piece: Cell, settings: &Settings, only: Option<Again>) -> io::Result<Records> {
        // Large objects have a large piece in common, but look at places far from each other
        let mut asked: BTreeMap<Cell, Vec<(geo::Bounds, Object)>> = BTreeMap::new();
        for (section, cell) in self.own(piece) {
            for raw in self.raws(section, cell)? {
                if only.as_ref().is_some_and(|o| !o.may_have(&raw)) {
                    continue;
                }
                let Some(object) = raw.object().filter(Object::is_asked) else { continue };
                let Some(looks_at) = object.thing.looks_at() else { continue };
                if only.as_ref().is_none_or(|o| o.has(&raw, looks_at)) {
                    let part = if piece.parts().0 < PIECE { piece_at(looks_at.min) } else { piece };
                    asked.entry(part).or_default().push((looks_at, object));
                }
            }
        }
        let mut all = Records::new();
        for objects in asked.into_values() {
            let Some(b) = objects.iter().map(|o| o.0).reduce(both) else { continue };
            self.know(b, settings, |know| {
                for (_, object) in objects {
                    all.insert(obj_id(object.thing.id), know.all(&object)?);
                }
                Ok(())
            })?;
        }
        Ok(all)
    }

    /// The lines of postcodes whose middle is in one piece.
    fn ask_postcodes<'b>(
        &mut self,
        postcodes: impl Iterator<Item = (&'b Key, &'b Sum)>,
    ) -> io::Result<Postcodes> {
        let (mut all, mut tags) = (Postcodes::new(), HashMap::new());
        for (key, sum) in postcodes {
            let named = sum.homes.keys().flat_map(|h| h.town.iter().chain(h.parts.iter().map(|p| &p.1)));
            for id in named.filter_map(|n| if let Named::Object(id) = n { Some(*id) } else { None }) {
                if let Entry::Vacant(e) = tags.entry(id) {
                    e.insert(tags_of(&mut self.reader, obj_id(id))?);
                }
            }
            if let (Some(at), Some(line)) = (sum.middle(), postcode(key, sum, |id| tags.get(&id)?.as_ref())) {
                let mut lines = vec![];
                dump::write(&line, &mut lines)?;
                all.insert(key.clone(), (at, lines));
            }
        }
        Ok(all)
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

fn piece_at(at: Spot) -> Cell {
    let at = World { x: at.x, y: at.y };
    Cell::home(Bounds { min: at, max: at }).up_to(PIECE)
}

fn obj_id(id: Id) -> ObjId {
    let (kind, id) = match id {
        Id::Node(id) => (Kind::Node, id),
        Id::Way(id) => (Kind::Way, id),
        Id::Relation(id) => (Kind::Relation, id),
    };
    ObjId { kind, id }
}

/// Does `work` with each of `all` on every core, each core with its own reader. `each` gets the results one by one, in
/// the order of `all`. While one takes long, the later ones wait for it in memory: at most [`AHEAD`] for each core.
fn on_all_cores<T: Sync, R: Send>(
    store: &Store,
    all: &[T],
    work: impl Fn(&mut Near, &T) -> io::Result<R> + Sync,
    mut each: impl FnMut(&T, R) -> io::Result<()>,
) -> io::Result<()> {
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    let next = AtomicUsize::new(0);
    // whoever takes some has to have a permit, and there is a new one when some are through
    let (permit, permits) = channel();
    (0..cores * AHEAD / TOGETHER).for_each(|_| permit.send(()).expect("the other end is here"));
    let permits = Mutex::new(permits);
    std::thread::scope(|threads| {
        let (send, receive) = sync_channel(8 * cores);
        // (gone with the end of this scope, after an error too: then nobody waits for it any more)
        let permit = permit;
        for _ in 0..cores {
            let (send, next, work, permits) = (send.clone(), &next, &work, &permits);
            threads.spawn(move || {
                let mut near = Near::new(store);
                while permits.lock().is_ok_and(|p| p.recv().is_ok()) {
                    // some neighbours at a time: they read the same around them
                    let from = next.fetch_add(TOGETHER, Ordering::Relaxed);
                    let some = all.get(from..all.len().min(from + TOGETHER)).unwrap_or_default();
                    if some.is_empty() {
                        return;
                    }
                    for (at, one) in some.iter().enumerate() {
                        // (after an error nobody takes it any more)
                        if send.send((from + at, work(&mut near, one))).is_err() {
                            return;
                        }
                    }
                }
            });
        }
        drop(send);
        let (mut early, mut first) = (BTreeMap::new(), 0);
        for (at, done) in receive {
            early.insert(at, done?);
            while let Some(done) = early.remove(&first) {
                each(&all[first], done)?;
                first += 1;
                if first.is_multiple_of(TOGETHER) {
                    // (all may have found nothing more to do)
                    let _ = permit.send(());
                }
            }
        }
        Ok(())
    })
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
        for home in wide_homes(raw) {
            self.raws.entry(home).or_default().insert(raw.id, there.then(|| raw.clone()));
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
                if there {
                    ids.insert(id)
                } else {
                    ids.remove(&id)
                };
            }
            let ids: Vec<u64> = ids.into_iter().collect();
            let index = if ids.is_empty() { Index::new() } else { Index::from([(0, ids)]) };
            store.kv.put((Section::Streets, cell.0), encode_index(&index)?)?;
        }
        Ok(())
    }
}

/// Everything that is made here.
const OURS: [Section; 7] = [
    Section::Shapes,
    Section::Settlements,
    Section::Streets,
    Section::Records,
    Section::Postcodes,
    Section::PostcodeRecords,
    Section::Towns,
];

fn numbers(store: &Store, section: Section) -> Vec<u64> {
    store.kv.numbers(section, 0, u64::MAX)
}

/// Makes all records, whatever is there. The caller commits.
pub fn build(store: &mut Store, settings: &Settings) -> io::Result<()> {
    let start = std::time::Instant::now();
    let took = |what: &str| eprintln!("{:>7} ms: {what}", start.elapsed().as_millis());
    prepare(store)?;
    took("relations and villages");
    let mut writer = store.kv.start_pack()?;
    let mut counted = Counted::default();
    make(store, &pieces(store), settings, |piece, block, some| {
        counted.join(some);
        if block.is_empty() { Ok(()) } else { writer.add((Section::Records, piece.0), &block) }
    })?;
    took("records");
    finish(store, writer, &counted)?;
    took("postcodes");
    Ok(())
}

/// The first part of [`build`]: where relations and villages are, which every piece asks for. The caller commits, and
/// [`make`] and [`finish`] take only what was made from this very preparation.
pub fn prepare(store: &mut Store) -> io::Result<()> {
    let old = OURS.map(|s| numbers(store, s).into_iter().map(move |n| (s, n)).collect::<Vec<_>>()).concat();
    // (should this stop halfway, nobody takes what is left for complete)
    (store.kv.records, store.kv.prepared) = (None, None);
    if !old.is_empty() {
        old.into_iter().try_for_each(|key| store.kv.put(key, vec![]))?;
        store.kv.commit()?;
    }

    // first where everything goes, then block by block: the shapes of all relations don't fit into memory
    let mut homes: Vec<(Section, Cell, ObjId)> = vec![];
    let blocks =
        [Section::Relations, Section::Objects].map(|s| numbers(store, s).into_iter().map(move |n| (s, n)));
    let blocks: Vec<_> = blocks.into_iter().flatten().collect();
    let find = |near: &mut Near, (section, block): &(Section, u64)| {
        let mut homes = vec![];
        let mut add =
            |raw: Raw| homes.extend(wide_homes(&raw).map(|(section, cell)| (section, cell, raw.id)));
        if *section == Section::Objects {
            let block = near.store.objects(Cell(*block))?;
            block.nodes.values().filter(|n| n.tags.has("place")).map(Raw::of_node).for_each(&mut add);
            block.ways.values().filter(|w| w.tags.has("place")).filter_map(Raw::of_way).for_each(&mut add);
            return Ok(homes);
        }
        let mut streets = vec![];
        for r in near.store.relations(*block)?.values() {
            Raw::of_relation(r, |way| near.reader.way(way))?.into_iter().for_each(&mut add);
            if group(r).is_some() {
                let id = ObjId { kind: Kind::Relation, id: r.id };
                streets.extend(street_home(r, &mut near.reader)?.map(|cell| (Section::Streets, cell, id)));
            }
        }
        homes.extend(streets);
        Ok(homes)
    };
    on_all_cores(store, &blocks, find, |_, found| {
        homes.extend(found);
        Ok(())
    })?;
    homes.sort_unstable();
    let homes: Vec<_> = homes.chunk_by(|a, b| (a.0, a.1) == (b.0, b.1)).collect();
    let mut writer = store.kv.start_pack()?;
    let encode = |near: &mut Near, home: &&[(Section, Cell, ObjId)]| {
        if home[0].0 == Section::Streets {
            return encode_index(&Index::from([(0, home.iter().map(|h| h.2.id as u64).collect())]));
        }
        let mut raws = BTreeMap::new();
        for (_, _, id) in *home {
            raws.extend(raw_of(&mut near.reader, *id)?.map(|raw| (*id, raw)));
        }
        encode_raws(&raws)
    };
    on_all_cores(store, &homes, encode, |home, block| writer.add((home[0].0, home[0].1.0), &block))?;
    store.kv.add_pack(writer)?;
    // (a number nobody else has: the standard library's own random keys)
    store.kv.prepared = Some(RandomState::new().hash_one(store.kv.sequence) & !VERSION_BITS | VERSION as u64);
    Ok(())
}

/// Everywhere where something is.
pub fn pieces(store: &Store) -> Vec<Cell> {
    let cells = [Section::Objects, Section::Shapes].map(|s| numbers(store, s)).concat();
    let pieces: BTreeSet<Cell> = cells.into_iter().map(|c| Cell(c).up_to(PIECE)).collect();
    pieces.into_iter().collect()
}

/// The second part of [`build`], by far the longest: the records of `pieces`, block by block in their order, and what
/// they say about postcodes and towns.
pub fn make(
    store: &Store,
    pieces: &[Cell],
    settings: &Settings,
    mut each: impl FnMut(Cell, Vec<u8>, Counted) -> io::Result<()>,
) -> io::Result<()> {
    let ask = |near: &mut Near, piece: &Cell| {
        let mut records = near.ask(*piece, settings, None)?;
        records.retain(|_, w| *w != Written::default());
        let mut counted = Counted::default();
        records.values().for_each(|w| counted.count(*piece, w, 1));
        Ok((encode_records(*piece, &records)?, counted))
    };
    on_all_cores(store, pieces, ask, |piece, (block, counted)| each(*piece, block, counted))
}

/// The last part of [`build`]: the postcodes and towns, with what all pieces together say about them.
pub fn finish(store: &mut Store, mut writer: PackWriter, counted: &Counted) -> io::Result<()> {
    let (mut blocks, mut pieces) = (BTreeMap::<u64, Vec<_>>::new(), BTreeMap::<Cell, Vec<_>>::new());
    for (key, sum) in &counted.postcodes {
        let piece = sum.middle().map(piece_at).ok_or_else(|| broken("postcodes"))?;
        pieces.entry(piece).or_default().push((key, sum));
        blocks.entry(postcode_block(key)).or_default().push((key, sum));
    }
    for (block, sums) in blocks {
        writer.add((Section::Postcodes, block), &encode_sums(sums.into_iter())?)?;
    }
    let pieces: Vec<_> = pieces.into_iter().collect();
    let ask = |near: &mut Near, (_, sums): &(Cell, Vec<(&Key, &Sum)>)| {
        encode_postcodes(&near.ask_postcodes(sums.iter().copied())?)
    };
    on_all_cores(store, &pieces, ask, |(piece, _), block| {
        if block.is_empty() { Ok(()) } else { writer.add((Section::PostcodeRecords, piece.0), &block) }
    })?;
    let mut towns: BTreeMap<u64, Vec<_>> = BTreeMap::new();
    for (town, sum) in &counted.towns {
        towns.entry(town_block(town)).or_default().push((town, sum));
    }
    for (block, towns) in towns {
        writer.add((Section::Towns, block), &encode_towns(towns.into_iter())?)?;
    }
    store.kv.add_pack(writer)?;
    (store.kv.records, store.kv.prepared) = (Some(VERSION), None);
    Ok(())
}

/// Counts `changes`. No record is made again for a town that has another postcode now: they get it when they are written out.
fn put_towns(store: &mut Store, changes: Towns) -> io::Result<()> {
    let mut blocks: BTreeMap<u64, Towns> = BTreeMap::new();
    for (town, change) in changes.into_iter().filter(|(_, change)| *change != TownSum::default()) {
        blocks.entry(town_block(&town)).or_default().insert(town, change);
    }
    for (block, changes) in blocks {
        let mut towns = read_towns(store, block)?;
        changes.into_iter().for_each(|(town, change)| towns.entry(town).or_default().join(change));
        towns.retain(|_, sum| *sum != TownSum::default());
        store.kv.put((Section::Towns, block), encode_towns(towns.iter())?)?;
    }
    Ok(())
}

/// Counts `changes`, and makes the records of their postcodes again, also where nothing is to be counted.
fn put_postcodes(store: &mut Store, changes: Sums) -> io::Result<()> {
    let mut blocks: BTreeMap<u64, Sums> = BTreeMap::new();
    for (key, change) in changes {
        blocks.entry(postcode_block(&key)).or_default().insert(key, change);
    }
    // by piece: what is asked there, and what was there
    let mut asked: BTreeMap<Cell, (Sums, BTreeSet<Key>)> = BTreeMap::new();
    let place = |sum: &Sum| sum.middle().map(piece_at).ok_or_else(|| broken("postcodes"));
    for (block, changes) in blocks {
        let mut sums = read_sums(store, block)?;
        let nothing = Sum::default();
        let counts = changes.values().any(|change| *change != nothing);
        for (key, change) in changes {
            let mut sum = match sums.remove(&key) {
                Some(old) => {
                    asked.entry(place(&old)?).or_default().1.insert(key.clone());
                    old
                }
                None => Sum::default(),
            };
            sum.join(&change);
            if sum.count > 0 {
                asked.entry(place(&sum)?).or_default().0.insert(key.clone(), sum.clone());
                sums.insert(key, sum);
            }
        }
        if counts {
            store.kv.put((Section::Postcodes, block), encode_sums(sums.iter())?)?;
        }
    }
    let asked: Vec<_> = asked.into_iter().collect();
    let mut answers = vec![];
    let ask = |near: &mut Near, (piece, (sums, before)): &(Cell, (Sums, BTreeSet<Key>))| {
        let mut postcodes = read_postcodes(near.store, piece.0)?;
        postcodes.retain(|key, _| !before.contains(key));
        postcodes.extend(near.ask_postcodes(sums.iter())?);
        encode_postcodes(&postcodes)
    };
    on_all_cores(store, &asked, ask, |(piece, _), block| {
        answers.push((*piece, block));
        Ok(())
    })?;
    answers.into_iter().try_for_each(|(p, block)| store.kv.put((Section::PostcodeRecords, p.0), block))
}

/// The lines of an object or a postcode before and now, by its id as in `dump::id`, or of a country ("country lu"). Without those that are the same.
pub type Changes = BTreeMap<String, [Option<Vec<u8>>; 2]>;

/// `side`: 0 before, 1 now. An object that moved to another piece is gone in one and new in the other.
fn note(changes: &mut Changes, id: String, side: usize, lines: &[u8]) {
    if !lines.is_empty() {
        changes.entry(id).or_default()[side] = Some(lines.to_vec());
    }
}

/// A change as a line: `{"id":"N1","is":"changed","records":[…]}`, with the records it has now.
pub fn json(id: &str, [before, now]: &[Option<Vec<u8>>; 2]) -> io::Result<Value> {
    let is = match (before, now) {
        (None, _) => "added",
        (_, None) => "removed",
        _ => "changed",
    };
    let lines = String::from_utf8_lossy(now.as_deref().unwrap_or_default());
    let lines = lines.lines().map(serde_json::from_str).collect::<Result<Vec<Value>, _>>()?;
    let records: Vec<&Value> = lines.iter().filter_map(|l| l["content"].as_array()).flatten().collect();
    Ok(json!({"id": id, "is": is, "records": records}))
}

/// What changes touch. Those of a long list are collected from all its parts and asked once: most pieces of a large
/// country have something in every part of a day. And between two parts a border can be open, when one has its shortened
/// way and the next one the relation with the other half.
#[derive(Default)]
pub struct Touched {
    /// What addresses can depend on: as it was before the first part, and as it is now.
    things: BTreeMap<ObjId, [Option<Thing>; 2]>,
    /// Of streets that changed.
    members: BTreeSet<ObjId>,
    /// To be asked in any case, by piece. Also what is gone.
    objects: BTreeMap<Cell, BTreeSet<ObjId>>,
}

/// What of an object is written with others' addresses.
fn written(t: &Thing) -> Vec<(&str, &str)> {
    let u = thing::uses(&t.tags);
    let named = u.area || u.settlement || u.road;
    let of_it = |k: &str| named && (k.starts_with("name") || k.starts_with("ISO3166"));
    t.tags.iter().filter(|(k, _)| of_it(k)).collect()
}

/// Adds what `delta` touches. Gives the blocks that are others now.
fn touch(touched: &mut Touched, store: &Store, delta: &Delta) -> io::Result<Wide> {
    let mut now = Reader::new(store, tiles::context());
    let mut before = Reader::before(store, tiles::context(), delta);
    let mut ids: BTreeSet<ObjId> = delta.before.keys().copied().collect();
    for id in delta.before.keys().filter(|id| id.kind != Kind::Relation) {
        for parent in [now.parent_ids(*id)?, before.parent_ids(*id)?].concat() {
            ids.insert(ObjId { kind: Kind::Relation, id: parent });
        }
    }
    // a house with a yard is a relation, and can be a member of its street's
    for id in ids.iter().filter(|id| id.kind == Kind::Relation).copied().collect::<Vec<_>>() {
        for parent in [now.parent_ids(id)?, before.parent_ids(id)?].concat() {
            ids.insert(ObjId { kind: Kind::Relation, id: parent });
        }
    }
    let mut wide = Wide::default();
    for id in ids {
        let (old, new) = (raw_of(&mut before, id)?, raw_of(&mut now, id)?);
        if old != new {
            let [was, is] = [&old, &new].map(|raw| raw.as_ref().and_then(Raw::evidence));
            if was.is_some() || is.is_some() {
                touched.things.entry(id).or_insert([was, None])[1] = is;
            }
            for (raw, there) in [(old, false), (new, true)].into_iter().filter_map(|(o, t)| Some((o?, t))) {
                wide.raw(&raw, there);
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
                wide.streets.entry(cell).or_default().insert(r.id as u64, there);
            }
            for member in r.members.iter().filter(|_| !same) {
                // (it can be nowhere just now, and at the end where it was before)
                touched.members.insert(member.object);
                let Some(raw) = raw_of(reader, member.object)? else { continue };
                if let Some(cell) = home_of(&raw.lines) {
                    touched.objects.entry(cell.up_to(PIECE)).or_default().insert(member.object);
                }
            }
        }
    }
    Ok(wide)
}

/// After each `apply`. After the last part it makes the records again that can be others now. `all`: what the parts
/// before it touched. What is left in it from a try that failed can be of another store, and is forgotten.
pub fn update(
    store: &mut Store,
    delta: &Delta,
    part: Part,
    all: &mut Touched,
    settings: &Settings,
) -> io::Result<()> {
    // only the changed ones would be there
    complete(store)?;
    if part.first {
        *all = Touched::default();
    }
    touch(all, store, delta)?.put(store)?;
    if !part.last {
        return Ok(());
    }
    let Touched { things, members, objects } = std::mem::take(all);
    // (the line of its border has a town's population and middle, which no address depends on)
    let towns = things.values().flatten().flatten().filter(|t| thing::uses(&t.tags).settlement);
    let towns: Vec<_> = towns.filter_map(|t| Some(t.bounds()?.wider(SEAT))).collect();
    let (mut near, mut felt) = (Near::new(store), vec![]);
    for [old, new] in things.values() {
        felt.extend(near.felt(old.as_ref(), new.as_ref())?);
    }
    for id in members {
        match things.get(&id) {
            Some(states) => felt.extend(states.iter().flatten().filter_map(Thing::reach)),
            None => {
                let raw = raw_of(&mut near.reader, id)?;
                felt.extend(raw.as_ref().and_then(Item::new).map(|i| i.reach));
            }
        }
    }
    let mut pieces: BTreeSet<Cell> = objects.keys().copied().collect();
    for b in felt.iter().chain(&towns) {
        for section in [Section::Objects, Section::Shapes] {
            pieces.extend(near.blocks(section, world(*b)).into_iter().map(|c| c.up_to(PIECE)));
        }
    }
    let pieces: Vec<Cell> = pieces.into_iter().collect();
    // (what they read is much, and each core reads its own now)
    drop((near, things));
    let none = BTreeSet::new();
    let ask = |near: &mut Near, piece: &Cell| {
        let own = objects.get(piece).unwrap_or(&none);
        let around = places::reach(*piece);
        let here = |all: &[geo::Bounds]| -> Vec<_> {
            all.iter().copied().filter(|f| world(*f).meets(around)).collect()
        };
        let again = Again { objects: own, felt: here(&felt), towns: here(&towns) };
        let mut new = near.ask(*piece, settings, Some(again))?;
        if new.is_empty() && own.is_empty() {
            return Ok((None, Counted::default()));
        }
        let mut all = read_records(near.store, piece.0)?;
        // (one that changed can be gone, and then it isn't asked)
        let ids: BTreeSet<ObjId> = own.iter().chain(new.keys()).copied().collect();
        let old: Records = ids.iter().filter_map(|id| all.remove_entry(id)).collect();
        new.retain(|_, w| *w != Written::default());
        // (a postcode's record has the names of the towns its houses are in: another name isn't another count)
        let mut counted = Counted::default();
        for one in new.values().filter_map(|w| w.stated.as_ref()) {
            if !counted.postcodes.contains_key(&one.key) {
                counted.postcodes.insert(one.key.clone(), Sum::default());
            }
        }
        // most are as they were
        if old == new {
            return Ok((None, counted));
        }
        differ(&old, &new, |_, side, written| counted.count(*piece, written, if side == 0 { -1 } else { 1 }));
        all.extend(new);
        Ok((Some(encode_records(*piece, &all)?), counted))
    };
    let (mut blocks, mut counted) = (vec![], Counted::default());
    on_all_cores(store, &pieces, ask, |piece, (block, some)| {
        blocks.extend(block.map(|block| (*piece, block)));
        counted.join(some);
        Ok(())
    })?;
    for (piece, block) in blocks {
        store.kv.put((Section::Records, piece.0), block)?;
    }
    put_towns(store, counted.towns)?;
    put_postcodes(store, counted.postcodes)
}

/// Calls `each` with what isn't the same in both, and the side: 0 old, 1 new.
fn differ<K: Ord, V: PartialEq>(
    old: &BTreeMap<K, V>,
    new: &BTreeMap<K, V>,
    mut each: impl FnMut(&K, usize, &V),
) {
    for (all, other, side) in [(old, new, 0), (new, old, 1)] {
        all.iter().filter(|(k, v)| other.get(k) != Some(v)).for_each(|(k, v)| each(k, side, v));
    }
}

/// An error if the store doesn't have all records, and of this version. A build that was stopped halfway leaves some.
pub fn complete(store: &Store) -> io::Result<()> {
    if store.kv.records == Some(VERSION) {
        return Ok(());
    }
    let what = store.kv.records.map_or("no finished".into(), |v| format!("version {v} of the"));
    let dir = store.kv.dir().display();
    Err(io::Error::other(format!("{dir} has {what} records, not version {VERSION}: `owm-places records` makes them")))
}

/// The number of the store's preparation. An error if [`prepare`] of this version wasn't the last that happened to it: another
/// one can have made other shapes.
pub fn prepared(store: &Store) -> io::Result<u64> {
    let first = || io::Error::other(format!("{}: `owm-places prepare` of version {VERSION} comes first", store.kv.dir().display()));
    store.kv.prepared.filter(|number| number & VERSION_BITS == VERSION as u64).ok_or_else(first)
}

/// The names of the countries whose borders are in these blocks of relations, by their code: a line for each border.
fn named_countries(store: &Store, blocks: &[u64]) -> io::Result<BTreeMap<String, Vec<u8>>> {
    let mut all: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    for block in blocks {
        for one in countries(store.relations(*block)?.values())["content"].as_array().into_iter().flatten() {
            let line = json!({"type": "CountryInfo", "content": [one]});
            let code = one["country_code"].as_str().unwrap_or_default();
            all.entry(code.to_owned()).or_default().extend(format!("{line}\n").into_bytes());
        }
    }
    Ok(all)
}

/// The pieces with houses that have no postcode, and whose town has another one now. Nothing else has to have changed there.
fn with_another_code(before: &Store, now: &Store) -> io::Result<BTreeSet<u64>> {
    let mut pieces = BTreeSet::new();
    for block in now.kv.may_differ(&before.kv, Section::Towns)? {
        let (old, new) = (read_towns(before, block)?, read_towns(now, block)?);
        for town in old.keys().chain(new.keys().filter(|town| !old.contains_key(town))) {
            let sides = [old.get(town), new.get(town)];
            let [was, is] = sides.map(|sum| sum.and_then(TownSum::code));
            if was != is {
                pieces.extend(sides.iter().flatten().flat_map(|sum| sum.silent.keys()));
            }
        }
    }
    Ok(pieces)
}

/// What is different in `now` from `before`, of which one began as a fork of the other.
pub fn since(before: &Store, now: &Store) -> io::Result<Changes> {
    complete(before)?;
    complete(now)?;
    let mut changes = Changes::new();
    let mut pieces = now.kv.may_differ(&before.kv, Section::Records)?;
    pieces.extend(with_another_code(before, now)?);
    let mut codes = [before, now].map(TownCodes::new);
    for piece in pieces {
        let [old, new] = [read_records(before, piece)?, read_records(now, piece)?];
        for id in old.keys().chain(new.keys().filter(|id| !old.contains_key(id))) {
            let sides = [old.get(id), new.get(id)];
            if sides[0] == sides[1] && sides[0].is_none_or(|w| w.silent.is_empty()) {
                continue;
            }
            let mut lines = [None, None];
            for side in 0..2 {
                lines[side] = sides[side].map(|w| w.lines(|town| codes[side].of(town))).transpose()?;
            }
            // (only here: all that is without a postcode in these pieces would be too much to keep)
            if lines[0] != lines[1] {
                for (side, lines) in lines.iter().enumerate() {
                    let lines = lines.as_deref().unwrap_or("").as_bytes();
                    note(&mut changes, id_of(*id).to_string(), side, lines);
                }
            }
        }
    }
    for piece in now.kv.may_differ(&before.kv, Section::PostcodeRecords)? {
        differ(&read_postcodes(before, piece)?, &read_postcodes(now, piece)?, |key, side, (_, line)| {
            note(&mut changes, format!("{} {}", key.0, key.1), side, line);
        });
    }
    // the names of the countries, which no record has
    let blocks: Vec<u64> = now.kv.may_differ(&before.kv, Section::Relations)?.into_iter().collect();
    let [old, new] = [before, now].map(|store| named_countries(store, &blocks));
    let (old, new) = (old?, new?);
    let codes: BTreeSet<&String> =
        old.keys().chain(new.keys()).filter(|code| old.get(*code) != new.get(*code)).collect();
    if !codes.is_empty() {
        // two borders can have one code, and the other one be in a block that is as it was
        for (side, store) in [before, now].into_iter().enumerate() {
            let blocks: Vec<u64> = store.kv.numbers(Section::Relations, 0, u64::MAX).into_iter().collect();
            let mut all = named_countries(store, &blocks)?;
            all.retain(|code, _| codes.contains(code));
            all.into_iter()
                .for_each(|(code, lines)| note(&mut changes, format!("country {code}"), side, &lines));
        }
    }
    // (something moved from one piece to another, and is else as it was)
    changes.retain(|_, [before, now]| before != now);
    Ok(changes)
}

/// Writes the store's records as a dump. `time`: of its data.
pub fn export(store: &Store, time: &str, mut out: impl io::Write) -> io::Result<()> {
    dump::write(&first_line(time), &mut out)?;
    let mut borders: Vec<Relation> = vec![];
    for block in store.kv.numbers(Section::Relations, 0, u64::MAX) {
        borders
            .extend(store.relations(block)?.into_values().filter(|r| r.tags.get("admin_level") == Some("2")));
    }
    dump::write(&countries(borders.iter()), &mut out)?;
    let mut codes = TownCodes::new(store);
    for piece in store.kv.numbers(Section::Records, 0, u64::MAX) {
        for written in read_records(store, piece)?.values() {
            out.write_all(written.lines(|town| codes.of(town))?.as_bytes())?;
        }
    }
    for piece in store.kv.numbers(Section::PostcodeRecords, 0, u64::MAX) {
        read_postcodes(store, piece)?.values().try_for_each(|(_, line)| out.write_all(line))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::importance;
    use crate::mark::Mark;
    use crate::objects::spot;
    use crate::shares;
    use owm_living::apply::apply;
    use owm_living::build::build_from;
    use owm_living::follow::take;
    use owm_living::model::{Member, Node, Object as Osm, Way};
    use owm_living::osc::Change;
    use owm_living::pbf::Header;
    use owm_living::store::compare;

    // (names that differ: a change that is missed has to be seen)
    const NODES: [&[(&str, &str)]; 12] = [
        &[("addr:housenumber", "7"), ("addr:street", "Weg"), ("addr:postcode", "4790")],
        &[("addr:housenumber", "8"), ("addr:street", "Gasse"), ("addr:postcode", "4791"), ("shop", "bakery")],
        &[("addr:housenumber", "9")],
        &[("addr:postcode", "4790")],
        &[("place", "village"), ("name", "Dorf")],
        &[("place", "village"), ("name", "Dorf"), ("population", "90"), ("wikidata", "Q5")],
        &[("place", "village"), ("name", "Ort"), ("name:fr", "Lieu")],
        &[("place", "hamlet"), ("name", "Weiler")],
        &[("amenity", "restaurant"), ("name", "Zur Post")],
        &[("addr:housenumber", "11"), ("addr:street", "Weg")],
        &[("addr:street", "Weg")],
        &[],
    ];
    const WAYS: [&[(&str, &str)]; 9] = [
        &[("highway", "residential"), ("name", "Weg")],
        &[("highway", "residential"), ("name", "Gasse"), ("name:fr", "Ruelle")],
        &[("building", "yes"), ("addr:housenumber", "3"), ("addr:postcode", "4790")],
        &[("building", "yes")],
        &[("place", "village"), ("name", "Neudorf")],
        &[("waterway", "river"), ("name", "Bach")],
        &[("amenity", "school"), ("name", "Schule")],
        &[("addr:interpolation", "odd")],
        &[],
    ];
    const RELATIONS: [&[(&str, &str)]; 7] = [
        &[("type", "boundary"), ("boundary", "administrative"), ("admin_level", "8"), ("name", "Gemeinde")],
        &[
            ("type", "boundary"),
            ("boundary", "administrative"),
            ("admin_level", "8"),
            ("name", "Dorf"),
            ("wikidata", "Q7"),
        ],
        &[("type", "boundary"), ("boundary", "administrative"), ("admin_level", "6"), ("name", "Kreis")],
        &[("type", "boundary"), ("boundary", "postal_code"), ("postal_code", "4799")],
        &[("type", "multipolygon"), ("building", "yes"), ("addr:housenumber", "5"), ("addr:street", "Weg")],
        &[("type", "associatedStreet"), ("name", "Weg")],
        &[("type", "waterway"), ("waterway", "river"), ("name", "Bach")],
    ];

    struct Random(u64);

    impl Random {
        fn below(&mut self, max: u64) -> u64 {
            // splitmix64: the same edits on every run
            self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut z = self.0;
            z = (z ^ z >> 30).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            z = (z ^ z >> 27).wrapping_mul(0x94d0_49bb_1331_11eb);
            (z ^ z >> 31) % max
        }

        fn tags(&mut self, all: &[&[(&str, &str)]]) -> Tags {
            let tags = all[self.below(all.len() as u64) as usize];
            Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
        }

        fn id(&mut self) -> ObjId {
            match self.below(5) {
                0..3 => ObjId { kind: Kind::Node, id: 1 + self.below(60) as i64 },
                3 => ObjId { kind: Kind::Way, id: 1 + self.below(25) as i64 * 700 },
                _ => ObjId { kind: Kind::Relation, id: 1 + self.below(12) as i64 * 30 },
            }
        }

        /// Large areas around the three places: borders and a village, each with four corners of its own (nodes 61–76)
        /// that random edits leave alone. Their sides run through the first and the last place.
        fn areas(&mut self) -> Vec<Osm> {
            let mut all: Vec<Osm> = (61..=76).map(|id| self.corner(id)).collect();
            for (n, first) in (61..=73).step_by(4).enumerate() {
                let id = 100_000 + n as i64;
                let tags = |t: &[(&str, &str)]| {
                    Tags::new(t.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
                };
                let border = [RELATIONS[1], RELATIONS[2], RELATIONS[3]].get(n);
                let nodes = [0, 1, 2, 3, 0].map(|corner| (first + corner, None)).to_vec();
                let own = if border.is_some() { &[][..] } else { NODES[4] };
                all.push(Osm::Way(Way { id, version: 1, tags: tags(own), nodes }));
                all.extend(border.map(|t| {
                    let way = Member { object: ObjId { kind: Kind::Way, id }, role: "outer".into() };
                    Osm::Relation(Relation { id, version: 1, tags: tags(t), members: vec![way] })
                }));
            }
            all
        }

        fn corner(&mut self, id: i64) -> Osm {
            let (east, north) =
                [(false, false), (true, false), (true, true), (false, true)][(id - 61) as usize % 4];
            let lon = if east { 63_100_000 } else { 60_700_000 } + self.below(700_000) as i32;
            let lat = if north { 496_010_000 } else { 495_800_000 } + self.below(230_000) as i32;
            Osm::Node(Node { id, version: 1, pos: Pos { lon, lat }, tags: Tags::default() })
        }

        /// Nodes 1–20, 21–40 and 41–60 are three places 9 km apart: near enough for a village, not for a street.
        fn object(&mut self, id: ObjId) -> Osm {
            match id.kind {
                Kind::Node => {
                    let mut at = || self.below(40_000) as i32;
                    let pos = Pos {
                        lon: 61_000_000 + (id.id as i32 - 1) / 20 * 1_250_000 + at(),
                        lat: 496_000_000 + at(),
                    };
                    Osm::Node(Node { id: id.id, version: 1, pos, tags: self.tags(&NODES) })
                }
                Kind::Way => {
                    let first = 1 + self.below(58) as i64;
                    let mut nodes: Vec<_> =
                        (0..2 + self.below(4) as i64).map(|n| (first + n, None)).collect();
                    if self.below(2) == 0 {
                        nodes.push(nodes[0]);
                    }
                    Osm::Way(Way { id: id.id, version: 1, tags: self.tags(&WAYS), nodes })
                }
                Kind::Relation => {
                    let members = (0..1 + self.below(3)).map(|_| {
                        let way = ObjId { kind: Kind::Way, id: 1 + self.below(25) as i64 * 700 };
                        let object = if self.below(2) == 0 { way } else { self.id() };
                        let role = if self.below(3) == 0 { "inner" } else { "house" };
                        Member { object, role: role.into() }
                    });
                    let members = members.collect();
                    Osm::Relation(Relation { id: id.id, version: 1, tags: self.tags(&RELATIONS), members })
                }
            }
        }
    }

    fn folder(name: String) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("owm-places-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    /// A store built from nothing out of these objects.
    fn built(state: &BTreeMap<ObjId, Osm>, dir: &std::path::Path, settings: &Settings) -> Store {
        let read = |wanted: &[Kind], each: &mut dyn FnMut(Osm)| {
            state.values().filter(|o| wanted.contains(&o.id().kind)).for_each(|o| each(o.clone()));
            Ok(Header::default())
        };
        let _ = std::fs::remove_dir_all(dir);
        let mut store = Store { kv: build_from(read, dir, 1 << 20).unwrap() };
        places::build(&mut store).unwrap();
        importance::keep(&mut store, "Entity,QRank\nQ5,900000\nQ7,20000\n".as_bytes()).unwrap();
        build(&mut store, settings).unwrap();
        store.kv.commit().unwrap();
        store
    }

    fn change(store: &mut Store, parts: Vec<Vec<Change>>, settings: &Settings) {
        let (count, mut touched) = (parts.len(), Touched::default());
        for (n, changes) in parts.into_iter().enumerate() {
            let delta = apply(store, changes).unwrap();
            places::update(store, &delta).unwrap();
            update(store, &delta, Part { first: n == 0, last: n + 1 == count }, &mut touched, settings)
                .unwrap();
        }
        store.kv.commit().unwrap();
    }

    /// Several machines make the same as one, whoever is ready first. Never from two preparations.
    #[test]
    fn shares_together_are_the_whole() {
        let settings = Settings { home: "lu" };
        let mut random = Random(3);
        let mut state: BTreeMap<ObjId, Osm> = random.areas().into_iter().map(|o| (o.id(), o)).collect();
        for _ in 0..200 {
            let id = random.id();
            state.insert(id, random.object(id));
        }
        let (one, other) = (folder("whole".into()), folder("shares".into()));
        let mut whole = built(&state, &one, &settings);
        let sequence = whole.kv.sequence;
        let mut store = Store { kv: whole.kv.fork(&other, sequence).unwrap() };
        let make = |store: &Store, n, of| {
            let mut file = vec![];
            shares::share(store, &settings, n, of, &mut file).map(|()| file)
        };
        assert!(make(&store, 1, 3).is_err(), "a store that has its records");
        prepare(&mut store).unwrap();
        store.kv.commit().unwrap();
        drop(store);
        let mut store = Store::open(&other).unwrap();
        assert!(!compare(&whole, &store).unwrap().different.is_empty());
        let [a, b, c] = [1, 2, 3].map(|n| make(&store, n, 3).unwrap());
        let least = |file: &Vec<u8>| assert!(file.len() > 1000, "a share without records tests nothing");
        [&a, &b, &c].into_iter().for_each(least);
        assert!(make(&store, 4, 3).is_err() && make(&store, 0, 3).is_err());
        let two = make(&store, 1, 2).unwrap();
        for wrong in [vec![&a, &b], vec![&a, &b, &b], vec![&two, &b, &c], vec![&a, &b, &c[..c.len() - 1].to_vec()]] {
            let files = wrong.into_iter().map(|f| &f[..]).collect();
            assert!(shares::join(&mut store, files).is_err());
        }
        // prepared again, maybe with other page views, or changed since
        let changed = folder("shares-changed".into());
        let mut again = Store { kv: store.kv.fork(&changed, sequence).unwrap() };
        assert_eq!(make(&again, 1, 3).unwrap(), a, "a copy, as on another machine");
        prepare(&mut again).unwrap();
        assert!(shares::join(&mut again, vec![&a[..], &b, &c]).is_err());
        // by the program of the version before, which can have made other shapes
        let number = again.kv.prepared;
        again.kv.prepared = number.map(|n| n - 1);
        assert!(make(&again, 1, 3).is_err());
        again.kv.prepared = number;
        assert!(make(&again, 1, 3).is_ok());
        take(&mut again, None, vec![Change::Set(random.corner(61))], sequence + 1).unwrap();
        assert!(make(&Store::open(&changed).unwrap(), 1, 3).is_err());

        shares::join(&mut store, vec![&c[..], &a, &b]).unwrap();
        store.kv.commit().unwrap();
        complete(&store).unwrap();
        assert!(prepared(&store).is_err());
        assert_eq!(compare(&whole, &store).unwrap().different, []);
        [one, other, changed].into_iter().for_each(|dir| std::fs::remove_dir_all(dir).unwrap());
    }

    /// The only house is removed, and another region built in the same folder: nothing says that it has its records.
    #[test]
    fn an_emptied_store_that_is_built_again_has_no_records() {
        let settings = Settings { home: "lu" };
        let dir = folder("emptied".into());
        let Osm::Node(house) = Random(1).corner(1) else { panic!("a corner is a node") };
        let tags = NODES[2].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let house = Osm::Node(Node { tags: Tags::new(tags), ..house });
        let read = |wanted: &[Kind], each: &mut dyn FnMut(Osm)| {
            wanted.contains(&Kind::Node).then(|| each(house.clone()));
            Ok(Header::default())
        };
        let mut store = Store { kv: build_from(&read, &dir, 1 << 20).unwrap() };
        build(&mut store, &settings).unwrap();
        store.kv.commit().unwrap();
        change(&mut store, vec![vec![Change::Delete(house.id())]], &settings);
        assert!(store.kv.keys().is_empty() && store.kv.records.is_some());
        drop(store);
        let store = Store { kv: build_from(&read, &dir, 1 << 20).unwrap() };
        assert!(!store.kv.keys().is_empty() && complete(&store).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A village without any border or other relation, in more shares than it has pieces.
    #[test]
    fn a_store_without_relations_can_be_shared() {
        let settings = Settings { home: "lu" };
        let mut random = Random(5);
        let nodes = (1..=20).map(|id| random.object(ObjId { kind: Kind::Node, id }));
        let state: BTreeMap<ObjId, Osm> = nodes.map(|o| (o.id(), o)).collect();
        let (one, other) = (folder("few-whole".into()), folder("few-shares".into()));
        let mut whole = built(&state, &one, &settings);
        assert!(numbers(&whole, Section::Shapes).is_empty() && !numbers(&whole, Section::Records).is_empty());
        let sequence = whole.kv.sequence;
        let mut store = Store { kv: whole.kv.fork(&other, sequence).unwrap() };
        prepare(&mut store).unwrap();
        let of = pieces(&store).len() + 1;
        let files: Vec<Vec<u8>> = (1..=of)
            .map(|n| {
                let mut file = vec![];
                shares::share(&store, &settings, n, of, &mut file).map(|()| file).unwrap()
            })
            .collect();
        shares::join(&mut store, files.iter().map(|f| &f[..]).collect()).unwrap();
        store.kv.commit().unwrap();
        assert_eq!(compare(&whole, &store).unwrap().different, []);
        [one, other].into_iter().for_each(|dir| std::fs::remove_dir_all(dir).unwrap());
    }

    /// The rule everything rests on: a store that took edits is the same, byte by byte, as one built from nothing.
    #[test]
    fn after_any_edits_the_records_are_those_of_a_new_store() {
        let settings = Settings { home: "lu" };
        let (mut differ, mut postcodes) = (0, 0);
        for seed in 0..12 {
            let mut random = Random(seed);
            let mut state: BTreeMap<ObjId, Osm> = random.areas().into_iter().map(|o| (o.id(), o)).collect();
            let (at, clean) = (folder(format!("edits-{seed}")), folder(format!("clean-{seed}")));
            let mut store = built(&state, &at, &settings);
            let mark = folder(format!("mark-{seed}"));
            for step in 0..30 {
                // after a large batch alone ones: in a crowd one that is missed isn't noticed
                let edits = if step % 10 == 0 { 60 } else { 1 };
                let mut changes = vec![];
                for _ in 0..edits {
                    if random.below(3) == 0 {
                        let corner = 61 + random.below(16) as i64;
                        let corner = random.corner(corner);
                        state.insert(corner.id(), corner.clone());
                        changes.push(Change::Set(corner));
                        continue;
                    }
                    let id = random.id();
                    if random.below(5) == 0 {
                        state.remove(&id);
                        changes.push(Change::Delete(id));
                    } else {
                        let object = random.object(id);
                        state.insert(id, object.clone());
                        changes.push(Change::Set(object));
                    }
                }
                // a long list comes in parts (`follow::take_with`), and what they need of each other isn't there yet
                let mut touched = Touched::default();
                let mut first = true;
                while !changes.is_empty() {
                    let rest = changes.split_off(1 + random.below(changes.len() as u64) as usize);
                    let delta = apply(&mut store, std::mem::replace(&mut changes, rest)).unwrap();
                    places::update(&mut store, &delta).unwrap();
                    let part = Part { first, last: changes.is_empty() };
                    update(&mut store, &delta, part, &mut touched, &settings).unwrap();
                    first = false;
                    store.kv.relieve(random.below(20_000) as usize).unwrap();
                }
                store.kv.commit().unwrap();
                let difference = compare(&store, &built(&state, &clean, &settings)).unwrap();
                assert!(
                    difference.different.is_empty(),
                    "seed {seed}, step {step}: {:?}",
                    difference.different
                );

                // what is said to be different is all that is, some steps later too
                let lines = |store: &Store| {
                    let mut out = vec![];
                    export(store, "", &mut out).unwrap();
                    let lines = String::from_utf8(out).unwrap();
                    let lines = lines.lines().skip(2).map(|l| serde_json::from_str::<Value>(l).unwrap());
                    lines.map(|l| (dump::id(&l["content"][0]), l)).collect::<BTreeMap<_, _>>()
                };
                if step % 3 == 2 {
                    let before = Store::open(&mark).unwrap();
                    let (mut all, now) = (lines(&before), lines(&store));
                    for (id, sides) in since(&before, &store).unwrap() {
                        let old = all.remove(&id);
                        assert_eq!(
                            (old.is_some(), old == now.get(&id).cloned()),
                            (sides[0].is_some(), false),
                            "{id}"
                        );
                        let change = json(&id, &sides).unwrap();
                        if let Some(content) = change["records"].as_array().filter(|r| !r.is_empty()) {
                            all.insert(id.clone(), json!({"type": "Place", "content": content}));
                        }
                        (differ, postcodes) = (differ + 1, postcodes + id.starts_with("lu ") as usize);
                    }
                    assert!(all == now, "seed {seed}, step {step}");
                }
                if step % 3 != 1 {
                    let _ = std::fs::remove_dir_all(&mark);
                    store.kv.fork(&mark, 0).unwrap();
                }
            }
            let _ = [at, clean, mark].map(std::fs::remove_dir_all);
        }
        assert!(differ > 500 && postcodes > 50, "only {differ} and {postcodes}: this tests nothing");
    }

    /// Cases the random edits hardly ever meet.
    #[test]
    fn a_change_is_felt_by_objects_that_stay() {
        let tags =
            |t: &[(&str, &str)]| Tags::new(t.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
        let node = |id: i64, x: i32, y: i32, t: &[(&str, &str)]| {
            Osm::Node(Node {
                id,
                version: 1,
                pos: Pos { lon: 61_000_000 + x, lat: 496_000_000 + y },
                tags: tags(t),
            })
        };
        let way = |id, nodes: &[i64], t: &[(&str, &str)]| {
            Osm::Way(Way { id, version: 1, tags: tags(t), nodes: nodes.iter().map(|n| (*n, None)).collect() })
        };
        let relation = |id, members: &[(Kind, i64)], t: &[(&str, &str)]| {
            let member =
                |(kind, id): &(Kind, i64)| Member { object: ObjId { kind: *kind, id: *id }, role: "".into() };
            Osm::Relation(Relation {
                id,
                version: 1,
                tags: tags(t),
                members: members.iter().map(member).collect(),
            })
        };
        let house = |id, number: &str| {
            let address = [("type", "multipolygon"), ("building", "yes"), ("addr:housenumber", number)];
            relation(id, &[(Kind::Way, 1)], &address)
        };
        let country = |code| {
            let border = [("type", "boundary"), ("boundary", "administrative"), ("admin_level", "2")];
            relation(1, &[(Kind::Way, 1)], &[&border[..], &[("ISO3166-1", code), ("name", code)]].concat())
        };
        let ring = [(1, 0, 0), (2, 1000, 0), (3, 1000, 1000), (4, 0, 1000)];
        let ring = ring.map(|(id, x, y)| node(id, x, y, &[]));
        let around = |t: &[(&str, &str)]| way(1, &[1, 2, 3, 4, 1], t);
        let village = [("place", "village"), ("name", "Dorf")];
        let border = [("type", "boundary"), ("boundary", "administrative"), ("admin_level", "8")];
        let border = [&border[..], &[("name", "Dorf")]].concat();
        let island = relation(1, &[(Kind::Way, 1)], &[&border[..], &[("place", "island")]].concat());
        let border = relation(1, &[(Kind::Way, 1)], &border);
        let known = node(9, 500, 500, &[&village[..], &[("population", "90")]].concat());
        let cases = [
            // it has its number from the building around it
            (
                vec![
                    around(&[("building", "yes"), ("addr:housenumber", "3"), ("addr:street", "Weg")]),
                    node(9, 500, 500, &[("amenity", "atm")]),
                ],
                around(&[("building", "yes")]),
            ),
            // a postcode of Luxembourg is none in Germany
            (
                vec![around(&[]), country("LU"), node(9, 500, 500, &[("addr:postcode", "4790")])],
                country("DE"),
            ),
            // a house with a yard, 2 km from its street
            (
                vec![
                    around(&[]),
                    house(1, "5"),
                    node(8, 200_000, 100_000, &[]),
                    node(9, 201_000, 100_000, &[]),
                    way(2, &[8, 9], &[("highway", "residential"), ("name", "Weg")]),
                    relation(
                        90,
                        &[(Kind::Way, 2), (Kind::Relation, 1)],
                        &[("type", "associatedStreet"), ("name", "Weg")],
                    ),
                ],
                house(1, "6"),
            ),
            // a border gets a small dent, and the village isn't in it any more that a house 4 km away belongs to
            (
                vec![
                    way(1, &[11, 12, 15, 13, 14, 11], &[]),
                    node(15, 1_100_000, 500_000, &[]),
                    border.clone(),
                    node(11, -100_000, -100_000, &[]),
                    node(12, 1_100_000, -100_000, &[]),
                    node(13, 1_100_000, 1_100_000, &[]),
                    node(14, -100_000, 1_100_000, &[]),
                    node(8, 1_097_000, 500_000, &[("place", "village"), ("name", "Weiler")]),
                    node(9, 600_000, 800_000, &[("addr:housenumber", "7"), ("addr:street", "Weg")]),
                ],
                node(15, 1_090_000, 500_000, &[]),
            ),
            // the line of a town's border is where the middle of the town is, however little that moves, and however
            // far from it the town's outline did
            (
                vec![
                    way(1, &[11, 12, 13, 14, 11], &[]),
                    border.clone(),
                    node(11, -100_000, -100_000, &[]),
                    node(12, 1_100_000, -100_000, &[]),
                    node(13, 1_100_000, 1_100_000, &[]),
                    node(14, -100_000, 1_100_000, &[]),
                    node(5, 0, 0, &[]),
                    node(6, 1_000_000, 0, &[]),
                    node(7, 1_000_000, 1_000_000, &[]),
                    node(8, 0, 1_000_000, &[]),
                    way(2, &[5, 6, 7, 8, 5], &village),
                ],
                node(7, 999_000, 999_000, &[]),
            ),
            // … and says what its point says
            (vec![around(&[]), border.clone(), node(9, 500, 500, &village)], known.clone()),
            (vec![around(&[]), island, node(9, 500, 500, &village)], known),
        ];
        let settings = Settings { home: "lu" };
        for (n, (objects, new)) in cases.into_iter().enumerate() {
            let (at, clean) = (folder(format!("felt-{n}")), folder(format!("felt-clean-{n}")));
            let mut state: BTreeMap<_, _> =
                objects.into_iter().chain(ring.clone()).map(|o| (o.id(), o)).collect();
            let mut store = built(&state, &at, &settings);
            let before = store.kv.numbers(Section::Records, 0, u64::MAX);
            assert!(!before.is_empty(), "case {n} has no records");
            state.insert(new.id(), new.clone());
            change(&mut store, vec![vec![Change::Set(new)]], &settings);
            let difference = compare(&store, &built(&state, &clean, &settings)).unwrap();
            assert!(difference.different.is_empty(), "case {n}: {:?}", difference.different);
            if n >= 5 {
                let mut out = vec![];
                export(&store, "", &mut out).unwrap();
                let out = String::from_utf8(out).unwrap();
                let lines: Vec<Value> =
                    out.lines().skip(2).map(|l| serde_json::from_str(l).unwrap()).collect();
                assert_eq!(lines.len(), 1, "a town has one line: {out}");
                let line = &lines[0]["content"][0];
                assert_eq!(
                    [&line["object_type"], &line["osm_key"], &line["osm_value"], &line["name"]["name"]],
                    ["R", "place", "village", "Dorf"]
                );
                assert_eq!(line["extra"], json!({"admin_level": "8", "population": "90"}));
                assert_eq!(line["centroid"], json!([6.10005, 49.60005]), "where its point is");
            }
            let _ = [at, clean].map(std::fs::remove_dir_all);
        }

        // the way of a border is cut in two, and the border has the other half only in the next part: nothing moved
        let at = folder("felt-cut".into());
        let state = [around(&[]), border.clone()].into_iter().chain(ring.clone());
        let state = state.map(|o| (o.id(), o)).collect();
        let mut store = built(&state, &at, &settings);
        let Osm::Relation(mut whole) = border else { unreachable!() };
        whole.members.push(Member { object: ObjId { kind: Kind::Way, id: 2 }, role: "".into() });
        let mut touched = Touched::default();
        for part in [vec![way(1, &[1, 2, 3], &[]), way(2, &[3, 4, 1], &[])], vec![Osm::Relation(whole)]] {
            let delta = apply(&mut store, part.into_iter().map(Change::Set).collect()).unwrap();
            places::update(&mut store, &delta).unwrap();
            touch(&mut touched, &store, &delta).unwrap().put(&mut store).unwrap();
        }
        let [old, new] = &touched.things[&ObjId { kind: Kind::Relation, id: 1 }];
        assert!(old.is_some() && new.is_some());
        assert_eq!(Near::new(&store).felt(old.as_ref(), new.as_ref()).unwrap(), []);
        let _ = std::fs::remove_dir_all(at);

        // a house gets another outline, and its street another name while the house has none: at the end the house is as
        // it was, and what is near it still has to be asked
        let (at, clean) = (folder("felt-while-gone".into()), folder("felt-while-gone-clean".into()));
        let street =
            |name| relation(90, &[(Kind::Relation, 1)], &[("type", "associatedStreet"), ("name", name)]);
        let atm = node(9, 500, 500, &[("amenity", "atm"), ("name", "Geld")]);
        let state = [around(&[]), house(1, "5"), street("Weg"), atm].into_iter().chain(ring);
        let mut state: BTreeMap<_, _> = state.map(|o| (o.id(), o)).collect();
        let mut store = built(&state, &at, &settings);
        let Osm::Relation(mut other) = house(1, "5") else { unreachable!() };
        other.members[0].object.id = 2;
        let (gone, outline) = (ObjId { kind: Kind::Way, id: 1 }, way(2, &[1, 2, 3, 4, 1], &[]));
        let new = [outline, street("Gasse"), Osm::Relation(other)];
        state.remove(&gone);
        state.extend(new.iter().map(|o| (o.id(), o.clone())));
        let mut parts: Vec<_> = new.into_iter().map(|o| vec![Change::Set(o)]).collect();
        parts[0].push(Change::Delete(gone));
        change(&mut store, parts, &settings);
        let difference = compare(&store, &built(&state, &clean, &settings)).unwrap();
        assert!(difference.different.is_empty(), "{:?}", difference.different);
        let _ = [at, clean].map(std::fs::remove_dir_all);
    }

    /// Houses that are on the map only as a line from one number to another.
    #[test]
    fn the_houses_along_a_line_are_those_that_are_missing_now() {
        let house = |id, x: i32, y: i32, number: &str, street: &str| {
            let tags = [("addr:housenumber", number), ("addr:street", street)];
            let tags = Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
            Osm::Node(Node { id, version: 1, pos: Pos { lon: 61_000_000 + x, lat: 496_000_000 + y }, tags })
        };
        let tags = Tags::new(vec![("addr:interpolation".into(), "odd".into())]);
        let line = Osm::Way(Way { id: 1, version: 1, tags, nodes: vec![(1, None), (2, None)] });
        let settings = Settings { home: "lu" };
        let (at, clean) = (folder("line".into()), folder("line-clean".into()));
        // 580 m long, longer than a house is felt
        let state = [line, house(1, 0, 0, "1", "Weg"), house(2, 80_000, 0, "9", "Weg")];
        let mut state: BTreeMap<_, _> = state.into_iter().map(|o| (o.id(), o)).collect();
        let mut store = built(&state, &at, &settings);
        let along = |store: &Store| {
            let mut out = vec![];
            export(store, "", &mut out).unwrap();
            let lines = String::from_utf8(out).unwrap();
            let lines = lines.lines().skip(2).map(|l| serde_json::from_str::<Value>(l).unwrap());
            let records = lines.flat_map(|l| dump::records(&l).cloned().collect::<Vec<_>>());
            let ours = records.filter(|r| dump::id(r) == "W1").map(|r| {
                assert_eq!(
                    [&r["osm_key"], &r["osm_value"], &r["on_line"]],
                    [&json!("place"), &json!("house"), &json!(true)]
                );
                let text = |v: &Value| v.as_str().unwrap().to_string();
                let house = text(&r["address"]["street"]) + " " + &text(&r["housenumber"]);
                (house, r["centroid"][0].as_f64().unwrap())
            });
            ours.collect::<Vec<_>>()
        };
        let places = along(&store);
        for ((number, lon), (n, east)) in
            places.iter().zip([("Weg 3", 6.102), ("Weg 5", 6.104), ("Weg 7", 6.106)])
        {
            assert!(number == n && (lon - east).abs() < 1e-6, "{places:?}");
        }
        assert_eq!(places.len(), 3);
        let changes: [(Change, &[&str]); 5] = [
            // one of them gets a point of its own, 300 m from the line
            (Change::Set(house(3, 40_000, 27_000, "5", "Weg")), &["Weg 3", "Weg 7"]),
            (Change::Set(house(2, 80_000, 0, "11", "Weg")), &["Weg 3", "Weg 7", "Weg 9"]),
            (Change::Delete(ObjId { kind: Kind::Node, id: 3 }), &["Weg 3", "Weg 5", "Weg 7", "Weg 9"]),
            (Change::Set(house(2, 80_000, 0, "11", "Gasse")), &[]),
            (Change::Set(house(1, 0, 0, "7", "Gasse")), &["Gasse 9"]),
        ];
        for (n, (one, houses)) in changes.into_iter().enumerate() {
            match &one {
                Change::Set(o) => drop(state.insert(o.id(), o.clone())),
                Change::Delete(id) => drop(state.remove(id)),
            }
            change(&mut store, vec![vec![one]], &settings);
            let difference = compare(&store, &built(&state, &clean, &settings)).unwrap();
            assert!(difference.different.is_empty(), "change {n}: {:?}", difference.different);
            assert_eq!(along(&store).into_iter().map(|h| h.0).collect::<Vec<_>>(), houses, "change {n}");
        }
        let _ = [at, clean].map(std::fs::remove_dir_all);
    }

    /// The houses' answers are the same after it, and only the name of what they point to is another one.
    #[test]
    fn half_a_hole_in_a_border_that_lacks_lines_goes_and_comes_back() {
        let tags =
            |t: &[(&str, &str)]| Tags::new(t.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
        let node = |id, (lon, lat): (i32, i32), t: &[(&str, &str)]| {
            Osm::Node(Node {
                id,
                version: 1,
                pos: Pos { lon: 61_000_000 + lon, lat: 496_000_000 + lat },
                tags: tags(t),
            })
        };
        let way = |id, nodes: &[i64]| {
            let nodes = nodes.iter().map(|n| (*n, None)).collect();
            Osm::Way(Way { id, version: 1, tags: Tags::default(), nodes })
        };
        let house = [("addr:housenumber", "7"), ("addr:street", "Weg"), ("addr:postcode", "4790")];
        // a country with an enclave whose border has two halves, and a line (4) that isn't there: an island far away
        let corners = [(0, 0), (900_000, 0), (900_000, 900_000), (0, 900_000)];
        let hole = [(300_000, 300_000), (600_000, 300_000), (600_000, 600_000), (300_000, 600_000)];
        let mut all: Vec<Osm> =
            corners.iter().chain(&hole).zip(1..).map(|(at, id)| node(id, *at, &[])).collect();
        all.extend([node(20, (100_000, 100_000), &house), node(21, (450_000, 450_000), &house)]);
        all.extend([way(1, &[1, 2, 3, 4, 1]), way(2, &[5, 6, 7]), way(3, &[7, 8, 5])]);
        let member = |id| {
            let role = if id == 2 || id == 3 { "inner" } else { "outer" };
            Member { object: ObjId { kind: Kind::Way, id }, role: role.into() }
        };
        let border = [
            ("type", "boundary"),
            ("boundary", "administrative"),
            ("admin_level", "2"),
            ("ISO3166-1", "FR"),
            ("name", "France"),
        ];
        let members = (1..=4).map(member).collect();
        all.push(Osm::Relation(Relation { id: 1, version: 1, tags: tags(&border), members }));
        let mut state: BTreeMap<ObjId, Osm> = all.into_iter().map(|o| (o.id(), o)).collect();
        let (settings, at, clean) =
            (Settings { home: "" }, folder("half-a-hole".into()), folder("half-a-hole-clean".into()));
        let mut store = built(&state, &at, &settings);
        let countries = |store: &Store| {
            let mut out = vec![];
            export(store, "", &mut out).unwrap();
            let lines: Vec<Value> =
                String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
            [20, 21].map(|id| {
                let house = lines.iter().find(|l| dump::id(&l["content"][0]) == format!("N{id}"));
                house.unwrap()["content"][0]["country_code"].as_str().map(String::from)
            })
        };
        let fr = Some("fr".to_string());
        assert_eq!(countries(&store), [fr.clone(), None]);
        let half = state[&ObjId { kind: Kind::Way, id: 3 }].clone();
        for there in [false, true] {
            let one = if there { Change::Set(half.clone()) } else { Change::Delete(half.id()) };
            if there {
                state.insert(half.id(), half.clone())
            } else {
                state.remove(&half.id())
            };
            change(&mut store, vec![vec![one]], &settings);
            assert_eq!(countries(&store), [fr.clone().filter(|_| there), None], "{there}");
            assert!(compare(&store, &built(&state, &clean, &settings)).unwrap().different.is_empty());
        }
        let _ = [at, clean].map(std::fs::remove_dir_all);
    }

    #[test]
    fn a_postcode_has_the_new_name_of_its_town() {
        let node = |id, x: i32, tags: &[(&str, &str)]| {
            let tags = Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
            Osm::Node(Node { id, version: 1, pos: Pos { lon: 61_000_000 + x, lat: 496_000_000 }, tags })
        };
        let village =
            |id, x, name: &str| node(id, x, &[("place", "village"), ("name", name), ("name:fr", "Lieu")]);
        // 22 km from each other, so that nearly nothing is at the middle
        let house = |id, x| node(id, x, &[("addr:housenumber", "1"), ("addr:postcode", "4790")]);
        let state = [village(1, 0, "Ort"), village(2, 3_000_000, "Dorf")];
        let state = state.into_iter().chain((3..6).map(|id| house(id, id as i32 * 1000)));
        let state = state.chain([house(6, 3_001_000), house(7, 3_002_000)]);
        let mut state: BTreeMap<_, _> = state.map(|o| (o.id(), o)).collect();
        let settings = Settings { home: "lu" };
        let (at, clean) = (folder("town".into()), folder("town-clean".into()));
        let mut store = built(&state, &at, &settings);
        let town = |store: &Store| {
            let mut out = vec![];
            export(store, "", &mut out).unwrap();
            let lines = String::from_utf8(out).unwrap();
            let mut lines = lines.lines().skip(2).map(|l| serde_json::from_str::<Value>(l).unwrap());
            let line = lines.find(|l| dump::id(&l["content"][0]) == "lu 4790").unwrap();
            line["content"][0]["address"].clone()
        };
        assert_eq!(town(&store), json!({"city": "Ort", "city:fr": "Lieu", "other": "Dorf"}));
        let changes = [
            (village(1, 0, "Stadt"), json!({"city": "Stadt", "city:fr": "Lieu", "other": "Dorf"})),
            (village(2, 3_000_000, "Weiler"), json!({"city": "Stadt", "city:fr": "Lieu", "other": "Weiler"})),
            // one house more is in the other now
            (house(3, 3_003_000), json!({"city": "Weiler", "city:fr": "Lieu", "other": "Stadt"})),
        ];
        for (one, address) in changes {
            state.insert(one.id(), one.clone());
            change(&mut store, vec![vec![Change::Set(one)]], &settings);
            let difference = compare(&store, &built(&state, &clean, &settings)).unwrap();
            assert!(difference.different.is_empty(), "{address}: {:?}", difference.different);
            assert_eq!(town(&store), address);
        }
        let _ = [at, clean].map(std::fs::remove_dir_all);
    }

    /// A house that nobody near knows gets its town's postcode, and another one, or none, after an edit in another part of
    /// the town: `since` says so, though nothing was made again there.
    #[test]
    fn a_house_without_a_postcode_has_that_of_its_town() {
        far_houses_get_a_postcode(false);
    }

    /// The same where nobody in the village says one, but the municipality around both places has a border.
    #[test]
    fn a_house_without_a_postcode_has_that_of_its_municipality() {
        far_houses_get_a_postcode(true);
    }

    fn far_houses_get_a_postcode(border: bool) {
        let node = |id, x: i32, tags: &[(&str, &str)]| {
            let tags = Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
            Osm::Node(Node { id, version: 1, pos: Pos { lon: 61_000_000 + x, lat: 496_000_000 }, tags })
        };
        let house = |id: i64, code: &str| {
            let tags = [("addr:housenumber", "1"), ("addr:city", "Ort"), ("addr:postcode", code)];
            node(id, id as i32 * 1000, &tags)
        };
        let village = node(1, 0, &[("place", "town"), ("name", "Ort")]);
        // (4 and 7 km away; the last says "Dorf", where nobody has a postcode)
        let far = |id, x, town: &str| node(id, x, &[("addr:housenumber", "1;2"), ("addr:city", town)]);
        let far = [far(50, -550_000, "Ort"), far(51, 1_000_000, "Ort"), far(52, 1_000_100, "Dorf")];
        let state = [village].into_iter().chain((2..12).map(|id| house(id, "4790"))).chain(far);
        let mut state: BTreeMap<_, _> = state.map(|o| (o.id(), o)).collect();
        if border {
            let mut random = Random(1);
            for (id, x, y) in [(61, -2_400_000, -90_000), (62, 2_400_000, -90_000), (63, 0, 90_000)] {
                let Osm::Node(corner) = random.corner(id) else { panic!("a corner is a node") };
                let pos = Pos { lon: 61_000_000 + x, lat: 496_000_000 + y };
                state.insert(ObjId { kind: Kind::Node, id }, Osm::Node(Node { pos, ..corner }));
            }
            let way = ObjId { kind: Kind::Way, id: 1 };
            let nodes = [61, 62, 63, 61].map(|id| (id, None)).to_vec();
            state.insert(way, Osm::Way(Way { id: 1, version: 1, tags: Tags::default(), nodes }));
            let tags = RELATIONS[0].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
            let members = vec![Member { object: way, role: "outer".into() }];
            let area = Relation { id: 1, version: 1, tags: Tags::new(tags), members };
            state.insert(ObjId { kind: Kind::Relation, id: 1 }, Osm::Relation(area));
        }
        let settings = Settings { home: "lu" };
        let [at, clean, mark] = ["", "-clean", "-mark"].map(|name| folder(format!("own-{border}{name}")));
        let mut store = built(&state, &at, &settings);
        let codes = |store: &Store| -> BTreeMap<String, Vec<Value>> {
            let mut out = vec![];
            export(store, "", &mut out).unwrap();
            let lines = String::from_utf8(out).unwrap();
            assert!(!lines.contains(['\0', '\u{1}']) && !lines.contains("u0001"));
            let lines = lines.lines().map(|l| serde_json::from_str::<Value>(l).unwrap());
            let lines = lines.filter(|l| dump::records(l).any(|r| r["object_id"].as_i64() >= Some(50)));
            let codes = |l: &Value| dump::records(l).map(|r| r["postcode"].clone()).collect();
            lines.map(|l| (dump::id(&l["content"][0]), codes(&l))).collect()
        };
        let all = |code: Value, dorf: Value| {
            let two = |(id, v): (&str, Value)| (id.to_owned(), vec![v.clone(), v]);
            [("N50", code.clone()), ("N51", code), ("N52", dorf)].map(two).into()
        };
        let around = |code| if border { code } else { None };
        assert_eq!(codes(&store), all("4790".into(), around(Some("4790")).into()));
        // one house in "Dorf": its own postcode comes first there, and is only 1 of 11 in the municipality
        let in_dorf = |code: &str| {
            let tags = [("addr:housenumber", "3"), ("addr:city", "Dorf"), ("addr:postcode", code)];
            node(20, 20_000, &tags[..if code.is_empty() { 2 } else { 3 }])
        };
        let changes = [
            (vec![house(2, "4791")], Some("4790"), around(Some("4790"))),
            (vec![house(3, "4791")], None, None),
            (vec![house(4, "4791")], None, None),
            ((5..12).map(|id| house(id, "4791")).collect(), Some("4791"), around(Some("4791"))),
            (vec![house(2, "4790"), house(3, "4790")], None, None),
            (vec![house(2, "4791"), house(3, "4791")], Some("4791"), around(Some("4791"))),
            (vec![in_dorf("4799")], Some("4791"), Some("4799")),
            (vec![in_dorf("")], Some("4791"), around(Some("4791"))),
            (vec![in_dorf("4799")], Some("4791"), Some("4799")),
        ];
        let mut last = (Some("4790"), around(Some("4790")));
        for (some, code, dorf) in changes {
            let _ = std::fs::remove_dir_all(&mark);
            let sequence = store.kv.sequence;
            store.kv.fork(&mark, sequence).unwrap();
            some.iter().for_each(|one| drop(state.insert(one.id(), one.clone())));
            change(&mut store, vec![some.into_iter().map(Change::Set).collect()], &settings);
            let difference = compare(&store, &built(&state, &clean, &settings)).unwrap();
            assert!(difference.different.is_empty(), "{code:?}: {:?}", difference.different);
            assert_eq!(codes(&store), all(code.into(), dorf.into()));
            let before = Store::open(&mark).unwrap();
            // (asked for itself: of a store as small as this one every piece is looked at anyway)
            let there = |x: i32| piece_at(spot(&Pos { lon: 61_000_000 + x, lat: 496_000_000 })).0;
            let (other, dorfs) = (last.0 != code, last.1 != dorf);
            let looked = with_another_code(&before, &store).unwrap();
            let far = [looked.contains(&there(-550_000)), looked.contains(&there(1_000_000))];
            assert_eq!(far, [other, other || dorfs], "{code:?}");
            let changes = since(&before, &store).unwrap();
            let far = ["N50", "N51", "N52"].map(|id| changes.contains_key(id));
            assert_eq!(far, [other, other, dorfs], "{code:?}");
            last = (code, dorf);
        }
        let _ = [at, clean, mark].map(std::fs::remove_dir_all);
    }

    /// The houses write "Nykøbing F", and keep that. The names of the place they mean come from the map.
    #[test]
    fn a_house_has_the_new_names_of_the_place_that_its_written_town_means() {
        let node = |id, x: i32, tags: &[(&str, &str)]| {
            let tags = Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
            Osm::Node(Node { id, version: 1, pos: Pos { lon: 118_700_000 + x, lat: 547_600_000 }, tags })
        };
        let town = |names: &[(&str, &str)]| node(1, 0, &[&[("place", "town")], names].concat());
        let old = [("name", "Nykøbing Falster"), ("alt_name", "Nykøbing F"), ("name:ru", "Нюкёбинг")];
        let house = |id, x| {
            let address = [("addr:housenumber", "1"), ("addr:street", "Gaden"), ("addr:city", "Nykøbing F")];
            node(id, x, &address)
        };
        // the second house is in a village of its own, 3 km away
        let village = node(4, 460_000, &[("place", "village"), ("name", "Landsby")]);
        let all = [town(&old), house(2, 3000), house(3, 461_000), village];
        let mut state: BTreeMap<_, _> = all.map(|o| (o.id(), o)).into();
        let settings = Settings { home: "dk" };
        let (at, clean) = (folder("written".into()), folder("written-clean".into()));
        let mut store = built(&state, &at, &settings);
        let addresses = |store: &Store| {
            let mut out = vec![];
            export(store, "", &mut out).unwrap();
            let lines = String::from_utf8(out).unwrap();
            let lines = lines.lines().skip(2).map(|l| serde_json::from_str::<Value>(l).unwrap());
            let lines: BTreeMap<_, _> = lines.map(|l| (dump::id(&l["content"][0]), l)).collect();
            ["N2", "N3"].map(|id| lines[id]["content"][0]["address"].clone())
        };
        let written = |name: &str, ru: &str| {
            let near = json!({"street": "Gaden", "city": "Nykøbing F", "suburb": name, "suburb:ru": ru});
            let mut far = json!({"street": "Gaden", "city": "Nykøbing F", "other": name, "other:ru": ru});
            far["suburb"] = "Landsby".into();
            [near, far]
        };
        assert_eq!(addresses(&store), written("Nykøbing Falster", "Нюкёбинг"));
        let changes = [
            [old[0], old[1], ("name:ru", "Нюкёбинг-Фальстер")],
            [("name", "Nykøbing på Falster"), old[1], ("name:ru", "Нюкёбинг-Фальстер")],
        ];
        for names in changes {
            let one = town(&names);
            state.insert(one.id(), one.clone());
            change(&mut store, vec![vec![Change::Set(one)]], &settings);
            let difference = compare(&store, &built(&state, &clean, &settings)).unwrap();
            assert!(difference.different.is_empty(), "{names:?}: {:?}", difference.different);
            assert_eq!(addresses(&store), written(names[0].1, names[2].1));
        }
        let _ = [at, clean].map(std::fs::remove_dir_all);
    }

    /// "Hlavní 123/5" is "Dvorce 123" too: a record for each, with the same town and postcode.
    #[test]
    fn a_czech_house_on_a_street_has_a_record_in_its_village_too() {
        let node = |id, x: i32, tags: &[(&str, &str)]| {
            let tags = Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
            Osm::Node(Node { id, version: 1, pos: Pos { lon: 166_000_000 + x, lat: 491_900_000 }, tags })
        };
        let city = node(1, 0, &[("place", "city"), ("name", "Brno")]);
        let number = [("addr:housenumber", "123/5"), ("addr:conscriptionnumber", "123")];
        let street = [("addr:street", "Hlavní")];
        let house = |id, x, more: &[(&str, &str)]| node(id, x, &[&number[..], &street, more].concat());
        let place = ("addr:place", "Dvorce");
        let mut state: BTreeMap<_, _> = [city, house(2, 0, &[])].map(|o| (o.id(), o)).into();
        let settings = Settings { home: "cz" };
        let (at, clean) = (folder("in-place".into()), folder("in-place-clean".into()));
        let mut store = built(&state, &at, &settings);
        // (where it is, its number and its postcode, of each record of the house)
        let records = |store: &Store| {
            let mut out = vec![];
            export(store, "", &mut out).unwrap();
            let lines = String::from_utf8(out).unwrap();
            let lines = lines.lines().map(|l| serde_json::from_str::<Value>(l).unwrap());
            let line = lines.into_iter().find(|l| dump::id(&l["content"][0]) == "N2").unwrap();
            let part = |r: &Value, key: &str| r[key].as_str().unwrap_or("-").to_owned();
            let one = |r: &Value| {
                assert_eq!(r["address"]["city"], "Brno");
                assert_eq!(r["second"] == true, r["housenumber"] == "123");
                format!(
                    "{} {}, {}",
                    part(&r["address"], "street"),
                    part(r, "housenumber"),
                    part(r, "postcode")
                )
            };
            dump::records(&line).map(one).collect::<Vec<_>>()
        };
        // (nobody says which part of Brno it is in: there can be a 123 in each)
        assert_eq!(records(&store), ["Hlavní 123/5, -"]);
        let neighbour = house(4, 3000, &[place]);
        let changes = [
            (house(2, 0, &[place]), vec!["Hlavní 123/5, -", "Dvorce 123, -"]),
            // a house 870 m away gives the town a postcode: both records get it
            (
                house(3, 120_000, &[("addr:postcode", "602 00")]),
                vec!["Hlavní 123/5, 602 00", "Dvorce 123, 602 00"],
            ),
            (house(2, 0, &[]), vec!["Hlavní 123/5, 602 00"]),
            // a neighbour says which part of the town it is, and is gone again
            (neighbour.clone(), vec!["Hlavní 123/5, 602 00", "Dvorce 123, 602 00"]),
            (neighbour, vec!["Hlavní 123/5, 602 00"]),
            (
                house(2, 0, &[place, ("addr:postcode", "603 00")]),
                vec!["Hlavní 123/5, 603 00", "Dvorce 123, 603 00"],
            ),
        ];
        for (one, expected) in changes {
            // (what is there already as it is goes away)
            let edit = if state.get(&one.id()) == Some(&one) {
                state.remove(&one.id());
                Change::Delete(one.id())
            } else {
                state.insert(one.id(), one.clone());
                Change::Set(one)
            };
            change(&mut store, vec![vec![edit]], &settings);
            let difference = compare(&store, &built(&state, &clean, &settings)).unwrap();
            assert!(difference.different.is_empty(), "{expected:?}: {:?}", difference.different);
            assert_eq!(records(&store), expected);
        }
        let _ = [at, clean].map(std::fs::remove_dir_all);
    }

    /// The Netherlands' register writes the official name. A result shows the one on the map, and is found with both.
    #[test]
    fn a_house_is_found_with_the_official_name_of_its_town() {
        let tags = |all: &[(&str, &str)]| {
            Tags::new(all.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
        };
        let node = |id, x, y, tags| {
            Osm::Node(Node { id, version: 1, pos: Pos { lon: 43_000_000 + x, lat: 520_700_000 + y }, tags })
        };
        let house = |town| {
            node(2, 3000, 0, tags(&[("addr:housenumber", "1"), ("addr:street", "Laan"), ("addr:city", town)]))
        };
        let border = [
            ("type", "boundary"),
            ("boundary", "administrative"),
            ("admin_level", "8"),
            ("name", "Den Haag"),
            ("official_name", "'s-Gravenhage"),
        ];
        // (in a language that the search doesn't read there)
        let city = [("place", "city"), ("name", "Den Haag"), ("name:ru", "'s-Gravenhage")];
        let corners =
            [(11, -90_000, -90_000), (12, 90_000, -90_000), (13, 90_000, 90_000), (14, -90_000, 90_000)];
        let ring =
            Way { id: 1, version: 1, tags: tags(&[]), nodes: [11, 12, 13, 14, 11].map(|n| (n, None)).into() };
        let members = vec![Member { object: ObjId { kind: Kind::Way, id: 1 }, role: "outer".into() }];
        let border = Relation { id: 1, version: 1, tags: tags(&border), members };
        let all = [Osm::Way(ring), Osm::Relation(border), node(3, 0, 0, tags(&city)), house("'s-Gravenhage")]
            .into_iter();
        let all = all.chain(corners.map(|(id, x, y)| node(id, x, y, tags(&[]))));
        let mut state: BTreeMap<_, _> = all.map(|o| (o.id(), o)).collect();
        let settings = Settings { home: "nl" };
        let (at, clean) = (folder("official".into()), folder("official-clean".into()));
        let mut store = built(&state, &at, &settings);
        let address = |store: &Store| {
            let mut out = vec![];
            export(store, "", &mut out).unwrap();
            let lines = String::from_utf8(out).unwrap();
            let mut lines = lines.lines().skip(2).map(|l| serde_json::from_str::<Value>(l).unwrap());
            lines.find(|l| dump::id(&l["content"][0]) == "N2").unwrap()["content"][0]["address"].clone()
        };
        let names = ["Den Haag", "'s-Gravenhage"];
        let both = json!({"street": "Laan", "city": names[0], "city:ru": names[1], "other": names});
        assert_eq!(address(&store), both);
        // (`addr:town` says the same)
        let other_tag = tags(&[("addr:housenumber", "1"), ("addr:street", "Laan"), ("addr:town", "'s-Gravenhage")]);
        let all = [house("Den Haag"), node(2, 3000, 0, other_tag), house("'s-Gravenhage")];
        for (one, as_on_map) in all.into_iter().zip([true, false, false]) {
            state.insert(one.id(), one.clone());
            change(&mut store, vec![vec![Change::Set(one)]], &settings);
            assert!(compare(&store, &built(&state, &clean, &settings)).unwrap().different.is_empty());
            // (the first is the municipality)
            let other = if as_on_map { json!("Den Haag") } else { both["other"].clone() };
            assert_eq!(address(&store)["other"], other);
        }
        let _ = [at, clean].map(std::fs::remove_dir_all);
    }

    fn country(name: &str) -> BTreeMap<ObjId, Osm> {
        let tags = |all: &[(&str, &str)]| {
            Tags::new(all.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
        };
        let border = [
            ("type", "boundary"),
            ("boundary", "administrative"),
            ("admin_level", "2"),
            ("ISO3166-1:alpha2", "LU"),
            ("name", name),
        ];
        let pos = Pos { lon: 61_000_000, lat: 496_000_000 };
        let house = [("addr:housenumber", "1"), ("addr:street", "Weg")];
        let all = [
            Osm::Node(Node { id: 1, version: 1, pos, tags: tags(&house) }),
            Osm::Relation(Relation { id: 9, version: 1, tags: tags(&border), members: vec![] }),
        ];
        all.into_iter().map(|o| (o.id(), o)).collect()
    }

    /// Of the store a mark's `last` leads to.
    fn last_number(mark: &std::path::Path) -> u64 {
        let to = std::fs::read_link(mark.join("last")).unwrap();
        to.to_str().unwrap().strip_prefix("marked-").unwrap().parse().unwrap()
    }

    #[test]
    fn a_mark_remembers_the_store_until_the_next_one_is_there() {
        let settings = Settings { home: "lu" };
        let [at, other, dir, results] =
            ["marked", "not-a-mark", "mark-of", "handed-out"].map(|n| folder(n.into()));
        std::fs::create_dir(&results).unwrap();
        let state = country("Land");
        let mut store = built(&state, &at, &settings);
        // what is no mark stays as it is: a folder of somebody else, the store itself
        std::fs::create_dir(&other).unwrap();
        std::fs::write(other.join("1"), "mine").unwrap();
        // (a folder can have the file's name too, and can be opened as a file)
        std::fs::create_dir(other.join("owm-places-mark")).unwrap();
        for not_ours in [&other, &at] {
            assert!(Mark::create(not_ours).is_err() && Mark::open(not_ours).is_err());
        }
        assert_eq!(std::fs::read_to_string(other.join("1")).unwrap(), "mine");
        assert!(Mark::open(&dir).is_err() && !dir.exists(), "a mark that isn't there isn't an empty one");

        let mark = Mark::create(&dir).unwrap();
        assert!(Mark::open(&dir).is_err(), "another program uses it");
        let now = mark.now(&mut store).unwrap();
        mark.keep(now).unwrap();
        // a store that somebody has put in here is no source, and it stays
        let mut inside = Store { kv: store.kv.fork(&dir.join("20261223"), 1).unwrap() };
        assert!(mark.now(&mut inside).is_err());
        let named = |name: &str| country(name).remove(&ObjId { kind: Kind::Relation, id: 9 }).unwrap();
        change(&mut store, vec![vec![Change::Set(named("Pays"))]], &settings);
        // twice, as if the first run was stopped before the end
        for _ in 0..2 {
            let now = mark.now(&mut store).unwrap();
            let changes = since(&mark.last().unwrap(), &now).unwrap();
            let lines: Vec<_> = changes.iter().map(|(id, sides)| json(id, sides).unwrap()).collect();
            let names = json!([{"country_code": "lu", "name": {"name": "Pays"}}]);
            assert_eq!(lines, [json!({"id": "country lu", "is": "changed", "records": names})]);
        }
        let now = mark.now(&mut store).unwrap();
        mark.keep(now).unwrap();
        let now = mark.now(&mut store).unwrap();
        assert!(since(&mark.last().unwrap(), &now).unwrap().is_empty());
        assert!(complete(&inside).is_ok() && dir.join("20261223").is_dir());

        // the program's `since`: a file that nobody has taken yet stays, and so does the mark
        drop(store);
        let set = |one| change(&mut Store::open(&at).unwrap(), vec![vec![Change::Set(one)]], &settings);
        let (out, read) =
            (results.join("out"), |file: &std::path::Path| std::fs::read_to_string(file).unwrap());
        set(named("Paese"));
        assert!(mark.since(&at, &dir.join(format!("changes-{}", 1 + last_number(&dir)))).is_err());
        mark.since(&at, &out).unwrap();
        let taken = read(&out);
        assert!(taken.contains("Paese"));
        set(named("Maa"));
        for _ in 0..2 {
            assert_eq!(mark.since(&at, &out).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
            assert_eq!(read(&out), taken);
        }
        std::fs::rename(&out, results.join("taken")).unwrap();
        mark.since(&at, &out).unwrap();
        assert!(read(&out).contains("Maa"));
        std::fs::rename(&out, results.join("taken")).unwrap();
        mark.since(&at, &out).unwrap();
        assert_eq!(read(&out), "");
        std::fs::rename(&out, results.join("taken")).unwrap();

        // stopped before the mark went on: nobody has seen the changes, and they are made again
        set(named("Stato"));
        mark.now(&mut Store::open(&at).unwrap()).unwrap();
        std::fs::write(dir.join(format!("changes-{}", 1 + last_number(&dir))), "half").unwrap();
        assert!(!mark.since(&at, &out).unwrap());
        assert!(read(&out).contains("Stato"));
        // stopped after it, before or after the reader's file was there, and then the name goes back to what it was
        for seen in [false, true] {
            std::fs::rename(&out, results.join("taken")).unwrap();
            let (was, new) = if seen { ("Maa", "Riik") } else { ("Stato", "Maa") };
            set(named(new));
            mark.since(&at, &out).unwrap();
            let decided = read(&out);
            assert!(decided.contains(new));
            std::fs::rename(&out, dir.join(format!("changes-{}", last_number(&dir)))).unwrap();
            set(named(was));
            assert!(mark.since(&at, &out).unwrap(), "those of the run before");
            assert_eq!(read(&out), decided);
            std::fs::rename(&out, results.join("taken")).unwrap();
            assert!(!mark.since(&at, &out).unwrap());
            assert!(read(&out).contains(was), "the reader hears that it went back");
            std::fs::rename(&out, results.join("taken")).unwrap();
            set(named("Maa"));
            mark.since(&at, &out).unwrap();
        }

        // two borders with one code, far apart in the store: the file has both, whichever changed
        let second = |name: &str| match named(name) {
            Osm::Relation(r) => Osm::Relation(Relation { id: 9_000_000, ..r }),
            other => other,
        };
        for (n, (one, names)) in [
            (second("Zwei"), ["Maa", "Zwei"]),
            (named("Eins"), ["Eins", "Zwei"]),
            (second("Drei"), ["Eins", "Drei"]),
        ]
        .into_iter()
        .enumerate()
        {
            set(one);
            let out = results.join(format!("out-{n}"));
            mark.since(&at, &out).unwrap();
            let line: Value = serde_json::from_str(&read(&out)).unwrap();
            let found: Vec<_> =
                line["records"].as_array().unwrap().iter().map(|r| &r["name"]["name"]).collect();
            assert_eq!(found, names);
        }

        let mut store = Store::open(&at).unwrap();
        // a build that was stopped halfway: not everything is gone, nobody knows
        store.kv.records = None;
        store.kv.commit().unwrap();
        assert!(mark.now(&mut store).is_err() && since(&mark.last().unwrap(), &store).is_err());
        assert!(mark.last().unwrap().kv.records == Some(VERSION));
        let _ = [at, other, dir, results].map(std::fs::remove_dir_all);
    }

    #[test]
    fn a_slow_piece_holds_the_others_up() {
        let at = folder("ahead".into());
        let store = built(&country("Land"), &at, &Settings { home: "lu" });
        let cores = std::thread::available_parallelism().unwrap().get();
        let limit = cores * AHEAD;
        let (started, done) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let all: Vec<usize> = (0..3 * limit).collect();
        let work = |_: &mut Near, n: &usize| {
            assert!(*n < done.load(Ordering::SeqCst) + limit, "{n} waits in memory");
            started.fetch_add(1, Ordering::SeqCst);
            // the first is ready when nobody can go on without it (those it was taken with come after it)
            while *n == 0 && cores > 1 && started.load(Ordering::SeqCst) < limit - TOGETHER + 1 {
                std::thread::yield_now();
            }
            Ok(*n)
        };
        on_all_cores(&store, &all, work, |n, result| {
            assert_eq!((*n, result), (done.fetch_add(1, Ordering::SeqCst), *n));
            Ok(())
        })
        .unwrap();
        assert_eq!(done.into_inner(), all.len());
        // after an error everybody stops
        let failed = on_all_cores(&store, &all, |_, n| Ok(*n), |_, _| Err::<(), _>(broken("test")));
        assert!(failed.is_err());
        let _ = std::fs::remove_dir_all(at);
    }

    #[test]
    fn a_postcode_that_only_an_area_has_is_there() {
        let dir = folder("area".into());
        // and with something in the area that says a street, and a postcode or not
        let record = |more: Option<&[(&str, &str)]>| {
            let mut state: BTreeMap<_, _> = Random(1).areas().into_iter().map(|o| (o.id(), o)).collect();
            if let Some(tags) = more {
                let tags = Tags::new(tags.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect());
                let pos = Pos { lon: 61_500_000, lat: 496_020_000 };
                let one = Osm::Node(Node { id: 1, version: 1, pos, tags });
                state.insert(one.id(), one);
            }
            let mut out = vec![];
            export(&built(&state, &dir, &Settings { home: "lu" }), "", &mut out).unwrap();
            let out = String::from_utf8(out).unwrap();
            let mut lines = out.lines().skip(2).map(|l| serde_json::from_str::<Value>(l).unwrap());
            lines.find(|l| dump::id(&l["content"][0]) == "lu 4799").expect("no record for 4799")
        };
        let line = record(None);
        let counted = record(Some(&[("addr:street", "Weg")]));
        assert_ne!(counted["content"][0]["centroid"], line["content"][0]["centroid"]);
        assert_eq!(counted, record(Some(&[("addr:street", "Weg"), ("addr:postcode", "4799")])));
        let bbox: Vec<f64> = serde_json::from_value(line["content"][0]["bbox"].clone()).unwrap();
        let [west, north, east, south] = bbox[..] else { panic!("{bbox:?}") };
        assert!((0.2..0.4).contains(&(east - west)) && (0.02..0.07).contains(&(north - south)), "{bbox:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_block_has_each_address_once() {
        let record =
            |id: i64, city: &str| json!({"address": {"city": city, "city:fr": "Ville"}, "object_id": id});
        let line = |records: &[Value]| json!({"type": "Place", "content": records});
        let without = json!({"type": "Place", "content": [{"name": {"name": "\0 \"address\":{"}}]});
        let all = [
            vec![line(&[record(1, "Dorf"), record(2, "Dorf")]), line(&[record(3, "Ort")])],
            vec![line(&[record(4, "Dorf")])],
            vec![without],
            vec![],
        ];
        let mut records = Records::new();
        for (id, lines) in (1..).zip(&all) {
            records.insert(ObjId { kind: Kind::Node, id }, Written::new(lines, None, vec![]).unwrap());
        }
        let block = encode_records(Cell(1), &records).unwrap();
        let raw = unpack(&block).unwrap();
        let text = String::from_utf8_lossy(&raw);
        assert_eq!([text.matches("Dorf").count(), text.matches("Ort").count()], [1, 1]);
        let read = decode_records(&block).unwrap();
        assert!(read == records);
        for (written, lines) in read.values().zip(&all) {
            let mut text = vec![];
            lines.iter().for_each(|l| dump::write(l, &mut text).unwrap());
            assert_eq!(written.lines(|_| Ok(None)).unwrap().as_bytes(), text);
        }
    }

    #[test]
    fn a_moved_object_is_one_change() {
        let mut changes = Changes::new();
        let line = |n: &str| {
            Some(format!("{{\"type\":\"Place\",\"content\":[{{\"object_id\":{n}}}]}}\n").into_bytes())
        };
        note(&mut changes, "N1".into(), 1, &line("1").unwrap());
        note(&mut changes, "N1".into(), 0, &line("1").unwrap());
        note(&mut changes, "N2".into(), 0, &line("2").unwrap());
        note(&mut changes, "N2".into(), 1, &[]);
        assert_eq!(changes["N1"], [line("1"), line("1")]);
        assert_eq!(json("N2", &changes["N2"]).unwrap(), json!({"id": "N2", "is": "removed", "records": []}));
        let new = json("N1", &[None, line("1")]).unwrap();
        assert_eq!(new, json!({"id": "N1", "is": "added", "records": [{"object_id": 1}]}));
    }
}
