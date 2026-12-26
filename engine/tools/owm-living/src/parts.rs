//! Splits a long list of changes. All cells and indexes they touch are open while they are applied, so each part is of
//! one area: what is close together touches the same cells, and each cell is opened once and not for every part.
//! What comes out is the same for any parts.

use std::collections::{BTreeMap, HashMap};
use std::io;

use crate::blocks::{INDEX_IDS, Index, node_home};
use crate::cell::Cell;
use crate::draw::{Cache, size_of_index};
use crate::kv::Section;
use crate::model::{Kind, ObjId, Object};
use crate::osc::Change;
use crate::store::Store;

/// For the indexes, whose blocks are small. Packed bytes, as those of a cell.
const FOR_A_CHANGE: usize = 8 << 10;
const MOST_INDEXES: usize = 256 << 20;

/// `size`: about how many bytes the blocks of a part take in the store. Open they take about 25 times as much.
/// Of several changes to one object only the last is left.
pub fn parts(store: &Store, changes: Vec<Change>, size: usize) -> io::Result<Vec<Vec<Change>>> {
    let id_of = |change: &Change| match change {
        Change::Set(object) => object.id(),
        Change::Delete(id) => *id,
    };
    let mut last: BTreeMap<ObjId, Change> = BTreeMap::new();
    for change in changes {
        last.insert(id_of(&change), change);
    }
    let mut indexes: Cache<(Section, u64), Index> = Cache::new(MOST_INDEXES);
    let mut stored = |section: Section, id: i64| -> io::Result<Option<Cell>> {
        let block = (id / INDEX_IDS) as u64;
        let index = indexes.get((section, block), || store.index(section, block), size_of_index)?;
        Ok(index.get(&id).and_then(|cells| cells.first()).map(|cell| Cell(*cell)))
    };
    // nodes come first, so a way finds those that change with it
    let mut nodes: HashMap<i64, Cell> = HashMap::new();
    let mut placed = Vec::with_capacity(last.len());
    for (id, change) in last {
        let place = match &change {
            Change::Set(Object::Node(node)) => {
                let cell = node_home(node.pos);
                nodes.insert(id.id, cell);
                Some(cell)
            }
            Change::Set(Object::Way(way)) => match way.nodes.iter().find_map(|(node, _)| nodes.get(node)) {
                Some(cell) => Some(*cell),
                None => {
                    let mut place = stored(Section::WayCells, id.id)?;
                    // a new one of old nodes, as when a road is split
                    for (node, _) in &way.nodes {
                        if place.is_none() {
                            place = stored(Section::NodeCells, *node)?;
                        }
                    }
                    place
                }
            },
            Change::Delete(ObjId { kind: Kind::Node, id }) => stored(Section::NodeCells, *id)?,
            Change::Delete(ObjId { kind: Kind::Way, id }) => stored(Section::WayCells, *id)?,
            _ => None,
        };
        // relations have no place: after everything else
        placed.push((place.unwrap_or(Cell(u64::MAX)), change));
    }
    placed.sort_by_key(|(place, _)| *place);

    let (mut parts, mut part, mut open, mut before) = (Vec::new(), Vec::new(), 0, None);
    for (place, change) in placed {
        let is_open = before.replace(place) == Some(place);
        let cell = if is_open { 0 } else { store.kv.size((Section::Objects, place.0)) };
        open += cell + FOR_A_CHANGE;
        if open > size && !part.is_empty() {
            parts.push(std::mem::take(&mut part));
            open = store.kv.size((Section::Objects, place.0)) + FOR_A_CHANGE;
        }
        part.push(change);
    }
    parts.extend((!part.is_empty()).then_some(part));
    Ok(parts)
}
