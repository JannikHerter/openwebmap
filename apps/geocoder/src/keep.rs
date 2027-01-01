//! Keeps the parts of the index that searches use in memory, up to a limit (`serve --keep-mb`).
//!
//! The index files are mapped with `MADV_RANDOM`: without it the kernel reads 128 KB around every
//! 4 KB page a search needs. But for such mappings the kernel (6.x, `vma_has_recency`) doesn't
//! count the uses of a page. When the machine's memory runs out, the pages every search needs go as
//! early as one that was read once, and a known address waits for the disk again.
//!
//! So the pages are locked once a search has touched them (`mlock2` with `MLOCK_ONFAULT`; nothing
//! is read ahead for it). Above the limit the index is let go part by part, each time from where it
//! stopped, until there is room again: those pages stay cached as long as the kernel has room for them, and
//! the ones used again are locked again. It needs the right to lock memory
//! (`ulimits: memlock` in docker-compose.yml). Without it all is as if this didn't exist.

use std::io;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

static KEEP: OnceLock<Keep> = OnceLock::new();

struct Keep {
    kept: Kept,
    most: u64,
    /// The part that is let go next.
    next: Mutex<usize>,
}

impl Keep {
    /// Above the limit, lets go of parts until an eighth of it is free. `now` is the size.
    fn hold_limit(&self, now: impl Fn() -> u64) -> io::Result<()> {
        if now() <= self.most {
            return Ok(());
        }
        let mut next = self.next.lock().unwrap_or_else(|e| e.into_inner());
        // (another search may have made room meanwhile)
        if now() <= self.most {
            return Ok(());
        }
        let parts = &self.kept.0;
        for _ in 0..parts.len() {
            let part = parts[*next];
            // before the attempt: after an error the next search goes on with the part behind it
            *next = (*next + 1) % parts.len();
            let_go(part)?;
            lock(part)?;
            if now() <= self.most / 8 * 7 {
                break;
            }
        }
        Ok(())
    }
}

/// How much of the index is let go at once. Of its 16 GB only what is locked in there counts.
const PART: usize = 16 << 20;

/// The mapped files of the index in parts: where they are in memory, and their length.
struct Kept(Vec<(usize, usize)>);

impl Kept {
    /// The mappings of files in `dir`, from the text of /proc/self/maps.
    fn of(maps: &str, dir: &str) -> Kept {
        let part = |line: &str| {
            // 7f12a000-7f13b000 r--s 00000000 08:01 1234     /data/index/docs.bin
            let path = &line[line.find('/')?..];
            path.strip_prefix(dir)?.strip_prefix('/')?;
            let (from, to) = line.split_whitespace().next()?.split_once('-')?;
            let (from, to) = (usize::from_str_radix(from, 16).ok()?, usize::from_str_radix(to, 16).ok()?);
            Some((from, to))
        };
        let files = maps.lines().filter_map(part);
        Kept(
            files
                .flat_map(|(from, to)| (from..to).step_by(PART).map(move |at| (at, PART.min(to - at))))
                .collect(),
        )
    }

    /// From now on a page is locked when it is used first, and those in use already are too.
    fn lock(&self) -> io::Result<()> {
        self.0.iter().try_for_each(|&part| lock(part))
    }

    fn let_go(&self) -> io::Result<()> {
        self.0.iter().try_for_each(|&part| let_go(part))
    }
}

fn lock((at, len): (usize, usize)) -> io::Result<()> {
    // SAFETY: changes only how the kernel treats the pages
    done(unsafe { libc::mlock2(at as *const libc::c_void, len, libc::MLOCK_ONFAULT as _) })
}

/// Lets a part's pages go. They stay in the kernel's cache, but the process has to ask for them
/// again: that is how the next `lock` finds only those still in use.
fn let_go((at, len): (usize, usize)) -> io::Result<()> {
    // SAFETY: the mappings are read-only and of files, so a dropped page comes back the same.
    // They live as long as the process: `serve` never closes the index.
    unsafe {
        done(libc::munlock(at as *const libc::c_void, len))?;
        done(libc::madvise(at as *mut libc::c_void, len, libc::MADV_DONTNEED))
    }
}

fn done(result: libc::c_int) -> io::Result<()> {
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

/// Bytes of mapped files the process has in memory, from the text of /proc/self/statm: the locked
/// pages, and a few MB of the program itself. (The cgroup's `unevictable` would miss pages that
/// another process read first.)
fn mapped(statm: &str) -> Option<u64> {
    // pages: all, in memory, of these from files, …
    let pages: u64 = statm.split_whitespace().nth(2)?.parse().ok()?;
    // SAFETY: only reads a constant
    Some(pages * unsafe { libc::sysconf(libc::_SC_PAGESIZE) } as u64)
}

/// Keeps up to `most` bytes of the open index in `dir` in memory, once per process. `check` holds
/// the limit.
pub fn start(dir: &Path, most: u64) -> io::Result<()> {
    let dir = dir.canonicalize()?;
    let kept = Kept::of(&std::fs::read_to_string("/proc/self/maps")?, &dir.to_string_lossy());
    if kept.0.is_empty() {
        return Err(io::Error::other(format!("no mapped files in {}", dir.display())));
    }
    if let Err(e) = kept.lock() {
        let _ = kept.let_go();
        return Err(e);
    }
    let _ = KEEP.set(Keep { kept, most, next: Mutex::new(0) });
    Ok(())
}

/// After every search, before the next one gets its place: holds the limit. Locked pages can't be taken
/// back when the container is full, and searches whose pages are cached lock gigabytes in a second. So
/// this doesn't wait for a timer, and other searches wait here until it is done: above the limit is at
/// most what the searches in progress use. One along a whole route asks in between too (along.rs).
pub fn check() {
    let Some(keep) = KEEP.get() else { return };
    // (unknown: as if it were too much)
    let now =
        || std::fs::read_to_string("/proc/self/statm").ok().and_then(|s| mapped(&s)).unwrap_or(u64::MAX);
    if let Err(e) = keep.hold_limit(now) {
        eprintln!("can't let go of the index's pages in memory: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_indexs_files_among_the_mappings() {
        let maps = "\
55d0c000-55d0e000 r-xp 00000000 08:01 11       /usr/local/bin/geocoder
7f0000000000-7f0000003000 r--s 00000000 08:01 12       /data/index/docs.bin
7f0000010000-7f0001011000 r--s 00000000 08:01 13       /data/index/tantivy/a b.idx
7f0002020000-7f0002021000 r--s 00000000 08:01 14       /data/index-old/docs.bin
7f0002030000-7f0002031000 rw-p 00000000 00:00 0 
7ffd00000000-7ffd00021000 rw-p 00000000 00:00 0        [stack]
";
        assert_eq!(
            Kept::of(maps, "/data/index").0,
            [(0x7f0000000000, 0x3000), (0x7f0000010000, PART), (0x7f0001010000, 0x1000)]
        );
    }

    #[test]
    fn reads_how_much_is_mapped() {
        let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) } as u64;
        assert_eq!(mapped("5000 90 12 30 0 40 0\n"), Some(12 * page));
        assert_eq!(mapped(""), None);
    }

    /// kB of a mapping that are locked, by the kernel's count.
    fn locked(at: usize) -> u64 {
        let maps = std::fs::read_to_string("/proc/self/smaps").unwrap();
        let from = maps.split(&format!("{at:x}-")).nth(1).expect("the mapping");
        let line = from.lines().find_map(|l| l.strip_prefix("Locked:")).unwrap();
        line.trim().trim_end_matches(" kB").parse().unwrap()
    }

    #[test]
    fn locks_what_is_used_until_it_is_let_go() {
        let dir = std::env::temp_dir().join(format!("owm-keep-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("docs.bin"), vec![7u8; 32 << 10]).unwrap();
        let file = crate::store::map_file(&dir.join("docs.bin")).unwrap().unwrap();
        let maps = std::fs::read_to_string("/proc/self/maps").unwrap();
        let kept = Kept::of(&maps, &dir.canonicalize().unwrap().to_string_lossy());
        let [(at, _)] = kept.0[..] else { panic!("one file is mapped") };
        kept.lock().unwrap();
        assert_eq!(locked(at), 0, "nothing is locked before it is used");
        assert_eq!(file[9000], 7);
        assert!(locked(at) > 0);
        kept.let_go().unwrap();
        kept.lock().unwrap();
        assert_eq!(locked(at), 0, "what isn't used again stays let go");
        assert_eq!(file[9000], 7);
        assert!(locked(at) > 0);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn lets_go_from_where_it_stopped_until_there_is_room() {
        // (parts of no length: letting go and locking them does nothing)
        let keep = Keep { kept: Kept(vec![(0, 0); 5]), most: 80, next: Mutex::new(3) };
        let sizes = |sizes: &'static [u64]| {
            let at = std::cell::Cell::new(0);
            move || sizes[at.replace(at.get() + 1).min(sizes.len() - 1)]
        };
        let next = || *keep.next.lock().unwrap();
        keep.hold_limit(sizes(&[80])).unwrap();
        assert_eq!(next(), 3, "at the limit nothing is let go");
        keep.hold_limit(sizes(&[90, 80])).unwrap();
        assert_eq!(next(), 3, "another search has made room");
        keep.hold_limit(sizes(&[90, 90, 80, 75, 70])).unwrap();
        assert_eq!(next(), 1, "three parts, over the end, until an eighth is free");
        keep.hold_limit(sizes(&[90])).unwrap();
        assert_eq!(next(), 1, "every part once at most");
    }
}
