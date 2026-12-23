#!/usr/bin/env python3
"""Packs files into an EROFS image while they arrive, so that they never lie unpacked on the disk
(docs/decisions/0022-packed-data-files.md). region-release.py runs it.

  pack-stream.py <image> <list.json>  < the files' bytes, one after the other
  pack-stream.py --check              can this host do it?

<list.json>: [{"name": …, "size": …, "mtime": <s>}, …], in the order they arrive, sorted by name,
none in a subfolder.

mkfs.erofs takes files, not a stream (a tar on its input is first written to the disk unpacked).
But it opens each file once, in the order of their names, and reads it from start to end. So this
mounts a folder that looks as if it had the files, and whose reads wait for the next bytes of
the input. A read in any other order fails, and the packing with it. Whoever uses the image
checks its files against their checksums, read back from it (packed-files.sh adopt).

Needs python3-fusepy, fuse3 and erofs-utils (scripts/setup-packed-files.sh), and no root."""

import errno
import io
import json
import os
import signal
import stat
import subprocess
import sys
import tempfile
import threading

try:
    from fusepy import FUSE, FuseOSError, Operations  # (Debian's name for the module)
except ImportError as error:
    sys.exit(f"pack-stream: {error} (scripts/setup-packed-files.sh installs it)")

PACKED_FILES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "packed-files.sh")


class Arriving(Operations):
    def __init__(self, files, source, started):
        self.files = {f"/{f['name']}": f for f in files}
        self.waiting = [f"/{f['name']}" for f in files]
        self.source, self.started = source, started
        self.offset = 0  # how much of the first waiting one is read
        self.failed = False
        self.stop = threading.Event()  # mkfs.erofs can't go on

    def init(self, path):
        self.started()

    def getattr(self, path, fh=None):
        if path == "/":
            return {"st_mode": stat.S_IFDIR | 0o755, "st_nlink": 2}
        if path not in self.files:
            raise FuseOSError(errno.ENOENT)
        f = self.files[path]
        return {"st_mode": stat.S_IFREG | 0o644, "st_nlink": 1, "st_size": f["size"], "st_mtime": f["mtime"]}

    def readdir(self, path, fh):
        return [".", "..", *(p[1:] for p in self.files)]

    def read(self, path, size, offset, fh):
        size = min(size, self.files[path]["size"] - offset)
        if size <= 0:
            return b""
        if self.failed or not self.waiting or path != self.waiting[0] or offset != self.offset:
            self.fail(f"{path} read at {offset}, out of order")
        data = self.source.read(size)
        if len(data) != size:
            self.fail(f"the input ended in {path}")
        self.offset += size
        if self.offset == self.files[path]["size"]:
            self.waiting.pop(0)
            self.offset = 0
        return data

    def fail(self, why):
        # (mkfs.erofs 1.8 may exit 0 after a read error, or never)
        if not self.failed:
            print(f"pack-stream: {why}", file=sys.stderr)
        self.failed = True
        self.stop.set()
        raise FuseOSError(errno.EIO)


def pack_stream(image, files, source):
    names = [f["name"] for f in files]
    if names != sorted(set(names)) or any("/" in n for n in names) or not all(f["size"] for f in files):
        sys.exit("pack-stream: the files must be sorted, in no folder, and not empty")
    # not in the data folder: killed, this leaves a dead mount, which rm -rf can't delete
    folder = tempfile.mkdtemp(prefix="owm-pack-")
    codes = []

    def pack():
        try:
            # (setpriv: if this is killed, mkfs.erofs goes too, and the disk its half image takes)
            process = subprocess.Popen(
                ["setpriv", "--pdeathsig", "TERM", PACKED_FILES, "image", folder, image],
                stdin=subprocess.DEVNULL,
                start_new_session=True,
            )
            while process.poll() is None:
                if arriving.stop.wait(0.2):
                    os.killpg(process.pid, signal.SIGTERM)
                    break
            codes.append(process.wait())
        finally:
            subprocess.run(["fusermount3", "-uz", folder])

    packing = threading.Thread(target=pack)
    arriving = Arriving(files, source, packing.start)
    try:
        # direct_io: the reads come as mkfs.erofs makes them, none ahead, and nothing is cached twice
        FUSE(arriving, folder, foreground=True, nothreads=True, direct_io=True, ro=True, fsname="owm-pack")
    finally:
        # (over: because all is packed, by a signal, or because the folder can't be mounted)
        arriving.stop.set()
        if packing.ident:
            packing.join()
        os.rmdir(folder)
    if codes != [0] or arriving.failed or arriving.waiting or source.read(1):
        for path in (image, f"{image}.part"):
            if os.path.exists(path):
                os.remove(path)
        sys.exit("pack-stream: packing failed")


def check():
    """Packs a few bytes: a program may be missing, or the mount be forbidden (AppArmor)."""
    with tempfile.TemporaryDirectory(prefix="owm-pack-check-") as folder:
        pack_stream(f"{folder}/image", [{"name": "a", "size": 5000, "mtime": 0}], io.BytesIO(bytes(5000)))


if __name__ == "__main__":
    if sys.argv[1:] == ["--check"]:
        check()
    elif len(sys.argv) == 3:
        with open(sys.argv[2]) as f:
            pack_stream(sys.argv[1], json.load(f), sys.stdin.buffer)
    else:
        sys.exit(__doc__)
