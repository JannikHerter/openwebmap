//! Writing packs, and reading them again as an app does.

use owm_route::data::Data;
use owm_route::files::VERSION;
use owm_store::{Built, Codec, Dataset, Job, Kind, PackWriter, Store, Traffic, drive};
use std::fs::File;
use std::io::BufWriter;
use std::os::unix::fs::FileExt;
use std::rc::Rc;

pub type Pack = PackWriter<BufWriter<File>>;

pub fn open(path: &str) -> Pack {
    PackWriter::new(BufWriter::new(File::create(path).unwrap()))
}

pub fn section(p: &mut Pack, name: &str, codec: Codec, blocks: impl IntoIterator<Item = Vec<u8>>) {
    p.section(name, VERSION, Kind::Dense, codec);
    let mut bytes = 0;
    let mut n = 0;
    for (i, b) in blocks.into_iter().enumerate() {
        bytes += b.len();
        n = i + 1;
        p.block(i as u64, &b).unwrap();
    }
    println!(
        "  {name}: {n} blocks, {:.3} MB{}",
        bytes as f64 / 1e6,
        if codec == Codec::Raw { "" } else { " before deflating" }
    );
}

pub fn keyed(p: &mut Pack, name: &str, blocks: impl IntoIterator<Item = (u64, Vec<u8>)>) {
    p.section(name, VERSION, Kind::Keyed, Codec::Deflate);
    let mut bytes = 0;
    let mut n = 0;
    for (k, b) in blocks {
        bytes += b.len();
        n += 1;
        p.block(k, &b).unwrap();
    }
    println!("  {name}: {n} blocks, {:.3} MB before deflating", bytes as f64 / 1e6);
}

/// What a manifest says about a pack.
pub fn entry(name: &str, b: &Built) -> String {
    format!(
        "\"{name}\":{{\"url\":\"{name}.pack\",\"len\":{},\"root\":{},\"id\":\"{:032x}\"}}",
        b.len, b.root, b.id
    )
}

/// The files of a folder, read as an app does.
pub struct Files {
    pub store: Store,
    pub data: Rc<Data>,
    files: Vec<File>,
    /// Bytes read, by file: graph, hierarchy.
    pub loaded: Vec<usize>,
}

fn field(manifest: &str, pack: &str, name: &str) -> Option<u64> {
    let m = manifest.split_once(&format!("\"{pack}\":"))?.1;
    let v = m.split_once(&format!("\"{name}\":"))?.1;
    v.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
}

impl Files {
    /// The hierarchy may still be missing.
    pub fn open(folder: &str) -> Self {
        let manifest = std::fs::read_to_string(format!("{folder}/manifest.json")).unwrap();
        let store = Store::new(256 << 20);
        let mut files = Vec::new();
        let sets = ["graph", "hierarchy.car"].map(|name| {
            let Some(len) = field(&manifest, name, "len") else { return Dataset(Vec::new()) };
            files.push(File::open(format!("{folder}/{name}.pack")).unwrap());
            Dataset(vec![store.open(len, field(&manifest, name, "root").unwrap())])
        });
        let [graph, tree] = sets;
        Files { store, data: Rc::new(Data::new(graph, tree)), files, loaded: vec![0; 2] }
    }

    pub fn ask<J: Job>(&mut self, job: &mut J) -> Option<(J::Out, Traffic)> {
        let (files, loaded) = (&self.files, &mut self.loaded);
        drive(&self.store, job, 8 << 10, |r| {
            let mut b = vec![0; r.len];
            files[r.pack.0 as usize].read_exact_at(&mut b, r.offset).ok()?;
            loaded[r.pack.0 as usize] += r.len;
            Some(b)
        })
    }
}
