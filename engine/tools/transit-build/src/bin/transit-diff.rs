//! `transit-diff <old pack> <new pack>`: what a client that has the old one must load again.

use std::fs::File;
use std::os::unix::fs::FileExt;

use owm_store::{Dataset, Range, Store, drive, retry};
use owm_transit::{CELLS, Days, INFO, LINE_BLOCKS, LINES, PATCHES, SOON, STOP_BLOCKS, key, stops};

struct Pack {
    file: File,
    store: Store,
    data: Dataset,
}

impl Pack {
    fn open(path: &str) -> Pack {
        let file = File::open(path).expect("a pack");
        let store = Store::new(64 << 20);
        let root = std::fs::read_to_string(format!("{path}.root")).expect("the files beside the pack");
        let id = store.open(file.metadata().expect("its size").len(), root.trim().parse().expect("a number"));
        Pack { file, store, data: Dataset(vec![id]) }
    }

    fn block(&self, section: &str, key: u64) -> Option<Vec<u8>> {
        let read = |r: Range| {
            let mut b = vec![0; r.len];
            self.file.read_exact_at(&mut b, r.offset).ok().map(|_| b)
        };
        let mut job = retry(|s: &Store| s.block(&self.data, section, key).map(|b| b.map(|b| b.to_vec())));
        drive(&self.store, &mut job, 0, read).expect("sound data").0
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [old, new] = &args[..] else {
        eprintln!("transit-diff <old pack> <new pack>");
        std::process::exit(2);
    };
    let numbers = |end: &str| {
        let text = std::fs::read_to_string(format!("{new}.{end}")).expect("the files beside the pack");
        let number = |l: &str| l.split('\t').next().and_then(|n| n.parse::<u32>().ok());
        text.lines().filter_map(number).max().unwrap_or(0) as u64
    };
    let (a, b) = (Pack::open(old), Pack::open(new));
    let depth = Days::read(&b.block(INFO, 0).expect("a block")).expect("sound data").depth;
    let mut lists: Vec<(String, &str, Vec<u64>)> = vec![
        ("days".into(), INFO, vec![0]),
        ("stops".into(), STOP_BLOCKS, (0..=numbers("stops.tsv") / stops::STOPS as u64).collect()),
        ("patches".into(), PATCHES, stops::squares([-9000, -18_000, 9000, 18_000]).collect()),
        ("lines".into(), LINE_BLOCKS, (0..=numbers("trips.tsv") / LINES as u64).collect()),
    ];
    for level in 0..=depth {
        let cells = 1u32 << (depth - level.saturating_sub(1));
        let keys = || (0..cells).map(|c| key(level, c)).collect();
        lists.push((format!("level {level}"), CELLS, keys()));
        lists.push((format!("level {level}, soon"), SOON, keys()));
    }
    let mut sum = [0; 4];
    let tell = |name: &str, n: [usize; 4]| {
        println!("{name}: {} blocks, {} kB; changed {} blocks, {} kB", n[0], n[1] / 1000, n[2], n[3] / 1000);
    };
    for (name, section, keys) in lists {
        let mut n = [0; 4];
        for k in keys {
            let Some(y) = b.block(section, k) else { continue };
            let size = miniz_oxide::deflate::compress_to_vec(&y, 6).len();
            let changed = a.block(section, k).as_ref() != Some(&y);
            let one = [1, size, changed as usize, if changed { size } else { 0 }];
            n.iter_mut().zip(one).for_each(|(n, x)| *n += x);
        }
        tell(&name, n);
        sum.iter_mut().zip(n).for_each(|(s, n)| *s += n);
    }
    tell("together", sum);
}
