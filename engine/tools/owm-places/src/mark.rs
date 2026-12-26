//! A mark: the store as it was when a reader last asked what changed, in a folder of its own. It shares the store's files.
//!
//! ```text
//! <mark>/owm-places-mark   says that the folder is ours: only then something in it is ever removed. Held while it is used
//! <mark>/last ─► 1         the store of the last time
//! <mark>/2                 that of this time, until `last` leads to it
//! ```

use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

use owm_living::follow::remove;
use owm_living::store::Store;

use crate::living;

const NAME: &str = "owm-places-mark";

pub struct Mark {
    dir: PathBuf,
    _lock: File,
}

impl Mark {
    /// One that is there.
    pub fn open(dir: &Path) -> io::Result<Mark> {
        let none = |e| io::Error::new(io::ErrorKind::NotFound, format!("{} is no mark: {e}", dir.display()));
        let lock = File::open(dir.join(NAME)).map_err(none)?;
        let busy = |_| io::Error::new(io::ErrorKind::ResourceBusy, "another program uses this mark");
        lock.try_lock().map_err(busy)?;
        Ok(Mark { dir: dir.to_owned(), _lock: lock })
    }

    /// A new one, or the one that is there. Not in a folder of something else.
    pub fn create(dir: &Path) -> io::Result<Mark> {
        match fs::create_dir(dir) {
            Ok(()) => drop(File::create_new(dir.join(NAME))?),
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
        // (left from a run that was stopped)
        self.tidy()?;
        let last = fs::read_link(self.dir.join("last")).ok();
        let last = last.and_then(|to| to.to_str()?.parse::<u64>().ok()).unwrap_or(0);
        let sequence = store.kv.sequence;
        Ok(Store { kv: store.kv.fork(&self.dir.join((last + 1).to_string()), sequence)? })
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

    /// Removes the stores `last` doesn't lead to. They have numbers as names.
    fn tidy(&self) -> io::Result<()> {
        let last = fs::read_link(self.dir.join("last")).ok();
        for entry in fs::read_dir(&self.dir)? {
            let name = PathBuf::from(entry?.file_name());
            let is_store = name.to_str().is_some_and(|n| n.parse::<u64>().is_ok());
            if is_store && last.as_ref() != Some(&name) {
                remove(&self.dir.join(name))?;
            }
        }
        Ok(())
    }
}

fn remove_file(file: &Path) -> io::Result<()> {
    match fs::remove_file(file) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}
