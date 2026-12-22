//! Photon's GeoJSON output (GeoJsonFormatter): a FeatureCollection whose features carry
//! osm_type, osm_id, osm_key, osm_value, type, housenumber, name, local_name, street, locality, district,
//! city, county, state, country, postcode, countrycode, extra, extent.

use serde_json::{Map, Value, json};

use crate::dump::Names;
use crate::engine::Engine;
use crate::search::{Hit, Target, localized};
use crate::store::{self, Info};

fn put(m: &mut Map<String, Value>, k: &str, v: Option<&String>) {
    if let Some(v) = v {
        m.insert(k.to_string(), Value::String(v.clone()));
    }
}

fn address(
    e: &Engine,
    m: &mut Map<String, Value>,
    info: &Info,
    street: Option<&Names>,
    lang: &str,
    own: (Option<Names>, Option<Names>),
) {
    put(m, "street", street.and_then(|s| localized(s, lang, false)));
    // a house's own locality and district win over its street's
    let has_own = own.0.is_some() || own.1.is_some();
    let mut own = [own.0, own.1];
    for (i, k) in ["locality", "district", "city", "county", "state"].iter().enumerate() {
        let names = if i < 2 && has_own { own[i].take() } else { e.part(info.a[i]) };
        if let Some(names) = names {
            put(m, k, localized(&names, lang, false));
        }
    }
    if let Some(c) = e.meta.countries.get(&info.cc.to_lowercase()) {
        put(m, "country", localized(c, lang, false));
    }
}

fn osm(m: &mut Map<String, Value>, o: &str) {
    if let (Some(t), Ok(id)) = (o.get(..1), o.get(1..).unwrap_or("").parse::<u64>()) {
        m.insert("osm_type".into(), json!(t));
        m.insert("osm_id".into(), json!(id));
    }
}

pub fn feature(e: &Engine, h: &Hit, lang: &str) -> Value {
    let mut m = Map::new();
    match h.target {
        Target::Doc(id) => {
            let Some(d) = e.doc(id) else { return Value::Null };
            let Some(info) = e.info(&d) else { return Value::Null };
            osm(&mut m, &info.o);
            m.insert("osm_key".into(), json!(info.k));
            m.insert("osm_value".into(), json!(info.v));
            m.insert("type".into(), json!(store::kind_name(d.kind)));
            put(&mut m, "housenumber", info.hn.as_ref());
            let name = localized(&info.n, lang, true);
            put(&mut m, "name", name);
            // Only the default name on the same object. The display fallback can include old names.
            let local = info.n.get("default");
            if local != name {
                put(&mut m, "local_name", local);
            }
            address(e, &mut m, &info, info.s.as_ref(), lang, (None, None));
            put(&mut m, "postcode", info.pc.as_ref());
            m.insert("countrycode".into(), json!(info.cc));
            if !info.x.is_empty() {
                m.insert("extra".into(), json!(info.x));
            }
            if let Some(x) = info.e {
                m.insert("extent".into(), json!(x));
            }
        }
        Target::Hn(i) => {
            let Some(hn) = e.hn(i) else { return Value::Null };
            // the house number of a named place (a shop at "Alexanderplatz 1"): that place
            if let Some(doc) = store::hn_doc(hn.osm) {
                return feature(e, &Hit { target: Target::Doc(doc), ..h.clone() }, lang);
            }
            let Some(d) = e.doc(hn.street) else { return Value::Null };
            let Some(info) = e.info(&d) else { return Value::Null };
            if let Some((t, id)) = store::dec_osm(hn.osm) {
                m.insert("osm_type".into(), json!(t));
                m.insert("osm_id".into(), json!(id));
            }
            m.insert("osm_key".into(), json!("place"));
            m.insert("osm_value".into(), json!("house"));
            m.insert("type".into(), json!("house"));
            m.insert("housenumber".into(), json!(e.hn_text(&hn)));
            address(e, &mut m, &info, Some(&info.n), lang, e.hn_parts(i));
            let pc = e.string(hn.postcode).map(str::to_string).or(info.pc.clone());
            put(&mut m, "postcode", pc.as_ref());
            m.insert("countrycode".into(), json!(info.cc));
        }
    }
    if let Some(d) = &h.debug {
        m.insert("_debug".into(), json!(d));
    }
    json!({
        "type": "Feature",
        "properties": Value::Object(m),
        "geometry": { "type": "Point", "coordinates": [h.lon, h.lat] },
    })
}

pub fn collection(e: &Engine, hits: &[Hit], lang: &str) -> String {
    collection_value(e, hits, lang).to_string()
}

pub fn collection_value(e: &Engine, hits: &[Hit], lang: &str) -> Value {
    let features: Vec<Value> = hits.iter().map(|h| feature(e, h, lang)).filter(|f| !f.is_null()).collect();
    json!({ "type": "FeatureCollection", "features": features })
}
