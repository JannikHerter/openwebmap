#!/usr/bin/env python3
"""Packs a region's routing tiles for the Android app: <tar> → <out>, gzip members one after the
other, each of MEMBER_MIB of the tar (the last one shorter).

  python3 scripts/data/pack-routing.py data/tiles/offline/<id>.<build>.routing.tar <out>

The app downloads the packed file and unpacks it as it arrives into the same bytes as the tar
(apps/android/…/data/Unpack.kt): about 40 % of the download and of the server's disk. Members
of their own, not one stream: a download that was cut off goes on from the end of the last
member the phone has whole (it notes where that is in both files), losing at most one member.
`gunzip` and `zcat` read such a file like any other (RFC 1952: members may follow each other).

The members are packed in parallel (PACK_JOBS processes, default half the processors), at
zlib's level 6 (9 makes the file < 1 % smaller and takes much longer). The output of one zlib
is the same for the same tar, but nothing relies on that: a packed file, once listed, is never
written again under its name (scripts/data/build-offline.sh).
"""

import os
import sys
import zlib
from multiprocessing import Pool

MEMBER_MIB = 4
LEVEL = 6


def pack(job):
    path, offset, size = job
    with open(path, "rb") as f:
        f.seek(offset)
        data = f.read(size)
    if len(data) != size:
        raise OSError(f"{path} changed while it was packed")
    # wbits 31: a gzip member (header without a name or a time, the data, CRC-32 and length)
    c = zlib.compressobj(LEVEL, zlib.DEFLATED, 31)
    return c.compress(data) + c.flush()


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    src, out = sys.argv[1], sys.argv[2]
    member = MEMBER_MIB << 20
    total = os.path.getsize(src)
    if total == 0:
        sys.exit(f"{src} is empty")
    jobs = [(src, off, min(member, total - off)) for off in range(0, total, member)]
    workers = int(os.environ.get("PACK_JOBS") or max(1, (os.cpu_count() or 2) // 2))
    packed = 0
    with open(out, "wb") as f, Pool(workers) as pool:
        # in the order of the tar, as they are done
        for chunk in pool.imap(pack, jobs, chunksize=1):
            f.write(chunk)
            packed += len(chunk)
    print(f"    packed {total} → {packed} bytes ({packed / total:.0%}, {len(jobs)} members)")


if __name__ == "__main__":
    main()
