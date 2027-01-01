//! Photon's GeoJSON output (GeoJsonFormatter): a FeatureCollection whose features carry
//! osm_type, osm_id, osm_key, osm_value, type, housenumber, name, local_name, street, locality, district,
//! city, county, state, country, postcode, countrycode, extra, extent. Ours beside Photon's:
//! street_names, other_names.

use serde_json::{Map, Value, json};

use crate::index::{Answer, Index, Stop};
use crate::json;
use crate::model::{self, Info, Names};
use crate::search::{Hit, Target, localized};

fn put(m: &mut Map<String, Value>, k: &str, v: Option<&String>) {
    if let Some(v) = v {
        m.insert(k.to_string(), Value::String(v.clone()));
    }
}

fn texts(list: Vec<&str>) -> Value {
    Value::Array(list.into_iter().map(Value::from).collect())
}

/// An address's street in the other languages (not its former names): the apps put the house whose
/// address was typed first, and people type the name on the sign.
fn street_names(m: &mut Map<String, Value>, street: Option<&Names>, lang: &str) {
    let Some(names) = street else { return };
    let shown = localized(names, lang, false).map(|s| s.as_str());
    let mut others: Vec<&str> = names
        .iter()
        .filter(|(k, _)| *k != "old")
        .flat_map(|(_, n)| n.split(';'))
        .map(str::trim)
        .filter(|n| !n.is_empty() && Some(*n) != shown)
        .collect();
    crate::sort::sort(&mut others);
    others.dedup();
    if !others.is_empty() {
        m.insert("street_names".into(), texts(others));
    }
}

/// A place's abbreviations and official names: the apps put what is called as typed first, and
/// "KaDeWe" isn't in "Kaufhaus des Westens".
fn other_names(m: &mut Map<String, Value>, names: &Names) {
    let list: Vec<&str> =
        ["short", "official"].into_iter().filter_map(|k| names.get(k)).flat_map(|n| n.split(';')).collect();
    if !list.is_empty() {
        m.insert("other_names".into(), texts(list));
    }
}

fn address(
    e: &dyn Index,
    m: &mut Map<String, Value>,
    info: &Info,
    street: Option<&Names>,
    lang: &str,
    own: (Option<Names>, Option<Names>),
) -> Answer<()> {
    put(m, "street", street.and_then(|s| localized(s, lang, false)));
    // a house's own locality and district win over its street's
    let has_own = own.0.is_some() || own.1.is_some();
    let mut own = [own.0, own.1];
    for (i, k) in ["locality", "district", "city", "county", "state"].iter().enumerate() {
        let names = if i < 2 && has_own { own[i].take() } else { e.part(info.a[i])? };
        if let Some(names) = names {
            put(m, k, localized(&names, lang, false));
        }
    }
    if let Some(c) = e.country_names(&info.cc.to_lowercase()) {
        put(m, "country", localized(c, lang, false));
    }
    Ok(())
}

fn osm(m: &mut Map<String, Value>, o: &str) {
    if let (Some(t), Ok(id)) = (o.get(..1), o.get(1..).unwrap_or("").parse::<u64>()) {
        m.insert("osm_type".into(), json!(t));
        m.insert("osm_id".into(), json!(id));
    }
}

pub fn feature(e: &dyn Index, h: &Hit, lang: &str) -> Answer<Value> {
    let mut m = Map::new();
    match h.target {
        Target::Doc(id) => {
            let Some(d) = e.doc(id)? else { return Ok(Value::Null) };
            let Some(mut info) = e.info(id)? else { return Ok(Value::Null) };
            if e.shows_details() {
                info.x.extend(e.details(id)?);
            } else if info.o.is_empty() {
                // its id is one of the details (Overture's): until they are there this tells it apart
                // from others at the same point. Only for this index, so not to be saved
                m.insert("pack_id".into(), json!(id));
            }
            osm(&mut m, &info.o);
            m.insert("osm_key".into(), json!(info.k));
            m.insert("osm_value".into(), json!(info.v));
            m.insert("type".into(), json!(model::kind_name(d.kind)));
            put(&mut m, "housenumber", info.hn.as_ref());
            let name = localized(&info.n, lang, true);
            put(&mut m, "name", name);
            // Only the default name on the same object. The display fallback can include old names.
            let local = info.n.get("default");
            if local != name {
                put(&mut m, "local_name", local);
            }
            other_names(&mut m, &info.n);
            address(e, &mut m, &info, info.s.as_ref(), lang, (None, None))?;
            if info.hn.is_some() {
                street_names(&mut m, info.s.as_ref(), lang);
            }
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
            let Some(house) = e.house(i)? else { return Ok(Value::Null) };
            // the house number of a named place (a shop at "Alexanderplatz 1"): that place
            if let Some(doc) = model::hn_doc(house.osm) {
                return feature(e, &Hit { target: Target::Doc(doc), ..h.clone() }, lang);
            }
            let Some(info) = e.info(house.street)? else { return Ok(Value::Null) };
            if let Some((t, id)) = model::dec_osm(house.osm) {
                m.insert("osm_type".into(), json!(t));
                m.insert("osm_id".into(), json!(id));
            }
            m.insert("osm_key".into(), json!("place"));
            m.insert("osm_value".into(), json!("house"));
            m.insert("type".into(), json!("house"));
            m.insert("housenumber".into(), json!(house.number));
            address(e, &mut m, &info, Some(&info.n), lang, e.house_parts(i)?)?;
            street_names(&mut m, Some(&info.n), lang);
            put(&mut m, "postcode", house.postcode.as_ref().or(info.pc.as_ref()));
            m.insert("countrycode".into(), json!(info.cc));
        }
    }
    if let Some(d) = &h.debug {
        m.insert("_debug".into(), json!(d));
    }
    Ok(json!({
        "type": "Feature",
        "properties": Value::Object(m),
        "geometry": { "type": "Point", "coordinates": [h.lon, h.lat] },
    }))
}

pub fn collection(e: &dyn Index, hits: &[Hit], lang: &str) -> Answer<String> {
    Ok(json::write(&collection_value(e, hits, lang)?))
}

pub fn collection_value(e: &dyn Index, hits: &[Hit], lang: &str) -> Answer<Value> {
    let mut features = Vec::with_capacity(hits.len());
    let mut missing = false;
    for h in hits {
        match feature(e, h, lang) {
            Ok(Value::Null) => {}
            Ok(f) => features.push(f),
            Err(Stop::Miss) => missing = true,
            Err(stop) => return Err(stop),
        }
    }
    if missing {
        return Err(Stop::Miss);
    }
    Ok(json!({ "type": "FeatureCollection", "features": features }))
}
