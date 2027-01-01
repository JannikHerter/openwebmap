//! Reads OSM's change files (`.osc.gz`, https://wiki.openstreetmap.org/wiki/OsmChange).

use std::io;
use std::path::Path;

use quick_xml::Reader;
use quick_xml::events::{BytesStart, Event};

use crate::model::{Kind, Member, Node, ObjId, Object, Pos, Relation, Tags, Way};

#[derive(Clone, PartialEq, Debug)]
pub enum Change {
    /// The object is like this now, new or not.
    Set(Object),
    Delete(ObjId),
}

fn broken(what: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("broken change file: {what}"))
}

/// Reads a gzipped change file.
pub fn read(path: &Path) -> io::Result<Vec<Change>> {
    parse(&crate::blocks::gunzip(&std::fs::read(path)?)?)
}

/// An object while its tags, nodes and members are read.
struct Open {
    id: ObjId,
    version: u32,
    pos: Pos,
    tags: Vec<(String, String)>,
    nodes: Vec<(i64, Option<Pos>)>,
    members: Vec<Member>,
}

impl Open {
    fn close(self) -> Object {
        let (id, version, tags) = (self.id.id, self.version, Tags::new(self.tags));
        match self.id.kind {
            Kind::Node => Object::Node(Node { id, version, pos: self.pos, tags }),
            Kind::Way => Object::Way(Way { id, version, tags, nodes: self.nodes }),
            Kind::Relation => Object::Relation(Relation { id, version, tags, members: self.members }),
        }
    }
}

pub fn parse(xml: &[u8]) -> io::Result<Vec<Change>> {
    let mut reader = Reader::from_reader(xml);
    let mut changes = Vec::new();
    let (mut deleting, mut open): (bool, Option<Open>) = (false, None);
    // a page that says "try again later" is no empty list of changes, and neither is a file that was cut off
    let (mut depth, mut whole) = (0, false);
    loop {
        let event = reader.read_event().map_err(broken)?;
        let (start, empty) = match &event {
            Event::Start(e) => (Some(e), false),
            Event::Empty(e) => (Some(e), true),
            _ => (None, false),
        };
        if let Some(e) = start {
            if depth == 0 && (whole || e.name().as_ref() != b"osmChange") {
                return Err(broken("it isn't one osmChange"));
            }
            whole = depth == 0 && empty;
            depth += !empty as usize;
            match e.name().as_ref() {
                b"delete" => deleting = true,
                b"create" | b"modify" => deleting = false,
                b"node" | b"way" | b"relation" => {
                    let object = open_object(e)?;
                    if empty { finish(object, deleting, &mut changes) } else { open = Some(object) }
                }
                b"tag" => {
                    if let Some(open) = &mut open {
                        open.tags.push((text(e, "k")?, text(e, "v")?));
                    }
                }
                b"nd" => {
                    if let Some(open) = &mut open {
                        open.nodes.push((number(e, "ref")?, None));
                    }
                }
                b"member" => {
                    let kind = kind(text(e, "type")?.as_bytes())?;
                    let member =
                        Member { object: ObjId { kind, id: number(e, "ref")? }, role: text(e, "role")? };
                    if let Some(open) = &mut open {
                        open.members.push(member);
                    }
                }
                _ => {}
            }
        }
        if matches!(event, Event::End(_)) {
            depth -= 1;
            whole = depth == 0;
        }
        match event {
            Event::End(e) if matches!(e.name().as_ref(), b"node" | b"way" | b"relation") => {
                if let Some(object) = open.take() {
                    finish(object, deleting, &mut changes);
                }
            }
            Event::Eof if whole => return Ok(changes),
            Event::Eof => return Err(broken("it isn't whole")),
            _ => {}
        }
    }
}

fn finish(object: Open, deleting: bool, changes: &mut Vec<Change>) {
    changes.push(if deleting { Change::Delete(object.id) } else { Change::Set(object.close()) });
}

fn kind(name: &[u8]) -> io::Result<Kind> {
    match name {
        b"node" => Ok(Kind::Node),
        b"way" => Ok(Kind::Way),
        b"relation" => Ok(Kind::Relation),
        _ => Err(broken("an unknown kind of object")),
    }
}

fn open_object(e: &BytesStart) -> io::Result<Open> {
    let id = ObjId { kind: kind(e.name().as_ref())?, id: number(e, "id")? };
    // a deleted node may have no position
    let pos = if id.kind == Kind::Node && e.try_get_attribute("lat").map_err(broken)?.is_some() {
        Pos { lat: degrees(&text(e, "lat")?)?, lon: degrees(&text(e, "lon")?)? }
    } else {
        Pos { lat: 0, lon: 0 }
    };
    Ok(Open {
        id,
        version: number(e, "version").unwrap_or(0) as u32,
        pos,
        tags: Vec::new(),
        nodes: Vec::new(),
        members: Vec::new(),
    })
}

fn text(e: &BytesStart, name: &str) -> io::Result<String> {
    let attr = e.try_get_attribute(name).map_err(broken)?.ok_or_else(|| broken(format!("no {name}")))?;
    Ok(attr.unescape_value().map_err(broken)?.into_owned())
}

fn number(e: &BytesStart, name: &str) -> io::Result<i64> {
    text(e, name)?.parse().map_err(broken)
}

/// Decimal degrees to 1e-7 degrees, digit by digit: exact, where a float would sometimes be one off.
fn degrees(s: &str) -> io::Result<i32> {
    let (sign, digits) = match s.strip_prefix('-') {
        Some(rest) => (-1, rest),
        None => (1, s),
    };
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, ""));
    let is_number = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if whole.is_empty() || whole.len() > 3 || !is_number(whole) || !is_number(fraction) {
        return Err(broken(format!("the position {s}")));
    }
    let mut value: i64 = whole.parse().map_err(broken)?;
    let mut fraction = fraction.bytes().map(|b| (b - b'0') as i64);
    for _ in 0..7 {
        value = value * 10 + fraction.next().unwrap_or(0);
    }
    if fraction.next().unwrap_or(0) >= 5 {
        value += 1;
    }
    i32::try_from(sign * value).map_err(broken)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_are_exact() {
        assert_eq!(degrees("49.6100001").unwrap(), 496_100_001);
        assert_eq!(degrees("-0.1").unwrap(), -1_000_000);
        assert_eq!(degrees("6").unwrap(), 60_000_000);
        assert_eq!(degrees("179.99999995").unwrap(), 1_800_000_000);
        assert!(degrees("1e5").is_err() && degrees("").is_err() && degrees("1.2.3").is_err());
    }

    #[test]
    fn reads_every_kind_of_change() {
        let xml = br#"<?xml version='1.0' encoding='UTF-8'?>
            <osmChange version="0.6">
              <create><node id="1" version="1" lat="49.5" lon="6.25"/></create>
              <modify>
                <way id="2" version="3"><nd ref="1"/><nd ref="5"/><tag k="name" v="A &amp; B"/></way>
                <relation id="3" version="1"><member type="way" ref="2" role="outer"/></relation>
              </modify>
              <delete><node id="4" version="2" lat="1" lon="1"/><way id="9" version="2"/></delete>
            </osmChange>"#;
        let changes = parse(xml).unwrap();
        assert_eq!(changes.len(), 5);
        assert_eq!(
            changes[0],
            Change::Set(Object::Node(Node {
                id: 1,
                version: 1,
                pos: Pos { lat: 495_000_000, lon: 62_500_000 },
                tags: Tags::default(),
            }))
        );
        let Change::Set(Object::Way(way)) = &changes[1] else { panic!() };
        assert_eq!((way.tags.get("name"), way.nodes.len()), (Some("A & B"), 2));
        let Change::Set(Object::Relation(relation)) = &changes[2] else { panic!() };
        assert_eq!(relation.members[0].role, "outer");
        assert_eq!(changes[3], Change::Delete(ObjId { kind: Kind::Node, id: 4 }));
        assert_eq!(changes[4], Change::Delete(ObjId { kind: Kind::Way, id: 9 }));
    }

    #[test]
    fn only_a_whole_list_of_changes_is_one() {
        assert_eq!(parse(b"<?xml version='1.0'?>\n<osmChange version='0.6'/>\n").unwrap(), vec![]);
        assert_eq!(parse(b"<osmChange><create></create></osmChange>").unwrap(), vec![]);
        let node = "<create><node id='1' lat='1' lon='1'/></create>";
        for wrong in [
            String::new(),
            "<html><body/></html>".into(),
            format!("<osm>{node}</osm>"),
            // cut off, where all that is there could be read
            format!("<osmChange>{node}"),
            "<osmChange>".into(),
            format!("<osmChange/>{node}"),
        ] {
            assert!(parse(wrong.as_bytes()).is_err(), "{wrong:?}");
        }
    }
}
