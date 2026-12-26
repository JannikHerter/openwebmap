//! A mark: the store as it was when a reader last asked what changed, in a folder of its own. It shares the store's files.
//!
//! ```text
//! <mark>/owm-places-mark    says that the folder is ours: only then something in it is ever removed. Held while it is used
//! <mark>/last ─► marked-1   the store of the last time
//! <mark>/marked-2           that of this time, until `last` leads to it
//! <mark>/changes-2          what changed up to it, until its reader's file is there
//! ```
//!
//! `last` going on is the moment that counts. Stopped before, nothing has happened: nobody has seen the changes. Stopped after,
//! they are kept here and handed out first: the store can have gone on, or back to how it was, so nobody could make them again.

use std::ffi::OsStr;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

use owm_living::follow::remove;
use owm_living::store::Store;
use serde_json::Value;

use crate::{dump, living};

const NAME: &str = "owm-places-mark";
const TEXT: &str = "a mark of owm-places: this program removes the folders marked-* in here\n";
const STORE: &str = "marked-";
const CHANGES: &str = "changes-";

pub struct Mark {
    dir: PathBuf,
    _lock: File,
}

impl Mark {
    /// One that is there.
    pub fn open(dir: &Path) -> io::Result<Mark> {
        let none = |e| io::Error::new(io::ErrorKind::NotFound, format!("{} is no mark: {e}", dir.display()));
        let lock = File::open(dir.join(NAME)).map_err(none)?;
        if io::read_to_string(&lock).map_err(none)? != TEXT {
            return Err(none(io::Error::other(format!("{NAME} is something else"))));
        }
        let busy = |_| io::Error::new(io::ErrorKind::ResourceBusy, "another program uses this mark");
        lock.try_lock().map_err(busy)?;
        Ok(Mark { dir: dir.to_owned(), _lock: lock })
    }

    /// A new one, or the one that is there. Not in a folder of something else.
    pub fn create(dir: &Path) -> io::Result<Mark> {
        match fs::create_dir(dir) {
            Ok(()) => fs::write(dir.join(NAME), TEXT)?,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
        Mark::open(dir)
    }

    /// The store of the last time.
    pub fn last(&self) -> io::Result<Store> {
        let none = |e| io::Error::new(io::ErrorKind::NotFound, format!("the mark is empty, set it again: {e}"));
        Store::open(&fs::canonicalize(self.dir.join("last")).map_err(none)?)
    }

    /// `store` as it is now. `last` stays what it is until `keep`.
    pub fn now(&self, store: &mut Store) -> io::Result<Store> {
        living::complete(store)?;
        if fs::canonicalize(store.kv.dir())?.starts_with(fs::canonicalize(&self.dir)?) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "the store is in the mark itself"));
        }
        // (left from a run that was stopped)
        self.tidy()?;
        let last = self.kept()?.unwrap_or(0);
        let sequence = store.kv.sequence;
        Ok(Store { kv: store.kv.fork(&self.dir.join(format!("{STORE}{}", last + 1)), sequence)? })
    }

    /// `now` is the last time from here on.
    pub fn keep(&self, now: Store) -> io::Result<()> {
        let part = self.dir.join("last.new");
        remove_file(&part)?;
        std::os::unix::fs::symlink(now.kv.dir().file_name().unwrap_or_default(), &part)?;
        fs::rename(part, self.dir.join("last"))?;
        File::open(&self.dir)?.sync_all()?;
        self.tidy()
    }

    /// Writes what changed in the store of `dir` since the last time to `out`, and is then this time's mark. A file that is
    /// still there wasn't taken by its reader yet. Changes that a run before had decided on and not handed out come first, and
    /// alone: whether they are such.
    pub fn since(&self, dir: &Path, out: &Path) -> io::Result<bool> {
        if fs::symlink_metadata(out).is_ok() {
            let why = format!("{} is still there: take these changes and remove it first", out.display());
            return Err(io::Error::new(io::ErrorKind::AlreadyExists, why));
        }
        // (one of our own names would be written and removed again)
        let folder = out.parent().filter(|dir| !dir.as_os_str().is_empty()).unwrap_or(Path::new("."));
        if fs::canonicalize(folder)?.starts_with(fs::canonicalize(&self.dir)?) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "the changes can't go into the mark itself"));
        }
        if let Some(n) = self.kept()? {
            if self.dir.join(format!("{CHANGES}{n}")).try_exists()? {
                self.hand_out(n, out)?;
                return Ok(true);
            }
        }
        let last = self.last()?;
        // the store can go on meanwhile: what is compared is what the next mark has
        let now = self.now(&mut Store::open(dir)?)?;
        let changes = living::since(&last, &now)?;
        let n = number(now.kv.dir().file_name(), STORE).unwrap_or(0);
        let lines = |each: &mut dyn FnMut(Value) -> io::Result<()>| {
            changes.iter().try_for_each(|(id, sides)| each(living::json(id, sides)?))
        };
        dump::whole(&self.dir.join(format!("{CHANGES}{n}")), lines)?;
        self.keep(now)?;
        self.hand_out(n, out)?;
        Ok(false)
    }

    /// The changes of `last` for their reader. Stopped in between, it gets the same ones again: nothing newer was handed out.
    fn hand_out(&self, n: u64, out: &Path) -> io::Result<()> {
        let kept = self.dir.join(format!("{CHANGES}{n}"));
        dump::whole_from(out, |file| io::copy(&mut File::open(&kept)?, file).map(|_| ()))?;
        fs::remove_file(kept)?;
        File::open(&self.dir)?.sync_all()
    }

    /// The number of the store that `last` leads to, if there is one.
    fn kept(&self) -> io::Result<Option<u64>> {
        match fs::read_link(self.dir.join("last")) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            last => Ok(last.ok().and_then(|to| number(to.file_name(), STORE))),
        }
    }

    /// Removes the stores of ours that `last` doesn't lead to, and changes up to them.
    fn tidy(&self) -> io::Result<()> {
        let last = self.kept()?;
        for entry in fs::read_dir(&self.dir)? {
            let name = entry?.file_name();
            if number(Some(&name), STORE).is_some_and(|n| last != Some(n)) {
                remove(&self.dir.join(name))?;
            } else if number(Some(&name), CHANGES).is_some_and(|n| last != Some(n)) {
                remove_file(&self.dir.join(name))?;
            }
        }
        Ok(())
    }
}

/// The number in a name of ours ("marked-2").
fn number(name: Option<&OsStr>, prefix: &str) -> Option<u64> {
    name?.to_str()?.strip_prefix(prefix)?.parse().ok()
}

fn remove_file(file: &Path) -> io::Result<()> {
    match fs::remove_file(file) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}
