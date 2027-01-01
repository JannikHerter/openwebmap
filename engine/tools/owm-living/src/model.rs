//! OpenStreetMap's objects, as the store and everything made from it see them.

/// A position in OSM's own unit, 1e-7 degrees. Integers, so that every machine computes the same.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct Pos {
    pub lon: i32,
    pub lat: i32,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
#[repr(u8)]
pub enum Kind {
    Node = 0,
    Way = 1,
    Relation = 2,
}

/// Which object: sorted nodes first, then ways, then relations, each by id.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct ObjId {
    pub kind: Kind,
    pub id: i64,
}

/// An object's tags, sorted by key (OSM's API gives no order, so we choose one).
#[derive(Clone, PartialEq, Eq, Default, Debug)]
pub struct Tags(Vec<(String, String)>);

impl Tags {
    pub fn new(mut tags: Vec<(String, String)>) -> Tags {
        tags.sort();
        tags.dedup_by(|b, a| a.0 == b.0);
        Tags(tags)
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        let at = self.0.binary_search_by(|(k, _)| k.as_str().cmp(key)).ok()?;
        Some(&self.0[at].1)
    }

    pub fn has(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    /// Whether `key` has one of `values`.
    pub fn is(&self, key: &str, values: &[&str]) -> bool {
        self.get(key).is_some_and(|v| values.contains(&v))
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.0.iter().map(|(k, v)| (k.as_str(), v.as_str()))
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Node {
    pub id: i64,
    pub version: u32,
    pub pos: Pos,
    pub tags: Tags,
}

/// A way with the positions of its nodes. A position is `None` while the node isn't known: an
/// extract is cut somewhere, and changes can come in any order.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Way {
    pub id: i64,
    pub version: u32,
    pub tags: Tags,
    pub nodes: Vec<(i64, Option<Pos>)>,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Member {
    pub object: ObjId,
    pub role: String,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Relation {
    pub id: i64,
    pub version: u32,
    pub tags: Tags,
    pub members: Vec<Member>,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Object {
    Node(Node),
    Way(Way),
    Relation(Relation),
}

impl Object {
    pub fn id(&self) -> ObjId {
        match self {
            Object::Node(n) => ObjId { kind: Kind::Node, id: n.id },
            Object::Way(w) => ObjId { kind: Kind::Way, id: w.id },
            Object::Relation(r) => ObjId { kind: Kind::Relation, id: r.id },
        }
    }

    pub fn version(&self) -> u32 {
        match self {
            Object::Node(n) => n.version,
            Object::Way(w) => w.version,
            Object::Relation(r) => r.version,
        }
    }
}
