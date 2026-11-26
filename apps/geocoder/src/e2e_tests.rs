//! End to end: build an index from a small dump (testdata/fixture.jsonl), open it and query
//! it through the same handlers the server uses.

use std::path::PathBuf;

use serde_json::Value;

use crate::{build, engine::Engine, server};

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
        extra_tags: Vec::new(),
        max_bad_ratio: 0.001,
    }
}

fn features(e: &Engine, query: &str, reverse: bool) -> Vec<Value> {
    let out = if reverse { server::handle_reverse(e, query) } else { server::handle_search(e, query) };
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

    let p = first(&e, "q=K%C3%B6ln", false);
    assert_eq!((p["osm_type"].as_str(), p["osm_id"].as_u64()), (Some("R"), Some(62578)));
    assert_eq!(first(&e, "q=Cologne&lang=en", false)["name"], "Cologne");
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

    // reverse
    assert_eq!(first(&e, "lat=50.94011&lon=6.94902", true)["osm_id"], 1001);
    let p = first(&e, "lat=50.9401&lon=6.9561&layer=street", true);
    assert_eq!(p["name"], "Hauptstraße");
    assert!(server::handle_reverse(&e, "lat=50.9401&lon=6.951&layer=nonsense").is_err());
    assert!(server::handle_reverse(&e, "lat=91&lon=6.951").is_err());
    assert!(server::handle_search(&e, "q=").is_err());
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
