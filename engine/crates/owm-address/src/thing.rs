//! What goes in: OSM objects with their tags and shape.

use crate::evidence::{is_name, size};
use crate::geo::Spot;

/// An OSM object: nodes sort before ways before relations, each by number.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub enum Id {
    Node(i64),
    Way(i64),
    Relation(i64),
}

impl std::fmt::Display for Id {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Id::Node(n) => write!(f, "N{n}"),
            Id::Way(n) => write!(f, "W{n}"),
            Id::Relation(n) => write!(f, "R{n}"),
        }
    }
}

/// Tags sorted by key, each key once.
#[derive(Clone, PartialEq, Eq, Default, Debug)]
pub struct Tags(Vec<(Box<str>, Box<str>)>);

impl Tags {
    pub fn new<'a>(tags: impl IntoIterator<Item = (&'a str, &'a str)>) -> Tags {
        let mut tags: Vec<(Box<str>, Box<str>)> =
            tags.into_iter().map(|(k, v)| (k.into(), v.into())).collect();
        tags.sort();
        tags.dedup_by(|b, a| a.0 == b.0);
        Tags(tags)
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        let at = self.0.binary_search_by(|(k, _)| (**k).cmp(key)).ok()?;
        Some(&self.0[at].1)
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.0.iter().map(|(k, v)| (&**k, &**v))
    }

    /// The value of the first of `keys` that is there and not empty.
    pub fn first(&self, keys: &[&str]) -> Option<&str> {
        keys.iter().find_map(|k| self.get(k).map(str::trim).filter(|v| !v.is_empty()))
    }

    /// The name with the part of it that is mapped apart: "Blankenburg (Harz)" of "Blankenburg" and "(Harz)"
    /// (https://wiki.openstreetmap.org/wiki/Key:name:prefix). `None`: there is no such part. A second name, not one to show
    /// instead: the suffix can also say what kind of place it is.
    pub fn full_name(&self) -> Option<String> {
        let (name, suffix) = (self.first(&["name"])?, self.first(&["name:suffix"])?);
        (!name.ends_with(suffix)).then(|| format!("{name} {suffix}"))
    }
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Shape {
    Point(Spot),
    /// One line, or several: a relation, or an area that isn't closed.
    Lines(Vec<Vec<Spot>>),
    /// Closed rings (the last corner is the first again), outer ones and holes in any order.
    Area(Vec<Vec<Spot>>),
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Thing {
    pub id: Id,
    pub tags: Tags,
    pub shape: Shape,
}

impl Thing {
    /// A way whose last node is its first can be an area or a line that comes back: a roundabout, a circular path
    /// (https://wiki.openstreetmap.org/wiki/Area#Tags_implying_area_status). Turns the latter into lines.
    pub fn settle(mut self) -> Thing {
        let line = |keys: &[&str]| keys.iter().any(|k| self.tags.get(k).is_some());
        let line = match self.tags.get("area") {
            Some("yes") => false,
            Some("no") => true,
            _ => line(&["highway", "barrier", "railway", "waterway"]) && !line(&["building"]),
        };
        if let (Shape::Area(rings), true, Id::Way(_)) = (&mut self.shape, line, self.id) {
            self.shape = Shape::Lines(std::mem::take(rings));
        }
        self
    }
}

/// What a relation says about its members, when it isn't an area: `associatedStreet` and `street`.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Group {
    pub id: Id,
    pub tags: Tags,
    pub members: Vec<(Id, Box<str>)>,
}

/// What an object is good for here. One object can be several: a named building with an address.
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub struct Use {
    /// A border: administrative, of a postcode, or of a settlement.
    pub area: bool,
    /// A village, a town, a part of one.
    pub settlement: bool,
    /// A road with a name.
    pub road: bool,
    /// Says something about its own address.
    pub witness: bool,
}

impl Use {
    pub fn any(self) -> bool {
        self.area || self.settlement || self.road || self.witness
    }
}

/// The keys an object states its own address with (https://wiki.openstreetmap.org/wiki/Key:addr:*).
const ADDRESS: [&str; 13] = [
    "addr:housenumber",
    "addr:street",
    "addr:place",
    "addr:city",
    "addr:postcode",
    "addr:suburb",
    "addr:village",
    "addr:hamlet",
    "addr:district",
    "addr:municipality",
    "addr:conscriptionnumber",
    "addr:streetnumber",
    "addr:housename",
];

/// The postcode of an area that has one of its own (https://wiki.openstreetmap.org/wiki/Tag:boundary%3Dpostal_code).
pub(crate) fn area_postcode(tags: &Tags) -> Option<&str> {
    tags.first(&["postal_code", "ref", "name"]).filter(|_| tags.get("boundary") == Some("postal_code"))
}

/// What the rules need `tags` for. An object without any use here can still be asked about.
pub fn uses(tags: &Tags) -> Use {
    let named = tags.iter().any(|(k, _)| k == "name" || (k.starts_with("name:") && is_name(k)));
    let border = tags.get("boundary");
    Use {
        area: (border == Some("administrative") && tags.get("admin_level").is_some() && named)
            || area_postcode(tags).is_some(),
        settlement: named && tags.get("place").and_then(size).is_some(),
        // not all of `highway` is a road: https://wiki.openstreetmap.org/wiki/Key:highway#Other_highway_features
        road: named
            && tags.get("highway").is_some_and(|h| {
                !matches!(h, "bus_stop" | "platform" | "rest_area" | "services" | "proposed" | "elevator")
            }),
        witness: ADDRESS.iter().any(|k| tags.get(k).is_some()),
    }
}
