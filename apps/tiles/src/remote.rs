//! An archive read over HTTP range requests, in order, without a copy of it on the disk. Asks for
//! the same merged ranges as `pmtiles extract`, so for no more of them.

use crate::convert::Result;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Read;
use std::ops::Range;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, mpsc};
use std::time::Duration;

/// Bytes nobody needs that may be fetched to save requests: `pmtiles extract`'s share.
const OVERFETCH: f64 = 0.05;
const BLOCK: usize = 1 << 20;
/// How far ahead of the tile needed next the next ranges are asked for, and over how many
/// connections. (An answer nobody reads for minutes would be cut by the server.)
const AHEAD: u64 = 64 << 20;
const CONNECTIONS: usize = 4;
/// Tries in a row that brought nothing before giving up, waiting longer each time.
const TRIES: u32 = 7;
const WAIT: Duration = Duration::from_millis(if cfg!(test) { 1 } else { 1000 });
/// Without a byte for so long, the connection is given up.
const SILENCE: Duration = Duration::from_millis(if cfg!(test) { 2000 } else { 60_000 });

#[derive(Clone)]
pub struct Remote(Arc<Inner>);

struct Inner {
    agent: ureq::Agent,
    url: String,
    /// The version opened first. Every request asks for this one only.
    etag: String,
    requests: AtomicU64,
    bytes: AtomicU64,
}

impl Remote {
    /// Its first `len` bytes too.
    pub fn open(url: &str, len: usize) -> Result<(Remote, Vec<u8>)> {
        if len == 0 {
            return Err(format!("{url}: cannot open an empty range").into());
        }
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(30))
            .timeout_read(SILENCE)
            // (ureq waits for the answer on a connection used before without a timeout)
            .max_idle_connections(0)
            .user_agent("owm-tiles")
            .build();
        let inner =
            Inner { agent, url: url.into(), etag: String::new(), requests: 0.into(), bytes: 0.into() };
        let (mut head, mut etag) = (Vec::new(), String::new());
        inner.get(0..len as u64, Some(&mut etag), |b| {
            head.extend(b);
            true
        })?;
        Ok((Remote(Arc::new(Inner { etag, ..inner })), head))
    }

    pub fn etag(&self) -> &str {
        &self.0.etag
    }

    /// Requests made and bytes received.
    pub fn traffic(&self) -> (u64, u64) {
        (self.0.requests.load(Relaxed), self.0.bytes.load(Relaxed))
    }

    pub fn bytes(&self, range: Range<u64>) -> Result<Vec<u8>> {
        let mut out = Vec::with_capacity((range.end - range.start) as usize);
        self.0.get(range, None, |b| {
            out.extend(b);
            true
        })?;
        Ok(out)
    }

    /// These parts, each by its start.
    pub fn parts(&self, mut parts: Vec<Range<u64>>) -> Result<HashMap<u64, Vec<u8>>> {
        parts.retain(|p| !p.is_empty());
        parts.sort_by_key(|r| r.start);
        let mut out = HashMap::with_capacity(parts.len());
        let mut remaining = parts.iter().peekable();
        for range in merge(&parts) {
            let bytes = self.bytes(range.clone())?;
            while let Some(p) = remaining.next_if(|p| p.start < range.end) {
                let at = (p.start - range.start) as usize;
                out.insert(p.start, bytes[at..at + (p.end - p.start) as usize].to_vec());
            }
        }
        Ok(out)
    }
}

impl Inner {
    /// Hands over the bytes as they come, until `to` has enough. After a cut goes on from there.
    fn get(
        &self,
        range: Range<u64>,
        mut opening: Option<&mut String>,
        mut to: impl FnMut(Vec<u8>) -> bool,
    ) -> Result<()> {
        let (mut at, mut tries) = (range.start, 0);
        while at < range.end {
            // Even the opening range can take several requests. Pin its version before taking any bytes.
            let etag = opening.as_deref().unwrap_or(&self.etag);
            let failed = match self.ask(at..range.end, etag) {
                Ok(answer) => {
                    if let Some(first) = opening.as_deref_mut() {
                        let tag = answer.header("etag").unwrap_or_default();
                        if tag.is_empty() || tag.starts_with("W/") {
                            return Err(format!("{}: no strong ETag for the opening range", self.url).into());
                        }
                        if first.is_empty() {
                            *first = tag.into();
                        }
                    }
                    let mut body = answer.into_reader();
                    loop {
                        let mut block = Vec::new();
                        let want = (range.end - at).min(BLOCK as u64);
                        let end = body.by_ref().take(want).read_to_end(&mut block);
                        if !block.is_empty() {
                            tries = 0;
                            at += block.len() as u64;
                            self.bytes.fetch_add(block.len() as u64, Relaxed);
                            if !to(block) {
                                return Ok(());
                            }
                        }
                        match end {
                            _ if at == range.end => return Ok(()),
                            Ok(n) if n as u64 == want => (),
                            Ok(_) => break "the answer ended early".to_string(),
                            Err(e) => break e.to_string(),
                        }
                    }
                }
                Err(Failed::Now(e)) => return Err(e.into()),
                Err(Failed::Later(e)) => e,
            };
            tries += 1;
            if tries == TRIES {
                return Err(format!("{}: {failed}", self.url).into());
            }
            std::thread::sleep(WAIT * (1 << (tries - 1)));
        }
        Ok(())
    }

    fn ask(&self, range: Range<u64>, etag: &str) -> std::result::Result<ureq::Response, Failed> {
        self.requests.fetch_add(1, Relaxed);
        let mut request =
            self.agent.get(&self.url).set("range", &format!("bytes={}-{}", range.start, range.end - 1));
        if !etag.is_empty() {
            request = request.set("if-match", etag);
        }
        match request.call() {
            Ok(a) if a.status() != 206 => {
                Err(Failed::Now(format!("{}: the server sends no ranges ({})", self.url, a.status())))
            }
            Ok(a) if !etag.is_empty() && a.header("etag").is_some_and(|e| e != etag) => {
                Err(Failed::Now(format!("{} has changed meanwhile: start again", self.url)))
            }
            Ok(a) => Ok(a),
            Err(ureq::Error::Status(412, _)) => {
                Err(Failed::Now(format!("{} has changed meanwhile: start again", self.url)))
            }
            Err(ureq::Error::Status(s, _)) if s < 500 && s != 429 && s != 408 => {
                Err(Failed::Now(format!("{}: HTTP {s}", self.url)))
            }
            Err(e) => Err(Failed::Later(e.to_string())),
        }
    }
}

enum Failed {
    Now(String),
    Later(String),
}

/// Joins parts in ascending order over the smallest gaps between them.
fn merge(parts: &[Range<u64>]) -> Vec<Range<u64>> {
    let mut gaps: Vec<u64> = parts.windows(2).map(|p| p[1].start.saturating_sub(p[0].end)).collect();
    gaps.sort_unstable();
    let mut budget = (parts.iter().map(|p| p.end - p.start).sum::<u64>() as f64 * OVERFETCH) as u64;
    let mut widest = None;
    for gap in gaps {
        let Some(rest) = budget.checked_sub(gap) else { break };
        (budget, widest) = (rest, Some(gap));
    }
    let mut out: Vec<Range<u64>> = Vec::new();
    for p in parts {
        match out.last_mut() {
            Some(last) if widest.is_some_and(|w| p.start.saturating_sub(last.end) <= w) => {
                last.end = last.end.max(p.end);
            }
            _ => out.push(p.clone()),
        }
    }
    out
}

type Blocks = mpsc::Receiver<Result<Vec<u8>>>;

/// The bytes of tiles asked for one after the other, in the order given at the start.
pub struct Stream {
    remote: Remote,
    /// Not asked for yet.
    ranges: VecDeque<Range<u64>>,
    open: VecDeque<(Range<u64>, Blocks)>,
    block: Vec<u8>,
    /// Where `block` starts.
    at: u64,
    /// Needed again later on, or not where the reading order would find them.
    kept: HashMap<u64, Vec<u8>>,
    again: HashSet<u64>,
}

impl Stream {
    /// `tiles`: where their bytes are. An archive's bytes are in the order of its tiles, except
    /// for those that an earlier tile has too (sea).
    pub fn new(remote: &Remote, tiles: impl Iterator<Item = Result<Range<u64>>>) -> Result<Stream> {
        let mut parts: Vec<Range<u64>> = Vec::new();
        let (mut again, mut early) = (HashSet::new(), HashMap::new());
        for t in tiles {
            let t = t?;
            match parts.last_mut() {
                Some(last) if last.end == t.start => last.end = t.end,
                Some(last) if last.end > t.start => {
                    let i = parts.partition_point(|p| p.end <= t.start);
                    if parts[i].start <= t.start {
                        again.insert(t.start);
                    } else {
                        early.insert(t.start, t.end);
                    }
                }
                _ => parts.push(t),
            }
        }
        let early = early.into_iter().map(|(a, b)| a..b).collect();
        Ok(Stream {
            remote: remote.clone(),
            ranges: merge(&parts).into(),
            open: VecDeque::new(),
            block: Vec::new(),
            at: 0,
            kept: remote.parts(early)?,
            again,
        })
    }

    /// Asks for the ranges that will be needed soon.
    fn ask_ahead(&mut self) {
        let mut ahead: u64 = self.open.iter().map(|(r, _)| r.end - r.start.max(self.at)).sum();
        while self.open.is_empty() || (ahead < AHEAD && self.open.len() < CONNECTIONS) {
            let Some(range) = self.ranges.pop_front() else { return };
            ahead += range.end - range.start;
            let (send, receive) = mpsc::sync_channel((AHEAD as usize / BLOCK) / CONNECTIONS);
            let (remote, wanted) = (self.remote.clone(), range.clone());
            std::thread::spawn(move || {
                let done = remote.0.get(wanted, None, |b| send.send(Ok(b)).is_ok());
                if let Err(e) = done {
                    let _ = send.send(Err(e));
                }
            });
            self.open.push_back((range, receive));
        }
    }

    pub fn take(&mut self, tile: Range<u64>) -> Result<Vec<u8>> {
        if let Some(b) = self.kept.get(&tile.start) {
            return Ok(b.clone());
        }
        let mut out = Vec::with_capacity((tile.end - tile.start) as usize);
        let mut from = tile.start;
        while from < tile.end {
            let end = self.at + self.block.len() as u64;
            if (self.at..end).contains(&from) {
                let to = tile.end.min(end);
                out.extend(&self.block[(from - self.at) as usize..(to - self.at) as usize]);
                from = to;
                continue;
            }
            if self.open.front().is_some_and(|(r, _)| r.end <= from) {
                self.open.pop_front();
                self.block.clear();
            }
            self.ask_ahead();
            let Some((range, blocks)) = self.open.front() else { return Err("a tile out of order".into()) };
            self.at = if self.block.is_empty() { range.start } else { end };
            self.block = blocks.recv().map_err(|_| "a tile out of order")??;
        }
        if self.again.contains(&tile.start) {
            self.kept.insert(tile.start, out.clone());
        }
        Ok(out)
    }
}
