//! Leaves out of the basemap's tiles what none of its readers looks at. What they need is in
//! keep.json, worked out from the map styles and the code (apps/web/scripts/basemap-keep.ts).
//!
//! A feature stays if a rule takes it, or might. Of its attributes stay the ones those rules
//! read, and as many of what the filters read that every filter still gives the answer it
//! gave: checked for each feature by asking them all again. Geometries, the order of the
//! features and the ids that are used are copied as they are.

use crate::convert::{self, Job, Result};
use crate::filter::{Expr, Subject, parse};
use crate::leave_out;
use crate::mvt::{self, Proto, Value};
use crate::pmtiles::Reader;
use libdeflater::{CompressionLvl, Compressor, Decompressor};
use serde::Deserialize;
use std::cell::RefCell;
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hasher};
use std::path::Path;

#[derive(Deserialize)]
struct Keep {
    deepest: Vec<u8>,
    ids: Vec<KeepIds>,
    rules: Vec<KeepRule>,
}

#[derive(Deserialize)]
struct KeepIds {
    layer: String,
    zooms: (u8, u8),
    filter: serde_json::Value,
    near: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct KeepRule {
    layer: String,
    zooms: (u8, u8),
    filter: serde_json::Value,
    reads: Vec<String>,
}

/// The features of a layer whose ids are read.
struct Ids {
    zooms: (u8, u8),
    filter: Expr,
    by_zoom: bool,
    /// Only of features that touch one of these. None: every id is.
    near: Option<Expr>,
}

/// A set of a layer's attributes: a bit each.
type Attrs = u64;

struct Rule {
    zooms: (u8, u8),
    filter: Expr,
    /// Asks for the zoom: the answer can differ further in.
    by_zoom: bool,
    filter_reads: Attrs,
    reads: Attrs,
}

#[derive(Default)]
struct LayerRules {
    index: HashMap<String, usize>,
    rules: Vec<Rule>,
    ids: Vec<Ids>,
    /// What the filters read, and of that what they only ask the presence of.
    asked: Attrs,
    presence: Attrs,
}

impl LayerRules {
    fn attr(&mut self, name: &str) -> usize {
        if let Some(&i) = self.index.get(name) {
            return i;
        }
        let n = self.index.len();
        self.index.insert(name.to_owned(), n);
        n
    }
}

/// `keep`: the rules' file (keep.json)
pub fn run(
    reader: &Reader,
    output: &Path,
    threads: usize,
    keep: &Path,
    leave_out: Option<&leave_out::Rule>,
) -> Result<()> {
    let keep = std::fs::read_to_string(keep).map_err(|e| format!("{}: {e}", keep.display()))?;
    let slimmer = Slimmer::new(&keep)?;
    if reader.header().0[98..100] != [2, 1] {
        return Err("not gzipped vector tiles".into());
    }
    let mut hash = DefaultHasher::new();
    hash.write(keep.as_bytes());
    // the version: count it up when the same rules give other bytes
    let recipe = format!("slim 1, rules {:016x}", hash.finish());
    let metadata = slimmer.metadata(&reader.metadata()?, &recipe, leave_out)?;
    let job = Job { output, metadata, recipe: &recipe, threads, leave_out };
    thread_local!(static TOOLS: RefCell<Tools> = RefCell::new(Tools::default()));
    convert::run(&job, reader, |z, _, _, stored| {
        TOOLS.with_borrow_mut(|t| {
            let tile = t.unpack(stored)?;
            let slim = slimmer.slim(z, &tile, &mut t.memory)?;
            t.pack(&slim)
        })
    })
}

/// A thread's own.
struct Tools {
    memory: Memory,
    decompressor: Decompressor,
    compressor: Compressor,
}

impl Default for Tools {
    fn default() -> Self {
        let level = CompressionLvl::new(LEVEL).expect("a level of libdeflate");
        Self {
            memory: Memory::default(),
            decompressor: Decompressor::new(),
            compressor: Compressor::new(level),
        }
    }
}

impl Tools {
    fn unpack(&mut self, stored: &[u8]) -> Result<Vec<u8>> {
        // gzip ends with the unpacked length
        let length = stored.last_chunk::<4>().ok_or("no gzip")?;
        let mut tile = vec![0; u32::from_le_bytes(*length) as usize];
        let n = self.decompressor.gzip_decompress(stored, &mut tile)?;
        tile.truncate(n);
        Ok(tile)
    }

    fn pack(&mut self, tile: &[u8]) -> Result<Vec<u8>> {
        let mut out = vec![0; self.compressor.gzip_compress_bound(tile.len())];
        let n = self.compressor.gzip_compress(tile, &mut out)?;
        out.truncate(n);
        Ok(out)
    }
}

pub struct Slimmer {
    layers: HashMap<String, LayerRules>,
    deepest: Vec<u8>,
}

/// How far in the deepest tiles are drawn (the styles' `maxzoom` is 24).
const LAST_ZOOM: u8 = 24;

/// libdeflate's slowest, for tiles packed once a month and sent for a month.
const LEVEL: i32 = 12;

/// What a thread remembers: what stays of a feature depends only on its zoom, its layer, its
/// kind of geometry and what the filters read of it, and few combinations of those exist.
#[derive(Default)]
pub struct Memory {
    seen: HashMap<Vec<u8>, Option<Attrs>>,
    key: Vec<u8>,
}

/// `get` and `has` anywhere in a filter, also where `parse` gave up.
fn reads(e: &serde_json::Value, found: &mut dyn FnMut(&str, bool)) {
    let Some(list) = e.as_array() else { return };
    match (list.first().and_then(|op| op.as_str()), list.get(1).and_then(|n| n.as_str())) {
        (Some("literal"), _) => return,
        (Some("get"), Some(name)) => found(name, false),
        (Some("has"), Some(name)) => found(name, true),
        _ => {}
    }
    list.iter().for_each(|e| reads(e, found));
}

fn uses_zoom(expression: &serde_json::Value) -> bool {
    expression
        .as_array()
        .is_some_and(|args| matches!(args.as_slice(), [name] if name == "zoom") || args.iter().any(uses_zoom))
}

impl Slimmer {
    pub fn new(keep: &str) -> Result<Self> {
        let keep: Keep = serde_json::from_str(keep).map_err(|e| format!("the keep list: {e}"))?;
        if keep.rules.is_empty() {
            return Err("the keep list has no rules".into());
        }
        let mut layers: HashMap<String, LayerRules> = HashMap::new();
        for r in &keep.rules {
            let l = layers.entry(r.layer.clone()).or_default();
            let filter = parse(&r.filter, &mut |n| l.attr(n))?;
            let (mut filter_reads, mut values) = (0, 0);
            let mut found = Vec::new();
            reads(&r.filter, &mut |name, presence| found.push((name.to_owned(), presence)));
            for (name, presence) in found {
                let bit = bit(l.attr(&name))?;
                filter_reads |= bit;
                values |= if presence { 0 } else { bit };
            }
            let mut read = 0;
            for name in &r.reads {
                read |= bit(l.attr(name))?;
            }
            l.presence = (l.presence | (filter_reads & !l.asked)) & !values;
            l.asked |= filter_reads;
            let by_zoom = uses_zoom(&r.filter);
            l.rules.push(Rule { zooms: r.zooms, filter, by_zoom, filter_reads, reads: read });
        }
        for k in &keep.ids {
            let l = layers.entry(k.layer.clone()).or_default();
            let filter = parse(&k.filter, &mut |n| l.attr(n))?;
            let near = k.near.as_ref().map(|e| parse(e, &mut |n| l.attr(n))).transpose()?;
            let by_zoom = uses_zoom(&k.filter) || k.near.as_ref().is_some_and(uses_zoom);
            l.ids.push(Ids { zooms: k.zooms, filter, by_zoom, near });
        }
        for l in layers.values() {
            for i in 0..l.index.len() {
                bit(i)?;
            }
        }
        Ok(Self { layers, deepest: keep.deepest })
    }

    /// The archive's metadata, with what it says of its layers cut to what is left, and what
    /// made it so.
    fn metadata(&self, json: &[u8], recipe: &str, leave_out: Option<&leave_out::Rule>) -> Result<Vec<u8>> {
        let mut meta: serde_json::Value = serde_json::from_slice(json)?;
        if let Some(layers) = meta.get_mut("vector_layers").and_then(|l| l.as_array_mut()) {
            let rules = |l: &serde_json::Value| self.layers.get(l["id"].as_str().unwrap_or(""));
            layers.retain(|l| rules(l).is_some());
            for l in layers {
                let names = rules(l).map(|r| &r.index);
                if let Some(fields) = l.get_mut("fields").and_then(|f| f.as_object_mut()) {
                    fields.retain(|name, _| names.is_some_and(|keys| keys.contains_key(name)));
                }
            }
        }
        meta["openwebmap:slim"] = recipe.into();
        if let Some(rule) = leave_out {
            meta[leave_out::KEY] = rule.text.as_str().into();
        }
        Ok(serde_json::to_vec(&meta)?)
    }

    /// The tile without what nobody reads (both unpacked).
    pub fn slim(&self, z: u8, tile: &[u8], memory: &mut Memory) -> Result<Vec<u8>> {
        let mut out = Vec::with_capacity(tile.len());
        for layer in mvt::read(tile)? {
            if let Some(rules) = self.layers.get(layer.name) {
                self.slim_layer(z, &layer, rules, memory, &mut out)
                    .map_err(|e| format!("layer {}: {e}", layer.name))?;
            }
        }
        Ok(out)
    }

    fn slim_layer(
        &self,
        z: u8,
        layer: &mvt::Layer,
        rules: &LayerRules,
        memory: &mut Memory,
        out: &mut Vec<u8>,
    ) -> Result<()> {
        let keys: Vec<Option<usize>> = layer.keys.iter().map(|k| rules.index.get(*k).copied()).collect();
        let values = layer.values.iter().map(|v| mvt::value(v)).collect::<Result<Vec<_>>>()?;
        let mut attrs: Vec<Option<Value>> = vec![None; rules.index.len()];
        let mut tags: Vec<(usize, usize)> = Vec::new();
        // what stays: the features, their tags one after the other, and how often each is used
        let mut kept: Vec<(&mvt::Feature, usize)> = Vec::new();
        let mut ids: Vec<Id> = Vec::new();
        let mut kept_tags: Vec<(usize, usize)> = Vec::new();
        let (mut key_uses, mut value_uses) = (vec![0u32; keys.len()], vec![0u32; values.len()]);
        for f in &layer.features {
            attrs.fill(None);
            tags.clear();
            let mut p = Proto::new(f.tags);
            while !p.is_empty() {
                let (k, v) = (p.varint()? as usize, p.varint()? as usize);
                if k >= keys.len() || v >= values.len() {
                    return Err("a tag beyond the layer's tables".into());
                }
                if let Some(attr) = keys[k] {
                    attrs[attr] = Some(values[v]);
                    tags.push((k, v));
                }
            }
            let Some(stay) = self.remembered(z, layer.name, rules, f.kind, &attrs, memory) else {
                continue;
            };
            for &(k, v) in &tags {
                if keys[k].is_some_and(|attr| stay >> attr & 1 == 1) {
                    kept_tags.push((k, v));
                    key_uses[k] += 1;
                    value_uses[v] += 1;
                }
            }
            kept.push((f, kept_tags.len()));
            ids.push(self.id(z, rules, f, &attrs));
        }
        if kept.is_empty() {
            return Ok(());
        }
        drop_ids(layer.extent, &kept, &mut ids)?;
        // the most used first: they get the one-byte indexes
        let (key_order, key_at) = by_use(&key_uses);
        let (value_order, value_at) = by_use(&value_uses);

        let mut l = Vec::new();
        mvt::put_number(&mut l, 15, layer.version);
        mvt::put_bytes(&mut l, 1, layer.name.as_bytes());
        let (mut from, mut feature, mut packed) = (0, Vec::new(), Vec::new());
        for ((f, to), id) in kept.into_iter().zip(ids) {
            feature.clear();
            packed.clear();
            if let Id::Read(id) | Id::ReadNear(id) = id {
                mvt::put_number(&mut feature, 1, id);
            }
            let own = &mut kept_tags[from..to];
            own.sort_unstable_by_key(|&(k, _)| key_at[k]);
            for &mut (k, v) in own {
                crate::varint::put(&mut packed, key_at[k] as u64);
                crate::varint::put(&mut packed, value_at[v] as u64);
            }
            if !packed.is_empty() {
                mvt::put_bytes(&mut feature, 2, &packed);
            }
            mvt::put_number(&mut feature, 3, f.kind);
            mvt::put_bytes(&mut feature, 4, f.geometry);
            mvt::put_bytes(&mut l, 2, &feature);
            from = to;
        }
        key_order.iter().for_each(|&k| mvt::put_bytes(&mut l, 3, layer.keys[k].as_bytes()));
        value_order.iter().for_each(|&v| mvt::put_bytes(&mut l, 4, layer.values[v]));
        mvt::put_number(&mut l, 5, layer.extent);
        mvt::put_bytes(out, 3, &l);
        Ok(())
    }

    fn id(&self, z: u8, rules: &LayerRules, f: &mvt::Feature, attrs: &[Option<Value>]) -> Id {
        let Some(id) = f.id else { return Id::None };
        let mut answer = Id::None;
        for ids in &rules.ids {
            for zoom in self.zooms(z, ids.zooms, ids.by_zoom) {
                let subject = Subject { zoom: f64::from(zoom), kind: f.kind, attrs };
                if ids.filter.takes(&subject) != Some(false) {
                    match &ids.near {
                        Some(near) if near.takes(&subject) == Some(false) => answer = Id::ReadNear(id),
                        _ => return Id::Read(id),
                    }
                }
            }
        }
        answer
    }

    /// Deeper zooms can use the same tile. A filter that ignores zoom only needs one evaluation.
    fn zooms(&self, z: u8, (from, to): (u8, u8), by_zoom: bool) -> impl Iterator<Item = u8> {
        let end = if self.deepest.contains(&z) { LAST_ZOOM } else { z + 1 };
        (from.max(z)..to.min(end)).take(if by_zoom { usize::MAX } else { 1 })
    }

    fn remembered(
        &self,
        z: u8,
        name: &str,
        rules: &LayerRules,
        kind: u64,
        attrs: &[Option<Value>],
        memory: &mut Memory,
    ) -> Option<Attrs> {
        let key = &mut memory.key;
        key.clear();
        key.extend([z, kind as u8]);
        key.extend(name.as_bytes());
        for (i, v) in attrs.iter().enumerate().filter(|(i, _)| rules.asked >> i & 1 == 1) {
            match v {
                None => key.push(0),
                Some(_) if rules.presence >> i & 1 == 1 => key.push(1),
                Some(Value::Bool(b)) => key.push(2 + u8::from(*b)),
                Some(Value::Num(n)) => {
                    key.push(4);
                    key.extend(n.to_le_bytes());
                }
                Some(Value::Str(s)) => {
                    key.push(5);
                    key.extend((s.len() as u32).to_le_bytes());
                    key.extend(s.as_bytes());
                }
            }
        }
        if let Some(&stay) = memory.seen.get(key.as_slice()) {
            return stay;
        }
        let stay = self.stays(z, rules, kind, attrs);
        // house numbers and road numbers are read by value: forget them now and then
        if memory.seen.len() >= 1 << 18 {
            memory.seen.clear();
        }
        memory.seen.insert(memory.key.clone(), stay);
        stay
    }

    /// Which attributes of a feature stay; `None`: not even the feature.
    fn stays(&self, z: u8, rules: &LayerRules, kind: u64, attrs: &[Option<Value>]) -> Option<Attrs> {
        let mut asked = Vec::new();
        let (mut stay, mut taken) = (0, false);
        for r in &rules.rules {
            for zoom in self.zooms(z, r.zooms, r.by_zoom) {
                let zoom = f64::from(zoom);
                let answer = r.filter.takes(&Subject { zoom, kind, attrs });
                if answer != Some(false) {
                    taken = true;
                    stay |= r.reads;
                }
                if answer.is_none() {
                    // no asking again: it gets everything it reads
                    stay |= r.filter_reads;
                } else {
                    asked.push((r, zoom, answer));
                }
            }
        }
        if !taken {
            return None;
        }
        loop {
            let cut: Vec<_> =
                attrs.iter().enumerate().map(|(i, v)| v.filter(|_| stay >> i & 1 == 1)).collect();
            let mut more = stay;
            for (r, zoom, answer) in &asked {
                if r.filter.takes(&Subject { zoom: *zoom, kind, attrs: &cut }) != *answer {
                    more |= r.filter_reads;
                }
            }
            if more == stay {
                return Some(stay);
            }
            stay = more;
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Id {
    None,
    Read(u64),
    /// Read only if the feature touches an `Id::Read`.
    ReadNear(u64),
}

/// Tiles carry what lies up to this far outside of them, of 4096.
const BUFFER: i64 = 64;

/// Ids are a tenth of a town's tile: seven bytes each that gzip can do nothing with. Takes away
/// those of `Id::ReadNear` that touch no `Id::Read`. What reaches the edge, or so near it that
/// the next tile has a copy, keeps its id: it may touch one over there.
fn drop_ids(extent: u64, kept: &[(&mvt::Feature, usize)], ids: &mut [Id]) -> Result<()> {
    if !ids.iter().any(|id| matches!(id, Id::ReadNear(_))) {
        return Ok(());
    }
    let mut boxes = Vec::with_capacity(ids.len());
    for (id, (f, _)) in ids.iter().zip(kept) {
        boxes.push(if *id == Id::None { None } else { mvt::bounds(f.geometry)? });
    }
    let read: Vec<_> =
        ids.iter().zip(&boxes).filter_map(|(id, b)| b.filter(|_| matches!(id, Id::Read(_)))).collect();
    let buffer = BUFFER * extent as i64 / 4096;
    let inside = buffer + 1..extent as i64 - buffer;
    for (id, bounds) in ids.iter_mut().zip(boxes) {
        let (Id::ReadNear(_), Some(b)) = (*id, bounds) else { continue };
        let near = |r: &[i64; 4]| r[0] <= b[2] && b[0] <= r[2] && r[1] <= b[3] && b[1] <= r[3];
        if b.iter().all(|v| inside.contains(v)) && !read.iter().any(near) {
            *id = Id::None;
        }
    }
    Ok(())
}

fn bit(attr: usize) -> Result<Attrs> {
    if attr >= Attrs::BITS as usize {
        return Err(format!("more than {} attributes of one layer are read", Attrs::BITS).into());
    }
    Ok(1 << attr)
}

/// The used indexes, most used first, and where each index went.
fn by_use(uses: &[u32]) -> (Vec<usize>, Vec<usize>) {
    let mut order: Vec<usize> = (0..uses.len()).filter(|&i| uses[i] > 0).collect();
    order.sort_by_key(|&i| std::cmp::Reverse(uses[i]));
    let mut at = vec![0; uses.len()];
    order.iter().enumerate().for_each(|(to, &from)| at[from] = to);
    (order, at)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mvt::{put_bytes, put_number};
    use serde_json::json;

    const POINT: u64 = 1;
    const POLYGON: u64 = 3;

    /// A square of 10 with its corner at `x`, `y`.
    fn square(x: i64, y: i64) -> Vec<u8> {
        let mut g = Vec::new();
        for v in [9, zigzag(x), zigzag(y), 3 << 3 | 2, 20, 0, 0, 20, 19, 0, 15] {
            crate::varint::put(&mut g, v);
        }
        g
    }
    fn zigzag(v: i64) -> u64 {
        ((v << 1) ^ (v >> 63)) as u64
    }

    type Attrs = &'static [(&'static str, &'static str)];

    fn layer(name: &str, features: &[(u64, u64, Attrs, Vec<u8>)]) -> Vec<u8> {
        let mut keys: Vec<&str> = Vec::new();
        let mut values: Vec<&str> = Vec::new();
        let mut l = Vec::new();
        put_number(&mut l, 15, 2);
        put_bytes(&mut l, 1, name.as_bytes());
        for (id, kind, attrs, geometry) in features {
            let (mut f, mut tags) = (Vec::new(), Vec::new());
            for (k, v) in *attrs {
                for (table, text) in [(&mut keys, k), (&mut values, v)] {
                    let at = table.iter().position(|t| t == text).unwrap_or_else(|| {
                        table.push(text);
                        table.len() - 1
                    });
                    crate::varint::put(&mut tags, at as u64);
                }
            }
            put_number(&mut f, 1, *id);
            put_bytes(&mut f, 2, &tags);
            put_number(&mut f, 3, *kind);
            put_bytes(&mut f, 4, geometry);
            put_bytes(&mut l, 2, &f);
        }
        keys.iter().for_each(|k| put_bytes(&mut l, 3, k.as_bytes()));
        for v in values {
            let mut value = Vec::new();
            put_bytes(&mut value, 1, v.as_bytes());
            put_bytes(&mut l, 4, &value);
        }
        put_number(&mut l, 5, 4096);
        let mut tile = Vec::new();
        put_bytes(&mut tile, 3, &l);
        tile
    }

    /// A tile as one line per feature: layer, id, attributes.
    fn told(tile: &[u8]) -> Vec<String> {
        let mut lines = Vec::new();
        for l in mvt::read(tile).unwrap() {
            for f in &l.features {
                let mut line = format!("{} {}", l.name, f.id.map_or("-".into(), |id| id.to_string()));
                let mut attrs = Vec::new();
                let mut p = Proto::new(f.tags);
                while !p.is_empty() {
                    let (k, v) = (p.varint().unwrap() as usize, p.varint().unwrap() as usize);
                    let Value::Str(v) = mvt::value(l.values[v]).unwrap() else { panic!("a text") };
                    attrs.push(format!(" {}={v}", l.keys[k]));
                }
                attrs.sort();
                line.extend(attrs);
                lines.push(line);
            }
        }
        lines
    }

    fn slim(keep: serde_json::Value, z: u8, tile: &[u8]) -> Vec<u8> {
        Slimmer::new(&keep.to_string()).unwrap().slim(z, tile, &mut Memory::default()).unwrap()
    }

    #[test]
    fn keeps_what_a_rule_takes_with_what_it_reads() {
        let keep = json!({"deepest": [14, 15], "ids": [], "rules": [
            {"layer": "pois", "zooms": [12, 24], "reads": ["name"],
             "filter": ["in", ["get", "kind"], ["literal", ["cafe", "bar"]]]},
            // asks further in than the tile's own zoom, where only the deepest are still drawn
            {"layer": "pois", "zooms": [12, 24], "reads": [],
             "filter": ["all", ["==", ["get", "kind"], "bench"], [">=", ["zoom"], 17]]},
        ]});
        let tile = [
            layer(
                "pois",
                &[
                    (1, POINT, &[("kind", "cafe"), ("name", "Zoë"), ("wikidata", "Q1")], square(5, 5)),
                    (2, POINT, &[("kind", "bench"), ("name", "a bench")], square(6, 6)),
                    (3, POINT, &[("kind", "tree")], square(7, 7)),
                    (4, POINT, &[("kind", "bar")], square(8, 8)),
                ],
            ),
            layer("transit", &[(5, POINT, &[("kind", "stop")], square(9, 9))]),
        ]
        .concat();
        let out = slim(keep.clone(), 14, &tile);
        assert_eq!(told(&out), ["pois - kind=cafe name=Zoë", "pois - kind=bench", "pois - kind=bar"]);
        let shapes: Vec<_> =
            mvt::read(&out).unwrap()[0].features.iter().map(|f| f.geometry.to_vec()).collect();
        assert_eq!(shapes, [square(5, 5), square(6, 6), square(8, 8)]);
        assert_eq!(told(&slim(keep.clone(), 13, &tile)), ["pois - kind=cafe name=Zoë", "pois - kind=bar"]);
        assert!(slim(keep, 11, &tile).is_empty());
    }

    #[test]
    fn keeps_an_attribute_whose_absence_another_filter_asks_for() {
        let keep = json!({"deepest": [], "ids": [], "rules": [
            {"layer": "roads", "zooms": [0, 24], "reads": [], "filter": ["has", "ref"]},
            {"layer": "roads", "zooms": [0, 24], "reads": [], "filter": ["!", ["has", "is_tunnel"]]},
            {"layer": "roads", "zooms": [0, 24], "reads": ["name"], "filter": ["all", ["maybe"], ["has", "sign"]]},
        ]});
        let tile = layer(
            "roads",
            &[
                (1, 2, &[("ref", "A 3"), ("is_tunnel", "yes"), ("name", "n")], square(0, 0)),
                (2, 2, &[("ref", "A 4"), ("name", "n")], square(0, 0)),
                // nobody can say whether the last rule takes it: it gets all that one reads
                (3, 2, &[("sign", "x"), ("is_tunnel", "yes"), ("name", "n")], square(0, 0)),
                (4, 2, &[("is_tunnel", "yes"), ("name", "n")], square(0, 0)),
            ],
        );
        let out = told(&slim(keep, 9, &tile));
        assert_eq!(
            out,
            ["roads - is_tunnel=yes ref=A 3", "roads - ref=A 4", "roads - is_tunnel=yes name=n sign=x"]
        );
    }

    #[test]
    fn keeps_the_ids_that_are_read() {
        let keep = json!({"deepest": [], "rules": [
            {"layer": "buildings", "zooms": [0, 24], "reads": ["kind"], "filter": true},
        ], "ids": [{"layer": "buildings", "zooms": [14, 24], "filter": ["==", ["geometry-type"], "Polygon"],
                    "near": ["==", ["get", "kind"], "building_part"]}]});
        let tile = layer(
            "buildings",
            &[
                (1, POLYGON, &[("kind", "building")], square(1000, 1000)),
                (2, POLYGON, &[("kind", "building_part")], square(1005, 1005)),
                // on its own; next to the tile's edge; over it
                (3, POLYGON, &[("kind", "building")], square(1020, 1000)),
                (4, POLYGON, &[("kind", "building")], square(60, 1000)),
                (5, POLYGON, &[("kind", "building")], square(1000, 4090)),
                // an address
                (6, POINT, &[("kind", "address")], square(1005, 1005)),
            ],
        );
        let ids = |z| -> Vec<_> {
            mvt::read(&slim(keep.clone(), z, &tile)).unwrap()[0].features.iter().map(|f| f.id).collect()
        };
        assert_eq!(ids(14), [Some(1), Some(2), None, Some(4), Some(5), None]);
        assert_eq!(ids(13), [None; 6]);

        // A deeper display zoom can change either the filter or the proximity rule.
        for rule in ["filter", "near"] {
            let mut overzoom = keep.clone();
            overzoom["deepest"] = json!([14]);
            overzoom["ids"][0]["near"] = json!(true);
            overzoom["ids"][0][rule] = json!([">=", ["zoom"], 16]);
            let bytes = slim(overzoom, 14, &tile);
            assert_eq!(mvt::read(&bytes).unwrap()[0].features[2].id, Some(3));
        }
    }

    /// An operator `filter.rs` doesn't know makes the tool keep more than it should.
    #[test]
    fn understands_every_rule_of_the_keep_list() {
        let text = include_str!("../keep.json");
        Slimmer::new(text).unwrap();
        let keep: Keep = serde_json::from_str(text).unwrap();
        for r in keep.rules {
            let known = format!("{:?}", parse(&r.filter, &mut |_| 0).unwrap());
            let open = r.filter.to_string().contains(r#"["maybe"]"#);
            assert_eq!(known.contains("Maybe"), open, "{}", r.filter);
        }
    }
}
