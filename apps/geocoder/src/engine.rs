//! An opened index directory: the tantivy index and the mmap'd stores (see store.rs).

use std::fs;
use std::io;
use std::path::Path;

use memmap2::Mmap;
use tantivy::directory::error::{DeleteError, LockError, OpenReadError, OpenWriteError};
use tantivy::directory::{
    Directory, DirectoryLock, FileHandle, Lock, MmapDirectory, WatchCallback, WatchHandle, WritePtr,
};
use tantivy::query::{EnableScoring, Query};
use tantivy::{DocSet, Index, IndexReader, ReloadPolicy, Searcher, TERMINATED};

use crate::build::{Fields, register_tokenizer};
use crate::dump::Names;
use crate::store::{self, DocRec, Hn, Info, Meta, Table};

pub struct Engine {
    pub fields: Fields,
    reader: IndexReader,
    docs: Mmap,
    info: Mmap,
    hn: Option<Mmap>,
    pub rev: Option<Mmap>,
    /// per house number: id + 1 in hn_parts of its own [locality, district] (0 = none)
    hn_parts_ids: Option<Mmap>,
    hn_parts: Table,
    pub parts: Table,
    pub strings: Table,
    pub meta: Meta,
    pub n_docs: u32,
    /// venue outlines for /inside (venues.rs); empty unless the server loaded a file
    pub venues: crate::venues::Venues,
}

impl Engine {
    pub fn open(dir: &Path) -> io::Result<Engine> {
        let meta: Meta = serde_json::from_slice(&fs::read(dir.join("meta.json"))?)?;
        if meta.version != store::VERSION {
            return Err(io::Error::other(format!(
                "index version {} (expected {}): rebuild the index",
                meta.version,
                store::VERSION
            )));
        }
        let mmap = MmapDirectory::open_with_madvice(dir.join("tantivy"), tantivy::directory::Advice::Random)
            .map_err(io::Error::other)?;
        let index = Index::open(ReadOnly(mmap)).map_err(io::Error::other)?;
        register_tokenizer(&index);
        let reader = index
            .reader_builder()
            .reload_policy(ReloadPolicy::Manual)
            .try_into()
            .map_err(io::Error::other)?;
        let fields = Fields::new(&index.schema());
        let docs = store::map_file(&dir.join("docs.bin"))?.ok_or_else(|| io::Error::other("empty index"))?;
        let info = store::map_file(&dir.join("info.bin"))?.ok_or_else(|| io::Error::other("empty index"))?;
        let bad = |what: String| io::Error::other(format!("index in {} is damaged: {what}", dir.display()));
        if docs.len() % store::DOC_SIZE != 0 || (docs.len() / store::DOC_SIZE) as u64 != meta.docs {
            return Err(bad(format!("docs.bin has {} bytes for {} documents", docs.len(), meta.docs)));
        }
        let n_docs = u32::try_from(meta.docs).map_err(|_| bad("too many documents".into()))?;
        let hn = store::map_file(&dir.join("hn.bin"))?;
        let hn_len = hn.as_ref().map(|m| m.len()).unwrap_or(0) as u64;
        if hn_len != meta.housenumbers * store::HN_SIZE as u64 {
            return Err(bad(format!("hn.bin has {hn_len} bytes for {} house numbers", meta.housenumbers)));
        }
        let rev = store::map_file(&dir.join("rev.bin"))?;
        let rev_len = rev.as_ref().map(|m| m.len()).unwrap_or(0) as u64;
        if rev_len != meta.rev_points * store::REV_SIZE as u64 {
            return Err(bad(format!("rev.bin has {rev_len} bytes for {} points", meta.rev_points)));
        }
        let hn_parts_ids = store::map_file(&dir.join("hnparts.ids")).ok().flatten();
        if let Some(ids) = &hn_parts_ids {
            if ids.len() as u64 != meta.housenumbers * 4 {
                return Err(bad(format!(
                    "hnparts.ids has {} bytes for {} house numbers",
                    ids.len(),
                    meta.housenumbers
                )));
            }
        }
        if n_docs > 0 {
            let last = DocRec::read(&docs[docs.len() - store::DOC_SIZE..]);
            if last.info_off + last.info_len as u64 != info.len() as u64 {
                return Err(bad(format!(
                    "info.bin has {} bytes, the last document ends at {}",
                    info.len(),
                    last.info_off + last.info_len as u64
                )));
            }
        }
        let indexed: u64 = reader.searcher().segment_readers().iter().map(|s| s.num_docs() as u64).sum();
        if indexed != meta.docs {
            return Err(bad(format!("the text index has {indexed} documents, docs.bin {}", meta.docs)));
        }
        Ok(Engine {
            fields,
            reader,
            hn,
            rev,
            hn_parts_ids,
            hn_parts: Table::open(dir, "hnparts").unwrap_or_else(|_| Table::empty()),
            parts: Table::open(dir, "parts")?,
            strings: Table::open(dir, "strings")?,
            docs,
            info,
            meta,
            n_docs,
            venues: Default::default(),
        })
    }

    pub fn searcher(&self) -> Searcher {
        self.reader.searcher()
    }

    /// A document's record; None for an id outside the index.
    pub fn doc(&self, id: u32) -> Option<DocRec> {
        let at = id as usize * store::DOC_SIZE;
        self.docs.get(at..at + store::DOC_SIZE).map(DocRec::read)
    }

    /// A document's output fields; None if its record points outside info.bin or isn't valid JSON.
    pub fn info(&self, d: &DocRec) -> Option<Info> {
        let at = usize::try_from(d.info_off).ok()?;
        let bytes = self.info.get(at..at.checked_add(d.info_len as usize)?)?;
        serde_json::from_slice(bytes).ok()
    }

    pub fn hn(&self, i: u64) -> Option<Hn> {
        let hn = self.hn.as_ref()?;
        let at = i as usize * store::HN_SIZE;
        hn.get(at..at + store::HN_SIZE).map(Hn::read)
    }

    /// The house number of an hn.bin record as written in OSM.
    pub fn hn_text(&self, h: &Hn) -> String {
        if h.hn[0] == 0xFF {
            let id = u32::from_le_bytes([h.hn[1], h.hn[2], h.hn[3], h.hn[4]]);
            self.strings.get_str(id as usize).unwrap_or("").to_string()
        } else {
            let end = h.hn.iter().position(|b| *b == 0).unwrap_or(8);
            String::from_utf8_lossy(&h.hn[..end]).into_owned()
        }
    }

    /// The house's own locality and district, if the dump had them (older indexes: none).
    pub fn hn_parts(&self, i: u64) -> (Option<Names>, Option<Names>) {
        let id = self
            .hn_parts_ids
            .as_ref()
            .and_then(|m| m.get(i as usize * 4..i as usize * 4 + 4))
            .map(|b| u32::from_le_bytes(b.try_into().unwrap()))
            .unwrap_or(0);
        if id == 0 {
            return (None, None);
        }
        self.hn_parts
            .get(id as usize - 1)
            .and_then(|b| serde_json::from_slice(b).ok())
            .unwrap_or((None, None))
    }

    pub fn string(&self, id: u32) -> Option<&str> {
        if id == u32::MAX { None } else { self.strings.get_str(id as usize) }
    }

    pub fn part(&self, id: u32) -> Option<Names> {
        if id == 0 {
            return None;
        }
        self.parts.get(id as usize - 1).and_then(|b| serde_json::from_slice(b).ok())
    }

    pub fn kv(&self, d: &DocRec) -> (&str, &str) {
        match self.meta.kv.get(d.kv as usize) {
            Some(kv) => kv.split_once('=').unwrap_or((kv, "")),
            None => ("", ""),
        }
    }

    pub fn country(&self, d: &DocRec) -> &str {
        self.meta.country_codes.get(d.country as usize).map(String::as_str).unwrap_or("")
    }

    /// Ids (= importance ranks) of the first `k` documents matching `query`, most important first.
    pub fn first_k(&self, searcher: &Searcher, query: &dyn Query, k: usize) -> Vec<u32> {
        let mut out = Vec::new();
        let Ok(weight) = query.weight(EnableScoring::disabled_from_searcher(searcher)) else {
            return out;
        };
        let segs = searcher.segment_readers();
        for seg in segs {
            let Ok(mut scorer) = weight.scorer(seg, 1.0) else { continue };
            let Ok(ids) = seg.fast_fields().u64("id") else { continue };
            let mut n = 0;
            let mut doc = scorer.doc();
            while doc != TERMINATED && n < k {
                if let Some(id) = ids.first(doc) {
                    out.push(id as u32);
                }
                n += 1;
                doc = scorer.advance();
            }
        }
        if segs.len() > 1 {
            out.sort_unstable();
            out.truncate(k);
        }
        out
    }

    /// All ids matching `query`, up to `max`.
    pub fn all(&self, searcher: &Searcher, query: &dyn Query, max: usize) -> Vec<u32> {
        self.first_k(searcher, query, max)
    }
}

/// tantivy's mmap directory without locks and writes, so the index can be mounted read-only
/// (the server never writes; the builder swaps whole directories).
#[derive(Clone, Debug)]
struct ReadOnly(MmapDirectory);

impl Directory for ReadOnly {
    fn get_file_handle(&self, path: &Path) -> Result<std::sync::Arc<dyn FileHandle>, OpenReadError> {
        self.0.get_file_handle(path)
    }
    fn delete(&self, _: &Path) -> Result<(), DeleteError> {
        Ok(())
    }
    fn exists(&self, path: &Path) -> Result<bool, OpenReadError> {
        self.0.exists(path)
    }
    fn open_write(&self, path: &Path) -> Result<WritePtr, OpenWriteError> {
        Err(OpenWriteError::wrap_io_error(io::Error::other("read-only index"), path.to_path_buf()))
    }
    fn atomic_read(&self, path: &Path) -> Result<Vec<u8>, OpenReadError> {
        self.0.atomic_read(path)
    }
    fn atomic_write(&self, _: &Path, _: &[u8]) -> io::Result<()> {
        Err(io::Error::other("read-only index"))
    }
    fn sync_directory(&self) -> io::Result<()> {
        Ok(())
    }
    fn acquire_lock(&self, _: &Lock) -> Result<DirectoryLock, LockError> {
        Ok(DirectoryLock::from(Box::new(())))
    }
    fn watch(&self, cb: WatchCallback) -> tantivy::Result<WatchHandle> {
        self.0.watch(cb)
    }
}
