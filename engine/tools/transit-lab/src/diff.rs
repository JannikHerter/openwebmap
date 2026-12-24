//! `transit-lab diff <old pack> <new pack>`: what a client that has the old one must load again.

use std::fs::File;
use std::os::unix::fs::FileExt;

use owm_store::{Dataset, Range, Store, drive, retry};
use owm_transit as ot;

struct Pack {
    file: File,
    store: Store,
    data: Dataset,
}

impl Pack {
    fn open(path: &str) -> Pack {
        let file = File::open(path).unwrap();
        let store = Store::new(64 << 20);
        let root = std::fs::read_to_string(format!("{path}.root")).unwrap().trim().parse().unwrap();
        let id = store.open(file.metadata().unwrap().len(), root);
        Pack { file, store, data: Dataset(vec![id]) }
    }

    fn block(&self, section: &str, key: u64) -> Option<Vec<u8>> {
        let read = |r: Range| {
            let mut b = vec![0; r.len];
            self.file.read_exact_at(&mut b, r.offset).ok().map(|_| b)
        };
        let mut job = retry(|s: &Store| s.block(&self.data, section, key).map(|b| b.map(|b| b.to_vec())));
        drive(&self.store, &mut job, 0, read).unwrap().0
    }
}

pub fn run(old: &str, new: &str) {
    let (a, b) = (Pack::open(old), Pack::open(new));
    let days = ot::Days::read(&b.block(ot::INFO, 0).unwrap()).unwrap();
    let stops = std::fs::read_to_string(format!("{new}.stops.tsv")).unwrap().lines().count() as u64 / 256 + 8;
    let packed = |b: &[u8]| miniz_oxide::deflate::compress_to_vec(b, 6).len();
    let mut lists: Vec<(String, &str, Vec<u64>)> =
        vec![("days".into(), ot::INFO, vec![0]), ("stops".into(), ot::STOP_BLOCKS, (0..stops).collect())];
    for level in 0..=days.depth {
        let cells = 1u32 << (days.depth - level.saturating_sub(1).min(days.depth));
        lists.push((format!("level {level}"), ot::CELLS, (0..cells).map(|c| ot::key(level, c)).collect()));
    }
    let mut sum = [0; 4];
    for (name, section, keys) in lists {
        let mut n = [0; 4];
        for k in keys {
            let (x, y) = (a.block(section, k), b.block(section, k));
            let Some(y) = y else { continue };
            let size = packed(&y);
            n[0] += 1;
            n[1] += size;
            if x.as_ref() != Some(&y) {
                n[2] += 1;
                n[3] += size;
                if let Ok(dir) = std::env::var("DUMP") {
                    std::fs::write(format!("{dir}/{name}-{k}.old"), x.as_deref().unwrap_or_default())
                        .unwrap();
                    std::fs::write(format!("{dir}/{name}-{k}.new"), &y).unwrap();
                }
                if std::env::var("TELL").is_ok() && section == ot::CELLS && n[2] < 4 {
                    tell(&x.unwrap_or_default(), &y);
                }
            }
        }
        println!("{name}: {} blocks, {} kB; changed {} blocks, {} kB", n[0], n[1] / 1000, n[2], n[3] / 1000);
        sum.iter_mut().zip(n).for_each(|(s, n)| *s += n);
    }
    println!(
        "together: {} blocks, {} kB; changed {} blocks, {} kB",
        sum[0],
        sum[1] / 1000,
        sum[2],
        sum[3] / 1000
    );
}

/// What differs in a block.
fn tell(x: &[u8], y: &[u8]) {
    let (Some(x), Some(y)) = (ot::CellBlock::read(x, |_| true), ot::CellBlock::read(y, |_| true)) else {
        return;
    };
    let gone = x.lines.iter().filter(|l| y.lines.iter().all(|m| m.number != l.number)).count();
    let new = y.lines.iter().filter(|l| x.lines.iter().all(|m| m.number != l.number)).count();
    let pairs: Vec<_> = x
        .lines
        .iter()
        .filter_map(|l| Some((l, y.lines.iter().find(|m| m.number == l.number)?)))
        .filter(|(l, m)| l != m)
        .collect();
    let days = pairs
        .iter()
        .filter(|(l, m)| {
            l.trips.len() == m.trips.len()
                && l.profiles == m.profiles
                && l.trips.iter().zip(&m.trips).all(|(a, b)| a.start == b.start)
        })
        .count();
    println!(
        "  stops {} walks {} | lines {} gone, {new} new, {} different, of which {days} only in days; first {:?}",
        x.stops != y.stops,
        x.walks != y.walks,
        gone,
        pairs.len(),
        pairs.first().map(|(l, m)| (
            l.number,
            l.trips.iter().map(|t| (t.start, t.days)).take(6).collect::<Vec<_>>(),
            m.trips.iter().map(|t| (t.start, t.days)).take(6).collect::<Vec<_>>()
        ))
    );
}
