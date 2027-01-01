<<<<<<< HEAD
//! What a route says about its roads and a search doesn't need: OSM's way, names, signs, turn lanes, limits for
//! vehicles. Read next to its [`Block`](crate::block::Block), only for the blocks a route goes through.
=======
//! What a route says about its roads and a search doesn't need: OSM's way, names, signs, turn lanes.
//! Read next to its [`Block`](crate::block::Block), only for the blocks a route goes through.
>>>>>>> t3/search-small-tables
//! The bytes are meant to be deflated: equal things lie next to each other, texts are at the end.

/// Text of Valhalla's kinds: bytes, because tagged ones hold numbers too.
pub type Text = Vec<u8>;

#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct Way {
    pub way: u64,
    pub speed_limit: u8,
    pub bike_network: u8,
    /// Kind (Valhalla's upper bits: a road number, tagged …) and number in [`Guide::texts`].
    pub names: Vec<(u8, u32)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum What {
    /// Valhalla's type and flags (256: a road number; 512: tagged), number in [`Guide::texts`]. Names of the
    /// junction itself (types 6 and 9, and 255 with flag 256) are with the first road that starts there.
    Sign(u16, u32),
    /// One mask of arrows per lane.
    Lanes(u32),
<<<<<<< HEAD
    /// Type, vehicles and flag; value.
    Limit(u32, u64),
=======
>>>>>>> t3/search-small-tables
}

#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct Guide {
    pub ways: Vec<Way>,
    /// Per road (both directions together, in the order of the block's edges): its number in `ways`.
    pub roads: Vec<u32>,
    /// By edge.
    pub more: Vec<(u32, What)>,
    pub texts: Vec<Text>,
}

fn put(out: &mut Vec<u8>, mut v: u64) {
    while v >= 128 {
        out.push(v as u8 | 128);
        v >>= 7;
    }
    out.push(v as u8);
}

struct Input<'a>(&'a [u8]);

impl Input<'_> {
    fn get(&mut self) -> Option<u64> {
        let mut v = 0;
        for shift in (0..64).step_by(7) {
            let (&b, rest) = self.0.split_first()?;
            self.0 = rest;
            v |= u64::from(b & 127) << shift;
            if b < 128 {
                return Some(v);
            }
        }
        None
    }
    fn small(&mut self) -> Option<u32> {
        self.get()?.try_into().ok()
    }
    /// How many of something follow: never more than there are bytes left.
    fn count(&mut self) -> Option<usize> {
        let n = self.small()? as usize;
        (n <= self.0.len()).then_some(n)
    }
}

fn zigzag(v: i64) -> u64 {
    (v << 1 ^ v >> 63) as u64
}

impl Guide {
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        put(&mut out, self.roads.len() as u64);
        // mostly a way goes on (0), a new one is the next number (1), else it's one of before
        let (mut last, mut seen) = (0u32, 0u32);
        for &r in &self.roads {
            if r == last && seen > 0 {
                put(&mut out, 0);
            } else if r == seen {
                put(&mut out, 1);
                seen += 1;
            } else {
                put(&mut out, u64::from(seen - r) + 1);
            }
            last = r;
        }
        put(&mut out, self.ways.len() as u64);
        let mut before = 0;
        for w in &self.ways {
            put(&mut out, zigzag(w.way as i64 - before));
            before = w.way as i64;
        }
        self.ways.iter().for_each(|w| out.push(w.speed_limit));
        self.ways.iter().for_each(|w| out.push(w.bike_network));
        // texts are numbered as they come up, so a new one is 0
        let mut known = 0;
        let mut text = |out: &mut Vec<u8>, t: u32| {
            put(out, if t == known { 0 } else { u64::from(known - t) });
            known += u32::from(t == known);
        };
        for w in &self.ways {
            put(&mut out, w.names.len() as u64);
            for &(kind, t) in &w.names {
                out.push(kind);
                text(&mut out, t);
            }
        }
        put(&mut out, self.more.len() as u64);
        let mut edge = 0;
        for &(e, what) in &self.more {
            put(&mut out, u64::from(e - edge));
            edge = e;
            match what {
                What::Sign(kind, t) => {
<<<<<<< HEAD
                    put(&mut out, u64::from(kind) * 3);
=======
                    put(&mut out, u64::from(kind) * 2);
>>>>>>> t3/search-small-tables
                    text(&mut out, t);
                }
                What::Lanes(t) => {
                    put(&mut out, 1);
                    text(&mut out, t);
                }
<<<<<<< HEAD
                What::Limit(kind, value) => {
                    put(&mut out, u64::from(kind) * 3 + 2);
                    put(&mut out, value);
                }
=======
>>>>>>> t3/search-small-tables
            }
        }
        put(&mut out, self.texts.len() as u64);
        self.texts.iter().for_each(|t| put(&mut out, t.len() as u64));
        self.texts.iter().for_each(|t| out.extend_from_slice(t));
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let mut c = Input(bytes);
        let mut g = Guide::default();
        let (mut last, mut seen) = (0, 0);
        for _ in 0..c.count()? {
            last = match c.small()? {
                0 if seen > 0 => last,
                0 => return None,
                1 => {
                    seen += 1;
                    seen - 1
                }
                v => u32::checked_sub(seen, v - 1)?,
            };
            g.roads.push(last);
        }
        let mut before = 0i64;
        for _ in 0..c.count()? {
            let v = c.get()?;
            before = before.wrapping_add((v >> 1) as i64 ^ -((v & 1) as i64));
            g.ways.push(Way { way: before as u64, ..Way::default() });
        }
        if seen as usize > g.ways.len() {
            return None;
        }
        let n = g.ways.len();
        let (limits, rest) = c.0.split_at_checked(n)?;
        let (networks, rest) = rest.split_at_checked(n)?;
        c.0 = rest;
        let mut known = 0;
        let mut text = |c: &mut Input| -> Option<u32> {
            let v = c.small()?;
            known += u32::from(v == 0);
            if v == 0 { Some(known - 1) } else { known.checked_sub(v) }
        };
        for (w, (&limit, &network)) in g.ways.iter_mut().zip(limits.iter().zip(networks)) {
            (w.speed_limit, w.bike_network) = (limit, network);
            for _ in 0..c.count()? {
                let (&kind, rest) = c.0.split_first()?;
                c.0 = rest;
                w.names.push((kind, text(&mut c)?));
            }
        }
        let mut edge = 0u32;
        for _ in 0..c.count()? {
            edge = edge.checked_add(c.small()?)?;
            let k = c.small()?;
<<<<<<< HEAD
            let what = match k % 3 {
                0 => What::Sign((k / 3).try_into().ok()?, text(&mut c)?),
                1 => What::Lanes(text(&mut c)?),
                _ => What::Limit(k / 3, c.get()?),
=======
            let what = match k % 2 {
                0 => What::Sign((k / 2).try_into().ok()?, text(&mut c)?),
                _ => What::Lanes(text(&mut c)?),
>>>>>>> t3/search-small-tables
            };
            g.more.push((edge, what));
        }
        let lengths: Vec<usize> =
            (0..c.count()?).map(|_| Some(c.small()? as usize)).collect::<Option<_>>()?;
        for n in lengths {
            let (t, rest) = c.0.split_at_checked(n)?;
            g.texts.push(t.to_vec());
            c.0 = rest;
        }
        (c.0.is_empty() && known as usize <= g.texts.len()).then_some(g)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comes_back_and_survives_damage() {
        let way =
            |way, names: &[(u8, u32)]| Way { way, speed_limit: 50, bike_network: 1, names: names.to_vec() };
        let g = Guide {
            ways: vec![way(1 << 40, &[(0, 0), (16, 1)]), way(7, &[(0, 0)]), way(9, &[])],
            roads: vec![0, 0, 1, 0, 2, 1],
<<<<<<< HEAD
            more: vec![
                (3, What::Sign(515, 2)),
                (3, What::Lanes(3)),
                (9, What::Limit(77, 350)),
                (9, What::Sign(2, 0)),
            ],
=======
            more: vec![(3, What::Sign(515, 2)), (3, What::Lanes(3)), (9, What::Sign(2, 0))],
>>>>>>> t3/search-small-tables
            texts: ["Rue de la Gare", "N 7", "Trier", "\u{1}\u{2}"].map(|t| t.as_bytes().to_vec()).to_vec(),
        };
        let bytes = g.to_bytes();
        assert_eq!(Guide::from_bytes(&bytes), Some(g));
        for k in 0..bytes.len() {
            assert_eq!(Guide::from_bytes(&bytes[..k]), None);
            for bit in 0..8 {
                let mut bad = bytes.clone();
                bad[k] ^= 1 << bit;
                let _ = Guide::from_bytes(&bad);
            }
        }
    }
}
