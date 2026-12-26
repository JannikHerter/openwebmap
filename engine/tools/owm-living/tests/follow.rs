//! Follows a pretended OSM: a planet's minutely files, and a region's daily ones that come later and know more.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use owm_living::follow::{Follow, Source, next_file, take};
use owm_living::osc;
use owm_living::region::Region;
use owm_living::store::{Store, compare};
use owm_living::tiles;

#[derive(Default)]
struct Server {
    files: RefCell<BTreeMap<String, Vec<u8>>>,
    asked: RefCell<Vec<String>>,
}

impl Server {
    /// The next file of a list, and the new state.
    fn add(&self, list: &str, sequence: u64, time: &str, changes: &str) {
        let mut files = self.files.borrow_mut();
        let state = format!("#comment\nsequenceNumber={sequence}\ntimestamp={}\n", time.replace(':', "\\:"));
        let url = format!("{list}/000/{:03}/{:03}", sequence / 1000, sequence % 1000);
        files.insert(format!("{list}/state.txt"), state.clone().into());
        files.insert(format!("{url}.state.txt"), state.into());
        files.insert(format!("{url}.osc.gz"), tiles::pack(xml(changes).as_bytes()));
    }
}

impl Source for Server {
    fn get(&self, url: &str) -> io::Result<Vec<u8>> {
        self.asked.borrow_mut().push(url.to_owned());
        self.files.borrow().get(url).cloned().ok_or_else(|| io::Error::other(format!("404 {url}")))
    }
}

fn xml(changes: &str) -> String {
    format!("<osmChange version=\"0.6\">{changes}</osmChange>")
}

fn node(id: i64, version: u32, lon: f64) -> String {
    format!("<modify><node id=\"{id}\" version=\"{version}\" lat=\"49.6\" lon=\"{lon}\"/></modify>")
}

fn way(id: i64, version: u32, nodes: &[i64]) -> String {
    let nodes: String = nodes.iter().map(|n| format!("<nd ref=\"{n}\"/>")).collect();
    let tags = "<tag k=\"highway\" v=\"residential\"/>";
    format!("<modify><way id=\"{id}\" version=\"{version}\">{nodes}{tags}</way></modify>")
}

fn time(minute: u64) -> String {
    format!("2026-12-24T{:02}:{:02}:30Z", minute / 60, minute % 60)
}

#[test]
fn the_next_file_is_the_one_that_follows() {
    let next = |name: &str, sequence| next_file(Path::new(name), sequence).ok();
    assert_eq!(next("a/5008.osc.gz", 5007), Some(5008));
    assert_eq!(next("a/008.osc.gz", 5007), Some(5008));
    assert_eq!(next("000002105.osc.gz", 2104), Some(2105));
    // the folders on the server say the rest of the number
    assert_eq!(next("minute/007/430/859.osc.gz", 7_430_858), Some(7_430_859));
    assert_eq!(next("minute/007/429/859.osc.gz", 7_430_858), None);
    assert_eq!(next("430/859.osc.gz", 7_430_858), Some(7_430_859));
    assert_eq!(next("429/859.osc.gz", 7_430_858), None);
    assert_eq!(next("003/928.osc.gz", 4927), None);
    assert_eq!(next("2026/859.osc.gz", 7_430_858), Some(7_430_859));
    // again, a gap, and names that say nothing
    for wrong in ["5007.osc.gz", "007.osc.gz", "5009.osc.gz", "8.osc.gz", "changes.osc.gz", ""] {
        assert_eq!(next(wrong, 5007), None, "{wrong}");
    }
    assert_eq!(next("1.osc.gz", 0), None, "nobody knows what this store has");
}

#[test]
fn follows_and_starts_again_from_each_day() {
    // two ways in which the live store is broken later: one can't be read, and one looks like a store with nothing in it
    follows_and_starts_again("sequence");
    follows_and_starts_again("sequence 2105\n");
}

fn follows_and_starts_again(broken_manifest: &str) {
    let dir = std::env::temp_dir().join(format!("owm-living-follow-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    // a region from 6 to 7 degrees east. Its store on day 7: a street of two nodes inside
    let region = Region::parse("x\n1\n 6 49\n 7 49\n 7 50\n 6 50\nEND\nEND\n").unwrap();
    let parse = |changes: &str| osc::parse(xml(changes).as_bytes()).unwrap();
    let mut base = Store::open(&dir.join("base")).unwrap();
    let first = [node(1, 1, 6.1), node(2, 1, 6.2), way(1, 1, &[1, 2])].concat();
    take(&mut base, None, parse(&first), 7).unwrap();
    drop(base);

    let server = Server::default();
    server.add("daily", 7, &time(1100), "");
    // minute 1000 + n has everything up to time n
    (0..=1100).for_each(|n| server.add("minute", 1000 + n, &time(n), &node(1, 1, 6.1)));
    // something elsewhere, a new street with its nodes, and node 9 far outside, which was there long ago
    server.add(
        "minute",
        2101,
        &time(1101),
        &[node(50, 1, 9.0), node(51, 1, 9.1), way(2, 1, &[50, 51])].concat(),
    );
    server.add("minute", 2102, &time(1102), &[node(3, 1, 6.3), node(4, 1, 7.4), way(3, 1, &[3, 4])].concat());
    server.add("minute", 2103, &time(1103), &way(4, 1, &[2, 9]));

    let said = RefCell::new(Vec::new());
    let say = |what: String| said.borrow_mut().push(what);
    let follow =
        Follow { dir: &dir, region: &region, daily: "daily", minutely: "minute", source: &server, say: &say };
    // looking at the live store before there is one doesn't make one
    assert!(Store::open(&dir.join("live")).unwrap().kv.keys().is_empty());
    assert!(follow.minutes().is_err() && !dir.join("live").exists());
    follow.days().unwrap();
    assert_eq!(follow.minutes().unwrap().sequence, 2103);
    let live = || Store::open(&dir.join("live")).unwrap();
    assert_eq!(live().kv.sequence, 2103);
    let ends =
        |id: i64| live().way(id).unwrap().map(|w| w.nodes.iter().map(|n| n.1.is_some()).collect::<Vec<_>>());
    assert_eq!(ends(1), Some(vec![true, true]));
    assert_eq!(ends(2), None, "a street elsewhere");
    assert_eq!(ends(3), Some(vec![true, true]), "it leaves the region, all of it is there");
    assert_eq!(ends(4), Some(vec![true, false]), "no minute says where node 9 is");
    // only the minutes after the base were loaded, and each once
    let loaded = |url: &str| server.asked.borrow().iter().filter(|a| *a == url).count();
    assert_eq!((loaded("minute/000/002/100.osc.gz"), loaded("minute/000/002/101.osc.gz")), (0, 1));

    // the day after: it has node 9 too. More minutes came, one of them can't be loaded at first
    let day =
        [node(3, 1, 6.3), node(4, 1, 7.4), way(3, 1, &[3, 4]), node(9, 3, 5.5), way(4, 1, &[2, 9])].concat();
    server.add("daily", 8, &time(1104), &day);
    server.add("minute", 2104, &time(1104), "");
    server.add("minute", 2105, &time(1105), &node(1, 2, 6.15));
    let right = server.files.borrow().get("minute/000/002/105.osc.gz").cloned().unwrap();
    for wrong in [None, Some(Vec::new()), Some(b"<html>502</html>".to_vec()), Some(right[..40].to_vec())] {
        let mut files = server.files.borrow_mut();
        files.remove("minute/000/002/105.osc.gz");
        files.extend(wrong.map(|data| ("minute/000/002/105.osc.gz".to_owned(), data)));
        drop(files);
        assert!(follow.days().is_err() && follow.minutes().is_err());
        // the old one is still there, whole
        assert_eq!((live().kv.sequence, ends(4)), (2103, Some(vec![true, false])));
    }
    server.files.borrow_mut().insert("minute/000/002/105.osc.gz".into(), right);
    follow.days().unwrap();
    assert_eq!((live().kv.sequence, ends(4)), (2105, Some(vec![true, true])));
    assert!(
        said.borrow().iter().any(|s| s.contains(" were not right before") && !s.starts_with("0 ")),
        "{said:?}"
    );

    // the same as a store that took the region's day and then the last minute
    let mut fresh = Store::open(&dir.join("fresh")).unwrap();
    for changes in [&first, &day, &node(1, 2, 6.15)] {
        take(&mut fresh, None, parse(changes), 0).unwrap();
    }
    assert_eq!(compare(&live(), &fresh).unwrap().different, vec![]);
    // what isn't needed any more is gone, but for the live store before. Nobody else's folder is
    let there = |name: &str| dir.join(name).exists();
    assert!(there("live-7") && !there("minutes/000002104.osc.gz") && there("minutes/000002105.osc.gz"));
    let others = ["live-backup", "live-007", "live-8-old"];
    others.iter().for_each(|name| std::fs::create_dir(dir.join(name)).unwrap());
    // a live store that is broken doesn't keep the next one from its place, and isn't one to go back to
    std::fs::write(dir.join("live/manifest"), broken_manifest).unwrap();
    server.add("daily", 9, &time(1105), &node(1, 2, 6.15));
    assert!(follow.minutes().is_err());
    follow.days().unwrap();
    let days = || [7, 8, 9, 10].map(|n| there(&format!("live-{n}")));
    assert_eq!((live().kv.sequence, days()), (2105, [true, false, true, false]));
    // where `live` leads can't be read: the store it led to isn't taken for an old one
    std::fs::rename(dir.join("live"), dir.join("aside")).unwrap();
    std::fs::create_dir(dir.join("live")).unwrap();
    std::fs::write(dir.join("live-9/mark"), "").unwrap();
    assert!(follow.days().is_err() && there("live-9/mark"), "it wasn't made anew either");
    std::fs::remove_dir(dir.join("live")).unwrap();
    // a link made by hand, with the whole path: it is the same store, and there is nothing to do
    std::os::unix::fs::symlink(dir.join("live-9"), dir.join("live")).unwrap();
    follow.days().unwrap();
    assert!(there("live-9/mark"));
    std::fs::rename(dir.join("aside"), dir.join("live")).unwrap();
    // one that can't be read at the moment isn't a broken one: nothing takes its place, and nothing is deleted
    server.add("daily", 10, &time(1105), "");
    let manifest = dir.join("live-9/manifest");
    std::fs::rename(&manifest, dir.join("aside")).unwrap();
    std::fs::create_dir(&manifest).unwrap();
    assert!(follow.days().is_err());
    std::fs::remove_dir(&manifest).unwrap();
    std::fs::rename(dir.join("aside"), &manifest).unwrap();
    assert_eq!((live().kv.sequence, there("live-7"), there("live-9")), (2105, true, true));
    assert_eq!(std::fs::read_link(dir.join("live")).unwrap(), Path::new("live-9"));
    // a server that knows less than before: the next live store is as far as this one
    server.add("minute", 2106, &time(1106), &node(1, 3, 6.17));
    follow.minutes().unwrap();
    let old = server.files.borrow()["minute/000/002/105.state.txt"].clone();
    let new = server.files.borrow_mut().insert("minute/state.txt".into(), old).unwrap();
    follow.days().unwrap();
    assert_eq!((live().kv.sequence, days()), (2106, [false, false, true, true]));
    server.files.borrow_mut().insert("minute/state.txt".into(), new);
    assert!(others.iter().all(|name| there(name)));
    // nothing new: nothing to do
    let asked = server.asked.borrow().len();
    follow.days().unwrap();
    follow.minutes().unwrap();
    assert_eq!(server.asked.borrow().len() - asked, 2);
    std::fs::remove_dir_all(dir).unwrap();
}
