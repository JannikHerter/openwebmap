//! Follows OSM. Two stores: the *base* takes the region's own daily files, which are right but a day late. The *live*
//! one starts as a fork of the base and takes the planet's minutely files since. At the region's border those can
//! miss something (`region.rs`), so the live store starts again from every new base, and a mistake lasts a day at most.
//!
//! In the folder: `base`, `live` (a link to the current `live-<day>`), the `live-<day>` before it, to go back to, and
//! `minutes`, the files since the base.
//! Each step can stop anywhere and be done again.

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::apply::{Delta, apply};
use crate::base::Base;
use crate::kv::Section;
use crate::osc::{self, Change};
use crate::parts::parts;
use crate::places;
use crate::region::{Picked, Region};
use crate::store::{Store, compare};
use crate::tiles;

/// This many minutes are taken together when there are more: an object that changes often is drawn once.
const TOGETHER: usize = 60;

/// Where files come from: the network, or a test's list.
pub trait Source {
    fn get(&self, url: &str) -> io::Result<Vec<u8>>;
}

/// Where a list of change files is: `state.txt`, and files by number.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub struct State {
    /// All of OSM's changes up to this time are in it. ISO 8601 in UTC: the order of the texts is the order in time.
    pub time: String,
    pub sequence: u64,
}

fn broken(what: String) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what)
}

fn state(source: &dyn Source, url: &str) -> io::Result<State> {
    let text = String::from_utf8_lossy(&source.get(url)?).into_owned();
    let value = |key: &str| text.lines().find_map(|l| l.strip_prefix(key)?.strip_prefix('='));
    let (time, sequence) = (value("timestamp"), value("sequenceNumber").and_then(|n| n.trim().parse().ok()));
    match (time, sequence) {
        (Some(time), Some(sequence)) => Ok(State { time: time.trim().replace('\\', ""), sequence }),
        _ => Err(broken(format!("{url} isn't a replication state"))),
    }
}

/// `…/007/419/542.osc.gz`
fn numbered(url: &str, sequence: u64, ending: &str) -> String {
    let (a, b, c) = (sequence / 1_000_000, sequence / 1000 % 1000, sequence % 1000);
    format!("{url}/{a:03}/{b:03}/{c:03}.{ending}")
}

/// What a change did.
#[derive(Default, Debug)]
pub struct Taken {
    pub changes: usize,
    /// Objects that aren't what they were (one can count again in the next part of a long list).
    pub objects: usize,
    pub tiles_drawn: usize,
    pub tiles_changed: usize,
    pub blocks: usize,
    pub bytes: u64,
}

impl std::fmt::Display for Taken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} changes, {} objects differ, ", self.changes, self.objects)?;
        write!(f, "{} tiles drawn, {} differ, ", self.tiles_drawn, self.tiles_changed)?;
        write!(f, "{} blocks, {:.2} MB", self.blocks, self.bytes as f64 / 1e6)
    }
}

/// So much of the store's blocks is open at a time while changes are applied (`parts`).
const OPEN: usize = 32 << 20;

/// Blocks of about so many bytes wait for the commit in memory, more are written before it.
const WAITING: usize = 256 << 20;

/// Takes changes into a store and everything that is made from it, all or nothing.
pub fn take(
    store: &mut Store,
    base: Option<&Base>,
    changes: Vec<Change>,
    sequence: u64,
) -> io::Result<Taken> {
    take_with(store, base, changes, sequence, None)
}

/// Updates what another program keeps in the store. It is told what changed, and is committed with it. A long list of
/// changes comes in parts, each with its own delta. In between a relation can be there before its new member. So what
/// costs much can wait for the last part and be done once.
pub type More<'a> = dyn Fn(&mut Store, &Delta, Part) -> io::Result<()> + 'a;

#[derive(Clone, Copy)]
pub struct Part {
    pub first: bool,
    pub last: bool,
}

pub fn take_with(
    store: &mut Store,
    base: Option<&Base>,
    changes: Vec<Change>,
    sequence: u64,
    more: Option<&More>,
) -> io::Result<Taken> {
    if more.is_none() && store.kv.records.is_some() {
        // they would be of older data, and nothing would show it
        return Err(broken(
            "the store has the search's records: use owm-places, which updates them too".into(),
        ));
    }
    store.kv.prepared = None;
    let mut taken = Taken { changes: changes.len(), ..Taken::default() };
    let first_zoom = store.kv.tiles.as_ref().map(|t| t.first_zoom);
    let mut touched = BTreeSet::new();
    let mut parts = parts(store, changes, OPEN)?.into_iter().peekable();
    let mut first = true;
    while let Some(part) = parts.next() {
        let delta = apply(store, part)?;
        places::update(store, &delta)?;
        taken.objects += delta.before.len();
        if first_zoom.is_some() {
            touched.append(&mut tiles::touched(store, &delta)?);
        }
        if let Some(more) = more {
            more(store, &delta, Part { first, last: parts.peek().is_none() })?;
        }
        first = false;
        store.kv.relieve(WAITING)?;
    }
    if let Some(first_zoom) = first_zoom {
        let drawn = tiles::update(store, base, touched, first_zoom, WAITING)?;
        (taken.tiles_drawn, taken.tiles_changed) = (drawn.tiles, drawn.changed);
    }
    store.kv.sequence = sequence;
    (taken.blocks, taken.bytes) = store.kv.commit()?;
    Ok(taken)
}

/// The archive a store's tiles were drawn with. Another one, even at the same place, would mix the two, and so would
/// another version of this program.
pub fn open_base(store: &Store) -> io::Result<Option<Base>> {
    if store.kv.tiles.as_ref().is_some_and(|from| from.format != tiles::FORMAT) {
        let dir = store.kv.dir().display();
        return Err(broken(format!("another version drew the tiles of {dir}: draw them all again")));
    }
    let base = store.kv.tiles.as_ref().and_then(|from| from.base.as_ref());
    let Some((fingerprint, path)) = base else { return Ok(None) };
    let base = Base::open(Path::new(path))?;
    if base.fingerprint != *fingerprint {
        return Err(broken(format!(
            "{path} isn't the archive this store's tiles were drawn with: draw them all again"
        )));
    }
    Ok(Some(base))
}

/// The number of `file`, if it is the next one after `sequence`. Its name says it, "4927.osc.gz", or its name and its folders as
/// on the server, "000/004/927.osc.gz" or "004/927.osc.gz". "927.osc.gz" alone is number 927: it could be that of any thousand.
/// One that is missing would stay a gap, and one taken twice would count too far, so that a later one is skipped.
pub fn next_file(file: &Path, sequence: u64) -> io::Result<u64> {
    let next = sequence + 1;
    let digits = |path: Option<&Path>| -> Option<String> {
        let name = path?.file_name()?.to_str()?.split('.').next()?.to_owned();
        name.bytes().all(|b| b.is_ascii_digit()).then_some(name)
    };
    let three = |path: Option<&Path>| digits(path).filter(|d| d.len() == 3);
    let (thousands, millions) = (file.parent(), file.parent().and_then(Path::parent));
    let number = match (digits(Some(file)), three(thousands), three(millions)) {
        (Some(c), Some(b), Some(a)) if c.len() == 3 => format!("{a}{b}{c}"),
        (Some(c), Some(b), None) if c.len() == 3 => format!("{b}{c}"),
        (c, ..) => c.unwrap_or_default(),
    };
    if sequence == 0 || number.parse() != Ok(next) {
        return Err(broken(format!("{} isn't the next one after {sequence}", file.display())));
    }
    Ok(next)
}

/// Takes the planet's minutely files that follow into a region's store. Their names are their sequence numbers. None
/// may be missing: a gap would stay.
pub fn take_minutes(
    store: &mut Store,
    base: Option<&Base>,
    region: &Region,
    files: &[PathBuf],
    more: Option<&More>,
) -> io::Result<Taken> {
    let mut sequence = store.kv.sequence;
    let mut picked = Picked::new(store, region);
    for file in files {
        sequence = next_file(file, sequence)?;
        picked.add(osc::read(file)?)?;
    }
    let changes = picked.finish();
    take_with(store, base, changes, sequence, more)
}

pub struct Follow<'a> {
    pub dir: &'a Path,
    pub region: &'a Region,
    /// The region's daily files, with `state.txt` next to them.
    pub daily: &'a str,
    /// The planet's minutely ones.
    pub minutely: &'a str,
    pub source: &'a dyn Source,
    /// Says what was done.
    pub say: &'a dyn Fn(String),
    pub more: Option<&'a More<'a>>,
}

/// Asks once a minute, and for a new day once an hour. A failure (no network) is said, and tried again.
pub fn follow(dir: &Path, region: &Path, daily: &str, once: bool, more: Option<&More>) -> io::Result<()> {
    let region = Region::parse(&fs::read_to_string(region)?)?;
    let now = || SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let say = |what: String| println!("{} {what}", now());
    let minutely = "https://planet.openstreetmap.org/replication/minute";
    let follow = Follow { dir, region: &region, daily, minutely, source: &Curl, say: &say, more };
    let mut next_day = 0;
    loop {
        let start = now();
        if start >= next_day {
            // the minutes go on without it
            match follow.days() {
                Ok(()) => next_day = start + 3600,
                Err(e) if once => return Err(e),
                Err(e) => say(format!("no new day, again in a minute: {e}")),
            }
        }
        match follow.minutes() {
            Ok(state) => say(format!("has all changes up to {} ({})", state.time, state.sequence)),
            Err(e) if once => return Err(e),
            Err(e) => say(format!("no new minutes, again in a minute: {e}")),
        }
        if once {
            return Ok(());
        }
        std::thread::sleep(Duration::from_secs(60u64.saturating_sub(now().saturating_sub(start)).max(5)));
    }
}

/// The program `curl`: a client with TLS in here would be larger than all the rest.
struct Curl;

impl Source for Curl {
    fn get(&self, url: &str) -> io::Result<Vec<u8>> {
        let args = ["-fsSL", "--retry", "3", "--max-time", "120", "-A", "osm-replication-client", "--", url];
        let out = Command::new("curl").args(args).output()?;
        if !out.status.success() {
            return Err(io::Error::other(String::from_utf8_lossy(&out.stderr).trim().to_owned() + " " + url));
        }
        Ok(out.stdout)
    }
}

impl Follow<'_> {
    /// Takes the region's new days, if there are any, and starts the live store again from there.
    pub fn days(&self) -> io::Result<()> {
        let _alone = self.lock()?;
        let mut base = self.open("base")?;
        let archive = open_base(&base)?;
        let newest = state(self.source, &format!("{}/state.txt", self.daily))?;
        while base.kv.sequence < newest.sequence {
            let sequence = base.kv.sequence + 1;
            let file = self.source.get(&numbered(self.daily, sequence, "osc.gz"))?;
            let changes = osc::parse(&crate::blocks::gunzip(&file)?)?;
            let taken = take_with(&mut base, archive.as_ref(), changes, sequence, self.more)?;
            (self.say)(format!("day {sequence}: {taken}"));
        }
        let name = format!("live-{}", base.kv.sequence);
        let link = self.dir.join("live");
        let new = self.dir.join(&name);
        // the folders themselves are compared: a link made by hand can say the same one in another way
        let before = match there(fs::read_link(&link))? {
            Some(to) => there(fs::canonicalize(self.dir.join(to)))?,
            None => None,
        };
        if before.is_some() && before == there(fs::canonicalize(&new))? {
            return Ok(());
        }
        // the base's own time, also when it has not got a new day
        let time = state(self.source, &numbered(self.daily, base.kv.sequence, "state.txt"))?.time;
        let from = self.minute_at(&time)?;
        // from a run that was stopped: it can have more minutes than were kept
        remove(&new)?;
        let mut live = Store { kv: base.kv.fork(&new, from)? };
        // the one before stays open, wherever `live` leads
        let old = if before.is_some() { open_whole(&link)? } else { None };
        // the server can say less than it said before: readers don't go back
        let has = old.as_ref().map_or(0, |old| old.kv.sequence);
        self.catch_up(&mut live, self.newest()?.sequence.max(has))?;
        self.switch(&name)?;
        let compared = match old {
            Some(old) => self.say_how_wrong(old, &live),
            None if before.is_some() => Err(broken("it is broken".into())),
            None => Ok(()),
        };
        if let Err(e) = compared {
            (self.say)(format!("{name}: not compared with the one before: {e}"));
        }
        self.tidy(&name, before.as_deref().and_then(Path::file_name), from)
    }

    /// Takes the planet's new minutes into the live store. Gives what it has now.
    pub fn minutes(&self) -> io::Result<State> {
        let _alone = self.lock()?;
        let mut live = self.open("live")?;
        let newest = self.newest()?;
        self.catch_up(&mut live, newest.sequence)?;
        Ok(newest)
    }

    /// Not an empty one: it would ask for all of OSM's changes since 2012.
    fn open(&self, name: &str) -> io::Result<Store> {
        let store = Store::open(&self.dir.join(name))?;
        if store.kv.sequence == 0 || store.kv.is_empty() {
            return Err(broken(format!(
                "{} has no {name} store, or one whose extract didn't say which daily file it is from",
                self.dir.display()
            )));
        }
        Ok(store)
    }

    /// Two of these programs would take each other's files away.
    fn lock(&self) -> io::Result<fs::File> {
        let lock = fs::File::create(self.dir.join("lock"))?;
        let busy =
            |_| io::Error::new(io::ErrorKind::ResourceBusy, "another program follows OSM in this folder");
        lock.try_lock().map_err(busy)?;
        Ok(lock)
    }

    fn newest(&self) -> io::Result<State> {
        state(self.source, &format!("{}/state.txt", self.minutely))
    }

    fn catch_up(&self, live: &mut Store, newest: u64) -> io::Result<()> {
        let archive = open_base(live)?;
        while live.kv.sequence < newest {
            let first = live.kv.sequence + 1;
            let files = (first..=newest).take(TOGETHER).map(|n| self.minute(n));
            let files = files.collect::<io::Result<Vec<_>>>()?;
            let taken = take_minutes(live, archive.as_ref(), self.region, &files, self.more)?;
            let behind = newest - live.kv.sequence;
            (self.say)(format!("minutes {first} to {}, {behind} behind: {taken}", live.kv.sequence));
        }
        Ok(())
    }

    /// A minute's file, downloaded once.
    fn minute(&self, sequence: u64) -> io::Result<PathBuf> {
        let dir = self.dir.join("minutes");
        let file = dir.join(format!("{sequence:09}.osc.gz"));
        if !file.exists() {
            fs::create_dir_all(&dir)?;
            let data = self.source.get(&numbered(self.minutely, sequence, "osc.gz"))?;
            // what is kept isn't asked for again: it has to be whole, and on the disk before it gets its name
            osc::parse(&crate::blocks::gunzip(&data)?)?;
            let part = dir.join("part");
            let mut to = fs::File::create(&part)?;
            to.write_all(&data)?;
            to.sync_all()?;
            fs::rename(part, &file)?;
        }
        Ok(file)
    }

    /// The last minute whose changes a base of this time has for sure. If the time is within the next one, a part of that
    /// one is taken twice. All that can do is to keep an object that came into the region and left it in that minute.
    fn minute_at(&self, time: &str) -> io::Result<u64> {
        let has = |n: u64| -> io::Result<bool> {
            let state = state(self.source, &numbered(self.minutely, n, "state.txt"))?;
            Ok(state.time.as_str() <= time)
        };
        let mut after = self.newest()?.sequence + 1;
        let mut step = 512;
        // back in larger and larger steps, then the middle of what is left
        let mut before = loop {
            let at = after.checked_sub(step).ok_or_else(|| broken(format!("no minute at {time}")))?;
            if has(at)? {
                break at;
            }
            (after, step) = (at, step * 2);
        };
        while after - before > 1 {
            let middle = before + (after - before) / 2;
            *(if has(middle)? { &mut before } else { &mut after }) = middle;
        }
        Ok(before)
    }

    /// Readers find the new store under `live` from here on.
    fn switch(&self, name: &str) -> io::Result<()> {
        let part = self.dir.join("live.new");
        let _ = fs::remove_file(&part);
        std::os::unix::fs::symlink(name, &part)?;
        fs::rename(part, self.dir.join("live"))
    }

    /// How much the minutes got wrong since the day before. Only for the log: nothing is downloaded for it, and the
    /// old store may be broken.
    fn say_how_wrong(&self, mut old: Store, new: &Store) -> io::Result<()> {
        let missing = old.kv.sequence + 1..=new.kv.sequence;
        let there = |n| self.dir.join("minutes").join(format!("{n:09}.osc.gz")).exists();
        if old.kv.sequence > new.kv.sequence || !missing.clone().all(there) {
            return Err(broken(format!("it is at minute {}", old.kv.sequence)));
        }
        self.catch_up(&mut old, new.kv.sequence)?;
        let different = compare(&old, new)?.different;
        let tiles = different.iter().filter(|k| k.0 == Section::Tiles).count();
        (self.say)(format!("{} blocks were not right before, {tiles} tiles", different.len()));
        Ok(())
    }

    /// What isn't needed any more goes: minutes, and live stores but for the one before, to go back to. If that one
    /// is broken, the newest that isn't.
    fn tidy(&self, live: &str, before: Option<&OsStr>, from: u64) -> io::Result<()> {
        let names = |dir: &Path| -> io::Result<BTreeSet<String>> {
            fs::read_dir(dir)?.map(|e| Ok(e?.file_name().to_string_lossy().into_owned())).collect()
        };
        let day = |name: &str| {
            name.strip_prefix("live-")?.parse::<u64>().ok().filter(|n| name == format!("live-{n}"))
        };
        let mut old: Vec<String> =
            names(self.dir)?.into_iter().filter(|n| day(n).is_some() && n != live).collect();
        old.sort_by_key(|n| (before != Some(OsStr::new(n)), std::cmp::Reverse(day(n))));
        let mut kept = None;
        for name in &old {
            if open_whole(&self.dir.join(name))?.is_some() {
                kept = Some(name);
                break;
            }
        }
        for old in old.iter().filter(|name| Some(*name) != kept) {
            remove(&self.dir.join(old))?;
        }
        let minutes = self.dir.join("minutes");
        for old in names(&minutes).unwrap_or_default() {
            if old.split('.').next().and_then(|n| n.parse().ok()).is_some_and(|n: u64| n <= from) {
                fs::remove_file(minutes.join(old))?;
            }
        }
        Ok(())
    }
}

/// The store, `None` if it is broken or empty. That it can't be read at the moment is an error: then nobody knows, and
/// nothing may be replaced or deleted for it.
fn open_whole(dir: &Path) -> io::Result<Option<Store>> {
    match Store::open(dir) {
        Ok(store) => Ok(Some(store).filter(|s| s.kv.sequence > 0 && !s.kv.is_empty())),
        Err(e) => match e.kind() {
            io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof | io::ErrorKind::NotFound => Ok(None),
            _ => Err(e),
        },
    }
}

/// `None` if there is no such file. Every other error is one.
fn there(path: io::Result<PathBuf>) -> io::Result<Option<PathBuf>> {
    match path {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        path => path.map(Some),
    }
}

pub fn remove(dir: &Path) -> io::Result<()> {
    match fs::remove_dir_all(dir) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}
