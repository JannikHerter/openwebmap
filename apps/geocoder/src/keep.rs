//! Keeps the parts of the index that searches use in memory, up to a limit (`serve --keep-mb`).
//!
//! The index files are mapped with `MADV_RANDOM`: without it the kernel reads 128 KB around every
//! 4 KB page a search needs. But for such mappings the kernel (6.x, `vma_has_recency`) doesn't
//! count the uses of a page. When the machine's memory runs out, the pages every search needs go as
//! early as one that was read once, and a known address waits for the disk again.
//!
//! So the pages are locked once a search has touched them (`mlock2` with `MLOCK_ONFAULT`; nothing
//! is read ahead for it). Above the limit all are let go: they stay cached as long as the kernel has
//! room, and those used again are locked again. It needs the right to lock memory
//! (`ulimits: memlock` in docker-compose.yml). Without it all is as if this didn't exist.

use std::io;
use std::path::Path;
use std::time::Duration;

/// How often the size is looked at. Between two looks the searches can lock more than the limit:
/// what the disk delivers in that time.
const EVERY: Duration = Duration::from_secs(1);

/// The mapped files of the index: where they are in memory, and their length.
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
            Some((from, to - from))
        };
        Kept(maps.lines().filter_map(part).collect())
    }

    /// From now on a page is locked when it is used first, and those in use already are too.
    fn lock(&self) -> io::Result<()> {
        self.each(|at, len| unsafe { libc::mlock2(at, len, libc::MLOCK_ONFAULT as _) })
    }

    /// Lets all pages go. They stay in the kernel's cache, but the process has to ask for them
    /// again: that is how the next `lock` finds only those still in use.
    fn let_go(&self) -> io::Result<()> {
        // SAFETY: the mappings are read-only and of files, so a dropped page comes back the same.
        // They live as long as the process: `serve` never closes the index.
        self.each(|at, len| unsafe {
            match libc::munlock(at, len) {
                0 => libc::madvise(at, len, libc::MADV_DONTNEED),
                failed => failed,
            }
        })
    }

    fn each(&self, f: impl Fn(*mut libc::c_void, usize) -> libc::c_int) -> io::Result<()> {
        for &(at, len) in &self.0 {
            if f(at as *mut libc::c_void, len) != 0 {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(())
    }
}

/// Bytes of mapped files the process has in memory, from the text of /proc/self/status: the locked
/// pages, and a few MB of the program itself. (The cgroup's `unevictable` would miss pages that
/// another process read first.)
fn mapped(status: &str) -> Option<u64> {
    let kb = status.lines().find_map(|l| l.strip_prefix("RssFile:"))?;
    Some(kb.trim().strip_suffix("kB")?.trim().parse::<u64>().ok()? * 1024)
}

/// Keeps up to `most` bytes of the open index in `dir` in memory, in a thread of its own.
pub fn start(dir: &Path, most: u64) -> io::Result<()> {
    let dir = dir.canonicalize()?;
    let kept = Kept::of(&std::fs::read_to_string("/proc/self/maps")?, &dir.to_string_lossy());
    if let Err(e) = kept.lock() {
        let _ = kept.let_go();
        return Err(e);
    }
    std::thread::Builder::new().name("keep".into()).spawn(move || loop {
        std::thread::sleep(EVERY);
        let now = std::fs::read_to_string("/proc/self/status").ok().and_then(|s| mapped(&s)).unwrap_or(0);
        if now > most {
            if let Err(e) = kept.let_go().and_then(|()| kept.lock()) {
                eprintln!("the index's pages are no longer kept in memory: {e}");
                let _ = kept.let_go();
                return;
            }
        }
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_indexs_files_among_the_mappings() {
        let maps = "\
55d0c000-55d0e000 r-xp 00000000 08:01 11       /usr/local/bin/geocoder
7f0000000000-7f0000003000 r--s 00000000 08:01 12       /data/index/docs.bin
7f0000010000-7f0000011000 r--s 00000000 08:01 13       /data/index/tantivy/a b.idx
7f0000020000-7f0000021000 r--s 00000000 08:01 14       /data/index-old/docs.bin
7f0000030000-7f0000031000 rw-p 00000000 00:00 0 
7ffd00000000-7ffd00021000 rw-p 00000000 00:00 0        [stack]
";
        assert_eq!(Kept::of(maps, "/data/index").0, [(0x7f0000000000, 0x3000), (0x7f0000010000, 0x1000)]);
    }

    #[test]
    fn reads_how_much_is_mapped() {
        assert_eq!(mapped("Name:\tgeocoder\nRssAnon:\t  9 kB\nRssFile:\t   12 kB\n"), Some(12 * 1024));
        assert_eq!(mapped("Name:\tgeocoder\n"), None);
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
}
