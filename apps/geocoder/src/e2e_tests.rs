//! End to end: build an index from a small dump (testdata/fixture.jsonl), open it and query
//! it through the same handlers the server uses.

use std::fs;
use std::path::PathBuf;

use serde_json::Value;

use owm_search::index::{Ask, Filter, Need, Part};
use crate::offline::{HN_NAMED, HN_PLACE};
use crate::{ahead, build, engine::Engine, server};

const FIXTURE: &str = include_str!("../testdata/fixture.jsonl");

struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> TempDir {
        let d = std::env::temp_dir().join(format!("geocoder-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        TempDir(d)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn options(dir: &TempDir) -> build::Options {
    build::Options {
        out: dir.0.join("index"),
        tmp: dir.0.join("tmp"),
        mem_mb: 256,
        threads: 2,
        languages: vec!["de".into(), "nl".into(), "en".into(), "fr".into()],
        place_languages: Vec::new(),
        extra_tags: Vec::new(),
        max_bad_ratio: 0.001,
        names: None,
        facilities: None,
    }
}

fn features(e: &Engine, query: &str, reverse: bool) -> Vec<Value> {
    let out = if reverse { server::handle_reverse(e, query) } else { server::handle_search(e, query) };
    if !reverse {
        let cold = ahead::tests::search_cold(e, query).ok();
        assert_eq!(cold, out.as_ref().ok().cloned(), "{query}: another answer when read from the disk");
    }
    let v: Value = serde_json::from_str(&out.unwrap_or_else(|err| panic!("{query}: {err}"))).unwrap();
    v["features"].as_array().cloned().unwrap_or_default()
}

fn first(e: &Engine, query: &str, reverse: bool) -> Value {
    features(e, query, reverse).into_iter().next().unwrap_or_else(|| panic!("{query}: no result"))["properties"]
        .clone()
}

#[test]
fn builds_and_answers_queries() {
    let dir = TempDir::new("e2e");
    let opts = options(&dir);
    build::build(FIXTURE.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();

    // The import checks the final index, including merged streets and houses of named places.
    let m = &e.meta;
    assert_eq!(m.country_docs.iter().sum::<u64>(), m.docs);
    assert_eq!(m.country_housenumbers.iter().sum::<u64>(), m.housenumbers);
    let be = m.country_codes.iter().position(|c| c == "be").unwrap();
    assert_eq!((m.country_docs[be], m.country_housenumbers[be]), (3, 0));

    let p = first(&e, "q=K%C3%B6ln", false);
    assert_eq!((p["osm_type"].as_str(), p["osm_id"].as_u64()), (Some("R"), Some(62578)));
    assert!(p.get("local_name").is_none());
    let translated = first(&e, "q=Cologne&lang=en", false);
    assert_eq!(translated["name"], "Cologne");
    assert_eq!(translated["local_name"], "Köln");
    assert_eq!(first(&e, "q=berlin", false)["osm_id"], 62422);

    // house numbers, by city
    let p = first(&e, "q=Hauptstra%C3%9Fe+3+K%C3%B6ln", false);
    assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(1002), Some("3")));
    assert_eq!(p["city"], "Köln");
    assert_eq!(first(&e, "q=Hauptstrasse+3,+Berlin", false)["osm_id"], 2001);

    // the house number of a named place is that place (one result, with its name)
    let all = features(&e, "q=Hauptstra%C3%9Fe+5+K%C3%B6ln", false);
    let p = &all[0]["properties"];
    assert_eq!((p["osm_id"].as_u64(), p["name"].as_str()), (Some(42), Some("Café Krone")));
    assert_eq!(all.iter().filter(|f| f["properties"]["osm_id"] == 42).count(), 1);
    assert_eq!(first(&e, "q=Cafe+Krone", false)["housenumber"], "5");
    // … also an unnamed shop
    let p = first(&e, "q=Hauptstra%C3%9Fe+7+K%C3%B6ln", false);
    assert_eq!((p["osm_id"].as_u64(), p["osm_key"].as_str()), (Some(43), Some("shop")));

    // the two touching ways of the street in Köln are one result
    let streets = features(&e, "q=Hauptstra%C3%9Fe&layer=street", false);
    let cities: Vec<&str> = streets.iter().filter_map(|f| f["properties"]["city"].as_str()).collect();
    assert_eq!(cities.iter().filter(|c| **c == "Köln").count(), 1, "{cities:?}");
    assert_eq!(cities.iter().filter(|c| **c == "Berlin").count(), 1, "{cities:?}");

    // a street typed as one word is found written apart too: after the same name as typed,
    // before a name that only contains it
    let ids = |q: &str| -> Vec<u64> {
        features(&e, q, false).iter().filter_map(|f| f["properties"]["osm_id"].as_u64()).collect()
    };
    assert_eq!(ids("q=rastatterstra%C3%9Fe"), vec![301, 300, 3002]);
    assert_eq!(ids("q=rastatterstra%C3%9Fe+"), vec![301, 300, 3002]);
    assert!(ids("q=Rastatterstr").contains(&300));
    let p = first(&e, "q=Rastatterstra%C3%9Fe+7", false);
    assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(3001), Some("7")));
    // … also abbreviated, when nothing matches as typed
    let p = first(&e, "q=Rastatterstr.+7", false);
    assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(3001), Some("7")));
    // the words written apart next to each other: "Hermann-Müller-Würtz-Straße" is no
    // "Müller Straße"
    let muller = ids("q=M%C3%BCllerstra%C3%9Fe");
    assert!(muller[0] == 302 && !muller.contains(&303), "{muller:?}");
    // … and a complete street word a whole word (the last word, being typed, is a prefix): no
    // "Müller Straßenbahn" for "Müllerstraße Karlsruhe"
    assert_eq!(ids("q=M%C3%BCllerstra%C3%9Fe+Karlsruhe"), vec![302]);
    assert_eq!(ids("q=M%C3%BCllerstr.+Karlsruhe"), vec![302]);
    // it has no house numbers
    assert_eq!(ids("q=M%C3%BCllerstra%C3%9Fe+10+Karlsruhe"), vec![302]);
    // a comma in the query doesn't put the name written apart before the same name as typed
    assert_eq!(ids("q=rastatterstra%C3%9Fe,")[..2], [301, 300]);
    // written apart, the one-word name isn't found (that would be the reverse split)
    assert_eq!(ids("q=Rastatter+Stra%C3%9Fe")[0], 300);

    // well-known places: a landmark without an importance of its own in the dump, known in
    // several languages (the Atomium), before a work of art of that name nearer to the map; a
    // typo of the landmark's local name corrected by that name, not by its English one
    // ("brandenburgr" → "brandenburger", not "brandenburg"), before the station of that name
    let wide = "&lat=51.3&lon=8.8&zoom=8";
    assert_eq!(ids(&format!("q=atomium{wide}"))[..2], [4003, 4004]);
    assert_eq!(ids(&format!("q=brandenburger+tor&lang=en{wide}"))[..2], [4001, 4002]);
    assert_eq!(ids(&format!("q=brandenburgr+tor&lang=en{wide}"))[..2], [4001, 4002]);
    assert_eq!(ids(&format!("q=brandenburgr+tor&lang=de{wide}"))[..2], [4001, 4002]);
    // a weak match on a wide view ("domm" only in the town of the "Berliner Hütte" in
    // Dommershausen, 170 km from the centre) doesn't stop the typo search for the Berliner Dom
    assert_eq!(ids(&format!("q=berliner+domm{wide}"))[0], 4005);
    // the local name is exact but for a tie: from far away the city "Tournai" (so in German
    // too) before its district, "Dornick" in German, which would otherwise stand for both
    assert_eq!(ids("q=Tournai&lang=de&lat=48.137&lon=11.576&zoom=12")[0], 5001);

    // an airport by its codes in capitals, under its own name; in small letters "ber" is the
    // start of "Berlin" (the apps' airport lookup, filtered to aerodromes, still finds it)
    let p = first(&e, "q=EDDB", false);
    assert_eq!((p["osm_id"].as_u64(), p["name"].as_str()), (Some(859790021), Some("Flughafen Berlin Brandenburg")));
    let ber = ids("q=BER");
    assert_eq!(ber[..2], [859790021, 62422], "{ber:?}");
    assert_eq!(ids("q=ber")[0], 62422);
    assert!(ids("q=eddb").is_empty());
    assert_eq!(ids("q=eddb&osm_tag=aeroway:aerodrome"), vec![859790021]);

    // reverse
    assert_eq!(first(&e, "lat=50.94011&lon=6.94902", true)["osm_id"], 1001);
    let p = first(&e, "lat=50.9401&lon=6.9561&layer=street", true);
    assert_eq!(p["name"], "Hauptstraße");
    assert!(server::handle_reverse(&e, "lat=50.9401&lon=6.951&layer=nonsense").is_err());
    assert!(server::handle_reverse(&e, "lat=91&lon=6.951").is_err());
    // Café Krone is just over 2 km away. Stop at the first sufficient radius,
    // or return the widest one even when it still has only one café.
    let cafes = "lat=50.96&lon=6.951&osm_tag=amenity:cafe&limit=50";
    for (start, minimum, expected) in [(1, 1, 3), (3, 1, 3), (1, 2, 20)] {
        let steps = if start == 1 { "3,8,20" } else { "8,20" };
        let query = format!("{cafes}&radius={start}&radius_steps={steps}&min_results={minimum}");
        let answer: Value = serde_json::from_str(&server::handle_reverse(&e, &query).unwrap()).unwrap();
        assert_eq!(answer["radius_km"].as_f64(), Some(expected as f64));
        let single = features(&e, &format!("{cafes}&radius={expected}"), true);
        assert_eq!(answer["features"], Value::Array(single));
    }
    for steps in ["3,8,20,40", "3,2", "NaN", "51"] {
        assert!(server::handle_reverse(&e, &format!("{cafes}&radius_steps={steps}")).is_err());
    }
    assert!(server::handle_search(&e, "q=").is_err());
}

/// A full global batch can miss a nearby match. A typo must still find it in the local cells.
#[test]
fn local_typo_match_beyond_the_global_limit() {
    let dir = TempDir::new("local-typo");
    let opts = options(&dir);
    let mut dump: Vec<_> = FIXTURE.lines().take(2).map(str::to_owned).collect();
    let local = owm_search::weights::Weights::default().k_global + 1;
    for id in 1..=local {
        let near = id == local;
        let place = serde_json::json!({
            "place_id": id, "object_type": "N", "object_id": id,
            "osm_key": "tourism", "osm_value": "attraction", "categories": ["osm.tourism.attraction"],
            "address_type": "house", "country_code": "de", "name": {"name": "Glockenturm"},
            "importance": if near { 0.01 } else { 0.1 },
            "centroid": if near { [6.958, 50.941] } else { [13.2 + id as f64 * 0.005, 52.52] },
        });
        // Photon writes the record type first (the parser only reads it from the prefix).
        dump.push(format!(r#"{{"type":"Place","content":[{place}]}}"#));
    }
    build::build(dump.join("\n").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let p = first(&e, "q=glocknturm&lat=50.941&lon=6.958&zoom=15", false);
    assert_eq!(p["osm_id"], local);
}

#[test]
fn refuses_bad_input_and_existing_index() {
    let dir = TempDir::new("bad");
    let opts = options(&dir);
    let broken: String = FIXTURE.lines().map(|l| format!("{}\n", &l[..l.len() / 2])).collect();
    assert!(build::build(broken.as_bytes(), &opts).is_err(), "half lines");
    let mut bytes = FIXTURE.as_bytes().to_vec();
    bytes.extend_from_slice(b"{\"type\":\"Place\",\"content\":[{\"name\":{\"name\":\"\xff\"}}]}\n");
    assert!(
        build::build(&bytes[..], &build::Options { out: dir.0.join("x"), ..options(&dir) }).is_err(),
        "not UTF-8"
    );
    build::build(&bytes[..], &build::Options { max_bad_ratio: 0.1, ..options(&dir) }).unwrap();
    assert!(build::build(FIXTURE.as_bytes(), &opts).is_err(), "existing index");
}

#[test]
fn offline_grid_matches_a_full_scan() {
    use crate::offline::{Options, write};
    let dir = TempDir::new("offline-grid");
    let opts = options(&dir);
    // At z12 the meridian at 6.943359375 separates the café from its street centre.
    // The café's number is deliberately absent from the reverse grid. The other point
    // rounds onto the prime meridian in docs.bin from the cell just west of it.
    let dump = FIXTURE
        .replace("[6.951,50.9401]", "[6.94,50.9401]")
        .replace("[13.3889,52.517]", "[-0.00000004,52.517]");
    build::build(dump.as_bytes(), &opts).unwrap();
    let mut e = Engine::open(&opts.out).unwrap();
    assert_eq!(e.meta.offline_zoom, crate::store::OFFLINE_ZOOM);
    let indexed = dir.0.join("indexed.sqlite");
    let scan = dir.0.join("scan.sqlite");
    for (bbox, houses) in [
        ([6.939, 50.94, 6.941, 50.941], 1), // café and street across the cell boundary
        ([6.93, 50.93, 6.96, 50.95], 4),  // same street via both cells, only once
        ([0.0, 52.51, 0.01, 52.52], 0),   // rounded point on the edge
    ] {
        let region = Options { bbox, region: "test".into() };
        let stats = write(&e, &indexed, &region).unwrap();
        assert_eq!(stats.housenumbers, houses);
        e.meta.offline_zoom = 0; // the path for indexes built before the extra terms existed
        write(&e, &scan, &region).unwrap();
        assert!(
            std::fs::read(&indexed).unwrap() == std::fs::read(&scan).unwrap(),
            "different SQLite files for {bbox:?}"
        );
        e.meta.offline_zoom = crate::store::OFFLINE_ZOOM;
    }
}

/// An offline region cut from the fixture's index (offline.rs): only the places in its box, and
/// the tables the Android app reads.
#[test]
fn cuts_an_offline_region() {
    use std::io::Read;
    let dir = TempDir::new("offline");
    let opts = options(&dir);
    build::build(FIXTURE.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let out = dir.0.join("koeln.search.sqlite");
    // Köln's box: Berlin's places stay out
    let stats = crate::offline::write(
        &e,
        &out,
        &crate::offline::Options { bbox: [6.8, 50.85, 7.1, 51.05], region: "koeln".into() },
    )
    .unwrap();
    assert!(stats.docs > 0 && stats.housenumbers > 0, "{stats:?}");
    let db = rusqlite::Connection::open(&out).unwrap();
    let meta = |k: &str| -> String { db.query_row("SELECT v FROM meta WHERE k = ?1", [k], |r| r.get(0)).unwrap() };
    assert_eq!(meta("format"), "2");
    assert_eq!(meta("region"), "koeln");
    assert_eq!(meta("docs"), stats.docs.to_string());
    let page: i64 = db.query_row("PRAGMA page_size", [], |r| r.get(0)).unwrap();
    assert_eq!(page, 65536);

    // the documents, as JSON lines in zlib blocks
    let docs = offline_docs(&db);
    assert_eq!(docs.len() as u64, stats.docs);
    let osm: Vec<&str> = docs.iter().filter_map(|d| d["o"].as_str()).collect();
    assert!(osm.contains(&"R62578"), "{osm:?}");
    assert!(!osm.contains(&"R62422"), "Berlin is outside: {osm:?}");

    // its words: "koln" names Köln, and starts with "ko"; "hauptstrasse" is in addresses
    let count = |sql: &str, w: &str| -> i64 { db.query_row(sql, [w], |r| r.get(0)).unwrap() };
    assert!(count("SELECT count(*) FROM nw WHERE w = ?1", "koln") > 0);
    assert!(count("SELECT count(*) FROM npx WHERE w = ?1", "ko") > 0);
    assert!(count("SELECT count(*) FROM cw WHERE w = ?1", "hauptstrasse") > 0);
    assert!(count("SELECT count(*) FROM cw WHERE w = ?1", "de") > 0, "the country code");
    let rev: i64 = db.query_row("SELECT count(*) FROM rev", [], |r| r.get(0)).unwrap();
    assert!(rev > 0);
    // a box without places is no region
    let sea = crate::offline::Options { bbox: [3.0, 54.0, 3.1, 54.1], region: "sea".into() };
    assert!(crate::offline::write(&e, &dir.0.join("sea.sqlite"), &sea).is_err());

    // a street whose point is outside the box, one of its house numbers inside: in the region
    // (one with other numbers elsewhere, which stay outside)
    let (street, lon, lat) = (0..e.n_docs)
        .filter_map(|id| e.doc(id).map(|d| (id, d)))
        .filter(|(_, d)| d.flags & crate::store::F_HAS_HN != 0)
        .find_map(|(id, d)| {
            let (first, count) = e.info(&d)?.h?;
            let numbers: Vec<_> = (first..first + count as u64).filter_map(|i| e.hn(i)).collect();
            numbers.iter().find_map(|h| {
                let (lon, lat) = (crate::store::dec_coord(h.lon), crate::store::dec_coord(h.lat));
                let far = (lon - crate::store::dec_coord(d.lon)).abs().max((lat - crate::store::dec_coord(d.lat)).abs());
                let others = numbers.iter().any(|o| (o.lon, o.lat) != (h.lon, h.lat));
                (far > 1e-4 && others).then_some((id, lon, lat))
            })
        })
        .expect("a street with house numbers in two places, one away from its point");
    let edge = dir.0.join("edge.sqlite");
    let opts = crate::offline::Options { bbox: [lon - 1e-6, lat - 1e-6, lon + 1e-6, lat + 1e-6], region: "edge".into() };
    let stats = crate::offline::write(&e, &edge, &opts).unwrap();
    assert!(stats.housenumbers > 0, "{stats:?}");
    // of the streets in it, only the numbers in the box (the street goes on outside)
    let [w, s, east, n] = opts.bbox;
    let in_box: u64 = (0..e.n_docs)
        .filter_map(|id| e.doc(id))
        .filter(|d| d.flags & crate::store::F_HAS_HN != 0)
        .filter_map(|d| e.info(&d)?.h)
        .map(|(first, count)| {
            (first..first + count as u64)
                .filter_map(|i| e.hn(i))
                .filter(|h| {
                    let (lon, lat) = (crate::store::dec_coord(h.lon), crate::store::dec_coord(h.lat));
                    lon >= w && lon <= east && lat >= s && lat <= n
                })
                .count() as u64
        })
        .sum();
    assert_eq!(stats.housenumbers, in_box);
    let all = e.info(&e.doc(street).unwrap()).unwrap().h.unwrap().1 as u64;
    assert!(all > stats.housenumbers, "{all} numbers on the street, {} in the box", stats.housenumbers);
    // every record's point in the box (the street's own is outside: one of its numbers there),
    // and the house-number flag only where numbers are
    let db = rusqlite::Connection::open(&edge).unwrap();
    let mut st = db.prepare("SELECT z FROM rec ORDER BY i").unwrap();
    let blobs: Vec<Vec<u8>> = st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
    let mut recs = Vec::new();
    for z in blobs {
        flate2::read::ZlibDecoder::new(&z[..]).read_to_end(&mut recs).unwrap();
    }
    assert!(!recs.is_empty());
    for r in recs.chunks(crate::offline::REC_SIZE) {
        let lon = crate::store::dec_coord(i32::from_le_bytes(r[0..4].try_into().unwrap()));
        let lat = crate::store::dec_coord(i32::from_le_bytes(r[4..8].try_into().unwrap()));
        assert!(lon >= w - 1e-6 && lon <= east + 1e-6 && lat >= s - 1e-6 && lat <= n + 1e-6, "a record at {lon},{lat}");
    }
    let flagged = recs.chunks(crate::offline::REC_SIZE).filter(|r| r[15] & crate::store::F_HAS_HN != 0).count();
    let hn_streets: i64 = db.query_row("SELECT count(*) FROM hn", [], |r| r.get(0)).unwrap();
    assert!(flagged >= 1 && hn_streets >= 1, "{flagged} flagged, {hn_streets} hn blocks");
    // extents cut to the box ([minLon, maxLat, maxLon, minLat], micro-degrees)
    let mut st = db.prepare("SELECT z FROM doc ORDER BY b").unwrap();
    let blocks: Vec<Vec<u8>> = st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
    let mut extents = 0;
    for z in blocks {
        let mut text = String::new();
        flate2::read::ZlibDecoder::new(&z[..]).read_to_string(&mut text).unwrap();
        for line in text.lines() {
            let doc: Value = serde_json::from_str(line).unwrap();
            if let Some(ext) = doc["e"].as_array() {
                let v: Vec<f64> = ext.iter().map(|x| x.as_f64().unwrap() / 1e6).collect();
                assert!(v[0] >= w - 1e-6 && v[1] <= n + 1e-6 && v[2] <= east + 1e-6 && v[3] >= s - 1e-6, "extent {v:?}");
                extents += 1;
            }
        }
    }
    let _ = extents;
    let db = rusqlite::Connection::open(&edge).unwrap();
    let z: Vec<u8> = db.query_row("SELECT z FROM doc ORDER BY b LIMIT 1", [], |r| r.get(0)).unwrap();
    let mut text = String::new();
    flate2::read::ZlibDecoder::new(&z[..]).read_to_string(&mut text).unwrap();
    let want = e.info(&e.doc(street).unwrap()).unwrap().o;
    assert!(text.lines().any(|l| serde_json::from_str::<Value>(l).unwrap()["o"] == want.as_str()), "{want}: {text}");
}

#[test]
fn adds_register_addresses_osm_lacks() {
    use crate::conflate::{self, Address};
    let dir = TempDir::new("conflate");
    let opts = options(&dir);
    build::build(FIXTURE.as_bytes(), &opts).unwrap();
    let osm = Engine::open(&opts.out).unwrap();
    let addr = |street: &str, n: &str, city: &str, lon: f64, lat: f64| -> String {
        serde_json::json!({ "c": "de", "s": { "default": street }, "n": n, "city": { "default": city },
            "lon": lon, "lat": lat, "src": "test" })
        .to_string()
    };
    let lines = [
        // OSM has it (the same house, a few metres off; and "Hauptstrasse" is the same name)
        addr("Hauptstrasse", "3", "Köln", 6.95002, 50.94012),
        // OSM has number 5 as the café's address
        addr("Hauptstraße", "5", "Köln", 6.9511, 50.9401),
        // new numbers on the OSM street, one near its other way
        addr("Hauptstraße", "9", "Köln", 6.9530, 50.9402),
        addr("Hauptstraße", "21a", "Köln", 6.9562, 50.9401),
        addr("Hauptstraße", "11/2", "Köln", 6.9535, 50.9402),
        // a street OSM doesn't have
        addr("Am Weiher", "4", "Köln", 6.9600, 50.9450),
        // twice in the register
        addr("Am Weiher", "4", "Köln", 6.96001, 50.94501),
        "not json".to_string(),
        // a register of another country, right at OSM's house 3 (as at Baarle's border): neither
        // that house nor Köln's Hauptstraße is its
        addr("Hauptstraße", "3", "Baarle", 6.95002, 50.94012).replace(r#""c":"de""#, r#""c":"nl""#),
    ];
    let mut out = Vec::new();
    let st = conflate::run(&osm, lines.join("\n").as_bytes(), &mut out, 2).unwrap();
    assert_eq!((st.read, st.bad, st.dup_near + st.dup_street), (9, 1, 2), "{st:?}");
    assert_eq!((st.matched, st.own), (3, 3), "{st:?}");
    let extra = String::from_utf8(out).unwrap();
    // matched houses carry the OSM street's address (its suburb, state), own ones the register's
    let first: serde_json::Value = serde_json::from_str(extra.lines().next().unwrap()).unwrap();
    let a = &first["content"][0]["address"];
    assert_eq!((a["street"].as_str(), a["suburb"].as_str()), (Some("Hauptstraße"), Some("Altstadt-Nord")));
    let _: Address = serde_json::from_str(&lines[2]).unwrap();

    // an index of OSM + the register: the new numbers are found, attached to the OSM street
    let dir2 = TempDir::new("conflate2");
    let opts2 = options(&dir2);
    let input = format!("{FIXTURE}\n{extra}");
    build::build(input.as_bytes(), &opts2).unwrap();
    let e = Engine::open(&opts2.out).unwrap();
    let p = first_of(&e, "q=Hauptstra%C3%9Fe+9+K%C3%B6ln");
    assert_eq!((p["housenumber"].as_str(), p["district"].as_str()), (Some("9"), Some("Altstadt-Nord")), "{p}");
    assert!(p["osm_id"].is_null(), "a register house has no OSM id: {p}");
    assert_eq!(first_of(&e, "q=Hauptstra%C3%9Fe+21a+K%C3%B6ln")["housenumber"], "21a");
    // a sub-number as Baden-Württemberg writes them (the query splits it at the slash)
    assert_eq!(first_of(&e, "q=Hauptstra%C3%9Fe+11/2+K%C3%B6ln")["housenumber"], "11/2");
    // the Köln street is still one result (the houses joined it, no hidden duplicate)
    let streets = features(&e, "q=Hauptstra%C3%9Fe+K%C3%B6ln&layer=street", false);
    assert_eq!(streets.iter().filter(|f| f["properties"]["city"] == "Köln").count(), 1);
    // OSM's house 3 is still OSM's
    assert_eq!(first_of(&e, "q=Hauptstra%C3%9Fe+3+K%C3%B6ln")["osm_id"], 1002);
    let p = first_of(&e, "q=Am+Weiher+4+K%C3%B6ln");
    assert_eq!((p["street"].as_str(), p["housenumber"].as_str()), (Some("Am Weiher"), Some("4")));
    let weiher = features(&e, "q=Am+Weiher+4+K%C3%B6ln", false);
    assert_eq!(weiher.iter().filter(|f| f["properties"]["housenumber"] == "4").count(), 1);

    // the next import conflates against this index: its register houses aren't OSM's, so they
    // are written again instead of being dropped as duplicates of themselves
    let mut again = Vec::new();
    let st2 = conflate::run(&e, lines.join("\n").as_bytes(), &mut again, 2).unwrap();
    // … and those that had no OSM street keep the register's names (not their old hidden street's)
    assert_eq!((st2.dup_near + st2.dup_street, st2.matched, st2.own), (2, 3, 3), "{st2:?}");

    // a dump newer than the index conflate read: the build drops the register's copy
    let newer = r#"{"type":"Place","content":[{"object_type":"N","object_id":1009,"osm_key":"building","osm_value":"yes","address_type":"house","housenumber":"9","address":{"street":"Hauptstraße","city":"Köln","suburb":"Altstadt-Nord","state":"Nordrhein-Westfalen"},"postcode":"50667","country_code":"de","centroid":[6.95301,50.94021]}]}"#;
    let dir3 = TempDir::new("conflate3");
    let opts3 = options(&dir3);
    build::build(format!("{FIXTURE}\n{newer}\n{extra}").as_bytes(), &opts3).unwrap();
    let e = Engine::open(&opts3.out).unwrap();
    let nines = features(&e, "q=Hauptstra%C3%9Fe+9+K%C3%B6ln", false);
    let nines: Vec<_> = nines.iter().filter(|f| f["properties"]["housenumber"] == "9").collect();
    assert_eq!(nines.len(), 1, "{nines:?}");
    assert_eq!(nines[0]["properties"]["osm_id"], 1009);
}

#[test]
fn a_named_place_with_the_address_is_osm_having_it() {
    use crate::conflate::{Conflater, Outcome};
    // a hotel at Hauptstraße 13 whose addr:city isn't the street's: its number sits under a
    // street of its own, not Köln's Hauptstraße, and has no reverse point apart from the hotel
    let hotel = r#"{"type":"Place","content":[{"object_type":"N","object_id":44,"osm_key":"tourism","osm_value":"hotel","address_type":"other","importance":0.0001,"name":{"name":"Hotel am Dom"},"housenumber":"13;15","address":{"street":"Hauptstraße","city":"Köln-Altstadt","state":"Nordrhein-Westfalen"},"postcode":"50667","country_code":"de","centroid":[6.9541,50.9401]}]}"#;
    let dir = TempDir::new("conflate-place");
    let opts = options(&dir);
    build::build(format!("{FIXTURE}\n{hotel}").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let mut c = Conflater::new(&e);
    let at = |street: &str, n: &str, lon: f64, lat: f64| -> crate::conflate::Address {
        serde_json::from_value(serde_json::json!({ "c": "de", "s": { "default": street }, "n": n,
            "city": { "default": "Köln" }, "lon": lon, "lat": lat }))
        .unwrap()
    };
    // the register's houses a few metres off the hotel (both numbers of its "13;15")
    assert_eq!(c.conflate(&at("Hauptstraße", "13", 6.95412, 50.94012)), Outcome::DupNear);
    assert_eq!(c.conflate(&at("Hauptstrasse", "15", 6.9542, 50.9402)), Outcome::DupNear);
    // the same street 100 m away still counts; another street's 13 at the hotel doesn't (unlike
    // a plain house there): a search by that name has to find it
    assert_eq!(c.conflate(&at("Hauptstraße", "13", 6.9555, 50.9403)), Outcome::DupNear);
    assert!(matches!(c.conflate(&at("Domgasse", "13", 6.95412, 50.94012)), Outcome::Own(_)));
    // another number at the hotel is a new house of Köln's Hauptstraße
    assert!(matches!(c.conflate(&at("Hauptstraße", "17", 6.95412, 50.94012)), Outcome::Matched(_)));
    // and the hotel's 13 in another country's register is that country's (as at Baarle's border)
    let mut nl = at("Hauptstraße", "13", 6.95412, 50.94012);
    nl.c = "nl".into();
    assert!(matches!(c.conflate(&nl), Outcome::Own(_)));
}

/// In the countries with `streets::rules` a register spells OSM's streets and numbers its own way.
#[test]
fn finds_the_osm_street_under_the_registers_spelling() {
    use crate::conflate::{Conflater, Outcome};
    let mut dump: Vec<String> = FIXTURE.lines().take(2).map(str::to_owned).collect();
    let mut add = |id: u64, cc: &str, street: &str, hn: Option<&str>, lon: f64| {
        let mut p = serde_json::json!({ "place_id": id, "object_type": "W", "object_id": id, "osm_key": "highway",
            "osm_value": "residential", "address_type": "street", "country_code": cc, "importance": 0.05,
            "name": { "name": street }, "address": { "city": "Città", "county": "Provincia" }, "centroid": [lon, 45.0] });
        if let Some(n) = hn {
            p["osm_key"] = "building".into();
            p["osm_value"] = "yes".into();
            p["address_type"] = "house".into();
            p["housenumber"] = n.into();
            p["address"]["street"] = street.into();
            p.as_object_mut().unwrap().remove("name");
        }
        dump.push(format!(r#"{{"type":"Place","content":[{p}]}}"#));
    };
    add(1, "it", "Via 25 Aprile", None, 10.0);
    add(2, "it", "Via 25 Aprile", Some("7/E"), 10.0004);
    // two streets that differ in the kind only, the wrong one nearer
    add(3, "it", "Piazza Roma", None, 10.1);
    add(4, "it", "Via Roma", None, 10.102);
    add(5, "hr", "Kolodvorska ulica", None, 10.2);
    add(6, "sk", "Letná", None, 10.3);
    add(7, "sk", "Letná", Some("240/4"), 10.3005);
    add(8, "de", "Kolodvorska ulica", None, 10.4);
    let dir = TempDir::new("conflate-spelling");
    let opts = options(&dir);
    build::build(dump.join("\n").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let mut c = Conflater::new(&e);
    let mut at = |cc: &str, street: &str, n: &str, lon: f64| {
        let a = serde_json::json!({ "c": cc, "s": { "default": street }, "n": n,
            "city": { "default": "Città" }, "lon": lon, "lat": 45.0 });
        c.conflate(&serde_json::from_value(a).unwrap())
    };
    let street = |o: Outcome| match o {
        Outcome::Matched(l) => serde_json::from_str::<Value>(&l).unwrap()["content"][0]["address"]["street"].clone(),
        o => panic!("{o:?}"),
    };
    // the house is there under the other spelling of both (70 m off), and a new one joins its street
    assert_eq!(at("it", "Via XXV Aprile", "7E", 10.0013), Outcome::DupNear);
    assert_eq!(street(at("it", "Via XXV Aprile", "9", 10.0013)), "Via 25 Aprile");
    assert_eq!(street(at("it", "Via Roma", "1", 10.1005)), "Via Roma");
    assert!(matches!(at("it", "Vicolo Roma", "1", 10.1005), Outcome::Own(_)));
    assert_eq!(street(at("hr", "Kolodvorska", "1", 10.2)), "Kolodvorska ulica");
    // either of the two numbers of a Slovak house, not a third
    assert_eq!(at("sk", "Letná", "4", 10.301), Outcome::DupNear);
    assert_eq!(street(at("sk", "Letná", "240/6", 10.301)), "Letná");
    // Germany's register is compared by whole names, as before
    assert!(matches!(at("de", "Kolodvorska", "1", 10.4), Outcome::Own(_)));
}

fn first_of(e: &Engine, query: &str) -> Value {
    first(e, query, false)
}

/// House numbers on streets whose name has a place name or a number in it.
#[test]
fn house_numbers_in_street_names() {
    let place = |id: u64, json: String| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},{json},"country_code":"lu"}}]}}"#)
    };
    let street = |id: u64, name: &str, city: &str, imp: f64, lon: f64, lat: f64| {
        place(
            id,
            format!(
                r#""osm_key":"highway","osm_value":"residential","categories":["osm.highway.residential"],"address_type":"street","importance":{imp},"name":{{"name":"{name}"}},"address":{{"city":"{city}"}},"centroid":[{lon},{lat}],"bbox":[{},{},{},{}]"#,
                lon - 0.001,
                lat + 0.001,
                lon + 0.001,
                lat - 0.001
            ),
        )
    };
    let house = |id: u64, street: &str, hn: &str, city: &str, lon: f64, lat: f64| {
        place(
            id,
            format!(
                r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"{hn}","address":{{"street":"{street}","city":"{city}"}},"centroid":[{lon},{lat}]"#
            ),
        )
    };
    let mut dump = vec![
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"lu","name":{"name":"Lëtzebuerg","name:fr":"Luxembourg"}}]}"#.to_string(),
    ];
    // the town of Strassen has more "Rue de …" streets with a number 14 than the house-number
    // pool reads and the pre-selection keeps, they are better known than the "Rue de Strassen"
    // of the next town and nearer to the map (6.09, 49.62)
    for i in 0..90u64 {
        let (lon, lat) = (6.09 + (i as f64 - 45.0) * 0.00006, 49.62);
        // "Rue de la Paix Baa", "Rue de la Paix Bab" …
        let name = format!("Rue de la Paix B{}{}", char::from(b'a' + (i / 26) as u8), char::from(b'a' + (i % 26) as u8));
        dump.push(street(100 + i, &name, "Strassen", 0.06, lon, lat));
        dump.push(house(1000 + i, &name, "14", "Strassen", lon, lat + 0.0002));
    }
    dump.push(street(200, "Rue de Strassen", "Bertrange", 0.05, 6.09, 49.629));
    dump.push(house(2000, "Rue de Strassen", "14", "Bertrange", 6.09, 49.6292));
    // a street with numbers in its name, and two of its house numbers
    dump.push(street(300, "Rue du 9 mai 1944", "Hesperange", 0.05, 6.14, 49.58));
    dump.push(house(3000, "Rue du 9 mai 1944", "9", "Hesperange", 6.1395, 49.5802));
    dump.push(house(3001, "Rue du 9 mai 1944", "50B", "Hesperange", 6.1405, 49.5802));
    dump.push(house(3002, "Rue du 9 mai 1944", "50", "Hesperange", 6.1406, 49.5803));
    dump.push(house(3003, "Rue du 9 mai 1944", "50/1", "Hesperange", 6.1407, 49.5803));
    // two years in the name, both read as house numbers and as postcodes too
    let years = "Allée de la Jeunesse Sacrifiée 1940-1945";
    dump.push(street(400, years, "Alzingen", 0.05, 6.16, 49.57));
    dump.push(house(4000, years, "22A", "Alzingen", 6.1595, 49.5702));
    dump.push(house(4001, years, "22", "Alzingen", 6.1596, 49.5702));
    let dump = dump.join("\n") + "\n";

    let dir = TempDir::new("hn-names");
    let opts = options(&dir);
    build::build(dump.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let p = first(&e, "q=Rue+de+Strassen+14&lang=fr", false);
    assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(2000), Some("14")), "{p}");
    // … also seen from the town, 1 km away
    let p = first(&e, "q=Rue+de+Strassen+14&lang=fr&limit=8&lon=6.09&lat=49.62&zoom=12", false);
    assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(2000), Some("14")), "{p}");
    let p = first(&e, "q=Rue+du+9+mai+1944+50B&lang=fr", false);
    assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(3001), Some("50B")), "{p}");
    // a letter typed apart is the number's: 50B, not the 50 the street has too
    let p = first(&e, "q=Rue+du+9+mai+1944+50+b&lang=fr", false);
    assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(3001), Some("50B")), "{p}");
    // a sub-number read whole ("50/1") comes before the 50 and the 9 the street has too
    let p = first(&e, "q=Rue+du+9+mai+1944+50%2F1&lang=fr", false);
    assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(3003), Some("50/1")), "{p}");
    // the house number is the street's number once more: the house, not the street, whose
    // name has the 9 only once
    for q in ["q=Rue+du+9+mai+1944+9&lang=fr", "q=Rue+du+9+mai+1944+9%2C+Hesperange&lang=fr"] {
        let p = first(&e, q, false);
        assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(3000), Some("9")), "{q}: {p}");
    }
    // the number after the name's numbers is still read with a postcode typed after it
    let p = first(&e, "q=Rue+du+9+mai+1944+50B%2C+5880+Hesperange&lang=fr", false);
    assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(3001), Some("50B")), "{p}");
    // … and after two years in the name
    for (q, id, hn) in [
        ("q=All%C3%A9e+de+la+Jeunesse+Sacrifi%C3%A9e+1940-1945+22A&lang=fr", 4000, "22A"),
        ("q=All%C3%A9e+de+la+Jeunesse+Sacrifi%C3%A9e+1940-1945+22A%2C+Alzingen&lang=fr", 4000, "22A"),
        ("q=All%C3%A9e+de+la+Jeunesse+Sacrifi%C3%A9e+1940-1945+22%2C+Alzingen&lang=fr", 4001, "22"),
    ] {
        let p = first(&e, q, false);
        assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(id), Some(hn)), "{q}: {p}");
    }
}

/// A house whose address city isn't its street's (Rollingen, on the street of Mersch's district
/// Rollingen) is on a hidden street of its own: found by "street number, city" although the
/// town has more streets with house numbers and every word of the query in their address than
/// the house-number pool keeps.
#[test]
fn house_whose_city_is_not_its_streets() {
    let place = |id: u64, json: String| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},{json},"country_code":"lu"}}]}}"#)
    };
    let street = |id: u64, name: &str, lon: f64, lat: f64| {
        place(
            id,
            format!(
                r#""osm_key":"highway","osm_value":"residential","categories":["osm.highway.residential"],"address_type":"street","importance":0.06,"name":{{"name":"{name}"}},"address":{{"city":"Mersch","suburb":"Rollingen"}},"centroid":[{lon},{lat}],"bbox":[{},{},{},{}]"#,
                lon - 0.0005,
                lat + 0.0005,
                lon + 0.0005,
                lat - 0.0005
            ),
        )
    };
    let house = |id: u64, name: Option<&str>, street: &str, hn: &str, city: &str, lon: f64, lat: f64| {
        let (kv, name) = match name {
            Some(n) => (r#""osm_key":"shop","osm_value":"trade""#, format!(r#""name":{{"name":"{n}"}},"#)),
            None => (r#""osm_key":"building","osm_value":"yes""#, String::new()),
        };
        place(
            id,
            format!(
                r#"{kv},"address_type":"house","importance":0.00001,{name}"housenumber":"{hn}","address":{{"street":"{street}","city":"{city}","suburb":"Rollingen"}},"centroid":[{lon},{lat}]"#
            ),
        )
    };
    let mut dump = vec![
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        // "luxembourg" in every address: the country
        r#"{"type":"CountryInfo","content":[{"country_code":"lu","name":{"name":"Lëtzebuerg","name:fr":"Luxembourg"}}]}"#.to_string(),
    ];
    for i in 0..40u64 {
        let (lon, lat) = (6.10 + i as f64 * 0.002, 49.74);
        let name = format!("Rue de la Paix B{}{}", char::from(b'a' + (i / 26) as u8), char::from(b'a' + (i % 26) as u8));
        dump.push(street(100 + i, &name, lon, lat));
        dump.push(house(1000 + i, None, &name, "1", "Mersch", lon, lat + 0.0002));
    }
    dump.push(street(200, "Rue de Luxembourg", 6.11, 49.73));
    dump.push(house(2000, None, "Rue de Luxembourg", "1", "Mersch", 6.11, 49.7302));
    // the shop and the house next to it: Rollingen, the street's district, as their city
    dump.push(house(2001, Some("Materiaux Adam"), "Rue de Luxembourg", "187", "Rollingen", 6.1105, 49.7302));
    dump.push(house(2002, None, "Rue de Luxembourg", "189", "Rollingen", 6.1107, 49.7302));
    let dump = dump.join("\n") + "\n";

    let dir = TempDir::new("hn-city");
    let opts = options(&dir);
    build::build(dump.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    for (q, id) in [
        ("q=Rue+de+Luxembourg+187%2C+Rollingen", 2001),
        ("q=Rue+de+Luxembourg+187+Rollingen", 2001),
        ("q=Rue+de+Luxembourg+189%2C+Rollingen", 2002),
        ("q=Rue+de+Luxembourg+187", 2001),
    ] {
        let p = first(&e, &format!("{q}&lang=fr"), false);
        assert_eq!(p["osm_id"].as_u64(), Some(id), "{q}: {p}");
    }
}

/// Our own records (engine/tools/owm-places) keep the town as a house writes it, and have the names of the place on the map
/// that is meant beside it: as the house's quarter if it is near, else as `other`. Both can be searched for, in the languages
/// of the index and of the country.
#[test]
fn a_house_is_found_by_the_name_on_the_map_of_the_town_it_writes() {
    let record = |id: u64, json: &str| {
        format!(r#"{{"type":"Place","content":[{{"object_type":"N","object_id":{id},{json},"country_code":"dk","centroid":[11.{id},54.76]}}]}}"#)
    };
    let house = |id: u64, street: &str, address: &str| {
        record(id, &format!(r#""osm_key":"place","osm_value":"house","address_type":"house","housenumber":"7","address":{{"street":"{street}","city":"Nykøbing F",{address}}}"#))
    };
    let names = |field: &str| format!(r#""{field}":"Nykøbing Falster","{field}:de":"Neukoping","{field}:ru":"Нюкёбинг""#);
    let dump = [
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"owm-places"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"dk","name":{"name":"Danmark"}}]}"#.to_string(),
        house(1, "Møllegade", &names("suburb")),
        house(2, "Skolevej", &format!(r#""suburb":"Landsby",{}"#, names("other"))),
        house(3, "Møllegade", r#""suburb":"Andenby""#).replace("Nykøbing F", "Køge"),
        house(4, "Skolevej", r#""suburb":"Andenby""#).replace("Nykøbing F", "Køge"),
    ];
    let (_dir, e) = index_of("written-town", dump.to_vec());
    for (street, id) in [("M%C3%B8llegade", 1), ("Skolevej", 2)] {
        for town in ["Nyk%C3%B8bing+F", "Nyk%C3%B8bing+Falster", "Neukoping"] {
            let p = first_of(&e, &format!("q={street}+7+{town}"));
            assert_eq!((p["osm_id"].as_u64(), p["city"].as_str()), (Some(id), Some("Nykøbing F")), "{street}, {town}: {p}");
        }
        // Russian is no language of this index: the record has the name, and the search doesn't take it
        let found = features(&e, &format!("q={street}+7+%D0%9D%D1%8E%D0%BA%D1%91%D0%B1%D0%B8%D0%BD%D0%B3"), false);
        assert!(found.iter().all(|f| f["properties"]["osm_id"] != id), "{found:?}");
    }
}

/// The border of a municipality, or of an area of another `admin_level`, as a line of the dump.
fn municipality(cc: &str, id: u32, name: &str, level: u8) -> String {
    format!(
        r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"R","object_id":{id},"osm_key":"place","osm_value":"town","address_type":"city","importance":0.4,"name":{{"name":"{name}"}},"country_code":"{cc}","centroid":[4.5,50.5],"extra":{{"admin_level":"{level}"}}}}]}}"#
    )
}

/// An arrondissement of France is called like its main town and is in the addresses of the other
/// municipalities, where it is no town of theirs. In a part of a municipality both may be there.
#[test]
fn an_arrondissement_is_no_municipality() {
    let mut dump = vec![
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"fr","name":{"name":"France"}}]}"#.to_string(),
        municipality("fr", 1, "Versailles", 8),
        municipality("fr", 2, "Versailles", 7),
        municipality("fr", 3, "Viroflay", 8),
        municipality("fr", 4, "Annecy", 8),
        municipality("fr", 5, "Seynod", 9),
    ];
    for (id, address) in [
        (6, r#""city":"Viroflay","other":["Versailles"]"#),
        (7, r#""city":"Seynod","other":["Annecy","Versailles"]"#),
    ] {
        dump.push(format!(
            r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},"osm_key":"building","osm_value":"yes","address_type":"house","housenumber":"35","address":{{"street":"Rue Pasteur",{address}}},"country_code":"fr","centroid":[2.1{id},48.8]}}]}}"#
        ));
    }
    let dir = TempDir::new("arrondissement");
    let opts = options(&dir);
    build::build((dump.join("\n") + "\n").as_bytes(), &opts).unwrap();
    let table = crate::store::Table::open(&opts.out, "terms").unwrap();
    let terms: Vec<&str> = (0..).map_while(|i| table.get_str(i)).collect();
    assert!(terms.contains(&r#"["fr","france","viroflay"]"#), "{terms:?}");
    assert!(terms.contains(&r#"["fr","france","seynod","annecy"]"#), "{terms:?}");
}

/// The house in the town typed is found among the same address in many villages of its municipality.
#[test]
fn a_town_before_the_many_villages_of_its_municipality() {
    let mut dump = vec![
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"be","name":{"name":"België / Belgique"}}]}"#.to_string(),
        municipality("be", 100, "Dinant", 8),
    ];
    // (fewer than the 30 streets the search reads per question, more than the 9 it ranks)
    for id in 1..=25 {
        // (the town's is the last, by its city's name)
        let address = match id {
            20 => r#""city":"Dinant""#.to_string(),
            _ => format!(r#""city":"Anseremme {id}","other":["Dinant"]"#),
        };
        dump.push(format!(
            r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},"osm_key":"building","osm_value":"yes","address_type":"house","housenumber":"5","address":{{"street":"Grande Rue",{address}}},"country_code":"be","centroid":[4.{id:02},50.2]}}]}}"#
        ));
    }
    let dir = TempDir::new("villages");
    let opts = options(&dir);
    build::build((dump.join("\n") + "\n").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let p = first(&e, "q=Grande+Rue+5+Dinant&limit=1", false);
    assert_eq!(p["osm_id"].as_u64(), Some(20), "{p}");
}

/// A house in a village of Seraing whose address has the village for its city: found first with the
/// municipality typed, as official registers write it, before a house in the town of Seraing whose
/// address has the word of the street's name.
#[test]
fn the_municipality_of_a_village_is_typed() {
    let mut dump = vec![
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"be","name":{"name":"België / Belgique"}}]}"#.to_string(),
    ];
    for (id, street, hn, importance, address, lon) in [
        (1, "Rue de Boncelles", "84", 0.00001, r#""city":"Ougrée","other":["BE-WAL","Seraing"]"#, 5.53),
        (2, "Rue de Fraigneux", "84", 0.00001, r#""city":"Seraing","suburb":"Boncelles","other":["BE-WAL"]"#, 5.52),
        (3, "Rue Abel", "11", 0.00001, r#""city":"Morlanwelz-Mariemont","other":["BE-WAL","Morlanwelz"]"#, 4.24),
        (4, "Rue Abel Hélin", "11", 0.00001, r#""city":"Morlanwelz-Mariemont","suburb":"Morlanwelz""#, 4.25),
        // a street of the same name in the town and in the rest of its province
        (5, "Rue du Pont", "3", 0.00001, r#""city":"Namur","county":"Namur""#, 4.86),
        (6, "Rue du Pont", "3", 0.2, r#""city":"Dinant","county":"Namur""#, 4.91),
        // the house is on another street than the one Nominatim put it under ("other")
        (7, "Rue Vieille", "7", 0.2, r#""city":"Dinant","other":["Rue Basse"]"#, 4.92),
        (8, "Rue Basse", "7", 0.00001, r#""city":"Dinant""#, 4.93),
        // a road between two towns, and a town with two names
        (9, "Rue Neuve", "2", 0.00001, r#""city":"Dinant","other":["Seraing - Morlanwelz"]"#, 4.94),
        (10, "Rue Neuve", "2", 0.00001, r#""city":"Spiere","other":["Spiere-Helkijn - Espierres-Helchin"]"#, 3.36),
        // the same street in the town and in a village of its municipality (more important)
        (11, "Rue Haute", "1", 0.2, r#""city":"Ougrée","other":["Seraing"]"#, 5.53),
        (12, "Rue Haute", "1", 0.00001, r#""city":"Seraing""#, 5.5),
        // the town has the street, but not the number that its municipality's village has
        (13, "Rue Longue", "9", 0.00001, r#""city":"Ougrée","other":["Seraing"]"#, 5.53),
        (14, "Rue Longue", "2", 0.00001, r#""city":"Seraing""#, 5.5),
        // the same, and a house in another town of the province that is called like the town
        (47, "Rue Grande", "9", 0.00001, r#""city":"Jambes","county":"Namur","other":["Namur"]"#, 4.88),
        (48, "Rue Grande", "2", 0.00001, r#""city":"Namur","county":"Namur""#, 4.86),
        (49, "Rue Grande", "9", 0.00001, r#""city":"Dinant","county":"Namur""#, 4.91),
        // Antwerpen is also an arrondissement, and Halle here the name of a street
        (52, "Rue Large", "9", 0.00001, r#""city":"Borgerhout","county":"Antwerpen","other":["Antwerpen","Halle"]"#, 4.4),
        // town and province typed: the house in the village has the name twice, the one in the town once
        (53, "Rue Basse", "5", 0.00001, r#""city":"Jambes","county":"Namur","other":["Namur"]"#, 4.88),
        (54, "Rue Basse", "5", 0.00001, r#""city":"Namur","county":"Namur""#, 4.86),
        // a municipality called like its province: a house there, and one elsewhere in the province
        (15, "Rue de Dave", "4", 0.00001, r#""city":"Jambes","county":"Namur","other":["Namur"]"#, 4.88),
        (16, "Rue de Dave", "4", 0.00001, r#""city":"Anseremme","county":"Namur","other":["Dinant","Rue Basse"]"#, 4.91),
        // a village called like a town of another province, and a name that is a town's only in France
        (18, "Rue Large", "8", 0.00001, r#""city":"Recogne","suburb":"Morlanwelz","other":["Seraing"]"#, 4.6),
        // a street called like its village, and another street there
        (55, "Kremsbrücke", "8", 0.00001, r#""city":"Kremsbrücke","county":"Spittal","other":["Krems in Kärnten"]"#, 5.6),
        (56, "Innerkrems", "8", 0.00001, r#""city":"Kremsbrücke","county":"Spittal","other":["Krems in Kärnten"]"#, 5.7),
        (17, "Rue Large", "6", 0.00001, r#""city":"Halle","county":"Antwerpen","other":["Zoersel","Givet"]"#, 4.6),
    ] {
        dump.push(format!(
            r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},"osm_key":"building","osm_value":"yes","address_type":"house","importance":{importance},"housenumber":"{hn}","address":{{"street":"{street}",{address},"state":"Wallonie"}},"country_code":"be","centroid":[{lon},50.6]}}]}}"#
        ));
    }
    let towns = ["Seraing", "Morlanwelz", "Namur", "Dinant", "Spiere-Helkijn - Espierres-Helchin"];
    for (id, name) in (20..).zip(towns) {
        dump.push(municipality("be", id, name, 8));
    }
    // the arrondissement Dinant, which the village's address names besides its municipality
    dump.extend([municipality("be", 26, "Dinant", 7), municipality("be", 27, "Ciney", 8)]);
    let of = |line: String, county: &str| {
        line.replace(r#""country_code""#, &format!(r#""address":{{"county":"{county}"}},"country_code""#))
    };
    dump.push(of(municipality("be", 40, "Halle", 8), "Vlaams-Brabant"));
    dump.extend([municipality("be", 50, "Antwerpen", 7), of(municipality("be", 51, "Antwerpen", 8), "Antwerpen")]);
    dump.push(of(municipality("be", 41, "Zoersel", 8), "Antwerpen"));
    dump.push(of(municipality("be", 57, "Krems in Kärnten", 8), "Spittal"));
    dump.push(municipality("fr", 42, "Givet", 8));
    // (no border: a park with the level of the town that owns it)
    dump.push(municipality("be", 45, "Rue Basse", 8).replace(r#""place","osm_value":"town""#, r#""leisure","osm_value":"park""#));
    // two streets without houses, the more important one only in the province
    for (id, importance, address) in [
        (43, 0.05, r#""city":"Jambes","county":"Namur","other":["Namur"]"#),
        (44, 0.08, r#""city":"Dinant","county":"Namur""#),
    ] {
        dump.push(format!(
            r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},"osm_key":"highway","osm_value":"residential","address_type":"street","importance":{importance},"name":{{"name":"Rue Courte"}},"address":{{{address}}},"country_code":"be","centroid":[5.{id},50.6]}}]}}"#
        ));
    }
    dump.push(
        r#"{"type":"Place","content":[{"place_id":28,"object_type":"W","object_id":28,"osm_key":"building","osm_value":"yes","address_type":"house","housenumber":"1","address":{"street":"Rue Verte","city":"Chevetogne","other":["Ciney","Dinant"]},"country_code":"be","centroid":[5.12,50.2]}]}"#.to_string(),
    );
    dump.push(
        r#"{"type":"Place","content":[{"place_id":29,"object_type":"W","object_id":29,"osm_key":"highway","osm_value":"residential","address_type":"street","importance":0.05,"name":{"name":"Rue Longue"},"address":{"city":"Seraing","state":"Wallonie"},"country_code":"be","centroid":[5.5,50.6]}]}"#.to_string(),
    );
    dump.push(
        r#"{"type":"Place","content":[{"place_id":46,"object_type":"W","object_id":46,"osm_key":"highway","osm_value":"residential","address_type":"street","importance":0.05,"name":{"name":"Rue Grande"},"address":{"city":"Namur","county":"Namur","state":"Wallonie"},"country_code":"be","centroid":[4.86,50.6]}]}"#.to_string(),
    );
    // a town of two languages, and the station named after it in a village of its municipality
    for (id, tags, importance, address) in [
        (30, r#""osm_key":"place","osm_value":"town","address_type":"city""#, 0.3, r#""extra":{"admin_level":"8"},"#),
        (
            31,
            r#""osm_key":"railway","osm_value":"station","address_type":"house""#,
            0.29,
            r#""address":{"city":"Pasbrug","other":["Sint-Katelijne-Waver"],"other:fr":["Wavre-Sainte-Catherine"]},"#,
        ),
    ] {
        dump.push(format!(
            r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"R","object_id":{id},{tags},"importance":{importance},"name":{{"name":"Sint-Katelijne-Waver","name:fr":"Wavre-Sainte-Catherine"}},{address}"country_code":"be","centroid":[4.5,51.0]}}]}}"#
        ));
    }
    let dump = dump.join("\n") + "\n";
    let dir = TempDir::new("municipality");
    let opts = options(&dir);
    build::build(dump.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    for (q, id) in [
        ("q=Rue+de+Boncelles+84+Seraing", 1),
        ("q=Rue+de+Fraigneux+84+Seraing", 2),
        ("q=Rue+Abel+11+Morlanwelz", 3),
        ("q=Rue+Abel+11+Morlanwelz-Mariemont", 3),
        ("q=Rue+Abel+H%C3%A9lin+11+Morlanwelz", 4),
        // the province isn't the town
        ("q=Rue+du+Pont+3+Namur", 5),
        ("q=Rue+Basse+7+Dinant", 8),
        ("q=Rue+Neuve+2+Espierres-Helchin", 10),
        ("q=Rue+Haute+1+Seraing", 12),
        ("q=Rue+Haute+1+Ougr%C3%A9e", 11),
        ("q=Rue+Longue+9+Seraing", 13),
        ("q=Rue+Longue+9+Ougr%C3%A9e+Seraing", 13),
        ("q=Rue+de+Dave+4+Namur", 15),
        ("q=Rue+Basse+5+Namur", 54),
        ("q=Rue+Basse+5+Namur+Namur", 54),
        ("q=Rue+Basse+5,+Namur,+Namur,+Belgique", 54),
        ("q=Rue+Courte+Namur", 43),
        ("q=Kremsbr%C3%BCcke+8+Krems+in+K%C3%A4rnten", 55),
        // a town's name alone is the town
        ("q=Wavre-Sainte-Catherine", 30),
        ("q=Sint-Katelijne-Waver", 30),
    ] {
        let p = first(&e, q, false);
        assert_eq!(p["osm_id"].as_u64(), Some(id), "{q}: {p}");
    }
    let ids: Vec<u64> = features(&e, "q=Rue+Grande+9+Namur", false)
        .iter()
        .filter_map(|f| f["properties"]["osm_id"].as_u64())
        .collect();
    assert_eq!(ids[..3], [47, 46, 49], "the village's house, the town's street, another town's house");
    // of the names in "other" only the towns' are there, after the address's own parts
    let table = crate::store::Table::open(&opts.out, "terms").unwrap();
    let terms: Vec<&str> = (0..).map_while(|i| table.get_str(i)).collect();
    let has = |end: &str| terms.iter().any(|t| t.ends_with(end));
    assert!(has(r#""morlanwelz mariemont","wallonie","morlanwelz"]"#), "{terms:?}");
    assert!(has(r#""ougree","wallonie","seraing"]"#), "{terms:?}");
    assert!(has(r#""chevetogne","ciney"]"#), "{terms:?}");
    assert!(has(r#""jambes","namur","wallonie","namur"]"#), "{terms:?}");
    // (the municipality is the suburb)
    assert!(has(r#""recogne","wallonie"]"#), "{terms:?}");
    assert!(has(r#""borgerhout","wallonie","antwerpen"]"#), "{terms:?}");
    assert!(has(r#""halle","wallonie","zorsel"]"#), "{terms:?}");
    assert!(has(r#""spiere helkijn espierres helchin","espierres helchin","spiere helkijn"]"#), "{terms:?}");
    assert!(!has(r#""seraing","morlanwelz"]"#) && !has(r#""morlanwelz","seraing"]"#), "{terms:?}");
    assert!(!terms.iter().any(|t| t.contains("basse") || t.contains("be wal")), "{terms:?}");
    // the phone's file has the towns that aren't among the address's parts (OfflineSearchTest searches this one)
    let file = dir.0.join("municipality.sqlite");
    let opts = crate::offline::Options { bbox: [3.0, 50.0, 6.0, 51.5], region: "municipality".into() };
    crate::offline::write(&e, &file, &opts).unwrap();
    let docs = offline_docs(&rusqlite::Connection::open(&file).unwrap());
    // (houses without a street on the map: their street is a document, one per town)
    let mut around: Vec<(String, String)> = docs.iter().map(|d| (d["n"]["default"].to_string(), d["m"].to_string())).collect();
    around.sort();
    let of = |street: &str| -> Vec<&str> {
        around.iter().filter(|(n, _)| *n == format!("\"{street}\"")).map(|(_, m)| m.as_str()).collect()
    };
    assert_eq!(of("Rue de Boncelles"), [r#"["seraing"]"#]);
    assert_eq!(of("Rue de Fraigneux"), ["null"], "in the town itself");
    assert_eq!(of("Rue de Dave"), [r#"["dinant"]"#, r#"["namur"]"#], "Namur is its county too");
    assert_eq!(of("Rue Neuve"), [r#"["spiere helkijn espierres helchin","espierres helchin","spiere helkijn"]"#, "null"]);
}

/// Two addresses with the same terms: Zwin is the one's county and the other's municipality. The phone's file
/// has it only for the other, whichever is written first.
#[test]
fn the_same_words_as_county_and_as_municipality() {
    let house = |id: u32, importance: f64, address: &str| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},"osm_key":"highway","osm_value":"residential","address_type":"street","importance":{importance},"name":{{"name":"Rue {id}"}},"address":{{{address}}},"country_code":"be","centroid":[4.5,50.6]}}]}}"#)
    };
    for (county, municipal) in [(0.05, 0.04), (0.04, 0.05)] {
        let dump = [
            r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
            r#"{"type":"CountryInfo","content":[{"country_code":"be","name":{"name":"België"}}]}"#.to_string(),
            house(1, county, r#""city":"Jambes","county":"Zwin""#),
            house(2, municipal, r#""city":"Jambes","other":["Zwin"]"#),
            municipality("be", 3, "Zwin", 8),
        ];
        let dir = TempDir::new("same-terms");
        let opts = options(&dir);
        build::build((dump.join("\n") + "\n").as_bytes(), &opts).unwrap();
        let e = Engine::open(&opts.out).unwrap();
        let file = dir.0.join("same-terms.sqlite");
        let opts = crate::offline::Options { bbox: [3.0, 50.0, 6.0, 51.5], region: "same-terms".into() };
        crate::offline::write(&e, &file, &opts).unwrap();
        let docs = offline_docs(&rusqlite::Connection::open(&file).unwrap());
        let around = |name: &str| docs.iter().find(|d| d["n"]["default"] == name).unwrap()["m"].to_string();
        assert_eq!((around("Rue 1").as_str(), around("Rue 2").as_str()), ("null", r#"["zwin"]"#));
    }
}

/// The documents of a region's file, as the phone reads them: JSON lines in zlib blocks.
fn offline_docs(db: &rusqlite::Connection) -> Vec<Value> {
    use std::io::Read;
    let mut docs = Vec::new();
    let mut st = db.prepare("SELECT z FROM doc ORDER BY b").unwrap();
    for z in st.query_map([], |r| r.get::<_, Vec<u8>>(0)).unwrap() {
        let mut text = String::new();
        flate2::read::ZlibDecoder::new(&z.unwrap()[..]).read_to_string(&mut text).unwrap();
        docs.extend(text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()));
    }
    docs
}

/// Houses that OSM has only as a line from one number to another came with the line's id: the apps took 5 and 7
/// of "Tondelierlaan" in Gent for one place, and who had saved one had saved both.
#[test]
fn houses_along_a_line_have_no_id_of_their_own() {
    let house = |id: u64, hn: &str, lon: f64| {
        format!(r#"{{"object_type":"W","object_id":{id},"osm_key":"place","osm_value":"house","address_type":"house","housenumber":"{hn}","address":{{"street":"Tondelierlaan","city":"Gent"}},"country_code":"be","centroid":[{lon},51.0662]}}"#)
    };
    let line = |houses: &[String]| format!(r#"{{"type":"Place","content":[{}]}}"#, houses.join(","));
    let dump = [
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"be","name":{"name":"Belgique"}}]}"#.to_string(),
        line(&[house(10, "5", 3.7158), house(10, "7", 3.7160)]),
        // one building with two numbers
        line(&[house(20, "9", 3.7162), house(20, "11", 3.7162)]),
        // a line with a single house, as our own records have it
        line(&[house(30, "13", 3.7164).replace(r#""country_code""#, r#""on_line":true,"country_code""#)]),
        // a register has a house of the line too: it is OSM's
        line(&[house(0, "7", 3.7161).replace(r#""object_type":"W","object_id":0,"#, "")]),
    ];
    let (_dir, e) = index_of("on-line", dump.to_vec());
    for (hn, id) in [("5", None), ("7", None), ("9", Some(20)), ("11", Some(20)), ("13", None)] {
        let found = features(&e, &format!("q=Tondelierlaan+{hn}+Gent"), false);
        let found: Vec<_> = found.iter().filter(|f| f["properties"]["housenumber"] == hn).collect();
        assert_eq!(found.len(), 1, "{hn}: {found:?}");
        assert_eq!(found[0]["properties"]["osm_id"].as_u64(), id, "{hn}");
        assert_eq!(found[0]["properties"]["osm_type"].is_null(), id.is_none());
    }
    let seven = first_of(&e, "q=Tondelierlaan+7+Gent&limit=1");
    assert_eq!(seven["housenumber"], "7");
    let here = features(&e, "lat=51.0662&lon=3.7160", true);
    assert_eq!(here[0]["properties"]["housenumber"], "7", "found on the map as well");
    assert_eq!(here[0]["geometry"]["coordinates"][0], 3.716, "where OSM has it");
}

/// What `countries.json` adds, on one index of four countries: another script, a flat, a street
/// word written apart, an abbreviation, the country in a language only towns have names in.
#[test]
fn addresses_written_other_ways() {
    let place = |cc: &str, id: u64, json: &str| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},{json},"country_code":"{cc}","centroid":[14.42,50.08]}}]}}"#)
    };
    let street = |cc: &str, id: u64, name: &str, city: &str, pc: &str| {
        let house = format!(r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"12","address":{{"street":"{name}","city":"{city}"}},"postcode":"{pc}""#);
        let street = format!(r#""osm_key":"highway","osm_value":"residential","categories":["osm.highway.residential"],"address_type":"street","importance":0.05,"name":{{"name":"{name}"}},"address":{{"city":"{city}"}},"postcode":"{pc}""#);
        place(cc, id, &street) + "\n" + &place(cc, id + 1, &house)
    };
    let hotel = |id: u64, name: &str, importance: f64| {
        place("de", id, &format!(r#""osm_key":"tourism","osm_value":"hotel","categories":["osm.tourism.hotel"],"address_type":"other","importance":{importance},"name":{{"name":"{name}"}}"#))
    };
    let dump = [
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"gr","name":{"name":"Ελλάς","name:en":"Greece","name:tr":"Yunanistan"}},{"country_code":"dk","name":{"name":"Danmark"}},{"country_code":"de","name":{"name":"Deutschland","name:es":"Alemania"}},{"country_code":"es","name":{"name":"España"}},{"country_code":"sk","name":{"name":"Slovensko"}}]}"#.to_string(),
        place("gr", 1, r#""osm_key":"place","osm_value":"city","categories":["osm.place.city"],"address_type":"city","importance":0.7,"name":{"name":"Αθήνα","name:en":"Athens","name:tr":"Atina"}"#),
        street("gr", 10, "Ερμού", "Αθήνα", "105 63"),
        street("dk", 20, "Vesterbrogade", "København", "1620"),
        street("es", 30, "Avenida de América", "Madrid", "28028"),
        street("es", 40, "Avenida de Alemania", "Sevilla", "41012"),
        street("de", 50, "Avenida de Mafra", "Leimen", "69181"),
        street("sk", 60, "Kutina", "Hruštín", "029 52").replace(r#""12""#, r#""10/21""#),
        street("sk", 70, "Kutina", "Hruštín", "029 52").replace(r#""12""#, r#""21/9""#),
        street("sk", 80, "Dlhá", "Hruštín", "029 52").replace(r#""12""#, r#""5""#),
        street("sk", 90, "Dlhá", "Hruštín", "029 52").replace(r#""12""#, r#""35-37""#),
        street("sk", 100, "29. augusta", "Hruštín", "029 52").replace(r#""12""#, r#""29""#),
        street("sk", 110, "29. augusta", "Hruštín", "029 52").replace(r#""12""#, r#""36""#),
        street("sk", 150, "Lipová", "Hruštín", "029 52").replace("14.42,50.08", "14.43,50.08"),
        street("sk", 160, "Lipovany", "Oravská Lesná", "029 57").replace(r#""12""#, r#""12/3""#).replace("14.42,50.08", "15.42,50.08"),
        street("es", 120, "Carrer de Mercedes", "Barcelona", "08024").replace(r#""12""#, r#""16-14""#),
        street("es", 130, "Carrer de Mercedes Targa", "Barcelona", "08024").replace(r#""12""#, r#""16""#),
        street("es", 140, "Avinguda de Pedralbes", "Barcelona", "08034"),
        hotel(170, "Hotel Rose", 0.0).replace("14.42,50.08", "11.6,50.08"),
        hotel(180, "Hotel Tulpe", 0.4).replace("14.42,50.08", "7.0,50.08"),
    ]
    .join("\n")
        + "\n";
    let dir = TempDir::new("europe");
    let mut opts = options(&dir);
    opts.place_languages = vec!["tr".into(), "es".into()];
    build::build(dump.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    for (q, street) in [
        ("Ερμού+12,+105+63+Αθήνα", "Ερμού"),
        ("Ermou+12,+105+63+Athina", "Ερμού"),
        ("Ermou+12,+Athina,+Yunanistan", "Ερμού"),
        ("Vesterbrogade+12,+2.+tv,+1620+København", "Vesterbrogade"),
        ("Vesterbro+Gade+12,+København", "Vesterbrogade"),
        ("Avda.+de+América+12,+3º+B,+28028+Madrid", "Avenida de América"),
    ] {
        let p = first(&e, &format!("q={q}"), false);
        assert_eq!((p["street"].as_str(), p["housenumber"].as_str()), (Some(street), Some("12")), "{q}");
    }
    // the whole number before its first half with a flat
    assert_eq!(first(&e, "q=ul.+Kutina+21/9,+Hruštín", false)["housenumber"], "21/9");
    // (and not the flat's number: number 35, flat 5)
    assert_eq!(first(&e, "q=ul.+Dlhá+35/5,+Hruštín", false)["housenumber"], "35-37");
    assert_eq!(first(&e, "q=ul.+29.+augusta+36/2,+Hruštín", false)["housenumber"], "36");
    // (a "12/3" elsewhere is no reason not to look for number 12)
    assert_eq!(first(&e, "q=ul.+Lipová+12/3&lat=50.08&lon=14.43&zoom=14", false)["housenumber"], "12");
    assert_eq!(first(&e, "q=Calle+de+Mercedes+16-14,+Barcelona", false)["housenumber"], "16-14");
    // the kind of street in the country's other language
    assert_eq!(first(&e, "q=Avenida+de+Pedralbes+12,+Barcelona", false)["street"], "Avinguda de Pedralbes");
    // a street called after a country, not one there
    assert_eq!(first(&e, "q=Avda.+de+Alemania", false)["name"], "Avenida de Alemania");
    // a kind of place in a country asked for isn't too far away
    assert_eq!(first(&e, "q=Hotel,+Alemania&lat=50.08&lon=14.42&zoom=14", false)["name"], "Hotel Tulpe");
    let town = first(&e, "q=Atina,+Yunanistan&lang=tr", false);
    assert_eq!((town["name"].as_str(), town["country"].as_str()), (Some("Atina"), Some("Yunanistan")));
}

/// "13-ZW" is one house number of the Netherlands, "5-Köln" is a number and a town.
#[test]
fn a_dash_after_the_house_number() {
    let place = |id: u64, cc: &str, at: [f64; 2], json: String| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},{json},"country_code":"{cc}","centroid":{at:?}}}]}}"#)
    };
    let street = |id: u64, cc: &str, at: [f64; 2], name: &str, city: &str, numbers: &[&str]| {
        let mut lines = vec![place(id, cc, at, format!(r#""osm_key":"highway","osm_value":"residential","categories":["osm.highway.residential"],"address_type":"street","importance":0.05,"name":{{"name":"{name}"}},"address":{{"city":"{city}"}}"#))];
        lines.extend((id + 1..).zip(numbers).map(|(id, n)| {
            place(id, cc, at, format!(r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"{n}","address":{{"street":"{name}","city":"{city}"}}"#))
        }));
        lines.join("\n")
    };
    let lines = [
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"nl","name":{"name":"Nederland"}},{"country_code":"de","name":{"name":"Deutschland"}},{"country_code":"fr","name":{"name":"France"}}]}"#.to_string(),
        street(10, "nl", [4.64, 52.38], "Hoofdstraat", "Haarlem", &["13", "13-A", "13-ZW", "13-AE", "13-OE2", "13-UE", "13AE"]),
        street(20, "nl", [5.12, 52.09], "Hoofdstraat", "Utrecht", &["13", "13-ZW", "15-HS"]),
        street(30, "de", [6.96, 50.94], "Hauptstraße", "Köln", &["5"]),
        street(40, "de", [7.10, 50.73], "Hauptstraße", "Bonn", &["5", "9"]),
        street(50, "fr", [2.35, 48.85], "Rue Haute", "Paris", &["13", "13bis", "15"]),
        // a street of the same name without any house number
        street(60, "fr", [3.06, 50.63], "Rue Haute", "Lille", &[]),
        // a town whose street has no numbers, and one written almost like it
        street(70, "nl", [5.62, 51.80], "Hoofdstraat", "Haren", &[]),
        street(80, "nl", [5.22, 51.60], "Hoofdstraat", "Haaren", &["13-ZW"]),
        // the same, only that the town's street has another number, and one more name with the town in it
        street(90, "nl", [5.62, 51.80], r#"Kerkstraat","alt_name":"Weg te Haren"#, "Haren", &["17"]),
        street(100, "nl", [5.22, 51.60], "Kerkstraat", "Haaren", &["13-ZW"]),
        // a town that begins like the country's code
        street(110, "fr", [2.29, 50.28], "Rue Haute", "Frévent", &[]),
        street(120, "fr", [2.57, 48.95], "Rue Haute", "Tremblay-en-France", &["13"]),
    ];
    let dir = TempDir::new("addition");
    let opts = options(&dir);
    build::build((lines.join("\n") + "\n").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    for (q, houses) in [
        ("Hoofdstraat+13-A,+Haarlem", vec![12]),
        ("Hoofdstraat+13-ae,+Haarlem", vec![14]),
        ("Hoofdstraat+13-OE2,+Haarlem", vec![15]),
        ("Hoofdstraat+13-UE,+Haarlem", vec![16]),
        ("Hoofdstraat+13AE,+Haarlem", vec![17]),
        ("Hoofdstraat+nr.+13-AE,+Haarlem", vec![14]),
        ("Hauptstraße+5-Koeln", vec![31]),
        ("Hoofdstraat+13-ZW,+Haarlem", vec![13]),
        ("Hoofdstraat+13+Haarlem", vec![11]),
        // the town, also with a typo, and not the same number elsewhere
        ("Hauptstraße+5-Köln", vec![31]),
        ("Haubtstraße+5-Köln", vec![31]),
        ("Haubtstraße+5-Köln+50667", vec![31]),
        ("Hauptstraße+5-Kolx", vec![31]),
        ("Rue+Haute+13-Parix", vec![51]),
        ("Rue+Haute+13-Parix,+France", vec![51]),
        ("Rue+Haute+13-Parix,+FR", vec![51]),
        // France's "bis", which the map writes without the dash, and which counts as the number alone where there is none
        ("Rue+Haute+13-bis+Paris", vec![52]),
        ("Rue+Haute+15-bis+Paris", vec![53]),
        // a number that isn't there: none of another town, nor the number alone of a street elsewhere
        ("Hauptstraße+9-Köln", vec![]),
        ("Rue+Haute+13-Köln", vec![]),
        ("Hoofdstraat+15-HS,+Haarlem", vec![]),
        ("Hoofdstraat+13-ZW,+Haren", vec![]),
        ("Haren+Hoofdstraat+13-ZW", vec![]),
        ("Hoofdstraat+13-ZW,+Haaren", vec![81]),
        ("Kerkstraat+13-ZW,+Haren", vec![]),
    ] {
        let found: Vec<u64> = features(&e, &format!("q={q}"), false)
            .iter()
            .filter(|f| f["properties"]["type"] == "house")
            .map(|f| f["properties"]["osm_id"].as_u64().unwrap())
            .collect();
        assert_eq!(found, houses, "{q}");
    }
    // the town's street that lacks the number is shown instead
    for (q, street) in [("Hoofdstraat+13-ZW,+Haren", 70), ("Haren+Hoofdstraat+13-ZW", 70), ("Kerkstraat+13-ZW,+Haren", 90), ("Hoofdstraat+13-ZW,+Hare", 70)] {
        let found = features(&e, &format!("q={q}"), false);
        let first = found.first().map(|f| f["properties"]["osm_id"].as_u64().unwrap());
        assert_eq!(first, Some(street), "{q}");
    }
}

/// The town of the post is often a village that the map only knows as part of a municipality:
/// street, number and postcode find the house, and no postcode comes before it.
#[test]
fn addresses_with_a_village_and_a_postcode() {
    let place = |cc: &str, id: u64, json: String| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},{json},"country_code":"{cc}","centroid":[3.67,51.13]}}]}}"#)
    };
    let street = |cc: &str, id: u64, name: &str, city: &str, pc: &str| {
        let house = format!(r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"31","address":{{"street":"{name}","city":"{city}"}},"postcode":"{pc}""#);
        let street = format!(r#""osm_key":"highway","osm_value":"residential","categories":["osm.highway.residential"],"address_type":"street","importance":0.05,"name":{{"name":"{name}"}},"address":{{"city":"{city}"}},"postcode":"{pc}""#);
        place(cc, id, street) + "\n" + &place(cc, id + 1, house)
    };
    let postcode = |cc: &str, id: u64, pc: &str, city: &str| {
        place(cc, id, format!(r#""osm_key":"place","osm_value":"postcode","categories":["osm.place.postcode"],"address_type":"other","importance":0.3,"name":{{"name":"{pc}"}},"address":{{"city":"{city}"}}"#))
    };
    let mut lines = vec![
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"be","name":{"name":"België"}},{"country_code":"dk","name":{"name":"Danmark"}}]}"#.to_string(),
        street("be", 10, "Hospitaalstraat", "Evergem", "9940"),
        street("be", 20, "Hospitaalstraat", "Brugge", "8000"),
        street("be", 30, "Chaussée de Wavre", "Bruxelles", "1300"),
        street("be", 50, "Dom Modest Van Asschelaan", "Aalst", "9320"),
        postcode("be", 40, "9940", "Evergem"),
        postcode("dk", 41, "9940", "Læsø"),
        postcode("be", 42, "1300", "Wavre"),
    ];
    // a name that many streets have, one of them in 1910
    lines.extend((0..200).map(|n| street("be", 1000 + 2 * n, "Kerkstraat", &format!("Stad {n}"), &(1800 + n).to_string())));
    let dir = TempDir::new("village");
    let opts = options(&dir);
    build::build((lines.join("\n") + "\n").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    for (q, id) in [
        ("Hospitaalstraat+31,+9940+Sleidinge", 11),
        ("9940+Sleidinge,+Hospitaalstraat+31", 11),
        ("Hospitaalstraat+31,+9940+Evergem", 11),
        ("Kerkstraat+31,+1910+Nederokkerzeel", 1221),
        ("Kerkstraat+31,+1910", 1221),
        // the town or the postcode where nothing else is meant
        ("1300+Wavre", 42),
        ("9940+Evergem", 40),
        ("9940", 40),
    ] {
        let p = first(&e, &format!("q={q}"), false);
        assert_eq!(p["osm_id"].as_u64(), Some(id), "{q}: {p}");
    }
    // the street, where the house isn't there: the typo search finds it with most of the words
    assert!(features(&e, "q=Dom+Modest+Van+Asschelaan+131,+9320+Nieuwerkerken", false).iter().any(|f| f["properties"]["osm_id"] == 50));
    // no house of another postcode for one that isn't there
    assert!(!features(&e, "q=Hospitaalstraat+31,+3500+Sleidinge", false).iter().any(|f| f["properties"]["housenumber"] == "31"));
}

/// The same without a postcode: the house on the street of that name near the village.
#[test]
fn addresses_with_a_village_the_address_does_not_have() {
    let place = |id: u64, at: [f64; 2], json: String| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},{json},"country_code":"be","centroid":{at:?}}}]}}"#)
    };
    let village = |id: u64, at: [f64; 2], name: &str, kind: &str, city: &str| {
        place(id, at, format!(r#""osm_key":"place","osm_value":"village","categories":["osm.place.village"],"address_type":"{kind}","importance":0.3,"name":{{"name":"{name}"}},"address":{{"city":"{city}"}}"#))
    };
    let street = |id: u64, at: [f64; 2], importance: f64, name: &str, city: &str, numbers: &[&str]| {
        let mut lines = vec![place(id, at, format!(r#""osm_key":"highway","osm_value":"residential","categories":["osm.highway.residential"],"address_type":"street","importance":{importance},"name":{{"name":"{name}"}},"address":{{"city":"{city}"}}"#))];
        lines.extend((id + 1..).zip(numbers).map(|(id, n)| {
            place(id, at, format!(r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"{n}","address":{{"street":"{name}","city":"{city}"}}"#))
        }));
        lines.join("\n")
    };
    let lines = [
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"be","name":{"name":"België"}},{"country_code":"nl","name":{"name":"Nederland"}}]}"#.to_string(),
        village(1, [4.30, 51.00], "Steenhuffel", "district", "Londerzeel"),
        village(2, [4.30, 51.03], "Londerzeel", "city", "Londerzeel"),
        village(3, [4.40, 51.00], "Heilige Kruis", "district", "Meise"),
        place(9, [4.30, 51.03], r#""osm_key":"place","osm_value":"postcode","categories":["osm.place.postcode"],"address_type":"other","importance":0.3,"name":{"name":"1840"},"address":{"city":"Londerzeel"}"#.to_string()),
        // the village's, the next town's (better known), and one far away
        street(10, [4.301, 51.001], 0.05, "Hendolfstraat", "Londerzeel", &["15", "17", "61/63", "71-73", "1840"]),
        street(20, [4.38, 51.00], 0.2, "Hendolfstraat", "Meise", &["15", "99"]),
        street(30, [5.30, 51.00], 0.3, "Hendolfstraat", "Hasselt", &["15", "77"]),
        // a longer name beside it
        street(40, [4.30, 51.00], 0.04, "Oude Hendolfstraat", "Londerzeel", &["15", "33"]),
        // the town's street without the second s, and with it in the next town
        village(4, [3.30, 50.85], "Harelbeke", "city", "Harelbeke"),
        street(50, [3.31, 50.853], 0.05, "Vooruitgangstraat", "Harelbeke", &["21"]),
        street(60, [3.272, 50.821], 0.05, "Vooruitgangsstraat", "Kortrijk", &["21"]),
        // the next town's street is nearer than that of the village's own town
        village(5, [2.97, 51.20], "Zandvoorde", "district", "Oostende"),
        street(70, [2.93, 51.22], 0.05, "Dorpsstraat", "Oostende", &["103"]),
        street(80, [2.97, 51.185], 0.05, "Dorpsstraat", "Gistel", &["103"]),
        // two villages of one name, in two countries
        village(6, [4.50, 51.36], "Heide", "district", "Kalmthout"),
        street(90, [4.51, 51.36], 0.05, "Kapelstraat", "Kalmthout", &["3"]),
        village(7, [5.98, 51.50], "Heide", "district", "Venray").replace(r#""be""#, r#""nl""#),
        street(100, [5.98, 51.501], 0.05, "Kapelstraat", "Venray", &["3"]).replace(r#""be""#, r#""nl""#),
        // a village, and far away (on a phone: in another region) a town of its name with the same street
        village(8, [3.40, 50.93], "Wakken", "district", "Dentergem"),
        street(110, [3.401, 50.93], 0.05, "Statiestraat", "Dentergem", &["88"]),
        street(120, [9.00, 51.00], 0.05, "Statiestraat", "Wakken", &["90"]),
    ];
    let dir = TempDir::new("near-village");
    let opts = options(&dir);
    build::build((lines.join("\n") + "\n").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    for (q, id) in [
        ("Hendolfstraat+15+Steenhuffel", 11),
        ("Hendolfstraat+15,+Steenhuffel", 11),
        ("15+Hendolfstraat+Steenhuffel", 11),
        ("Steenhuffel,+Hendolfstraat+15", 11),
        ("Hendolfstraat+15+Heilige+Kruis", 21),
        ("15+Hendolfstraat+Heilige+Kruis", 21),
        // a number that the house has in another form
        ("Hendolfstraat+61-63+Steenhuffel", 13),
        ("Hendolfstraat+71-73+Steenhuffel", 14),
        // a number that looks like a postcode
        ("Hendolfstraat+1840+Steenhuffel", 15),
        ("Steenhuffel,+Hendolfstraat+1840", 15),
        ("1840+Hendolfstraat,+Steenhuffel", 9),
        ("1840+Londerzeel", 9),
        ("1840+Steenhuffel", 9),
        ("Vooruitgangsstraat+21+Harelbeke", 51),
        ("Dorpsstraat+103+Zandvoorde", 71),
        ("Kapelstraat+3+Heide&lat=51.36&lon=4.5&zoom=12", 91),
        ("Kapelstraat+3+Heide&lat=51.36&lon=4.8&zoom=8", 91),
        ("Kapelstraat+3+Heide&lat=51.5&lon=5.98&zoom=12", 101),
        // whatever the map shows
        ("Hendolfstraat+15+Steenhuffel&lat=51.0&lon=5.3&zoom=14", 11),
        // the town that the address has, whose street lacks the number: not the next town's house
        ("Hendolfstraat+99+Londerzeel", 10),
        ("Statiestraat+88+Wakken", 120),
    ] {
        let p = first(&e, &format!("q={q}"), false);
        assert_eq!(p["osm_id"].as_u64(), Some(id), "{q}: {p}");
    }
    // a search of some layers doesn't see the town's street, which has every word and lacks the number
    assert!(features(&e, "q=Hendolfstraat+99+Londerzeel&layer=house", false).is_empty());
    // the only number 77 is far from the village, the only 33 on a street of another name
    for q in ["Hendolfstraat+77+Steenhuffel", "Hendolfstraat+33+Steenhuffel"] {
        let houses = features(&e, &format!("q={q}"), false);
        assert!(!houses.iter().any(|f| f["properties"]["type"] == "house"), "{q}: {houses:?}");
    }
}

/// Türkiye: streets with numbers for names, and the address as people write it, with the quarter
/// (that of the house: a street runs through several), floor and flat.
#[test]
fn numbered_streets() {
    let place = |id: u64, json: String| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},{json},"country_code":"tr","centroid":[30.76,36.86]}}]}}"#)
    };
    let street = |id: u64, name: &str, quarter: &str| {
        place(id, format!(r#""osm_key":"highway","osm_value":"residential","categories":["osm.highway.residential"],"address_type":"street","importance":0.05,"name":{{"name":"{name}"}},"address":{{"city":"Antalya","suburb":"{quarter}"}},"postcode":"07160""#))
    };
    let house = |id: u64, name: &str, hn: &str, quarter: &str| {
        place(id, format!(r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"{hn}","address":{{"street":"{name}","city":"Antalya","suburb":"{quarter}"}},"postcode":"07160""#))
    };
    let mut lines = vec![
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"tr","name":{"name":"Türkiye"}}]}"#.to_string(),
        place(1, r#""osm_key":"place","osm_value":"postcode","categories":["osm.place.postcode"],"address_type":"other","importance":0.3,"name":{"name":"07160"},"address":{"city":"Antalya"}"#.to_string()),
        street(10, "1974. Sokak", "Fener"),
        house(11, "1974. Sokak", "22", "Fener"),
        street(20, "641/1. Sokak", "Fener"),
        house(21, "641/1. Sokak", "8", "Fener"),
        street(30, "Lara Caddesi", "Fener"),
        house(31, "Lara Caddesi", "5", "Fener"),
        house(32, "Lara Caddesi", "7/D", "Çağlayan Mahallesi"),
        street(40, "20. Sokak", "Fener"),
        house(41, "20. Sokak", "3", "Fener"),
        street(50, "50 Sk.", "Fener").replace("30.76,36.86", "36.9,37.5"),
        street(60, "50. Sokak", "Fener"),
    ];
    // the neighbours, with the same house numbers and one called like the street
    for n in 0..200 {
        lines.push(street(1000 + 10 * n, &format!("{}. Sokak", 2200 + n), "Fener"));
        for (i, hn) in ["22", "8", "20"].iter().enumerate() {
            lines.push(house(1001 + 10 * n + i as u64, &format!("{}. Sokak", 2200 + n), hn, "Fener"));
        }
    }
    let dir = TempDir::new("tr");
    let opts = options(&dir);
    build::build((lines.join("\n") + "\n").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    for (q, id) in [
        ("1974+Sokak+22,+07160+Antalya", 11),
        ("1974+sokak+22&lat=36.86&lon=30.76&zoom=14", 11),
        ("Fener+Mah.+1974.+Sk.+No:22/3+07160+Antalya", 11),
        ("1974+nolu+sokak+no+22+antalya", 11),
        ("641/1.+Sk.+No:8+Antalya", 21),
        ("Lara+Cad.+No:5+Kat:2+Daire:3+07160+Antalya", 31),
        ("Çağlayan+Mah.+Lara+Cad.+No:7/D+Kat:2+Daire:3+07160+Antalya", 32),
        // the one here, whichever way OSM writes it
        ("50+sokak&lat=37.5&lon=36.9&zoom=14", 50),
        // the street, not a number 20 in another one
        ("20.+Sokak,+Antalya", 40),
    ] {
        let p = first(&e, &format!("q={q}"), false);
        assert_eq!(p["osm_id"].as_u64(), Some(id), "{q}: {p}");
    }
    // the house isn't in the quarter typed: no other quarter's instead
    assert!(!features(&e, "q=Kemer+Mah.+Lara+Cad.+No:5+Antalya", false).iter().any(|f| f["properties"]["osm_id"] == 31));
}

/// House numbers that are a range of numbers ("8A-8C", "12-16"): found as typed, and by a
/// number they cover that the street doesn't have on its own.
#[test]
fn house_number_ranges() {
    let place = |id: u64, json: String| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},{json},"country_code":"lu"}}]}}"#)
    };
    let house = |id: u64, hn: &str, lon: f64| {
        place(
            id,
            format!(
                r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"{hn}","address":{{"street":"Lëtzebuergerstrooss","city":"Frisange"}},"centroid":[{lon},49.51]"#
            ),
        )
    };
    let dump = [
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"lu","name":{"name":"Lëtzebuerg"}}]}"#.to_string(),
        place(1, r#""osm_key":"highway","osm_value":"residential","categories":["osm.highway.residential"],"address_type":"street","importance":0.05,"name":{"name":"Lëtzebuergerstrooss"},"address":{"city":"Frisange"},"centroid":[6.2,49.51],"bbox":[6.19,49.511,6.21,49.509]"#.to_string()),
        house(10, "8A-8C", 6.201),
        house(11, "12-16", 6.202),
        house(12, "14", 6.203),
        house(13, "3", 6.204),
        house(14, "5a-c", 6.205),
    ]
    .join("\n")
        + "\n";
    let dir = TempDir::new("hn-ranges");
    let opts = options(&dir);
    build::build(dump.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let hn = |q: &str| {
        let p = first(&e, &format!("q={}", q.replace(' ', "+")), false);
        (p["osm_id"].as_u64(), p["housenumber"].as_str().map(str::to_string))
    };
    let house = |id: u64, hn: &str| (Some(id), Some(hn.to_string()));
    // as OSM writes it
    assert_eq!(hn("L%C3%ABtzebuergerstrooss 8A-8C, Frisange"), house(10, "8A-8C"));
    assert_eq!(hn("Letzebuergerstrooss 8a - 8c Frisange"), house(10, "8A-8C"));
    assert_eq!(hn("Letzebuergerstrooss 12-16 Frisange"), house(11, "12-16"));
    // a number the range covers: the house is at that address
    for n in ["8A", "8b", "8C"] {
        assert_eq!(hn(&format!("Letzebuergerstrooss {n} Frisange")), house(10, "8A-8C"), "{n}");
    }
    assert_eq!(hn("Letzebuergerstrooss 5b Frisange"), house(14, "5a-c"));
    // (the street has no 8 of its own: the house at 8 is 8A-8C)
    assert_eq!(hn("Letzebuergerstrooss 8 Frisange"), house(10, "8A-8C"));
    assert_eq!(hn("Letzebuergerstrooss 16 Frisange"), house(11, "12-16"));
    // … but the street's own number comes first, and 13 is on the other side of the street
    assert_eq!(hn("Letzebuergerstrooss 14 Frisange"), house(12, "14"));
    assert_eq!(hn("Letzebuergerstrooss 13 Frisange").1, None);
}

/// The street in the town typed lacks the house number, a village's street of that name in the
/// district called like the town has it: the street comes first, unless the query means the village.
#[test]
fn a_street_without_the_number_in_the_town_typed() {
    let place = |id: u64, json: String| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},{json},"country_code":"de"}}]}}"#)
    };
    // town, postcode, position
    let town = ("Tübingen", "72074", (9.05, 48.52));
    let village = ("Ammerbuch", "72119", (8.95, 48.55));
    let address = |t: (&str, &str, (f64, f64))| {
        format!(r#""city":"{}","county":"Landkreis Tübingen","state":"Baden-Württemberg""#, t.0)
    };
    let city = |id: u64, t: (&str, &str, (f64, f64)), importance: f64| {
        let json = format!(
            r#""osm_key":"place","osm_value":"town","categories":["osm.place.town"],"address_type":"city","importance":{importance},"name":{{"name":"{}"}},"address":{{"county":"Landkreis Tübingen","state":"Baden-Württemberg"}},"centroid":[{},{}]"#,
            t.0, t.2.0, t.2.1
        );
        place(id, json)
    };
    let street = |id: u64, name: &str, t: (&str, &str, (f64, f64))| {
        let (lon, lat) = t.2;
        let json = format!(
            r#""osm_key":"highway","osm_value":"residential","categories":["osm.highway.residential"],"address_type":"street","importance":0.05,"name":{{"name":"{name}"}},"postcode":"{}","address":{{{}}},"centroid":[{lon},{lat}],"bbox":[{},{},{},{}]"#,
            t.1,
            address(t),
            lon - 0.001,
            lat + 0.001,
            lon + 0.001,
            lat - 0.001
        );
        place(id, json)
    };
    let house = |id: u64, name: &str, hn: &str, t: (&str, &str, (f64, f64))| {
        let json = format!(
            r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"{hn}","postcode":"{}","address":{{"street":"{name}",{}}},"centroid":[{},{}]"#,
            t.1,
            address(t),
            t.2.0,
            t.2.1
        );
        place(id, json)
    };
    let dump = [
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"de","name":{"name":"Deutschland"}}]}"#.to_string(),
        city(1, town, 0.5),
        city(2, village, 0.3),
        street(10, "Gartenstraße", town),
        house(11, "Gartenstraße", "16", town),
        house(12, "Gartenstraße", "18", town),
        house(13, "Gartenstraße", "30/31", town),
        street(20, "Gartenstraße", village),
        house(21, "Gartenstraße", "17", village),
        house(22, "Gartenstraße", "31", village),
        house(23, "Gartenstraße", "300", village),
        // a street without any numbers in the town
        street(30, "Lindenweg", town),
        street(40, "Lindenweg", village),
        house(41, "Lindenweg", "5", village),
        // a street only the village has
        street(50, "Mühlgasse", village),
        house(51, "Mühlgasse", "4", village),
        // two streets of the town, one of them written with the abbreviation
        street(60, "Sankt Georgen", town),
        house(61, "Sankt Georgen", "7", town),
        street(62, "St. Georgen", town),
        street(70, "Tübingenstraße", village),
        house(71, "Tübingenstraße", "9", village),
        street(72, "Tor nach Tübingen", town),
        house(73, "Tor nach Tübingen", "8", town),
        // two streets of one name in the town, the second goes on into the village, where its number 6 is
        street(80, "Talweg", (town.0, town.1, (9.01, 48.50))),
        street(81, "Talweg", (town.0, town.1, (8.97, 48.55))),
        street(82, "Talweg", (village.0, village.1, (8.9695, 48.55))),
        house(83, "Talweg", "6", (village.0, village.1, (8.9705, 48.55))),
        // a number in the street's name
        street(90, "Straße 17 Juni", town),
        house(91, "Straße 17 Juni", "16", town),
        street(92, "Straße 17 Juni", village),
        house(93, "Straße 17 Juni", "17", village),
        house(94, "Straße 17 Juni", "18", village),
        // another street in the town than the village's
        street(100, "Alte Kirchstraße", town),
        street(101, "Zur Kirchstraße", village),
        house(102, "Zur Kirchstraße", "5", village),
        // a house on another street of the town, which has the typed words too
        street(110, "Schulstraße", town),
        street(111, "Schulstraße", village),
        house(112, "Schulstraße", "9", village),
        // too far away for the town's district, but a longer name than the one typed
        street(113, "Alte Schulstraße", ("Fern", "94000", (12.5, 48.55))),
        house(114, "Alte Schulstraße", "9", ("Fern", "94000", (12.5, 48.55))),
    ]
    .join("\n")
        + "\n";
    let dir = TempDir::new("other-town");
    let opts = options(&dir);
    build::build(dump.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    for (q, id) in [
        ("Gartenstraße 17 Tübingen", 10),
        ("Gartenstraße 17, 72074 Tübingen", 10),
        ("Gartenstraße 16 Tübingen", 11),
        // half of a double number
        ("Gartenstraße 31 Tübingen", 13),
        ("Lindenweg 5 Tübingen", 30),
        ("Gartenstr. 17 Tübingen", 10),
        // (not the village's number 17, once its 18 comes after the street)
        ("Straße 17 Juni 18 Tübingen", 90),
        ("Straße 17 Juni 16 Tübingen", 91),
        // the village's postcode, its name, the district's whole name
        ("Gartenstraße 17, 72119 Tübingen", 21),
        ("Gartenstraße 17 Ammerbuch", 21),
        ("Gartenstraße 17 Landkreis Tübingen", 21),
        // a house in the town itself, whatever a street's name has of the words
        ("St. Georgen 7 Tübingen", 61),
        // no street typed: the one that begins like the town, not any street there
        ("9 Tübingen", 71),
        // the house is on a street of the town that goes on into the village
        ("Talweg 6 Tübingen", 83),
        // the town has no such street, or it ends long before that number
        ("Mühlgasse 4 Tübingen", 51),
        ("Gartenstraße 300 Tübingen", 23),
        ("Kirchstr. 5 Tübingen", 102),
        ("Schulstr. 9 Tübingen", 110),
    ] {
        assert_eq!(ids(&e, &format!("q={}", q.replace(' ', "+")))[0], id, "{q}");
    }
    // the village's house is still there, as the next result
    assert_eq!(ids(&e, "q=Gartenstraße+17+Tübingen")[..2], [10, 21]);
}

/// "Reinach AG": the canton's letters behind a town, where only the town of the houses has them.
/// Without the house, the street in that town comes, not nothing or a street elsewhere.
#[test]
fn letters_of_the_canton_behind_a_town() {
    let place = |cc: &str, id: u64, json: String| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},{json},"country_code":"{cc}"}}]}}"#)
    };
    // country, address, postcode, position
    let aargau = ("ch", r#""city":"Reinach","county":"Bezirk Kulm","state":"Aargau""#, "5734", (8.18, 47.25));
    let aargau_post = ("ch", r#""city":"Reinach AG","county":"Bezirk Kulm","state":"Aargau""#, "5734", (8.18, 47.25));
    let basel = ("ch", r#""city":"Reinach","county":"Bezirk Arlesheim","state":"Basel-Landschaft""#, "4153", (7.59, 47.49));
    let basel_stadt = ("ch", r#""city":"Basel","state":"Basel-Stadt""#, "4051", (7.59, 47.56));
    let brugg = ("ch", r#""city":"Brugg","county":"Bezirk Brugg","state":"Aargau""#, "5200", (8.20, 47.48));
    let brugg_post = ("ch", r#""city":"Brugg AG","county":"Bezirk Brugg","state":"Aargau""#, "5200", (8.20, 47.48));
    let windisch = ("ch", r#""city":"Windisch","county":"Bezirk Brugg","state":"Aargau""#, "5210", (8.22, 47.48));
    let mauren = ("li", r#""city":"Mauren","county":"Unterland""#, "9493", (9.54, 47.22));
    let germany = ("de", r#""city":"Reinach","state":"Bayern""#, "80331", (11.5, 48.1));
    type At<'a> = (&'a str, &'a str, &'a str, (f64, f64));
    let street = |id: u64, name: &str, importance: f64, (cc, address, pc, (lon, lat)): At| {
        place(cc, id, format!(r#""osm_key":"highway","osm_value":"residential","categories":["osm.highway.residential"],"address_type":"street","importance":{importance},"name":{{"name":"{name}"}},"address":{{{address}}},"postcode":"{pc}","centroid":[{lon},{lat}]"#))
    };
    let house = |id: u64, name: &str, hn: &str, (cc, address, pc, (lon, lat)): At| {
        place(cc, id, format!(r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"{hn}","address":{{"street":"{name}",{address}}},"postcode":"{pc}","centroid":[{lon},{lat}]"#))
    };
    let dump = [
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"ch","name":{"name":"Schweiz/Suisse/Svizzera/Svizra"}},{"country_code":"li","name":{"name":"Liechtenstein"}},{"country_code":"de","name":{"name":"Deutschland"}}]}"#.to_string(),
        street(1, "Hauptstrasse", 0.05, aargau),
        house(10, "Hauptstrasse", "11", aargau_post),
        street(2, "Hauptstrasse", 0.06, basel),
        house(20, "Hauptstrasse", "12", basel),
        street(3, "Hauptstrasse", 0.07, germany),
        house(30, "Hauptstrasse", "13", germany),
        street(4, "Bahnhofstrasse", 0.05, brugg),
        house(40, "Bahnhofstrasse", "1", brugg_post),
        street(5, "Bahnhofstrasse", 0.06, windisch),
        house(50, "Bahnhofstrasse", "1", windisch),
        street(6, "Oxnerweg", 0.05, mauren),
        street(7, "Hauptstrasse", 0.05, basel_stadt),
        place("ch", 8, format!(r#""osm_key":"place","osm_value":"hamlet","categories":["osm.place.hamlet"],"address_type":"district","importance":0.05,"name":{{"name":"Wyssbach"}},"address":{{{}}},"postcode":"5734","centroid":[8.19,47.26]"#, aargau.1)),
        street(9, "Wyssbachstrasse", 0.05, aargau),
        street(70, "Strasse 89", 0.07, aargau),
        street(71, "Strasse 7", 0.05, aargau),
        house(60, "Oxnerweg", "15", mauren),
    ]
    .join("\n")
        + "\n";
    let dir = TempDir::new("letters");
    let opts = options(&dir);
    build::build(dump.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    for (q, id) in [
        ("Hauptstrasse 11 Reinach AG", 10),
        ("Hauptstrasse Reinach AG", 1),
        ("Hauptstrasse 10 Reinach AG", 1),
        // the houses are in "Reinach AG", the street in Reinach has none: also with the canton's name
        ("Hauptstrasse 10 Reinach Aargau", 1),
        ("Hauptstr. 10 Reinach AG", 1),
        // the hamlet, not Wyssbachstrasse
        ("Wyssbach 997 Reinach", 8),
        ("Hauptstrasse 10, 5734 Reinach AG", 1),
        ("Hauptstrasse 9999 Reinach (AG)", 1),
        ("Hauptstrasse 10 Reinach BL", 2),
        ("Hauptstrasse 12 Reinach BL", 20),
        // (not the 12 in Basel-Landschaft)
        ("Hauptstrasse 12 Basel BS", 7),
        ("Bahnhofstrasse 999 Brugg AG", 4),
        ("Oxnerweg 15 Mauren FL", 60),
        ("Oxnerweg 99 Mauren FL", 6),
    ] {
        assert_eq!(ids(&e, &format!("q={}", q.replace(' ', "+"))).first(), Some(&id), "{q}");
    }
    // (7/12 may be the house number, but the street isn't Strasse 89)
    assert_eq!(ids(&e, "q=Strasse+7+12+Reinach"), [71]);
}

/// A street by part of its name in another language than the one shown, and by a word for "street"
/// that its name on the map lacks. The phone's port is checked with the same places
/// (OfflineSearchTest, fixtures/README.md).
#[test]
fn streets_by_their_names_abroad() {
    let dir = TempDir::new("street-names");
    let opts = options(&dir);
    build::build(include_str!("../testdata/street-names.jsonl").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let ask = |q: &str, lang: &str| {
        let near = if q.contains("Rustaveli") { "lat=41.7&lon=44.8" } else { "lat=37.977&lon=23.726" };
        ids(&e, &format!("q={}&{near}&zoom=14&lang={lang}", q.replace(' ', "+")))
    };
    for lang in ["en", "de", "default"] {
        // before the theatre and the café on it
        for q in ["Rustaveli Avenue", "Rustaveli Avenue, Tbilisi", "Shota Rustaveli Avenue"] {
            assert_eq!(ask(q, lang).first(), Some(&1), "{q}, {lang}");
        }
        assert_eq!(ask("Kifisias Avenue", lang).first(), Some(&8), "{lang}");
        // it is only called Αδριανού; a café on it is "Street Coffee". A station's entrance and a bus
        // stop next to the map (highway=bus_stop, no street) have just the name typed, a street 9 km
        // away has "Street" in a longer name: they don't end the search
        let found = ask("Adrianou Street", lang);
        assert_eq!(found.iter().find(|id| ![7, 12, 14].contains(*id)), Some(&5), "{lang}: {found:?}");
        assert!(found.contains(&6) && found.contains(&12), "{lang}: {found:?}");
        // and of the streets both, though Malta's "St." for "Street" finds the far one a second time
        assert_eq!(ask("Adrianou Street&layer=street", lang), [5, 14], "{lang}");
        // without "Street" the search also finds a restaurant, a longer name and one 55 km away
        let without = ask("Adrianou", lang);
        assert!([5, 9, 10, 11].iter().all(|id| without.contains(id)), "{lang}: {without:?}");
        assert!(![9, 10, 11].iter().any(|id| found.contains(id)), "{lang}: {found:?}");
        assert_eq!(ask("Street Coffee", lang).first(), Some(&6), "{lang}");
        // the start of "Coffee", though "C" is short for "Calle" in Spain
        assert_eq!(ask("Adrianou C", lang).first(), Some(&6), "{lang}");
    }
}

/// Czech addresses: two house numbers ("681/18", people type either), postcodes in two halves.
/// Elsewhere "14/1" is another house than 14.
#[test]
fn czech_addresses() {
    let place = |cc: &str, id: u64, json: String| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"W","object_id":{id},{json},"country_code":"{cc}"}}]}}"#)
    };
    let street = |cc: &str, id: u64, name: &str, city: &str, pc: &str| {
        place(cc, id, format!(r#""osm_key":"highway","osm_value":"residential","categories":["osm.highway.residential"],"address_type":"street","importance":0.05,"name":{{"name":"{name}"}},"address":{{"city":"{city}"}},"postcode":"{pc}","centroid":[14.42,50.08]"#))
    };
    let house = |cc: &str, id: u64, hn: &str, name: &str, city: &str, pc: &str| {
        place(cc, id, format!(r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"{hn}","address":{{"street":"{name}","city":"{city}"}},"postcode":"{pc}","centroid":[14.42,50.08]"#))
    };
    let dump = [
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"cz","name":{"name":"Česko"}},{"country_code":"de","name":{"name":"Deutschland"}}]}"#.to_string(),
        street("cz", 1, "Vodičkova", "Praha", "116 47"),
        house("cz", 10, "18/681", "Vodičkova", "Praha", "110 00"),
        house("cz", 11, "681/18", "Vodičkova", "Praha", "110 00"),
        street("de", 2, "Schießwasen", "Waldstetten", "73550"),
        house("de", 20, "14/1", "Schießwasen", "Waldstetten", "73550"),
    ]
    .join("\n")
        + "\n";
    let dir = TempDir::new("czech");
    let opts = options(&dir);
    build::build(dump.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let hn = |q: &str| first(&e, &format!("q={}", q.replace(' ', "+")), false)["housenumber"].as_str().map(str::to_string);
    let found = |hn: &str| Some(hn.to_string());
    assert_eq!(hn("Vodickova 681/18, 110 00 Praha"), found("681/18"));
    // the number along the street before the one in the town
    assert_eq!(hn("Vodickova 18 Praha"), found("681/18"));
    assert_eq!(hn("Vodickova 681, 110 00 Praha"), found("18/681"));
    assert_eq!(hn("Vodickova 19 Praha"), None);
    assert_eq!(hn("Schiesswasen 14 Waldstetten"), None);
}

/// "407 11 Děčín" is a postcode and its town, not the house 11 or 407 there.
#[test]
fn a_postcode_in_two_halves_before_the_houses_of_its_numbers() {
    let place = |id: u64, json: &str, city: &str, pc: &str| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"N","object_id":{id},{json},"address":{{{city}}},"postcode":"{pc}","country_code":"cz","centroid":[14.2,50.{id}]}}]}}"#)
    };
    let postcode = |id, name: &str, city: &str| {
        place(id, &format!(r#""osm_key":"place","osm_value":"postcode","categories":["osm.place.postcode"],"address_type":"other","importance":0.0,"name":{{"name":"{name}"}}"#), city, name)
    };
    let house = |id, hn: &str, village: &str, pc: &str| {
        let city = format!(r#""street":"{village}","city":"{village}""#);
        place(id, &format!(r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"{hn}""#), &city, pc)
    };
    let (_dir, e) = index_of(
        "postcode-halves",
        vec![
            postcode(10, "407 11", r#""city":"Děčín""#),
            house(11, "11", "Děčín", "405 02"),
            house(12, "407", "Děčín", "405 02"),
            // the houses of a postcode are in two villages, and it is in the other one
            postcode(13, "252 45", r#""city":"Březová","other":["Zvole"]"#),
            house(14, "252", "Zvole", "252 45"),
            // a postcode of another town
            postcode(15, "110 00", r#""city":"Praha""#),
            house(16, "110", "Zvole", "252 45"),
            // the same postcode in another town, and one with its halves the other way round
            house(17, "110", "Praha", "118 00"),
            postcode(90, "110 00", r#""city":"Pramanta""#),
            postcode(91, "00-110", r#""city":"Pragowiec""#),
        ],
    );
    let first = |q: &str| ids(&e, &format!("q={}", q.replace(' ', "+")))[0];
    assert_eq!(first("407 11 Děčín"), 10);
    assert_eq!(first("Decin 407 11"), 10);
    // while the town is being typed
    assert_eq!(first("407 11 Děč"), 10);
    assert_eq!(first("252 45 Zvole"), 13);
    // the house with its postcode, and one where the postcode isn't
    assert_eq!(first("Zvole 252, 252 45"), 14);
    assert_eq!(first("Děčín 11"), 11);
    assert_eq!(first("110 00 Zvole"), 16);
    // the one nearer to the map stays the first
    let near = |at: &str| ids(&e, &format!("q=110+00+Pra&lon=14.2&lat={at}&zoom=12"));
    assert_eq!(near("50.15")[..3], [15, 90, 17]);
    assert_eq!(near("50.90")[..3], [90, 15, 17]);
}

/// A postcode typed with the name of a place that isn't the one its entry names.
#[test]
fn a_postcode_with_a_place_around_it() {
    let place = |cc: &str, id: u64, json: &str, rest: &str| {
        format!(r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"R","object_id":{id},{json},"country_code":"{cc}",{rest}}}]}}"#)
    };
    let postcode = |cc, id, name: &str, city: &str, at: &str| {
        place(cc, id, &format!(r#""osm_key":"place","osm_value":"postcode","categories":["osm.place.postcode"],"address_type":"other","importance":0.0,"name":{{"name":"{name}"}},"address":{{"city":"{city}"}}"#), at)
    };
    let town = |cc, id, name: &str, value: &str, rest: &str| {
        place(cc, id, &format!(r#""osm_key":"place","osm_value":"{value}","categories":["osm.place.{value}"],"address_type":"city","importance":0.6,"name":{{"name":"{name}"}}"#), rest)
    };
    let house = |cc, id, hn: &str, street: &str, rest: &str| {
        place(cc, id, &format!(r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"{hn}","address":{{"street":"{street}","city":"{street}"}}"#), rest)
    };
    let (_dir, e) = index_of(
        "postcode-around",
        vec![
            // a municipality with many postcodes, and one of them in it
            town("dk", 1, "Vejle Kommune", "municipality", r#""centroid":[9.4,55.75],"bbox":[9.1,55.9,9.7,55.6]"#),
            postcode("at", 9, "7321", "Unterfrauenhaid", r#""centroid":[16.5,47.57]"#),
            postcode("dk", 2, "7321", "Gadbjerg", r#""centroid":[9.3,55.77]"#),
            postcode("dk", 3, "9990", "Skagen", r#""centroid":[10.6,57.7]"#),
            // a village that has the postcode of the next one
            town("fr", 4, "Saint-Gonlay", "village", r#""postcode":"35750","centroid":[-2.06,48.11],"bbox":[-2.1,48.15,-2.0,48.05]"#),
            postcode("fr", 5, "35750", "Iffendic", r#""centroid":[-2.05,48.12]"#),
            // a house whose number is half of its postcode, which another village has
            house("cz", 6, "11", "Loukov", r#""postcode":"294 11","centroid":[15.0,50.55]"#),
            house("cz", 8, "1329", "Loukov", r#""postcode":"294 11","centroid":[15.0,50.56]"#),
            postcode("cz", 7, "294 11", "Žďár", r#""centroid":[15.05,50.54]"#),
            // (the same number in other countries)
            postcode("se", 10, "294 11", "Sölvesborg", r#""centroid":[14.6,56.05]"#),
            postcode("tr", 11, "29411", "Kelkit", r#""centroid":[39.4,40.1]"#),
            // a street typed with its postcode, and a house with half of it for its number
            place("cz", 12, r#""osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"110","address":{"street":"Dlouhá","city":"Praha"}"#, r#""postcode":"110 00","centroid":[14.42,50.09]"#),
            postcode("cz", 13, "110 00", "Praha", r#""centroid":[14.43,50.08]"#),
        ],
    );
    let found = |q: &str| ids(&e, &format!("q={}", q.replace(' ', "+")));
    assert_eq!(found("7321 Vejle Kommune")[..2], [2, 1]);
    assert_eq!(found("Vejle Kommune")[0], 1);
    assert_eq!(found("35750 Saint-Gonlay")[0], 4);
    assert_eq!(found("294 11 Loukov")[..2], [7, 6]);
    assert_eq!(found("Dlouhá 110 00")[0], 12);
    assert_eq!(found("Loukov 11, 294 11")[0], 6);
    // (1329 could be a postcode as well)
    assert_eq!(found("Loukov 1329, 294 11")[0], 8);
}

/// A corridor in a shopping centre with the address of the centre: it is shown as that address, with its street.
#[test]
fn a_corridor_is_a_house_number() {
    let corridor = r#"{"type":"Place","content":[{"object_type":"W","object_id":1,"osm_key":"highway","osm_value":"corridor","categories":["osm.highway.corridor"],"address_type":"house","importance":0.00001,"housenumber":"18","address":{"street":"Pobreška cesta","city":"Maribor"},"postcode":"2000","country_code":"si","centroid":[15.652,46.553]}]}"#;
    let (_dir, e) = index_of("corridor", vec![corridor.to_string()]);
    let p = first(&e, "q=Pobreska+cesta+18+Maribor", false);
    assert_eq!((p["street"].as_str(), p["housenumber"].as_str()), (Some("Pobreška cesta"), Some("18")), "{p}");
}

/// Houses whose street OSM has no way for become a hidden street, made from the address of
/// the first of them in the dump, also when the parser threads deliver a later one first: they
/// take a few MB of whole lines each, and the second house is in the last, short one.
#[test]
fn hidden_street_takes_the_first_address_in_the_dump() {
    let house = |id: u64, hn: &str, de: &str| {
        format!(
            r#"{{"type":"Place","content":[{{"place_id":{id},"object_type":"N","object_id":{id},"osm_key":"building","osm_value":"yes","categories":["osm.building.yes"],"address_type":"house","importance":0.00001,"housenumber":"{hn}","address":{{"street":"Rue de la Gare","street:de":"{de}","city":"Wiltz"}},"centroid":[5.93,49.96],"country_code":"lu"}}]}}"#
        )
    };
    let mut dump = vec![
        r#"{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"fixture","database_version":"5.1.0","data_timestamp":"2026-11-01T00:00:00+00:00"}}"#.to_string(),
        r#"{"type":"CountryInfo","content":[{"country_code":"lu","name":{"name":"Lëtzebuerg"}}]}"#.to_string(),
        house(1, "1", "Bahnhofstraße"),
    ];
    // unnamed buildings without an address: parsed, then left out
    let building = r#"{"object_type":"N","object_id":9,"osm_key":"building","osm_value":"yes","centroid":[5.9,49.9],"country_code":"lu"}"#;
    dump.resize(1024, format!(r#"{{"type":"Place","content":[{}]}}"#, vec![building; 300].join(",")));
    dump.push(house(2, "2", "Am Bahnhof"));
    let dir = TempDir::new("template");
    let opts = options(&dir);
    build::build((dump.join("\n") + "\n").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let hidden: Vec<_> = (0..e.n_docs)
        .filter_map(|id| e.doc(id))
        .filter(|d| d.flags & crate::store::F_HIDDEN != 0)
        .map(|d| e.info(&d).unwrap().n)
        .collect();
    assert_eq!(hidden.len(), 1);
    assert_eq!(hidden[0].get("de").map(String::as_str), Some("Bahnhofstraße"), "{hidden:?}");
    // both houses are found by it
    let p = first(&e, "q=Bahnhofstra%C3%9Fe+2+Wiltz&lang=de", false);
    assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(2), Some("2")), "{p}");
}

/// The files of an index but meta.json (the build time, tantivy's random file names).
fn files(dir: &std::path::Path) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    for sub in [dir.to_path_buf(), dir.join("tantivy")] {
        for f in fs::read_dir(&sub).unwrap().map(|f| f.unwrap().path()).filter(|f| f.is_file()) {
            let name = f.file_name().unwrap().to_string_lossy().into_owned();
            if !name.ends_with(".json") && !name.ends_with(".lock") {
                let name =
                    if sub == dir { name } else { f.extension().unwrap().to_string_lossy().into_owned() };
                out.push((name, fs::read(&f).unwrap()));
            }
        }
    }
    out.sort();
    out
}

/// The same bytes with any number of threads and any memory (however many sort runs, group
/// ranges and text segments that gives).
#[test]
fn one_index_for_any_threads_and_memory() {
    let place = |i: u32| {
        let (street, city) = (i * 7 % 131, i * 13 % 17);
        let (lon, lat) = (6.0 + city as f64 * 0.1 + (i % 29) as f64 * 1e-4, 50.0 + (i % 31) as f64 * 1e-4);
        let named = match i % 4 {
            0 => format!(
                r#""osm_key":"highway","osm_value":"residential","address_type":"street","name":{{"name":"Straße {street}"}}"#
            ),
            1 => format!(
                r#""osm_key":"amenity","osm_value":"cafe","address_type":"house","housenumber":"{}","name":{{"name":"Café {}","name:fr":"Au {}"}}"#,
                i % 40,
                i % 97,
                i % 53
            ),
            _ => format!(
                r#""osm_key":"building","osm_value":"yes","address_type":"house","housenumber":"{}{}""#,
                i % 57,
                ["", "a", "-59 bis"][i as usize % 3]
            ),
        };
        format!(
            r#"{{"type":"Place","content":[{{"place_id":{i},"object_type":"W","object_id":{i},{named},"importance":{},"address":{{"street":"Straße {street}","city":"Stadt {city}","state":"Land","other":["Stadt {}","Straße 1"]}},"postcode":"{}","centroid":[{lon},{lat}],"country_code":"de"}}]}}"#,
            [0.1, 0.00001, 0.3][i as usize % 3],
            i % 5,
            10000 + city
        )
    };
    // the municipalities that some addresses name besides their town
    let towns = (0..5).map(|i| municipality("de", 9000 + i, &format!("Stadt {i}"), 8));
    let dump: String = (1..9000).map(place).chain(towns).map(|p| p + "\n").collect();
    let index = |threads: usize, mem_mb: usize| {
        let dir = TempDir::new(&format!("same-{threads}-{mem_mb}"));
        let opts = build::Options { threads, mem_mb, ..options(&dir) };
        build::build(dump.as_bytes(), &opts).unwrap();
        files(&opts.out)
    };
    let (one, many) = (index(1, 256), index(5, 1));
    assert!(one.iter().find(|f| f.0 == "hn.bin").is_some_and(|f| f.1.len() > 10_000));
    for (a, b) in one.iter().zip(&many) {
        assert!(a == b, "{} and {} differ", a.0, b.0);
    }
    assert_eq!(one.len(), many.len());
}

/// Names from other sources (`--names`): for a chapel the dump has without one, and for one it
/// doesn't have, which gets the town of the nearest place in the dump.
#[test]
fn names_churches_from_other_sources() {
    let dir = TempDir::new("names");
    fs::create_dir_all(&dir.0).unwrap();
    let file = dir.0.join("names.jsonl");
    let names = r#"{"osm":"W50","name":"Kapelle St. Erhard","source":"de-bw","lon":6.953,"lat":50.9401}
{"osm":"W51","name":"Kapelle St. Wendelin","source":"wikidata","lon":6.9512,"lat":50.9403,"wikidata":"Q1"}
{"osm":"N42","name":"Not the café's name","source":"wikidata","lon":6.951,"lat":50.9401}
{"osm":"W52","name":"Kapelle St. Nirgends","source":"wikidata","lon":3.0,"lat":54.0}
"#;
    fs::write(&file, names).unwrap();
    let chapel = r#"{"type":"Place","content":[{"object_type":"W","object_id":50,"name":{"old_name":"Alte Kapelle"},"osm_key":"amenity","osm_value":"place_of_worship","categories":["osm.amenity.place_of_worship"],"address_type":"house","importance":0.0001,"housenumber":"9","address":{"street":"Hauptstraße","city":"Köln"},"postcode":"50667","country_code":"de","centroid":[6.953,50.9401]}]}"#;
    let opts = build::Options { names: Some(file), extra_tags: vec!["wikidata".into()], ..options(&dir) };
    build::build(format!("{FIXTURE}\n{chapel}\n").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();

    let p = first(&e, "q=Kapelle+St.+Erhard", false);
    assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(50), Some("9")), "{p}");
    let p = first(&e, "q=Kapelle+St.+Wendelin+K%C3%B6ln", false);
    assert_eq!((p["osm_type"].as_str(), p["osm_id"].as_u64()), (Some("W"), Some(51)), "{p}");
    assert_eq!((p["osm_value"].as_str(), p["city"].as_str()), (Some("place_of_worship"), Some("Köln")));
    assert_eq!((p["postcode"].as_str(), p["street"].as_str()), (Some("50667"), None));
    assert_eq!(p["extra"]["wikidata"], "Q1");
    // OSM's own name stays, and what is far from everything in the dump stays out
    assert_eq!(first(&e, "q=Cafe+Krone", false)["osm_id"], 42);
    assert!(features(&e, "q=Kapelle+St.+Nirgends", false).iter().all(|f| f["properties"]["osm_id"] != 52));
}

#[test]
fn lists_the_places_inside_a_venue() {
    let dir = TempDir::new("inside");
    let opts = options(&dir);
    build::build(FIXTURE.as_bytes(), &opts).unwrap();
    let mut e = Engine::open(&opts.out).unwrap();
    let inside = |e: &Engine, q: &str| -> Value { serde_json::from_str(&server::handle_inside(e, q).unwrap()).unwrap() };
    // no venues loaded: nothing, no error
    assert_eq!(inside(&e, "lat=50.9401&lon=6.951&osm=W9")["features"].as_array().unwrap().len(), 0);

    // a station building around Café Krone (6.951, 50.9401) and the unnamed bakery (6.952), whose
    // station is a node next to it
    let venue = crate::venues::parse_venue(r#"{"type":"Feature","geometry":{"type":"Polygon","coordinates":[[[6.9505,50.9399],[6.9525,50.9399],[6.9525,50.9403],[6.9505,50.9403],[6.9505,50.9399]]]},"properties":{"@type":"way","@id":9,"building":"train_station"}}"#).unwrap();
    e.venues.push(venue);
    let v = inside(&e, "lat=50.9402&lon=6.9506&osm=N77&osm_key=railway&osm_value=station");
    let names: Vec<&str> = v["features"].as_array().unwrap().iter().filter_map(|f| f["properties"]["name"].as_str()).collect();
    assert_eq!(names, vec!["Café Krone"]);
    assert_eq!((v["venue"]["osm"].as_str(), v["venue"]["parts"].as_u64()), (Some("W9"), Some(1)));
    // by its own id
    assert_eq!(inside(&e, "lat=0&lon=0&osm=W9")["features"].as_array().unwrap().len(), 1);
    // a café somewhere else isn't a venue; a station elsewhere has no building
    assert!(inside(&e, "lat=50.9401&lon=6.951&osm=N42&osm_key=amenity&osm_value=cafe")["venue"].is_null());
    assert!(inside(&e, "lat=52.5&lon=13.4&osm=N78&osm_key=railway&osm_value=station")["venue"].is_null());
    assert!(server::handle_inside(&e, "lat=50&lon=6&osm=X1").is_err());
    assert!(server::handle_inside(&e, "lat=50&lon=6&osm=%C3%A91").is_err());
}

/// Stores of a chain for the brand tests, `n` of them in a row from (lon, lat) eastwards, 4 km
/// apart (far from where the tests ask, so they only make the chain big enough).
fn chain_stores(id0: u64, n: u64, name: &str, brand: Option<&str>, kv: (&str, &str), at: (f64, f64)) -> String {
    (0..n)
        .map(|i| {
            let mut c = serde_json::json!({
                "place_id": id0 + i, "object_type": "N", "object_id": id0 + i,
                "osm_key": kv.0, "osm_value": kv.1, "categories": [format!("osm.{}.{}", kv.0, kv.1)],
                "address_type": "other", "importance": 0.0001, "name": { "name": name },
                "address": { "city": "Filler" }, "country_code": "de",
                "centroid": [at.0 + i as f64 * 0.06, at.1],
            });
            if let Some(b) = brand {
                c["extra"] = serde_json::json!({ "brand": b });
            }
            // "type" first, as in the dumps (serde_json would sort it after "content")
            format!(r#"{{"type":"Place","content":[{c}]}}"#)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Chains (brand.rs): `/brand` answers the stores of the brand the query names, nearest first,
/// one per site, and nothing that only carries the name.
#[test]
fn brand_stores_nearest_first() {
    const BRANDS: &str = include_str!("../testdata/brands.jsonl");
    // chains as big as real ones, far north (Hamburg, Bremen), so the fixture's stores stay the
    // nearest: IKEA 161 stores, Sparkasse 1,193 (enough that its name alone makes a bank one),
    // Aldi 993, Aldi Süd 2,007
    let hamburg = (9.9, 53.55);
    let fillers = [
        chain_stores(7000, 20, "IKEA", Some("IKEA"), ("shop", "furniture"), hamburg),
        chain_stores(7100, 100, "Sparkasse", Some("Sparkasse"), ("amenity", "bank"), (8.8, 53.1)),
        chain_stores(7300, 20, "Aldi", Some("Aldi"), ("shop", "supermarket"), hamburg),
        chain_stores(7400, 20, "Aldi Süd", Some("ALDI SÜD"), ("shop", "supermarket"), (8.8, 53.1)),
        // a few bakeries tagged with a surname, and one only named so near Riedlingen: no chain
        chain_stores(7500, 15, "Wolf", Some("Wolf"), ("shop", "bakery"), hamburg),
        chain_stores(7520, 1, "Wolf", None, ("shop", "bakery"), (9.476, 48.157)),
        // a Dutch DIY chain: a chain in Amsterdam, a doctor's practice ("Praxis") in Riedlingen
        chain_stores(7600, 25, "Praxis", Some("Praxis"), ("shop", "doityourself"), (4.6, 52.37)),
        // "max": Max's burger bars, not the longer brand "Max Mara"'s fashion shops nearer by
        chain_stores(7700, 20, "Max", Some("Max"), ("amenity", "fast_food"), hamburg),
        chain_stores(7800, 30, "Max Mara", Some("Max Mara"), ("shop", "clothes"), (9.3, 48.2)),
    ];
    let input = format!("{BRANDS}\n{}", fillers.join("\n"));
    let dir = TempDir::new("brands");
    let opts = build::Options { extra_tags: vec!["brand".into()], ..options(&dir) };
    build::build(input.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let brand = |q: &str| -> Vec<(u64, String)> {
        let out = server::handle_brand(&e, q).unwrap_or_else(|err| panic!("{q}: {err}"));
        let v: Value = serde_json::from_str(&out).unwrap();
        v["features"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| {
                let p = &f["properties"];
                (
                    p["osm_id"].as_u64().unwrap(),
                    format!("{}={}", p["osm_key"].as_str().unwrap(), p["osm_value"].as_str().unwrap()),
                )
            })
            .collect()
    };
    let ids = |q: &str| brand(q).into_iter().map(|(id, _)| id).collect::<Vec<_>>();
    // near Riedlingen: Ulm, Sindelfingen, Ludwigsburg, Köln; Ulm's restaurant, the bus stop, tower
    // and car-sharing spot called "IKEA" and the chain's charger in Riedlingen are no stores
    let near = "lat=48.155&lon=9.475";
    assert_eq!(ids(&format!("q=ikea&{near}&limit=4")), [5001, 5003, 5004, 5005]);
    assert_eq!(ids(&format!("q=IKEA+&{near}&limit=2")), [5001, 5003]);
    // only stores, even where the restaurant is nearer
    assert_eq!(brand("q=ikea&lat=48.3906&lon=10.0254&limit=1"), [(5001, "shop=furniture".to_string())]);
    // Sparkasse: the bank mapped by name only is one, the bus stop named after it isn't; the
    // regional "Sparkasse Ulm" belongs to it
    let spk = ids(&format!("q=Sparkasse&{near}&limit=8"));
    assert!(spk.contains(&5015) && spk.contains(&5017), "{spk:?}");
    assert!(!spk.contains(&5016), "the bus stop: {spk:?}");
    assert!(spk.iter().all(|id| *id < 7000), "the fixture's banks are the nearest: {spk:?}");
    // Aldi: plain Aldi, Aldi Süd and Aldi Nord, nearest first
    let aldi = ids(&format!("q=aldi&{near}&limit=9"));
    assert_eq!(aldi[0], 5018);
    assert!(aldi.contains(&5021) && aldi.contains(&5101), "Aldi Nord and plain Aldi: {aldi:?}");
    // one store mapped twice (two buildings, 120 m apart): once
    assert_eq!(ids(&format!("q=Aldi+S%C3%BCd&{near}&limit=3")), [5018, 5019, 5020]);
    // no chain: a word brands only begin with, an unfinished word, one holiday park's chalets
    assert!(ids(&format!("q=deutsche&{near}")).is_empty());
    assert!(ids(&format!("q=nord&{near}")).is_empty());
    assert!(ids(&format!("q=ike&{near}")).is_empty());
    assert!(ids("q=center+parcs+de+haan").is_empty());
    assert!(ids("q=hauptstrasse").is_empty());
    // a surname a few bakeries are tagged with is no chain, near them or not
    assert!(ids(&format!("q=wolf&{near}")).is_empty());
    assert!(ids("q=wolf&lat=53.55&lon=9.9").is_empty());
    // a chain whose nearest store is far away means something else here
    assert!(ids(&format!("q=praxis&{near}")).is_empty());
    assert_eq!(ids("q=praxis&lat=52.37&lon=4.6&limit=1"), [7600]);
    // the class of the exact brand: Max's burger bars, though Max Mara's shops are nearer
    let max = brand("q=max&lat=53.55&lon=9.9&limit=50");
    assert_eq!(max.len(), 20, "{max:?}");
    assert!(max.iter().all(|(_, kv)| kv == "amenity=fast_food"), "{max:?}");
    // without a location: by importance, still only stores
    let any = brand("q=ikea&limit=50");
    assert_eq!(any.len(), 24, "{any:?}");
    assert!(any.iter().all(|(_, kv)| kv == "shop=furniture"), "{any:?}");
    assert!(server::handle_brand(&e, "q=").is_err());
    assert!(server::handle_brand(&e, "q=ikea&lat=91&lon=0").is_err());
}

/// A place that only had the name once (old_name) doesn't come before one that has it now,
/// near the map: "Löwen" at the hotel in Ulm, not the well-known Tübingen theatre that was
/// called "Löwen" until 2020, 70 km away. Searched from Tübingen, the theatre is still found.
#[test]
fn a_former_name_is_no_exact_match() {
    let place = |id: u64, kv: (&str, &str), importance: f64, name: serde_json::Value, city: &str, at: (f64, f64)| {
        let c = serde_json::json!({
            "place_id": id, "object_type": "N", "object_id": id,
            "osm_key": kv.0, "osm_value": kv.1, "categories": [format!("osm.{}.{}", kv.0, kv.1)],
            "address_type": "other", "importance": importance, "name": name,
            "address": { "city": city }, "country_code": "de", "centroid": [at.0, at.1],
        });
        format!(r#"{{"type":"Place","content":[{c}]}}"#)
    };
    let ulm = (9.9880933, 48.3595219);
    let tubingen = (9.0530146, 48.5210335);
    let input = [
        FIXTURE.trim_end().to_string(),
        place(765314227, ("tourism", "hotel"), 0.0001, serde_json::json!({ "name": "Löwen" }), "Ulm", ulm),
        place(
            11530303329,
            ("amenity", "theatre"),
            0.35,
            serde_json::json!({ "name": "Institut für theatrale Zukunftsforschung", "old_name": "Löwen" }),
            "Tübingen",
            tubingen,
        ),
    ]
    .join("\n");
    let dir = TempDir::new("old-name");
    let opts = options(&dir);
    build::build(input.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let ids = |at: (f64, f64)| -> Vec<u64> {
        features(&e, &format!("q=L%C3%B6wen&lat={}&lon={}&limit=5", at.1, at.0), false)
            .iter()
            .filter_map(|f| f["properties"]["osm_id"].as_u64())
            .collect()
    };
    assert_eq!(ids(ulm), [765314227, 11530303329]);
    assert_eq!(ids(tubingen), [11530303329, 765314227]);
}

/// One place of a dump: country, id, key=value, importance, name, position.
fn dumped(cc: &str, id: usize, kv: &str, importance: f64, name: &str, at: (f64, f64)) -> String {
    let (k, v) = kv.split_once('=').unwrap();
    let c = serde_json::json!({
        "place_id": id, "object_type": "N", "object_id": id, "osm_key": k, "osm_value": v,
        "categories": [format!("osm.{k}.{v}")],
        "address_type": if k == "place" { "city" } else { "other" },
        "importance": importance, "name": { "name": name }, "country_code": cc, "centroid": [at.0, at.1],
    });
    format!(r#"{{"type":"Place","content":[{c}]}}"#)
}

fn index_of(name: &str, places: Vec<String>) -> (TempDir, Engine) {
    let dir = TempDir::new(name);
    let opts = options(&dir);
    let input: Vec<String> = std::iter::once(FIXTURE.trim_end().to_string()).chain(places).collect();
    build::build(input.join("\n").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    (dir, e)
}

fn ids(e: &Engine, query: &str) -> Vec<u64> {
    features(e, query, false).iter().filter_map(|f| f["properties"]["osm_id"].as_u64()).collect()
}

/// "Pisa" is the city, not the middle of the province around it, and neither hides the other. A place that is on
/// the map twice stays one result, and a region comes before a hamlet called like it.
#[test]
fn a_town_before_the_province_of_its_name() {
    let dir = TempDir::new("towns-and-areas");
    let opts = options(&dir);
    build::build(include_str!("../testdata/towns-and-areas.jsonl").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    // 1 the province, 2 the city, 3 its municipality once more; 4 a province, 5 the node of its city, a "district"
    // to Photon; 6 a region, 7 a village called so; 8 a city's own county, 9 the city;
    // 10 a region, 11 a village in it, as much less important as (12 a province) 13 its town; 14 a country,
    // 15 its island
    for at in ["", "&lat=43.77&lon=11.25&zoom=4", "&lat=43.77&lon=11.25&zoom=12", "&lat=43.47&lon=10.68&zoom=12&location_bias_scale=0.3"] {
        assert_eq!(ids(&e, &format!("q=Pisa{at}")), [2, 1], "{at}");
        assert_eq!(ids(&e, &format!("q=Konya{at}")), [5, 4], "{at}");
        assert_eq!(ids(&e, &format!("q=Toscana{at}")), [6, 7], "{at}");
        assert_eq!(ids(&e, &format!("q=Trieste{at}")), [9], "{at}");
        assert_eq!(ids(&e, &format!("q=Molise{at}")), [10, 11], "{at}");
        assert_eq!(ids(&e, &format!("q=Isernia{at}")), [13, 12], "{at}");
        assert_eq!(ids(&e, &format!("q=Isernua{at}")), [13, 12], "a typo, {at}");
        assert_eq!(ids(&e, &format!("q=Malta{at}")), [14], "{at}");
    }
    assert_eq!(ids(&e, "q=Pisa&layer=county"), [1]);
}

#[test]
fn distant_shop_does_not_hide_a_nearby_sight_spelled_almost_the_same() {
    let dir = TempDir::new("nearby-sight");
    let opts = options(&dir);
    build::build(include_str!("../testdata/sights-and-stops.jsonl").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let search = |q: &str, at: &str| ids(&e, &format!("q={q}&lang=en&location_bias_scale=0.3{at}"));
    let berlin = "&lon=13.405&lat=52.52&zoom=14";
    let q = "checkpoint+charly";
    assert_eq!(search(q, berlin), [10, 11]);
    assert_eq!(search("Zugspite", "&lon=10.99&lat=47.48&zoom=14"), [12, 13]);
    // A weak hit nearby (Minister … in the Europaviertel) doesn't answer "mini europa".
    assert_eq!(search("mini+europa", "&lon=4.352&lat=50.847&zoom=14"), [14, 15, 16]);
    // The shop is the likely destination from Hamburg, on a wider map or with more words.
    for at in ["", "&lon=9.99&lat=53.55&zoom=14", "&lon=13.405&lat=52.52&zoom=8"] {
        assert_eq!(search(q, at), [11], "{at}");
    }
    assert_eq!(search("checkpoint+charly+hamburg", berlin), [11]);
    assert_eq!(search("checkpoint+charly&osm_tag=shop", berlin), [11]);
    assert_eq!(search("checkpoint+charly&layer=house", berlin), [11]);
}

/// With the town's name too, a sight comes before the nearer stops of the same name; of a chain's
/// branches and its head office, and of streets, whatever their class, the nearest is first.
#[test]
fn a_sight_before_its_stops_in_the_town_typed() {
    let dir = TempDir::new("sights-and-stops");
    let opts = options(&dir);
    build::build(include_str!("../testdata/sights-and-stops.jsonl").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let first = |q: &str, at: &str| ids(&e, &format!("q={}{at}", q.replace(' ', "+")))[0];
    let near = "&lon=13.388&lat=52.517&zoom=12&location_bias_scale=0.3";
    for at in ["", near] {
        for q in ["Brandenburger Tor", "Brandenburger Tor Berlin", "Brandenburger Tor, Berlin", "Brandenburg Gate Berlin&lang=en"] {
            assert_eq!(first(q, at), 1, "{q} {at}");
        }
    }
    // the station before its entrance, which is nearer
    let found = ids(&e, &format!("q=Brandenburger+Tor+Berlin{near}"));
    let at = |id: u64| found.iter().position(|&i| i == id).unwrap();
    assert!(at(2) < at(9), "{found:?}");
    assert_eq!(first("Aldi Berlin", near), 4);
    assert_eq!(first("Hauptstraße Berlin", near), 6);
}

/// A visitor may name the town even when it is only in the sight's address, or translate the
/// noun when the map has no such English name. A castle elsewhere in the county still matches
/// the words as typed, but the castle of the town comes first.
#[test]
fn a_sight_named_with_its_town() {
    let dir = TempDir::new("sight-town");
    let opts = options(&dir);
    build::build(include_str!("../testdata/sight-town.jsonl").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let find = |q: &str| ids(&e, &format!("q={}&lang=en", q.replace(' ', "+")));
    for (q, id) in [
        ("Belfry of Bruges", 1),
        ("Royal Palace of Brussels", 2),
        ("Royal Palace of Laeken", 3),
        ("Berlin TV Tower", 4),
        ("Vianden Castle", 5),
        ("Castle of Vianden", 5),
    ] {
        assert_eq!(find(q).first(), Some(&id), "{q}");
    }
    // Neither the café nor the viewpoint, the namesake outside town or another castle in town.
    assert_eq!(find("Vianden Castle"), [5, 6]);
    assert!(!find("Belfry of Brussels").contains(&1));
    assert!(!find("Belfry of Bruges&bbox=4,50,5,51").contains(&1));
}

/// A place is found by its abbreviation and its official name, and shown with its name.
#[test]
fn short_and_official_names_find_a_place() {
    let berlin = (13.341, 52.5016);
    let with = |line: String, extra: &str| line.replace(r#""importance""#, &format!(r#""extra":{extra},"importance""#));
    let places = vec![
        with(dumped("de", 1, "shop=department_store", 0.41, "Kaufhaus des Westens", berlin), r#"{"short_name":"KaDeWe"}"#),
        // its taxi rank, the only one called so on the map
        dumped("de", 2, "amenity=taxi", 0.0001, "KaDeWe", (13.342, 52.502)),
        // one abbreviation, three places: the best known, and another one for who is next to it
        with(dumped("de", 3, "amenity=university", 0.5, "Technische Universität", (11.567, 48.149)), r#"{"short_name":"TUM"}"#),
        with(dumped("de", 4, "office=company", 0.0001, "Tief- und Montagebau", (11.6, 48.2)), r#"{"short_name":"TUM"}"#),
        dumped("de", 5, "highway=residential", 0.05, "Tumblingerstraße", (11.556, 48.126)),
        with(dumped("de", 6, "boundary=administrative", 0.7, "Bayern", (11.4, 48.9)), r#"{"official_name":"Freistaat Bayern"}"#),
        with(dumped("de", 7, "boundary=administrative", 0.45, "Verden (Aller)", (9.23, 52.92)), r#"{"short_name":"Verden"}"#),
        dumped("de", 8, "tourism=artwork", 0.0001, "Verdun, Mahnmal", (11.58, 48.14)),
        // an official name with a typo of its own
        with(dumped("lu", 9, "place=locality", 0.05, "Rue Saint-Antoine", (6.159, 49.869)), r#"{"official_name":"rue St. Antoinne"}"#),
        dumped("lu", 10, "place=locality", 0.05, "Rue Saint-Antoine", (5.98, 49.5)),
    ];
    let (_dir, e) = index_of("short-names", places);
    let at = |(lon, lat): (f64, f64)| format!("&lon={lon}&lat={lat}&zoom=12&location_bias_scale=0.3&lang=de");
    let munich = (11.575, 48.137);

    for q in ["KaDeWe", "kadewe", "KaDeWe+"] {
        let found = ids(&e, &format!("q={q}{}", at(berlin)));
        assert!(found.starts_with(&[1, 2]), "{q}: {found:?}");
    }
    let store = first(&e, &format!("q=KaDeWe&osm_tag=shop{}", at(berlin)), false);
    assert_eq!((&store["name"], &store["other_names"]), (&"Kaufhaus des Westens".into(), &serde_json::json!(["KaDeWe"])));
    assert_eq!(ids(&e, &format!("q=TUM{}", at(munich)))[..2], [3, 4]);
    assert_eq!(ids(&e, &format!("q=Freistaat+Bayern{}", at(munich)))[0], 6);
    // in small letters all three are possible: the university and the street that starts so
    let small = ids(&e, &format!("q=tum{}", at(munich)));
    assert!(small[..3].contains(&3) && small[..3].contains(&5), "{small:?}");
    // a typo in another word finds the abbreviation, but no word is corrected to a hidden name
    assert_eq!(ids(&e, &format!("q=TUM+universitaett{}", at(munich)))[0], 3);
    assert_eq!(ids(&e, &format!("q=Verdun{}", at(munich)))[0], 8);
    // "St." is in one name and "Antoine" in the other: the street here still comes first
    assert_eq!(ids(&e, &format!("q=Rue+St.+Antoine{}", at((6.16, 49.87))))[..2], [9, 10]);
}

/// More countries in the index don't take a country's own places away from who looks at it.
#[test]
fn places_of_other_countries() {
    let koeln = (6.9578, 50.9384);
    let mut places = vec![
        // the same name twice, the one abroad better known; from the map's centre 119 and 128 km
        dumped("de", 1, "place=village", 0.2, "Altheim", (7.2, 52.0)),
        dumped("fr", 2, "place=village", 0.45, "Altheim", (6.6, 49.8)),
        // far away: a village whose name something near starts with, and a famous city
        dumped("it", 3, "place=village", 0.35, "Ton", (14.0, 41.5)),
        dumped("de", 4, "highway=residential", 0.05, "Tongasse", (6.97, 50.95)),
        dumped("pl", 5, "place=city", 0.72, "Krakau", (19.94, 50.06)),
        // a school in Berlin, less important than those of all others
        dumped("de", 6, "amenity=school", 0.01, "Europaschule", (13.39, 52.52)),
    ];
    // villages with an article in dozens of languages
    places.extend((0..40).map(|i| {
        dumped("fr", 100 + i, "place=village", 0.5 + i as f64 * 0.003, &format!("Village {i}"), (2.0 + i as f64 * 0.05, 47.0))
    }));
    places.push(dumped("fr", 200, "place=city", 0.75, "Lutèce", (2.35, 48.85)));
    places.push(dumped("fr", 201, "tourism=museum", 0.5, "Musée", (2.35, 48.85)));
    places.extend((0..80).map(|i| dumped("fr", 300 + i, "amenity=school", 0.1, "Europaschule", (3.0 + i as f64 * 0.03, 43.5))));
    // (more than the pre-selection keeps, too far apart to be merged)
    places.extend((0..120).map(|i| {
        let (x, y) = ((i % 11) as f64 - 5.0, (i / 11) as f64 - 5.0);
        dumped("de", 400 + i, "highway=bus_stop", 0.0, "Krakau", (koeln.0 + x * 0.02, koeln.1 + y * 0.015))
    }));
    let (_dir, e) = index_of("countries", places);

    // what makes importances comparable
    let importance = |q: &str| {
        let f = features(&e, &format!("{q}&debug=1&limit=1"), false);
        let debug = f[0]["properties"]["_debug"].as_str().unwrap().to_string();
        debug.split("importance ").nth(1).unwrap().split(' ').next().unwrap().parse::<f64>().unwrap()
    };
    assert!((importance("q=Village+19") - 0.37).abs() < 0.001, "the median village");
    assert!((importance("q=Village+5") - 0.515 * 0.37 / 0.557).abs() < 0.001, "a smaller one");
    assert!((importance("q=Lutece") - 0.75).abs() < 0.001, "a city keeps its own");
    assert!((importance("q=Musee") - 0.5).abs() < 0.001, "so does what is no settlement");
    assert!((importance("q=Altheim&countrycode=de") - 0.2).abs() < 0.001, "and a country with few villages");

    let at = |(lon, lat): (f64, f64), zoom: u8| format!("&lon={lon}&lat={lat}&zoom={zoom}&location_bias_scale=0.3");
    // zoomed out, the one in the country at the map's centre
    assert_eq!(ids(&e, &format!("q=Altheim{}", at(koeln, 8)))[0], 1);
    // at zoom 4 a position says only the country
    assert_eq!(ids(&e, &format!("q=Altheim{}", at(koeln, 4)))[0], 1);
    assert_eq!(ids(&e, &format!("q=Altheim{}", at((2.35, 48.85), 4)))[0], 2);
    assert_eq!(ids(&e, "q=Altheim")[0], 2, "without one, the best known");

    // "Ton" may go on; from the village itself it is the village
    assert_eq!(ids(&e, &format!("q=Ton{}", at(koeln, 14)))[0], 4);
    assert_eq!(ids(&e, &format!("q=Ton{}", at((14.0, 41.6), 14)))[0], 3);
    // a famous place is found whatever is called so near the map
    assert!(ids(&e, &format!("q=Krakau{}&limit=5", at(koeln, 14))).contains(&5));
    // the country's own are candidates, though 80 more important ones fill the search's lists
    assert_eq!(ids(&e, &format!("q=Europaschule{}", at(koeln, 4)))[0], 6);
}

/// Dozens of better-known towns that begin with the word don't push out the one castle.
#[test]
fn towns_that_begin_with_a_kind_of_place() {
    let places: Vec<_> = (0..60)
        .map(|i| {
            let at = (12.0 + (i % 10) as f64 * 0.05, 45.0 + (i / 10) as f64 * 0.05);
            dumped("it", 1 + i, "place=town", 0.35, &format!("Castelletto {i}"), at)
        })
        .collect();
    // … however far it is, if it is no farther than they are
    for (name, at) in [("castel-near", (12.2, 41.2)), ("castel-far", (12.2, 45.6))] {
        let castle = dumped("it", 100, "historic=castle", 0.0, "Castel Monte", at);
        let (_dir, e) = index_of(name, places.iter().cloned().chain([castle]).collect());
        assert_eq!(ids(&e, "q=castel&lon=12.0&lat=41.1&zoom=16&location_bias_scale=0.3&limit=5")[0], 100, "{name}");
    }
}

/// In the country and zoomed in, the nearest of what was typed is beyond the next towns: it still
/// comes before places hundreds of kilometres away of just that name, or whose name begins so.
#[test]
fn the_nearest_in_the_country() {
    let doctors = [(9.725, 48.283), (9.79, 48.409), (9.61, 47.782), (8.963, 48.352), (9.01, 47.80)];
    let mut places: Vec<_> = (1..)
        .zip(doctors)
        .map(|(id, at)| dumped("de", id, "amenity=doctors", 0.0, &format!("HNO Praxis {id}"), at))
        .collect();
    places.extend((0..10).flat_map(|i| {
        let east = i as f64 * 0.3;
        [
            dumped("sk", 100 + i, "place=village", 0.49, &format!("Hnojné {i}"), (20.0 + east, 48.7)),
            dumped("de", 200 + i, "amenity=doctors", 0.1, "HNO", (12.0 + east, 52.5)),
            dumped("cz", 400 + i, "place=village", 0.45, &format!("Hnojnice {i}"), (13.0 + east, 50.4)),
        ]
    }));
    // a named city's own, and one 50 km away whose street only begins so
    let with = |place: String, address: &str| place.replace(r#""centroid""#, &format!(r#""address":{address},"centroid""#));
    places.push(with(dumped("de", 300, "office=insurance", 0.0, "AOK", (10.13, 54.32)), r#"{"city":"Kiel"}"#));
    let near = r#"{"street":"Kieler Straße","city":"Ulm"}"#;
    places.push(with(dumped("de", 301, "office=insurance", 0.0, "AOK", (9.98, 48.4)), near));
    // the city is also in its own name
    places.push(with(dumped("de", 302, "office=insurance", 0.0, "AOK Kiel", (10.13, 54.33)), r#"{"city":"Kiel"}"#));
    // a village of two words, also called by one of them, and a stop in it
    places.push(dumped("mt", 303, "place=village", 0.3, "Il-Marsa", (14.49, 35.88)));
    places.push(with(dumped("mt", 304, "highway=bus_stop", 0.0, "Il-Marsa - Baċir", (14.5, 35.88)), r#"{"city":"Il-Marsa","city:en":"Marsa"}"#));
    // cinemas around the map, and what is called just "Kino" far away: a sight and a suburb
    places.push(dumped("de", 500, "amenity=cinema", 0.0, "Kino Saulgau", (9.5, 48.017)));
    places.push(dumped("de", 501, "amenity=cinema", 0.0, "Central-Center Kino Ehingen", (9.726, 48.283)));
    places.push(dumped("de", 502, "historic=memorial", 0.1, "Kino", (14.18, 51.12)));
    places.push(dumped("sk", 503, "place=suburb", 0.2, "Kino", (17.11, 48.15)));
    // a town called like a kind of place, farther than one of the kind, and a well-known one of a kind
    places.push(dumped("cz", 504, "place=town", 0.45, "Radnice", (13.61, 49.86)));
    places.push(dumped("de", 505, "amenity=townhall", 0.0, "Radnice", (8.4, 49.0)));
    places.push(dumped("cz", 515, "amenity=townhall", 0.0, "Radnice", (14.0, 50.6)));
    places.push(dumped("pl", 506, "amenity=library", 0.7, "Biblioteka Narodowa", (21.0, 52.21)));
    places.push(dumped("de", 507, "amenity=library", 0.0, "Biblioteka Ulm", (9.99, 48.4)));
    // a well-known town whose name begins so
    places.push(dumped("be", 508, "place=city", 0.6, "Bergen", (3.95, 50.45)));
    places.push(dumped("de", 509, "tourism=hotel", 0.0, "Berge Hotel", (8.0, 49.0)));
    // one of a kind, and what is only named after it: more of that, nearer or by just the word
    places.push(dumped("de", 510, "aeroway=aerodrome", 0.3, "Laupheim Airport", (9.6, 48.2)));
    places.push(dumped("de", 518, "aeroway=terminal", 0.0, "Airport", (9.598, 48.199)));
    places.push(dumped("de", 511, "amenity=pub", 0.0, "Airport Tavern", (9.58, 48.2)));
    places.extend((0..70).map(|i| {
        let at = (9.55 + i as f64 * 0.001, 48.2);
        dumped("de", 520 + i, "highway=bus_stop", 0.0, &format!("Airport (Stance {i})"), at)
    }));
    places.push(dumped("de", 516, "amenity=hospital", 0.0, "Krankenhaus Stockach", (9.01, 47.85)));
    places.push(dumped("de", 517, "amenity=hospital", 0.0, "SRH Krankenhaus Sigmaringen", (9.22, 48.09)));
    places.push(dumped("de", 512, "highway=bus_stop", 0.0, "Kirche", (9.58, 48.21)));
    places.push(dumped("de", 513, "amenity=place_of_worship", 0.0, "Heilig-Kreuz-Kirche", (9.6, 48.21)));
    places.push(dumped("de", 514, "place=town", 0.4, "Kirchen (Sieg)", (7.88, 50.81)));
    // the airport here isn't called "Flughafen", only its terminal is
    places.push(dumped("de", 590, "aeroway=aerodrome", 0.4, "Albrecht-Dürer-Airport Nürnberg", (11.078, 49.498)));
    places.push(dumped("de", 591, "aeroway=terminal", 0.0, "Flughafen-Terminal", (11.079, 49.495)));
    places.push(dumped("de", 592, "aeroway=aerodrome", 0.55, "Flughafen München", (11.79, 48.35)));
    // streets that begin so or have the word, better known than the castle here, the best known castle,
    // a village whose article is read a lot
    places.extend((0..130).map(|i| {
        let at = (9.45 + (i % 13) as f64 * 0.005, 48.13 + (i / 13) as f64 * 0.005);
        let name = if i % 2 == 0 { format!("Burgweg {i}") } else { format!("An der Burg {i}") };
        dumped("de", 600 + i, "highway=residential", 0.05, &name, at)
    }));
    places.push(dumped("de", 731, "historic=castle", 0.0, "Burg Derneck", (9.4, 48.33)));
    places.push(dumped("de", 732, "historic=castle", 0.46, "Burg Eltz", (7.34, 50.21)));
    places.push(dumped("de", 733, "place=village", 0.55, "Burg", (7.13, 50.09)));
    // the bakery around the corner, and one with an article
    places.push(dumped("de", 734, "shop=bakery", 0.0, "Zöttl Bäckerei", (11.5755, 48.1363)));
    places.push(dumped("de", 735, "shop=bakery", 0.14, "Müller Café & Bäckerei", (11.5352, 48.198)));
    let (_dir, e) = index_of("country", places);
    for zoom in [14, 16] {
        let at = format!("&lon=9.47&lat=48.15&zoom={zoom}&location_bias_scale=0.3&limit=8");
        let mut found = ids(&e, &format!("q=hno{at}"));
        found.truncate(5);
        found.sort_unstable();
        assert_eq!(found, [1, 2, 3, 4, 5], "zoom {zoom}");
        // the village itself is found from there
        assert_eq!(ids(&e, &format!("q=Hnojné+3{at}"))[0], 103);
        assert_eq!(ids(&e, &format!("q=aok+kiel{at}"))[..2], [302, 300]);
        assert_eq!(ids(&e, &format!("q=il-marsa{at}"))[0], 303);
        // the word for a kind of place asks for one around the map
        let mut cinemas = ids(&e, &format!("q=kino{at}"));
        cinemas[..2].sort_unstable();
        assert_eq!(cinemas[..2], [500, 501], "zoom {zoom}");
        assert_eq!(ids(&e, &format!("q=biblioteka{at}"))[0], 507, "zoom {zoom}");
        // … and not a town abroad that is called so, only one in the map's own country
        assert_eq!(ids(&e, &format!("q=radnice{at}"))[0], 505, "zoom {zoom}");
        let prague = format!("&lon=14.4&lat=50.1&zoom={zoom}&location_bias_scale=0.3&limit=8");
        assert_eq!(ids(&e, &format!("q=radnice{prague}"))[0], 504, "zoom {zoom}");
        // … or may still be being typed
        assert_eq!(ids(&e, &format!("q=berge{at}"))[0], 508, "zoom {zoom}");
        // one of the kind before what is only called so
        assert_eq!(ids(&e, &format!("q=airport{at}"))[0], 510, "zoom {zoom}");
        assert_eq!(ids(&e, &format!("q=kirche{at}"))[0], 513, "zoom {zoom}");
        let nuremberg = format!("&lon=11.077&lat=49.452&zoom={zoom}&location_bias_scale=0.3&limit=8");
        assert_eq!(ids(&e, &format!("q=flughafen{nuremberg}"))[0], 591, "zoom {zoom}");
        assert_eq!(ids(&e, &format!("q=burg{at}"))[0], 731, "zoom {zoom}");
        assert_eq!(ids(&e, &format!("q=burg{at}&osm_tag=!shop"))[0], 731, "zoom {zoom}");
        // … from 200 km away both castles, the streets are as far
        let south = format!("&lon=9.47&lat=46.5&zoom={zoom}&location_bias_scale=0.3&limit=5");
        let mut castles = ids(&e, &format!("q=burg{south}"));
        castles[..2].sort_unstable();
        assert_eq!(castles[..2], [731, 732], "zoom {zoom}");
        // the nearer one of the kind, wherever the word is in its name
        assert_eq!(ids(&e, &format!("q=krankenhaus{at}"))[..2], [517, 516], "zoom {zoom}");
    }
    // … also with the whole town in view
    assert_eq!(ids(&e, "q=bäckerei&lon=11.576&lat=48.137&zoom=12&location_bias_scale=0.3&limit=8")[..2], [734, 735]);
    // the apps are told that it is a kind of place, in any spelling the ranking knows
    let told = |q: &str| {
        let answer = server::handle_search(&e, &format!("q={q}&lat=48.1&lon=9.5&zoom=16")).unwrap();
        serde_json::from_str::<Value>(&answer).unwrap()["kind_word"].clone()
    };
    for q in ["kino", "Kino.", "biblioteka", "Baeckerei", "kirche"] {
        assert_eq!(told(q), Value::Bool(true), "{q}");
    }
    for q in ["kin", "Kino Saulgau", "hno", "Berge Sigmaringen"] {
        assert_eq!(told(q), Value::Null, "{q}");
    }
}

/// The house number is no word of the street, so a typo in the street or the town used to end
/// without the house.
#[test]
fn address_with_a_typo() {
    let dir = TempDir::new("address-typo");
    let opts = options(&dir);
    build::build(FIXTURE.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    // (the street in Köln has a 3, the one in Berlin too)
    for (q, id) in [
        ("Hautpstra%C3%9Fe+3+K%C3%B6ln", 1002),
        ("Hautpstra%C3%9Fe+3+Berlin", 2001),
        ("Hauptstra%C3%9Fe+3+Belrin", 2001),
        ("3+Hauptstra%C3%9Fe+Belrin", 2001),
        ("Hautpstrasse+3,+Berlin", 2001),
    ] {
        let p = first(&e, &format!("q={q}"), false);
        assert_eq!((p["osm_id"].as_u64(), p["housenumber"].as_str()), (Some(id), Some("3")), "{q}");
    }
    // a number that the street doesn't have: no other house instead
    let all = features(&e, "q=Hautpstra%C3%9Fe+99+K%C3%B6ln", false);
    assert!(all.iter().all(|f| f["properties"]["housenumber"].is_null()), "{all:?}");
}

/// A street has a name per language. Its houses are found by the one on the sign too, whatever
/// language the app is in: before the street without a number, and before the house of a street
/// that only has some of the words in its name.
#[test]
fn address_with_the_streets_name_in_another_language() {
    let street = |id: usize, name: &str, de: &str| {
        let c = serde_json::json!({
            "place_id": id, "object_type": "W", "object_id": id, "osm_key": "highway", "osm_value": "residential",
            "categories": ["osm.highway.residential"], "address_type": "street", "importance": 0.1,
            "name": { "name": name, "name:de": de }, "address": { "city": "Köln" }, "postcode": "50667",
            "country_code": "de", "centroid": [6.95, 50.94],
        });
        format!(r#"{{"type":"Place","content":[{c}]}}"#)
    };
    let house = |id: usize, parent: usize, street: &str, number: &str, name: Option<&str>| {
        let mut c = serde_json::json!({
            "place_id": id, "parent_place_id": parent, "object_type": "N", "object_id": id, "osm_key": "building",
            "osm_value": "yes", "categories": ["osm.building.yes"], "address_type": "house", "importance": 0.00001,
            "housenumber": number, "address": { "street": street, "city": "Köln" }, "postcode": "50667",
            "country_code": "de", "centroid": [6.95, 50.94],
        });
        if let Some(n) = name {
            c["name"] = serde_json::json!({ "name": n });
            c["address"]["street:de"] = "Gediminas-Prospekt".into();
        }
        format!(r#"{{"type":"Place","content":[{c}]}}"#)
    };
    let (_dir, e) = index_of(
        "street-languages",
        vec![
            street(3101, "Gedimino pr.", "Gediminas-Prospekt"),
            street(3102, "Viru", "Lehmstraße"),
            street(3103, "Vana-Viru", "Vana-Viru"),
            house(3111, 3101, "Gedimino pr.", "16", None),
            house(3112, 3102, "Viru", "5", None),
            house(3113, 3103, "Vana-Viru", "5", None),
            house(3114, 3101, "Gedimino pr.", "18", Some("Maxima")),
            street(3104, "Alpha;Beta", "Alpha;Beta"),
            house(3115, 3104, "Alpha;Beta", "7", None),
        ],
    );
    for (q, id) in [
        ("Gedimino+pr.+16", 3111),
        ("Gedimino+pr.+16+K%C3%B6ln", 3111),
        ("Gediminas-Prospekt+16", 3111),
        ("Gedimino+pr.+18+K%C3%B6ln", 3114),
        ("Viru+5+K%C3%B6ln", 3112),
        ("Lehmstra%C3%9Fe+5+K%C3%B6ln", 3112),
        ("Vana-Viru+5+K%C3%B6ln", 3113),
    ] {
        for lang in ["", "&lang=de", "&lang=en"] {
            assert_eq!(ids(&e, &format!("q={q}{lang}")).first(), Some(&id), "{q}{lang}");
        }
    }
    // the answer has the street's other names, for a house and for a place at one
    for q in ["Gedimino+pr.+16", "Maxima"] {
        let p = first(&e, &format!("q={q}&lang=de"), false);
        assert_eq!((&p["street"], &p["street_names"]), (&"Gediminas-Prospekt".into(), &serde_json::json!(["Gedimino pr."])), "{q}");
    }
    assert!(first(&e, "q=Vana-Viru+5&lang=de", false).get("street_names").is_none());
    // both names in one tag
    assert_eq!(first(&e, "q=Beta+7", false)["street_names"], serde_json::json!(["Alpha", "Beta"]));
}

/// What the search for the houses of misspelled streets leaves alone.
#[test]
fn address_with_a_typo_or_not() {
    let house = |id: usize, street: &str, number: &str| {
        let c = serde_json::json!({
            "place_id": id, "object_type": "N", "object_id": id, "osm_key": "building", "osm_value": "yes",
            "categories": ["osm.building.yes"], "address_type": "house", "importance": 0.00001,
            "housenumber": number, "address": { "street": street, "city": "Köln" }, "postcode": "50667",
            "country_code": "de", "centroid": [6.95, 50.94],
        });
        format!(r#"{{"type":"Place","content":[{c}]}}"#)
    };
    let (_dir, e) = index_of(
        "address-typo-or-not",
        vec![
            house(3001, "Haupstraße", "22"),
            house(3002, "Am Bachweg", "4"),
            house(3003, "Bachweg", "4"),
            house(3004, "Terminals", "2"),
            house(3006, "Bachstraße", "4"),
            house(3007, "Dachstraße", "4"),
            house(3008, "Q7", "4"),
            house(3009, "Am Alten Markt", "4"),
            dumped("de", 3005, "aeroway=terminal", 0.1, "Terminal 2 Köln", (7.12, 50.88)),
        ],
    );
    // no typo: the street lacks the number, and a similar one that has it is another address
    assert!(!ids(&e, "q=Hauptstra%C3%9Fe+22+K%C3%B6ln").contains(&3001));
    // a short word is needed as typed
    let found = ids(&e, "q=Am+Bachwge+4+K%C3%B6ln");
    assert!(found.contains(&3002) && !found.contains(&3003), "{found:?}");
    // a word of the street's name is needed, not only its town
    let found = ids(&e, "q=K+4+K%C3%B6nl");
    assert!(!found.contains(&3002) && !found.contains(&3003), "{found:?}");
    // a number may be part of a name: the house doesn't end the search
    let found = ids(&e, "q=Terminal+2+K%C3%B6nl");
    assert!(found.contains(&3005), "{found:?}");
    // … a short one as a whole
    assert_eq!(ids(&e, "q=Q7+4+K%C3%B6nl").first(), Some(&3008));
    // a street that isn't there is no other street with a common word of its name
    for q in ["Am+Alten+Quoxelbrink+4+K%C3%B6nl", "4+Am+Alten+Quoxelbrink+K%C3%B6nl"] {
        assert!(!ids(&e, &format!("q={q}")).contains(&3009), "{q}");
    }
    assert_eq!(ids(&e, "q=Am+Alten+Mrakt+4+Hinterhof+K%C3%B6ln").first(), Some(&3009));
    // the fewer letters to correct, the better
    let found = ids(&e, "q=Bachstrase+4+K%C3%B6ln");
    assert!(found.first() == Some(&3006) && found.contains(&3007), "{found:?}");
}

/// `layer=house`: the houses of a street hang on its document, which the layer leaves out.
#[test]
fn only_houses_asked_for() {
    // a street of the town, and one of the same name with the same number in each of the villages of
    // its district, all better known: more than the first questions let in
    let on = |street: &str, id: usize, city: &str, at: (f64, f64), number: Option<&str>| {
        let mut c = serde_json::json!({
            "place_id": id, "object_type": "W", "object_id": id, "osm_key": "highway", "osm_value": "residential",
            "categories": ["osm.highway.residential"], "address_type": "street", "country_code": "de",
            "importance": if id == 5000 { 0.01 } else { 0.1 }, "centroid": [at.0, at.1],
            "address": { "city": city, "county": "Landkreis Tübingen" },
        });
        match number {
            Some(n) => {
                c["osm_key"] = "building".into();
                c["address_type"] = "house".into();
                c["housenumber"] = n.into();
                c["address"]["street"] = street.into();
            }
            None => c["name"] = serde_json::json!({ "name": street }),
        }
        c
    };
    let line = |c: Value| format!(r#"{{"type":"Place","content":[{c}]}}"#);
    let place = |id: usize, city: &str, at: (f64, f64), number: Option<&str>| {
        line(on("Lindenweg", id, city, at, number))
    };
    let town = (9.05, 48.52);
    let mut places = vec![
        dumped("de", 4999, "place=town", 0.5, "Tübingen", town),
        place(5000, "Tübingen", town, None),
        place(5001, "Tübingen", town, Some("5")),
        line(on("Landstraße 1", 5010, "Tübingen", town, None)),
        line(on("Landstraße 1", 5011, "Tübingen", town, Some("7"))),
    ];
    // a shop on that street, without a number
    let mut shop = on("Kiosk", 5012, "Tübingen", town, None);
    (shop["osm_key"], shop["osm_value"], shop["address_type"]) = ("shop".into(), "kiosk".into(), "house".into());
    shop["address"]["street"] = "Landstraße 1".into();
    places.push(line(shop));
    for i in 0..40 {
        let at = (8.0 + i as f64 * 0.01, 48.1);
        places.push(place(6000 + i, &format!("Dorf{i}"), at, None));
        places.push(place(7000 + i, &format!("Dorf{i}"), at, Some("5")));
    }
    let (_dir, e) = index_of("only-houses", places);
    for (q, id) in [
        ("Hauptstra%C3%9Fe+3+K%C3%B6ln", 1002),
        // a named place at the address
        ("Hauptstra%C3%9Fe+5+K%C3%B6ln", 42),
        // written apart, and in other words
        ("Rastatterstra%C3%9Fe+7", 3001),
        ("Rastatterstr.+7", 3001),
        // with a typo
        ("Hautpstra%C3%9Fe+3+Berlin", 2001),
        ("Lindenweg+5+T%C3%BCbingen", 5001),
    ] {
        for layers in ["", "&layer=house", "&layer=house&layer=street"] {
            assert_eq!(ids(&e, &format!("q={q}{layers}")).first(), Some(&id), "{q}{layers}");
        }
        let houses = features(&e, &format!("q={q}&layer=house"), false);
        assert!(houses.iter().all(|f| f["properties"]["housenumber"].is_string()), "{q}: {houses:?}");
        let streets = features(&e, &format!("q={q}&layer=street"), false);
        assert!(streets.iter().all(|f| f["properties"]["housenumber"].is_null()), "{q}: {streets:?}");
    }
    // a street with the number in its name isn't shown, so it doesn't end the search for what is on it
    assert_eq!(ids(&e, "q=Landstra%C3%9Fe+1+T%C3%BCbingen&layer=house"), [5012]);
}

/// The typo search compares a short last word with the names the other words found, and goes back
/// to the word list when there are too many of them.
#[test]
fn typo_next_to_a_short_word() {
    let mut places = vec![
        dumped("de", 1, "tourism=attraction", 0.6, "Brandenburger Tor", (13.3777, 52.5163)),
        dumped("de", 2, "tourism=attraction", 0.001, "Glockenturm Tor", (13.0, 52.0)),
    ];
    places.extend((0..4100).map(|i| dumped("de", 10 + i, "man_made=tower", 0.1, "Glockenturm", (8.0 + i as f64 * 0.001, 50.0))));
    let (_dir, e) = index_of("typed-word", places);
    for q in ["Brandenburgr+Tor", "Brandenburgr+Tro", "Brandenburgr+To", "Das+Brandenburgr+Tor"] {
        assert_eq!(ids(&e, &format!("q={q}")).first(), Some(&1), "{q}");
    }
    assert_eq!(ids(&e, "q=Glocknturm+Tor").first(), Some(&2));
}

/// Google's encoded polyline of (longitude, latitude) points, as the clients send it.
fn encoded(points: &[(f64, f64)]) -> String {
    let mut out = String::new();
    let (mut lat, mut lon) = (0i64, 0i64);
    for p in points {
        let at = ((p.1 * 1e5).round() as i64, (p.0 * 1e5).round() as i64);
        for d in [at.0 - lat, at.1 - lon] {
            let mut v = if d < 0 { !(d << 1) } else { d << 1 };
            while v >= 32 {
                out.push_str(&format!("%{:02X}", (32 | (v & 31)) + 63));
                v >>= 5;
            }
            out.push_str(&format!("%{:02X}", v + 63));
        }
        (lat, lon) = at;
    }
    out
}

/// `/along`: what is close to a line, from all of it, in the order it comes.
#[test]
fn places_along_a_line() {
    // 600 km east through France, one corner; a fuel station every 5 km, 300 m beside it
    let (a, b, c) = ((-1.0, 47.0), (3.0, 47.0), (7.0, 46.5));
    let on = |t: f64| if t < 0.5 { (a.0 + 8.0 * t, 47.003) } else { (b.0 + 8.0 * (t - 0.5), 47.003 - (t - 0.5)) };
    let mut places: Vec<String> =
        (0..120).map(|i| dumped("fr", 1000 + i, "amenity=fuel", 0.0, &format!("Station {i}"), on((i as f64 + 0.5) / 120.0))).collect();
    // sixty more near the start: they don't take the rest of the way's places
    places.extend((0..60).map(|i| dumped("fr", 2000 + i, "amenity=fuel", 0.0, "Town", (-0.99 + i as f64 * 0.001, 47.001))));
    // too far off the line
    places.push(dumped("fr", 3000, "amenity=fuel", 0.0, "Far", (1.0, 47.05)));
    places.push(dumped("fr", 3001, "amenity=cafe", 0.0, "Chez Mona", (2.0, 47.004)));
    places.push(dumped("fr", 3002, "highway=residential", 0.0, "Rue Chez Mona", (2.1, 47.004)));
    places.push(dumped("fr", 3003, "amenity=restaurant", 0.0, "Le Jardin chez Mona", (4.0, 46.876)));
    // a chain, also on the line as a bus stop called so
    let chain = [
        chain_stores(4000, 20, "Lidl", Some("Lidl"), ("shop", "supermarket"), (9.9, 53.55)),
        chain_stores(4100, 1, "Lidl", Some("Lidl"), ("shop", "supermarket"), (2.5, 47.005)),
        chain_stores(4200, 1, "Lidl", None, ("highway", "bus_stop"), (2.6, 47.001)),
    ];
    places.extend(chain.iter().flat_map(|c| c.lines().map(str::to_string)));
    let dir = TempDir::new("along");
    let opts = build::Options { extra_tags: vec!["brand".into()], ..options(&dir) };
    build::build(places.join("\n").as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let along = |query: &str| -> (Vec<u64>, Value) {
        let out = server::handle_along(&e, &format!("line={}&{query}", encoded(&[a, b, c]))).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        let ids = v["features"].as_array().unwrap().iter().map(|f| f["properties"]["osm_id"].as_u64().unwrap());
        (ids.collect(), v)
    };

    // 180 places are more than fit: every part of the way has its share, in order
    let (ids, v) = along("osm_tag=amenity:fuel&limit=40");
    assert_eq!((v["total"].as_u64(), v["complete"].as_bool()), (Some(180), Some(true)));
    assert_eq!(ids.len(), 40);
    let regular: Vec<u64> = ids.iter().copied().filter(|id| *id < 2000).collect();
    assert!(regular.len() >= 39 && regular.is_sorted(), "{ids:?}");
    assert!(regular.windows(2).all(|w| w[1] - w[0] <= 5), "{ids:?}");
    assert!(regular[regular.len() - 1] >= 1117, "{ids:?}");

    // a name: places called so, not the street; the kind can be asked for too
    assert_eq!(along("q=chez+mona").0, [3001, 3003]);
    assert_eq!(along("q=chez+mona&osm_tag=amenity:restaurant").0, [3003]);
    assert_eq!(along("q=chez+mona&limit=1").0, [3001]);
    // a chain: its stores on the way
    assert_eq!(along("q=lidl").0, [4100]);
    // farther off the line when asked
    assert!(along("osm_tag=amenity:fuel&within=8000&limit=100").1["total"] == 181);
    // a far longer line, read by several threads: the same places
    let far = encoded(&[a, b, c, (7.0, 57.0)]);
    let out = server::handle_along(&e, &format!("line={far}&osm_tag=amenity:fuel&limit=100")).unwrap();
    let v: Value = serde_json::from_str(&out).unwrap();
    assert_eq!((v["total"].as_u64(), v["complete"].as_bool()), (Some(180), Some(true)));

    for bad in ["", "line=abc&osm_tag=amenity:fuel", "line=_p~iF~ps%7CU&osm_tag=amenity:fuel"] {
        assert!(server::handle_along(&e, bad).is_err(), "{bad}");
    }
    let line = encoded(&[a, b]);
    assert!(server::handle_along(&e, &format!("line={line}")).is_err());
    assert!(server::handle_along(&e, &format!("line={line}&within=x&osm_tag=amenity:fuel")).is_err());
    // round the world
    let round = encoded(&[(-170.0, 0.0), (0.0, 0.0), (170.0, 0.0)]);
    assert!(server::handle_along(&e, &format!("line={round}&osm_tag=amenity:fuel")).is_err());
}

/// The time is over while a search reads from the disk: it answers with what it has read.
#[test]
fn out_of_time_between_two_rounds() {
    // a house in a street whose name 200 far away ones have, where "5" also starts their postcodes
    let place = |id: usize, city: &str, postcode: String, at: (f64, f64), number: Option<&str>| {
        let mut c = serde_json::json!({
            "place_id": id, "object_type": "W", "object_id": id, "osm_key": "highway", "osm_value": "residential",
            "categories": ["osm.highway.residential"], "address_type": "street", "importance": 0.05,
            "address": { "city": city }, "postcode": postcode, "country_code": "de", "centroid": [at.0, at.1],
        });
        match number {
            Some(n) => {
                c["housenumber"] = n.into();
                c["address_type"] = "house".into();
                c["address"]["street"] = "Bahnhofstraße".into();
            }
            None => c["name"] = serde_json::json!({ "name": "Bahnhofstraße" }),
        }
        format!(r#"{{"type":"Place","content":[{c}]}}"#)
    };
    let far = |i: usize| place(100 + i, &format!("Dorf{i}"), format!("5{i:04}"), (6.5 + i as f64 * 0.01, 50.5), None);
    let mut places: Vec<String> = (0..200).map(far).collect();
    places.push(place(1, "Nahstadt", "10115".into(), (13.4, 52.5), None));
    places.push(place(2, "Nahstadt", "10115".into(), (13.4, 52.5), Some("5")));
    let (_dir, e) = index_of("out-of-time", places);
    for q in ["q=Bahnhofstra%C3%9Fe+5&lat=52.5&lon=13.4&zoom=14", "q=Bahnhofstra%C3%9Fe+5+Nahstadt"] {
        assert_eq!(ids(&e, q).first(), Some(&2), "{q}");
        // (the first round reads the questions, the ones after it what they lead to)
        for round in 0..12 {
            let answer = ahead::tests::search_cold_until(&e, q, round).ok().unwrap();
            let v: Value = serde_json::from_str(&answer).unwrap();
            assert_eq!(v["features"][0]["properties"]["osm_id"], 2, "{q}, time over after round {round}");
        }
    }
    let words = [Need { word: "bahnhofstrasse", part: Part::Anywhere, same: &[] }];
    let filter = Filter::default();
    let ask = Ask { words: words.to_vec(), one_in_name: false, cells: None, country: None, streets: false, filter: &filter };
    ahead::tests::keeps_what_it_found_directly(&e, &ask, (13.4, 52.5));
}

#[test]
fn nearby_can_ask_for_the_next_fifty_places() {
    let pharmacies = (1..=101)
        .map(|id| dumped("de", id, "amenity=pharmacy", 0.1, &format!("Pharmacy {id}"), (9.0, 48.0 + id as f64 / 10000.0)))
        .collect();
    let (_dir, e) = index_of("nearby-limit", pharmacies);
    let near = |params: &str| features(&e, &format!("lon=9&lat=48&radius=2&{params}"), true);
    let first = near("osm_tag=amenity:pharmacy&limit=50");
    let more = near("osm_tag=amenity:pharmacy&limit=101");
    assert_eq!(first.len(), 50);
    assert_eq!(more.len(), 100);
    assert_eq!(first, more[..50]);
    assert_eq!(more[50]["properties"]["osm_id"], 51);
    assert_eq!(near("limit=101").len(), 50);
}

#[test]
fn nearby_facilities_without_names() {
    use std::io::Read;
    let dir = TempDir::new("facilities");
    fs::create_dir_all(&dir.0).unwrap();
    let file = dir.0.join("facilities.jsonl");
    let osm = |osm: &str, value: &str, tags: Value| {
        let key = if value == "playground" { "leisure" } else { "amenity" };
        serde_json::json!({"osm":osm,"key":key,"value":value,"tags":tags,"lon":9.001,"lat":48}).to_string()
    };
    let water =
        osm("N1", "drinking_water", serde_json::json!({"fee":"no","opening_hours":"24/7","secret":"omit"}));
    fs::write(
        &file,
        [
            water.clone(),
            water,
            osm("W1", "drinking_water", serde_json::json!({"access":"yes"})),
            osm("R2", "playground", serde_json::json!({})),
            osm("N3", "toilets", serde_json::json!({"access":"private"})),
            osm("N4", "toilets", serde_json::json!({"access":"customers"})),
            osm("N5", "atm", serde_json::json!({})),
            osm("N6", "toilets", serde_json::json!({})),
            osm("N7", "toilets", serde_json::json!({})),
        ]
        .join("\n"),
    )
    .unwrap();
    let at = (9., 48.);
    let atm = dumped("de", 5, "amenity=atm", 0.1, "Town Bank", at);
    let dump = [
        dumped("de", 4, "amenity=toilets", 0.2, "Staff Restrooms", at),
        atm.clone(),
        atm,
        dumped("de", 6, "amenity=toilets", 0.1, "", at)
            .replace("\"importance\"", "\"housenumber\":\"5\",\"importance\""),
        dumped("de", 7, "amenity=toilets", 0.1, "", at)
            .replace("\"importance\"", "\"extra\":{\"access\":\"no\"},\"importance\""),
        dumped("de", 8, "amenity=toilets", 0.1, "", (9.002, 48.)),
        dumped("de", 9, "amenity=cafe", 0.1, "", at),
    ]
    .join("\n");
    let opts = build::Options {
        facilities: Some(file),
        extra_tags: vec!["fee".into(), "opening_hours".into()],
        ..options(&dir)
    };
    build::build(dump.as_bytes(), &opts).unwrap();
    let e = Engine::open(&opts.out).unwrap();
    let near = |tag: &str| features(&e, &format!("lon=9&lat=48&radius=1&limit=50&osm_tag={tag}"), true);
    let water = near("amenity:drinking_water");
    assert_eq!(water.len(), 2);
    let node = &water.iter().find(|f| f["properties"]["osm_type"] == "N").unwrap()["properties"];
    assert!(node.get("name").is_none());
    assert_eq!(node["extra"], serde_json::json!({"fee":"no","opening_hours":"24/7"}));
    assert_eq!(near("amenity:drinking_water&osm_extra=fee:no").len(), 1);
    assert_eq!(near("leisure:playground")[0]["properties"]["osm_type"], "R");
    assert_eq!(near("amenity:atm").len(), 1);
    assert_eq!(near("amenity:atm")[0]["properties"]["name"], "Town Bank");
    assert!(near("amenity:cafe").is_empty());
    let toilets = near("amenity:toilets");
    assert_eq!(toilets.len(), 2);
    assert_eq!(toilets[0]["properties"]["housenumber"], "5");
    assert_eq!(toilets[1]["properties"]["osm_id"], 8);
    assert_eq!(ids(&e, "q=Staff+Restrooms"), [4]);
    assert!(ids(&e, "q=drinking+water").is_empty());
    assert!(features(&e, "lon=9.001&lat=48&radius=0.01", true).is_empty());
    let line = encoded(&[at, (9.003, 48.)]);
    let along: Value = serde_json::from_str(
        &server::handle_along(&e, &format!("line={line}&osm_tag=amenity:toilets")).unwrap(),
    )
    .unwrap();
    assert_eq!(along["total"], 2);

    let file = dir.0.join("offline.sqlite");
    crate::offline::write(
        &e,
        &file,
        &crate::offline::Options { bbox: [8.9, 47.9, 9.1, 48.1], region: "test".into() },
    )
    .unwrap();
    let db = rusqlite::Connection::open(file).unwrap();
    let z: Vec<u8> = db.query_row("SELECT z FROM rec WHERE i=0", [], |r| r.get(0)).unwrap();
    let mut records = Vec::new();
    flate2::read::ZlibDecoder::new(&z[..]).read_to_end(&mut records).unwrap();
    let flags = |mask| records.chunks_exact(crate::offline::REC_SIZE).filter(|r| r[15] & mask != 0).count();
    assert_eq!(flags(crate::store::F_NO_NEARBY), 3);
    assert_eq!(flags(crate::store::F_CATEGORY_ONLY), 5);
}
