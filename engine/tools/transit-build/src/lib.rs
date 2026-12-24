//! From GTFS timetables to the packs of `owm-transit`.

pub mod basis;
pub mod cache;
pub mod csv;
pub mod duplicates;
pub mod gtfs;
pub mod live;
pub mod model;
pub mod net;
pub mod pack;
pub mod partition;
pub mod ranks;
pub mod seated;
pub mod walks;

/// Small random numbers that are the same in every run.
pub struct Dice(pub u64);
impl Dice {
    pub fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 16) as usize % n
    }
}

/// Stops numbered along a space-filling curve, so that neighbours on a line are close in number.
pub fn curve_order(tt: &model::Timetable) -> Vec<u32> {
    let key = |i: u32| {
        let s = &tt.stops[i as usize];
        let (x, y) = (((s.lon + 180.0) * 1e5) as u64, ((s.lat + 90.0) * 1e5) as u64);
        (0..26).fold(0u64, |k, b| k | (x >> b & 1) << (2 * b) | (y >> b & 1) << (2 * b + 1))
    };
    let mut order: Vec<u32> = (0..tt.stops.len() as u32).collect();
    order.sort_by_cached_key(|i| (key(*i), *i));
    let mut rank = vec![0; order.len()];
    for (r, i) in order.iter().enumerate() {
        rank[*i as usize] = r as u32;
    }
    rank
}
