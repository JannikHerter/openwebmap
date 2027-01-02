//! Finished tiles on the disk, for those that are dear to make (terrain: about a tenth of a second).
//!
//! Two folders, `new` and `old`, each at most half of the limit. Tiles go into `new`, and one that is asked for
//! again moves there from `old`. When `new` has no room for one more, `old` is thrown away and `new` becomes
//! `old`. So what nobody asked for in a while goes, without a list of all tiles in memory or a write for each one
//! that is read.
//! A tile's folder has the build in its name: those of a build that is gone go the same way.

use crate::layer::hash;
use openwebmap_tiles::convert::Result;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

pub struct Shelf {
    folder: PathBuf,
    /// Of each of the two folders, in bytes.
    half: u64,
    /// Bytes in `new`. Held while folders or files are renamed.
    filled: Mutex<u64>,
    /// For names that nobody else uses.
    names: AtomicU64,
}

const OWN: &str = "tile-serve-kept";
const NEW: &str = "new";
const OLD: &str = "old";
/// What is being written or thrown away.
const WORK: &str = "work";
/// At the end of each file: the computer may stop before all of it is on the disk.
const CHECK: usize = 8;

/// What a file takes on the disk.
fn blocks(length: u64) -> u64 {
    length.next_multiple_of(4096)
}

fn size(folder: &Path) -> std::io::Result<u64> {
    let entries = match fs::read_dir(folder) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(0),
        other => other?,
    };
    let mut all = 0;
    for entry in entries {
        let entry = entry?;
        all +=
            if entry.file_type()?.is_dir() { size(&entry.path())? } else { blocks(entry.metadata()?.len()) };
    }
    Ok(all)
}

impl Shelf {
    /// Everything is in a folder of its own inside `folder`, which may have other things.
    pub fn open(folder: &Path, limit: u64) -> Result<Shelf> {
        let (folder, half) = (folder.join(OWN), limit / 2);
        let work = folder.join(WORK);
        if work.exists() {
            fs::remove_dir_all(&work)?;
        }
        fs::create_dir_all(&work)?;
        // (too large after a start with a smaller limit)
        for age in [NEW, OLD].map(|a| folder.join(a)) {
            if size(&age)? > half {
                fs::remove_dir_all(age)?;
            }
        }
        let filled = Mutex::new(size(&folder.join(NEW))?);
        Ok(Shelf { folder, half, filled, names: AtomicU64::new(0) })
    }

    fn work(&self) -> PathBuf {
        self.folder.join(WORK).join(self.names.fetch_add(1, Relaxed).to_string())
    }

    /// `name`: a relative path. Anything that goes wrong is a tile that isn't there.
    pub fn get(&self, name: &str) -> Option<Vec<u8>> {
        let read = |age: &str| fs::read(self.folder.join(age).join(name)).ok();
        let (mut bytes, old) = match read(NEW) {
            Some(bytes) => (bytes, false),
            None => (read(OLD)?, true),
        };
        let end = bytes.len().checked_sub(CHECK)?;
        if hash(&bytes[..end]).to_le_bytes() != bytes[end..] {
            return None;
        }
        if old {
            // (out of `old` first, which may have to go to make room)
            let file = self.work();
            let _ = fs::rename(self.folder.join(OLD).join(name), &file)
                .and_then(|()| self.place(&file, name, bytes.len() as u64));
        }
        bytes.truncate(end);
        Some(bytes)
    }

    pub fn put(&self, name: &str, bytes: &[u8]) -> std::io::Result<()> {
        let file = self.work();
        let all = [bytes, &hash(bytes).to_le_bytes()].concat();
        if let Err(e) = fs::write(&file, &all) {
            let _ = fs::remove_file(&file);
            return Err(e);
        }
        self.place(&file, name, all.len() as u64)
    }

    /// Moves a file from `work` into `new`, after making room. Whatever fails (a full disk), nothing stays in `work`.
    fn place(&self, file: &Path, name: &str, length: u64) -> std::io::Result<()> {
        let mut gone = None;
        let done = self.moves(file, name, blocks(length), &mut gone);
        // (without the lock: it may be a hundred thousand files)
        if let Some(gone) = gone {
            let _ = fs::remove_dir_all(gone);
        }
        if done.is_err() {
            let _ = fs::remove_file(file);
        }
        done
    }

    /// `gone`: what was `old`, to be deleted.
    fn moves(&self, file: &Path, name: &str, size: u64, gone: &mut Option<PathBuf>) -> std::io::Result<()> {
        let (new, old) = (self.folder.join(NEW), self.folder.join(OLD));
        let mut filled = self.filled.lock().unwrap();
        if *filled > 0 && *filled + size > self.half {
            if old.exists() {
                let work = self.work();
                fs::rename(&old, &work)?;
                *gone = Some(work);
            }
            fs::rename(&new, &old)?;
            *filled = 0;
        }
        let goal = new.join(name);
        fs::create_dir_all(goal.parent().unwrap_or(&new))?;
        fs::rename(file, goal)?;
        *filled += size;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder that goes with the test.
    struct Folder(PathBuf);
    impl Folder {
        fn new(name: &str) -> Folder {
            let folder = std::env::temp_dir().join(format!("tile-serve-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&folder);
            Folder(folder)
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn keeps_what_is_asked_for_and_stays_small() {
        let folder = Folder::new("limit");
        let limit = 20 * 4096;
        let shelf = Shelf::open(&folder.0, limit).unwrap();
        for i in 0..200u32 {
            shelf.put(&format!("a/{i}"), &i.to_le_bytes()).unwrap();
            assert_eq!(shelf.get("a/0"), Some(0u32.to_le_bytes().to_vec()), "after {i}");
            assert!(size(&folder.0).unwrap() <= limit, "after {i}");
        }
        assert_eq!(shelf.get("a/1"), None);
        // one that can't be placed leaves nothing behind, also if there was no room for it
        for i in 0..20 {
            shelf.put(&format!("b/{i}"), b"").unwrap();
            shelf.put(&"long".repeat(100), b"").unwrap_err();
            assert_eq!(size(&shelf.folder.join(WORK)).unwrap(), 0, "after {i}");
        }
        shelf.put("a/199", &199u32.to_le_bytes()).unwrap();
        // a restart keeps both halves
        let before = size(&folder.0).unwrap();
        let shelf = Shelf::open(&folder.0, limit).unwrap();
        assert_eq!(size(&folder.0).unwrap(), before);
        assert_eq!(shelf.get("a/199"), Some(199u32.to_le_bytes().to_vec()));
    }

    #[test]
    fn survives_a_restart_and_damage() {
        let folder = Folder::new("restart");
        let shelf = Shelf::open(&folder.0, 1 << 20).unwrap();
        shelf.put("a/1", b"one").unwrap();
        shelf.put("a/2", b"two").unwrap();
        fs::write(shelf.folder.join("work/half"), b"written").unwrap();
        fs::write(shelf.folder.join("new/a/2"), b"").unwrap();
        // (not ours)
        fs::create_dir(folder.0.join("work")).unwrap();
        fs::create_dir(folder.0.join("old")).unwrap();
        drop(shelf);
        let shelf = Shelf::open(&folder.0, 1 << 20).unwrap();
        assert_eq!(*shelf.filled.lock().unwrap(), 4096);
        assert_eq!(shelf.get("a/1").as_deref(), Some(&b"one"[..]));
        assert_eq!(shelf.get("a/2"), None);
        shelf.put("a/2", b"two").unwrap();
        assert_eq!(shelf.get("a/2").as_deref(), Some(&b"two"[..]));
        assert!(!shelf.folder.join("work/half").exists());
        // less room than it has
        let shelf = Shelf::open(&folder.0, 4096).unwrap();
        assert_eq!(shelf.get("a/1"), None);
        assert!(folder.0.join("work").exists() && folder.0.join("old").exists());
    }
}
