//! What a tile costs the server: CPU to unpack it and to pack it for the way, and its bytes.

use crate::layer::{Effort, Image, Layer, Raw, pack};
use map_pack::cpu;
use openwebmap_tiles::convert::Result;
use std::collections::BTreeMap;
use std::time::Duration;

#[derive(Default)]
struct Row {
    bytes: usize,
    times: Vec<Duration>,
}

impl Row {
    fn add(&mut self, bytes: usize, time: Duration) {
        self.bytes += bytes;
        self.times.push(time);
    }

    fn print(&mut self, zoom: u8, name: &str) {
        self.times.sort_unstable();
        let n = self.times.len();
        let ms = |t: Duration| t.as_secs_f64() * 1e3;
        let mean = ms(self.times.iter().sum::<Duration>()) / n as f64;
        let [middle, most] = [n / 2, n * 95 / 100].map(|k| ms(self.times[k]));
        println!("z{zoom:<3} {name:<18} {n:6} {:10} {mean:8.2} {middle:8.2} {most:8.2}", self.bytes / n);
    }
}

/// Measures up to `most` tiles of each zoom; `places` are those to take them from.
pub fn measure(layer: &Layer, places: &[(u8, u32, u32)], most: usize) -> Result<()> {
    let mut worker = layer.worker();
    let mut zooms: BTreeMap<u8, Vec<(u32, u32)>> = BTreeMap::new();
    places.iter().for_each(|&(z, x, y)| zooms.entry(z).or_default().push((x, y)));
    println!("zoom what                tiles bytes/tile  CPU ms: mean   middle      95 %");
    for (zoom, all) in zooms {
        let mut rows: BTreeMap<String, Row> = BTreeMap::new();
        for (x, y) in all.iter().step_by(all.len().div_ceil(most)).copied() {
            let start = cpu();
            let Some(raw) = worker.raw(zoom, x, y)? else { continue };
            let time = cpu() - start;
            let (bytes, efforts) = match &raw {
                Raw::Ready(a) => (a.bytes.len(), vec![]),
                Raw::Map(b) => (b.len(), [1, 3, 6, 9].map(|l| (format!("gzip {l}"), gzip(l))).to_vec()),
                Raw::Terrain(b) => {
                    let webp = [(50, 4), (0, 0), (50, 1)].map(|(quality, method)| {
                        (format!("webp q{quality} m{method}"), image(Image::WebP { quality, method }))
                    });
                    let png = [1, 4, 7].map(|level| (format!("png {level}"), image(Image::Png { level })));
                    (b.len(), [&webp[..], &png[..]].concat())
                }
            };
            rows.entry("(unpack)".into()).or_default().add(bytes, time);
            for (name, effort) in efforts {
                let copy = match &raw {
                    Raw::Map(b) => Raw::Map(b.clone()),
                    Raw::Terrain(b) => Raw::Terrain(b.clone()),
                    Raw::Ready(_) => continue,
                };
                let start = cpu();
                let n = pack(copy, effort)?.bytes.len();
                rows.entry(name).or_default().add(n, cpu() - start);
            }
        }
        rows.iter_mut().for_each(|(name, row)| row.print(zoom, name));
    }
    Ok(())
}

fn gzip(level: u8) -> Effort {
    Effort { gzip: level, image: Image::Png { level: 1 } }
}

fn image(image: Image) -> Effort {
    Effort { gzip: 1, image }
}
