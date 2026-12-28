//! Writing packs, and reading them again as an app does.

use owm_route::data::Data;
use owm_route::files::VERSION;
use owm_route::vehicle::{Mode, Vehicle};
use owm_store::{
    Built, Codec, Dataset, Job, Kind, PackWriter, Store, TRAILER, Traffic, Trailer, drive, retry,
};
use std::fs::File;
use std::io::BufWriter;
use std::os::unix::fs::FileExt;
use std::rc::Rc;

pub type Pack = PackWriter<BufWriter<File>>;

/// Begins a pack beside the one there is, which may be what this one is made from. [`close`] puts it in its place.
pub fn open(path: &str) -> Pack {
    PackWriter::new(BufWriter::new(File::create(format!("{path}.new")).unwrap()))
}

pub fn close(p: Pack, path: &str) -> Built {
    let built = p.finish().unwrap();
    std::fs::rename(format!("{path}.new"), path).unwrap();
    built
}

/// Writes a folder's manifest, after the packs it names.
pub fn describe(folder: &str, manifest: &str) {
    replace(&format!("{folder}/manifest.json"), manifest);
}

/// Writes a file beside the old one and puts it in its place: whoever reads that has all of it.
pub fn replace(path: &str, bytes: impl AsRef<[u8]>) {
    std::fs::write(format!("{path}.new"), bytes).unwrap();
    std::fs::rename(format!("{path}.new"), path).unwrap();
}

/// A number in a manifest, by its name.
pub fn number(manifest: &str, name: &str) -> Option<u64> {
    let v = manifest.split_once(&format!("\"{name}\":"))?.1;
    v.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
}

/// A section of ours whose blocks are numbered.
pub fn section(p: &mut Pack, name: &str, blocks: impl IntoIterator<Item = Vec<u8>>) {
    p.section(name, VERSION, Kind::Dense, Codec::Deflate);
    fill(p, name, (0..).zip(blocks));
}

/// A section of ours, by key.
pub fn keyed(p: &mut Pack, name: &str, blocks: impl IntoIterator<Item = (u64, Vec<u8>)>) {
    p.section(name, VERSION, Kind::Keyed, Codec::Deflate);
    fill(p, name, blocks);
}

/// The blocks of a section that has begun.
pub fn fill(p: &mut Pack, name: &str, blocks: impl IntoIterator<Item = (u64, Vec<u8>)>) {
    let mut bytes = 0;
    let mut n = 0;
    for (k, b) in blocks {
        bytes += b.len();
        n += 1;
        p.block(k, &b).unwrap();
    }
    println!("  {name}: {n} blocks, {:.3} MB unpacked", bytes as f64 / 1e6);
}

/// What a manifest says about a pack.
pub fn entry(name: &str, b: &Built) -> String {
    format!(
        "\"{name}\":{{\"url\":\"{name}.pack\",\"len\":{},\"root\":{},\"id\":\"{:032x}\"}}",
        b.len, b.root, b.id
    )
}

/// The name of a vehicle's pack.
pub fn hierarchy(vehicle: &Vehicle) -> String {
    format!("hierarchy.{}", vehicle.name())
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
    number(manifest.split_once(&format!("\"{pack}\":"))?.1, name)
}

impl Files {
    /// Those for a car.
    pub fn open(folder: &str) -> Self {
        Self::of(folder, &Vehicle::default())
    }

    /// The hierarchy may still be missing.
    pub fn of(folder: &str, vehicle: &Vehicle) -> Self {
        let manifest = std::fs::read_to_string(format!("{folder}/manifest.json")).unwrap();
        let store = Store::new(256 << 20);
        let mut files = Vec::new();
        let sets = ["graph", &hierarchy(vehicle)].map(|name| {
            let Some(len) = field(&manifest, name, "len") else { return Dataset(Vec::new()) };
            files.push(File::open(format!("{folder}/{name}.pack")).unwrap());
            Dataset(vec![store.open(len, field(&manifest, name, "root").unwrap())])
        });
        let [graph, tree] = sets;
        Files { store, data: Rc::new(Data::new(graph, tree, vehicle.mode())), files, loaded: vec![0; 2] }
    }

    /// Only a graph.
    pub fn graph(pack: &str) -> Self {
        let file = File::open(pack).unwrap();
        let len = file.metadata().unwrap().len();
        let mut end = [0; TRAILER];
        file.read_exact_at(&mut end, len - TRAILER as u64).unwrap();
        let store = Store::new(256 << 20);
        let graph = Dataset(vec![store.open(len, Trailer::parse(&end).unwrap().root)]);
        Files {
            store,
            data: Rc::new(Data::new(graph, Dataset(Vec::new()), Mode::Car)),
            files: vec![file],
            loaded: vec![0; 2],
        }
    }

    /// The keys of the graph's blocks.
    pub fn keys(&mut self) -> Vec<u64> {
        let data = self.data.clone();
        self.ask(&mut retry(move |s| s.keys(&data.graph, "roads"))).unwrap().0
    }

    pub fn ask<J: Job>(&mut self, job: &mut J) -> Option<(J::Out, Traffic)> {
        let (files, loaded) = (&self.files, &mut self.loaded);
        drive(&self.store, job, std::env::var("GAP").map_or(2, |v| v.parse::<u64>().unwrap()) << 10, |r| {
            let mut b = vec![0; r.len];
            files[r.pack.0 as usize].read_exact_at(&mut b, r.offset).ok()?;
            loaded[r.pack.0 as usize] += r.len;
            Some(b)
        })
    }
}
