//! Compares every tile that a pack gives with the published one, pixel by pixel. The pack is read the way an app
//! reads it, the published tiles and today's height steps come from `apps/tiles`: a mistake in the packer's own code
//! would show.

use crate::plan::{Cell, How, Plan};
use crate::published::{Published, ZOOM};
use crate::work::{each, each_with};
use openwebmap_tiles::convert::Result;
use openwebmap_tiles::terrain;
use owm_heights::METRE;
use owm_heights::place::{self, Places};
use owm_heights::reader::{Heights, STORED_ZOOM, Source};
use owm_heights::tile::SIZE;
use owm_store::{Dataset, Range, Stop, Store, TRAILER, Trailer, drive, retry};
use std::collections::BTreeMap;
use std::fs::File;
use std::os::unix::fs::FileExt;
use std::path::Path;

/// What a tile's heights are from, and with that how far off they may be.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    Sea,
    /// Of samples of GLO-30, at least in part.
    Glo,
    /// The same, where Mapterhorn's tiles are further off GLO-30 than ours, see [`moved`].
    GloMoved,
    /// These against the published heights that are nearest within so many pixels to the side.
    GloAside,
    Steps,
    Exact,
    /// Exact national heights against today's archive instead of the published tiles.
    ExactToday,
    /// Stored as published.
    Stored,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Sea => "sea",
            Kind::Glo => "GLO-30",
            Kind::GloMoved => "GLO-30 where moved",
            Kind::GloAside => "moved to the side",
            Kind::Steps => "national, steps",
            Kind::Exact => "national, exact",
            Kind::ExactToday => "exact against today's",
            Kind::Stored => "stored",
        }
    }

    /// The most metres that a height may be off, and that 99 % of a tile's heights may be.
    fn limits(self, z: u8) -> (f64, f64) {
        match (self, z == ZOOM) {
            // what is stored without a loss
            (Kind::Sea | Kind::ExactToday | Kind::Stored, _) => (0.0, 0.0),
            // half of today's steps on slopes, which merge a metre and the half below it; 0.5 on flat land
            (Kind::Exact, true) => (0.5, 0.5),
            // the mean of four of those is off by 0.5 m at most, which can turn a metre into the next one
            (Kind::Exact, false) => (1.0, 1.0),
            // half of the largest step (2 m), as much again from smoothing, and today's steps (0.5 m): on rough land
            // more than 1 % are 2.25 m off; the mean of four, and to a whole metre
            (Kind::Steps, true) => (2.5, 2.25),
            (Kind::Steps, false) => (3.0, 2.0),
            // half of the largest step (4 m), rounding on both sides and today's steps make 3 m; the rest is room
            // for tiles that Mapterhorn draws a little differently
            (Kind::Glo, _) => (4.0, 2.0),
            // the same, but some samples are the nearest of no place on the other grid: a small summit is just missing
            (Kind::GloAside, _) => (f64::INFINITY, 2.0),
            // (says how much it is; what may be is in the other row)
            (Kind::GloMoved, _) => (f64::INFINITY, f64::INFINITY),
        }
    }

    /// Rows that say something else about tiles that are in another one.
    pub fn is_second(self) -> bool {
        matches!(self, Kind::ExactToday | Kind::GloAside)
    }
}

/// How many pixels to the side Mapterhorn's heights may be from where GLO-30 has them; 0 almost everywhere.
///
/// Mapterhorn draws land in pieces, of up to a tile of zoom 6 as far as two places tell. If one crosses a latitude
/// where GLO-30's columns get wider (50, 60, 70, 80, 85 degrees), its files are first put on one grid, with the mean of
/// their pixel sizes, by taking the nearest sample: so it is up to half a column away. (Drawn like that from the files,
/// 18 of 24 tiles near 50 and 70 degrees north were the published ones but for their rounding, the others nearly.)
fn moved(z: u8, y: u32) -> usize {
    const PIECE: u8 = 6;
    let Some(up) = z.checked_sub(PIECE) else { return 0 };
    // the first and the last row of its cells
    let first = (y >> up) << (place::ZOOM as u8 - PIECE);
    let last = first + (1 << (place::ZOOM as u8 - PIECE)) - 1;
    let row = |cell: u32, pixel: usize| (Places::new(0, cell).row(pixel) >> place::FRACTION) as i32;
    let (north, south) = (place::columns(row(first, 0)), place::columns(row(last, place::SIDE - 1)));
    if north == south { 0 } else { (SIZE << z).div_ceil(720 * north.min(south) as usize) }
}

/// What `moved` heights are compared with: of the published ones up to so many pixels to the side, the nearest.
/// Those too near to the tile's sides aren't compared.
fn aside(ours: &[i32], theirs: &[i32], pixels: usize) -> Vec<i32> {
    let mut out = Vec::with_capacity(ours.len());
    for (ours, theirs) in ours.as_chunks::<SIZE>().0.iter().zip(theirs.as_chunks::<SIZE>().0) {
        for (x, h) in ours.iter().enumerate() {
            let h = h * UNIT;
            let near = x.checked_sub(pixels).and_then(|from| theirs.get(from..=x + pixels));
            let range = near.and_then(|n| Some((n.iter().min()?, n.iter().max()?)));
            // (there the next tile has the height that is looked for)
            out.push(range.map_or(h, |(low, high)| h.clamp(*low, *high)));
        }
    }
    out
}

/// How far the heights of a kind and a zoom are off.
#[derive(Debug, Default)]
pub struct Row {
    pub tiles: u64,
    /// Of the published tiles.
    pub bytes: u64,
    /// Heights by how far they are off, in the units of the pack.
    counts: Vec<u64>,
    /// The tiles with the heights that are off the most, and how far.
    worst: Vec<(usize, String)>,
    /// The same by what 99 % of a tile's heights aren't further off than: in a sum over many tiles a wrong one
    /// wouldn't show.
    worst_99: Vec<(usize, String)>,
}

const LISTED: usize = 5;

impl Row {
    fn add(&mut self, other: Row) {
        self.tiles += other.tiles;
        self.bytes += other.bytes;
        self.counts.resize(self.counts.len().max(other.counts.len()), 0);
        self.counts.iter_mut().zip(other.counts).for_each(|(a, b)| *a += b);
        for (worst, other) in [(&mut self.worst, other.worst), (&mut self.worst_99, other.worst_99)] {
            worst.extend(other);
            worst.sort_by(|a, b| b.cmp(a));
            worst.truncate(LISTED);
        }
    }

    fn is_within(&self, kind: Kind, z: u8) -> bool {
        let (most, near_all) = kind.limits(z);
        self.most() <= most && self.tile_99() <= near_all
    }

    pub fn mean(&self) -> f64 {
        let sum: f64 = self.counts.iter().enumerate().map(|(off, n)| off as f64 * *n as f64).sum();
        sum / f64::from(METRE) / (self.counts.iter().sum::<u64>().max(1) as f64)
    }

    /// Metres that this share of the heights isn't further off than.
    pub fn share(&self, share: f64) -> f64 {
        within(&self.counts, share) as f64 / f64::from(METRE)
    }

    /// The same for 99 % of a tile's heights, in the worst tile.
    pub fn tile_99(&self) -> f64 {
        self.worst_99.first().map_or(0, |w| w.0) as f64 / f64::from(METRE)
    }

    pub fn most(&self) -> f64 {
        self.share(1.0)
    }
}

/// How far off this share of the counted heights is at most, in the units of the pack.
fn within(counts: &[u64], share: f64) -> usize {
    let mut left = (counts.iter().sum::<u64>() as f64 * share).ceil() as i64;
    let at = counts.iter().position(|n| {
        left -= *n as i64;
        left <= 0
    });
    at.unwrap_or(0)
}

pub type Rows = BTreeMap<(Kind, u8), Row>;

/// Published heights are in 1/256 m, of these units each.
const UNIT: i32 = terrain::METRE / METRE;

/// Notes a tile's heights, and what else there is to say about its kind.
fn note(rows: &mut Rows, kind: Kind, (z, x, y): (u8, u32, u32), ours: &[i32], theirs: &[i32], bytes: u64) {
    let row = |theirs: &[i32]| {
        let mut counts = vec![];
        for (a, b) in ours.iter().zip(theirs) {
            let off = (a * UNIT - b).unsigned_abs().div_ceil(UNIT as u32) as usize;
            if off >= counts.len() {
                counts.resize(off + 1, 0);
            }
            counts[off] += 1;
        }
        let tile = format!("{z}/{x}/{y}");
        let worst_99 = vec![(within(&counts, 0.99), tile.clone())];
        Row { tiles: 1, bytes, worst: vec![(counts.len(), tile)], worst_99, counts }
    };
    let mut add = |kind: Kind, row: Row| rows.entry((kind, z)).or_default().add(row);
    let plain = row(theirs);
    let pixels = if kind == Kind::Glo && !plain.is_within(kind, z) { moved(z, y) } else { 0 };
    if pixels > 0 {
        add(Kind::GloMoved, plain);
        add(Kind::GloAside, row(&aside(ours, theirs, pixels)));
    } else {
        add(kind, plain);
    }
    if kind == Kind::Exact && z == ZOOM {
        // (the packer refused what has finer steps)
        let today = terrain::coarser_heights(theirs, SIZE).unwrap_or_else(|| theirs.to_vec());
        add(Kind::ExactToday, row(&today));
    }
}

/// A pack on the disk, for one thread.
struct Pack<'a> {
    file: &'a File,
    store: Store,
    heights: Heights,
}

impl<'a> Pack<'a> {
    fn open(file: &'a File) -> Result<Pack<'a>> {
        let length = file.metadata()?.len();
        let mut end = [0; TRAILER];
        let at = length.checked_sub(TRAILER as u64).ok_or("the pack is too short")?;
        file.read_exact_at(&mut end, at)?;
        let root = Trailer::parse(&end).ok_or("not a pack, or a cut one")?.root;
        let store = Store::new(8 << 20);
        let heights = Heights::new(Dataset(vec![store.open(length, root)]));
        Ok(Pack { file, store, heights })
    }

    fn get<T>(&self, ask: impl FnMut(&Store) -> std::result::Result<T, Stop>) -> Option<T> {
        let read = |r: Range| {
            let mut bytes = vec![0; r.len];
            self.file.read_exact_at(&mut bytes, r.offset).ok()?;
            Some(bytes)
        };
        Some(drive(&self.store, &mut retry(ask), 0, read)?.0)
    }

    /// Nothing is the sea.
    fn tile(&self, z: u8, x: u32, y: u32) -> Result<Vec<i32>> {
        let tile = self.get(|s| self.heights.tile(s, z.into(), x, y));
        let tile = tile.ok_or_else(|| format!("the pack is damaged at {z}/{x}/{y}"))?;
        Ok(tile.unwrap_or_else(|| vec![0; SIZE * SIZE]))
    }
}

/// The kind of what is made from a cell's samples or pixels, whole or a tile of zoom 12.
fn kind(cell: Option<&Cell>, tile: Option<(usize, usize)>) -> Kind {
    let Some(cell) = cell else { return Kind::Sea };
    let source = match tile {
        Some((column, row)) => cell.source(column, row),
        None if cell.samples.is_some() => Source::Samples,
        None => Source::Pixels,
    };
    match (source, cell.pixels) {
        (Source::Nothing, _) => Kind::Sea,
        (Source::Pixels, Some((_, How::Exact))) => Kind::Exact,
        (Source::Pixels, _) => Kind::Steps,
        (Source::Samples, _) => Kind::Glo,
    }
}

/// The tiles of zooms 10 to 12 in one of zoom 10.
fn check_deep(pack: &Pack, published: &Published, plan: &Plan, x: u32, y: u32) -> Result<Rows> {
    let mut rows = Rows::new();
    let mut compare = |kind: Kind, z: u8, x: u32, y: u32| -> Result<()> {
        let (ours, theirs) = (pack.tile(z, x, y)?, published.heights(z, x, y)?);
        note(&mut rows, kind, (z, x, y), &ours, &theirs, published.bytes(z, x, y));
        Ok(())
    };
    let mut cells = Vec::new();
    for (x, y) in crate::published::quarters().map(|(a, b)| (2 * x + a as u32, 2 * y + b as u32)) {
        let cell = plan.cell(x, y);
        cells.extend(cell);
        let stored = pack.get(|s| pack.heights.cell(s, x, y)).ok_or("the pack is damaged")?;
        for (column, row) in crate::published::quarters() {
            let planned = cell.map_or(Source::Nothing, |c| c.source(column, row));
            let (x, y) = (2 * x + column as u32, 2 * y + row as u32);
            if stored.source(column, row) != planned {
                let has = stored.source(column, row);
                return Err(format!("{ZOOM}/{x}/{y}: the pack has {has:?}, not {planned:?}").into());
            }
            compare(kind(cell, Some((column, row))), ZOOM, x, y)?;
        }
        compare(kind(cell, None), ZOOM - 1, x, y)?;
    }
    if published.min_zoom <= STORED_ZOOM as u8 {
        let stored = cells.iter().any(|c| c.pixels.is_some());
        let kind = if stored { Kind::Stored } else { kind(cells.first().copied(), None) };
        compare(kind, STORED_ZOOM as u8, x, y)?;
    }
    Ok(rows)
}

/// Compares all tiles of the area.
pub fn check(pack: &Path, published: &Published, plan: &Plan, threads: usize) -> Result<Rows> {
    let file = File::open(pack).map_err(|e| format!("{}: {e}", pack.display()))?;
    Pack::open(&file).map_err(|e| format!("{}: {e}", pack.display()))?;
    let mut rows = Rows::new();
    let mut join = |some: Vec<Rows>| {
        some.into_iter().flatten().for_each(|(key, row)| rows.entry(key).or_default().add(row));
    };
    // (a pack for each thread: a reader keeps what it needs next)
    let open = || Pack::open(&file).expect("it opened before");
    let tiles = published.area.tiles(STORED_ZOOM as u8);
    for some in tiles.chunks(256) {
        join(each_with(some, threads, open, |pack, &(x, y)| check_deep(pack, published, plan, x, y))?);
    }
    // (zoom 0 is made from all of zoom 1: over a part of the world it isn't the published one)
    let first = u8::from(!published.area.is_world());
    for z in published.min_zoom.max(first)..STORED_ZOOM as u8 {
        join(each(&published.area.tiles(z), threads, |&(x, y)| {
            let (mut rows, ours) = (Rows::new(), open().tile(z, x, y)?);
            note(
                &mut rows,
                Kind::Stored,
                (z, x, y),
                &ours,
                &published.heights(z, x, y)?,
                published.bytes(z, x, y),
            );
            Ok(rows)
        })?);
    }
    Ok(rows)
}

/// The limits that rows break, in words.
pub fn broken(rows: &Rows) -> Vec<String> {
    let mut out = Vec::new();
    for ((kind, z), row) in rows {
        let (most, near_all) = kind.limits(*z);
        let mut say = |what: &str, is: f64, limit: f64, worst: &[(usize, String)]| {
            if is > limit {
                let worst: Vec<_> = worst.iter().map(|b| &b.1[..]).collect();
                let name = kind.name();
                let worst = worst.join(", ");
                out.push(format!("zoom {z}, {name}: {what} off by {is} m, more than {limit} m ({worst})"));
            }
        };
        say("a height is", row.most(), most, &row.worst);
        say("1 % of a tile's heights are", row.tile_99(), near_all, &row.worst_99);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn heights_moved_to_the_side() {
        // half of 1 / 2400 and 1 / 1200 of a degree, near 50 and 70 degrees; none in the tropics and in the far zooms
        assert_eq!(
            [(12, 1389), (12, 4095 - 1389), (12, 916), (11, 694)].map(|(z, y)| moved(z, y)),
            [2, 2, 3, 1]
        );
        assert_eq!([(12, 2050), (12, 1800), (5, 10)].map(|(z, y)| moved(z, y)), [0; 3]);
        // a slope that is two pixels further west: the same, and then one more than that
        let slope = |by: i32| (0..SIZE * SIZE).map(|i| (i % SIZE) as i32 * METRE + by).collect::<Vec<i32>>();
        let theirs: Vec<i32> = slope(2 * METRE).iter().map(|h| h * UNIT).collect();
        let most = |ours: Vec<i32>| {
            let near = aside(&ours, &theirs, 2);
            ours.iter().zip(near).map(|(a, b)| (a * UNIT - b).abs()).max()
        };
        assert_eq!(most(slope(0)), Some(0));
        assert_eq!(most(slope(-METRE)), Some(terrain::METRE));
    }
}
