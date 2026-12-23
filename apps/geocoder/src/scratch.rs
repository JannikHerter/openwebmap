//! A directory for the text index's temporary segments, which doesn't wait for the disk.
//!
//! tantivy syncs every file and the directory around it, ~10 times a segment. That protects an
//! index that is there after a power cut. These are read once by the same process and deleted: on
//! a busy disk the syncs took longer than building the segments.

use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tantivy::directory::error::{DeleteError, LockError, OpenReadError, OpenWriteError};
use tantivy::directory::{
    AntiCallToken, Directory, DirectoryLock, FileHandle, Lock, MmapDirectory, TerminatingWrite,
    WatchCallback, WatchHandle, WritePtr,
};

#[derive(Clone, Debug)]
pub struct Scratch {
    path: PathBuf,
    files: MmapDirectory,
}

impl Scratch {
    /// Creates the directory.
    pub fn create(path: &Path) -> io::Result<Scratch> {
        fs::create_dir_all(path)?;
        Ok(Scratch { path: path.into(), files: MmapDirectory::open(path).map_err(io::Error::other)? })
    }
}

struct Unsynced(File);

impl Write for Unsynced {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.write(buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl TerminatingWrite for Unsynced {
    fn terminate_ref(&mut self, _: AntiCallToken) -> io::Result<()> {
        Ok(())
    }
}

impl Directory for Scratch {
    fn get_file_handle(&self, path: &Path) -> Result<Arc<dyn FileHandle>, OpenReadError> {
        self.files.get_file_handle(path)
    }
    fn delete(&self, path: &Path) -> Result<(), DeleteError> {
        self.files.delete(path)
    }
    fn exists(&self, path: &Path) -> Result<bool, OpenReadError> {
        self.files.exists(path)
    }
    fn open_write(&self, path: &Path) -> Result<WritePtr, OpenWriteError> {
        match File::create_new(self.path.join(path)) {
            Ok(f) => Ok(BufWriter::new(Box::new(Unsynced(f)))),
            Err(e) => Err(OpenWriteError::wrap_io_error(e, path.into())),
        }
    }
    fn atomic_read(&self, path: &Path) -> Result<Vec<u8>, OpenReadError> {
        self.files.atomic_read(path)
    }
    fn atomic_write(&self, path: &Path, data: &[u8]) -> io::Result<()> {
        // (one thread writes a segment, and reads it when it is done)
        fs::write(self.path.join(path), data)
    }
    fn sync_directory(&self) -> io::Result<()> {
        Ok(())
    }
    fn acquire_lock(&self, lock: &Lock) -> Result<DirectoryLock, LockError> {
        self.files.acquire_lock(lock)
    }
    fn watch(&self, cb: WatchCallback) -> tantivy::Result<WatchHandle> {
        self.files.watch(cb)
    }
}
