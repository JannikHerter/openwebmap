//! The HTTP server: behind a gateway, as the geocoder's, and only what tiles need.
//!   GET /tiles/<layer>.json                  where the tiles of the present build are (TileJSON)
//!   GET /tiles/<layer>/<build>/<z>/<x>/<y>   a tile; 204 where there is none
//! An app that was open while the build changed goes on asking for the old one: it gets the present tiles, which no
//! cache may keep under that address.
//! A fixed number of threads makes tiles, and requests wait for one: so the memory has a limit.

use crate::layer::{Answer, Effort, Layers, Worker};
use crate::shelf::Shelf;
use openwebmap_tiles::convert::Result;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{Receiver, Sender, SyncSender, TrySendError, channel, sync_channel};
use std::time::Duration;

pub struct Options {
    pub listen: String,
    /// What the addresses in the TileJSON start with.
    pub origin: String,
    pub threads: usize,
    pub effort: Effort,
    /// Keeps finished terrain tiles.
    pub shelf: Option<Shelf>,
}

type Place = (u8, u32, u32);

struct Job {
    layer: String,
    place: Place,
    answer: Sender<Result<Option<Answer>>>,
}

/// Requests that wait for a thread; more get 503.
const WAITING: usize = 256;
const CONNECTIONS: usize = 256;
const MAX_HEAD: u64 = 8 << 10;
const IDLE: Duration = Duration::from_secs(60);

pub fn serve(layers: &Layers, options: &Options) -> Result<()> {
    let listener = TcpListener::bind(&options.listen)?;
    let (jobs, queues): (Vec<_>, Vec<_>) =
        (0..options.threads.max(1)).map(|_| sync_channel(WAITING / options.threads.max(1))).unzip();
    let open = std::sync::atomic::AtomicUsize::new(0);
    eprintln!("listening on {}, {} threads", options.listen, options.threads);
    std::thread::scope(|s| {
        for queue in queues {
            s.spawn(|| work(layers, queue, options));
        }
        for stream in listener.incoming() {
            let Ok(stream) = stream else {
                // (out of file descriptors: don't spin)
                std::thread::sleep(Duration::from_millis(10));
                continue;
            };
            use std::sync::atomic::Ordering::Relaxed;
            if open.load(Relaxed) >= CONNECTIONS {
                continue;
            }
            open.fetch_add(1, Relaxed);
            let (jobs, open) = (jobs.clone(), &open);
            s.spawn(move || {
                let _ = connection(&stream, layers, options, &jobs);
                open.fetch_sub(1, Relaxed);
            });
        }
    });
    Ok(())
}

/// A finished tile, and where it belongs.
fn kept(layers: &Layers, options: &Options, layer: &str, place: Place) -> Option<(String, Option<Answer>)> {
    let name = layers.get(layer)?.shelf_name(place, options.effort)?;
    let bytes = options.shelf.as_ref()?.get(&name);
    let answer = |bytes| Answer { bytes, kind: options.effort.image.kind(), gzip: false };
    Some((name, bytes.map(answer)))
}

fn work(layers: &Layers, queue: Receiver<Job>, options: &Options) {
    let mut workers: HashMap<&str, Worker> = HashMap::new();
    for job in queue {
        let Some((name, layer)) = layers.get_key_value(&job.layer) else { continue };
        // (made since it was asked for: two people who look at the same place at the same time)
        let (place, tile) = match kept(layers, options, &job.layer, job.place) {
            Some((place, tile)) => (Some(place), tile),
            None => (None, None),
        };
        if tile.is_some() {
            let _ = job.answer.send(Ok(tile));
            continue;
        }
        let worker = workers.entry(name).or_insert_with(|| layer.worker());
        let tile = worker.tile(job.place, options.effort);
        let keep = match (&options.shelf, place, &tile) {
            (Some(shelf), Some(place), Ok(Some(tile))) => Some((shelf, place, tile.bytes.clone())),
            _ => None,
        };
        // (who asked may be gone)
        let _ = job.answer.send(tile);
        if let Some((shelf, place, bytes)) = keep
            && let Err(e) = shelf.put(&place, &bytes)
        {
            eprintln!("can't keep {place}: {e}");
        }
    }
}

fn connection(
    stream: &TcpStream,
    layers: &Layers,
    options: &Options,
    jobs: &[SyncSender<Job>],
) -> std::io::Result<()> {
    stream.set_nodelay(true)?;
    stream.set_read_timeout(Some(IDLE))?;
    let mut reader = BufReader::new(stream);
    loop {
        let Some((target, keep)) = request(&mut reader)? else { return Ok(()) };
        let response = match &target[..] {
            "" => response(400, "", b""),
            t => answer(t, layers, options, jobs),
        };
        let mut writer = stream;
        writer.write_all(&response)?;
        if !keep || target.is_empty() {
            return Ok(());
        }
    }
}

/// Path and whether to go on; an empty path if it isn't a GET without a body.
fn request(reader: &mut impl BufRead) -> std::io::Result<Option<(String, bool)>> {
    let mut head = reader.take(MAX_HEAD);
    let mut line = String::new();
    if head.read_line(&mut line)? == 0 {
        return Ok(None);
    }
    let bad = Ok(Some((String::new(), false)));
    let parts: Vec<&str> = line.split_ascii_whitespace().collect();
    let ["GET", target, version] = parts[..] else { return bad };
    let target = target.split('?').next().unwrap_or("").to_string();
    let mut keep = version == "HTTP/1.1";
    loop {
        let mut line = String::new();
        head.read_line(&mut line)?;
        if !line.ends_with('\n') {
            return bad;
        }
        let line = line.trim_end().to_ascii_lowercase();
        match line.split_once(':') {
            None if line.is_empty() => return Ok(Some((target, keep))),
            None => return bad,
            Some(("connection", v)) => keep &= !v.contains("close"),
            Some(("content-length" | "transfer-encoding", _)) => return bad,
            Some(_) => {}
        }
    }
}

fn answer(target: &str, layers: &Layers, options: &Options, jobs: &[SyncSender<Job>]) -> Vec<u8> {
    let Some(path) = target.strip_prefix("/tiles/") else { return response(404, "", b"") };
    if let Some(name) = path.strip_suffix(".json") {
        let Some(layer) = layers.get(name) else { return response(404, "", b"") };
        let bounds = layer.bounds.map(|[w, s, e, n]| format!(r#","bounds":[{w},{s},{e},{n}]"#));
        let json = format!(
            r#"{{"tilejson":"3.0.0","tiles":["{}/tiles/{name}/{}/{{z}}/{{x}}/{{y}}"],"minzoom":{},"maxzoom":{}{}}}"#,
            options.origin,
            layer.build,
            layer.zooms.0,
            layer.zooms.1,
            bounds.unwrap_or_default()
        );
        let more = "Content-Type: application/json\r\nCache-Control: no-cache\r\n";
        return response(200, more, json.as_bytes());
    }
    let parts: Vec<&str> = path.split('/').collect();
    let [name, build, z, x, y] = parts[..] else { return response(404, "", b"") };
    let (Ok(z), Ok(x), Ok(y)) = (z.parse::<u8>(), x.parse::<u32>(), y.parse::<u32>()) else {
        return response(404, "", b"");
    };
    let Some(layer) = layers.get(name) else { return response(404, "", b"") };
    if z > layer.zooms.1 || u64::from(x.max(y)) >> z > 0 {
        return response(404, "", b"");
    }
    let keep = match layer.build == build {
        true => "Cache-Control: public, max-age=31536000, immutable\r\n",
        false => "Cache-Control: no-store\r\n",
    };
    let found = |tile: Answer| {
        let gzip = if tile.gzip { "Content-Encoding: gzip\r\n" } else { "" };
        response(200, &format!("Content-Type: {}\r\n{gzip}{keep}", tile.kind), &tile.bytes)
    };
    // (without waiting for a thread that makes others)
    if let Some((_, Some(tile))) = kept(layers, options, name, (z, x, y)) {
        return found(tile);
    }
    let (sender, receiver) = channel();
    let job = Job { layer: name.to_string(), place: (z, x, y), answer: sender };
    match jobs[layer.neighbours((z, x, y)) as usize % jobs.len()].try_send(job) {
        Ok(()) => {}
        Err(TrySendError::Full(_) | TrySendError::Disconnected(_)) => {
            return response(503, "Cache-Control: no-store\r\nRetry-After: 1\r\n", b"");
        }
    }
    match receiver.recv() {
        Ok(Ok(Some(tile))) => found(tile),
        Ok(Ok(None)) => response(204, keep, b""),
        Ok(Err(e)) => {
            eprintln!("{name}/{z}/{x}/{y}: {e}");
            response(500, "Cache-Control: no-store\r\n", b"")
        }
        Err(_) => response(500, "Cache-Control: no-store\r\n", b""),
    }
}

fn response(status: u16, more: &str, body: &[u8]) -> Vec<u8> {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        404 => "Not Found",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    };
    // (204 has no length)
    let length = if status == 204 { String::new() } else { format!("Content-Length: {}\r\n", body.len()) };
    let mut out =
        format!("HTTP/1.1 {status} {reason}\r\nAccess-Control-Allow-Origin: *\r\n{more}{length}\r\n")
            .into_bytes();
    out.extend(body);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_requests() {
        let read = |text: &str| request(&mut text.as_bytes()).unwrap();
        let ok = |path: &str, keep| Some((path.to_string(), keep));
        assert_eq!(read("GET /a?b HTTP/1.1\r\nHost: x\r\n\r\n"), ok("/a", true));
        assert_eq!(read("GET /a HTTP/1.1\r\nConnection: close\r\n\r\n"), ok("/a", false));
        assert_eq!(read(""), None);
        for bad in [
            "POST / HTTP/1.1\r\n\r\n",
            "GET / HTTP/1.1\r\nContent-Length: 3\r\n\r\nabc",
            "GET / HTTP/1.1\r\nHo",
        ] {
            assert_eq!(read(bad), ok("", false), "{bad}");
        }
        assert_eq!(read(&format!("GET /{} HTTP/1.1\r\n\r\n", "a".repeat(9000))), ok("", false));
    }
}
