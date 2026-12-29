#!/usr/bin/env python3
"""Puts new packs of the engine (docs/decisions/0026-engine-on-the-device.md) into service as a new release, or goes
back to the release before. Only Python's standard library: the serve host has no Node and no Rust.

  publish-packs.py <folder> publish <region> <dataset>=<pack file> …
      a new release: the one in service with these datasets replaced. The files are gone from
      where they were once it is in service. They have to be on the folder's disk. "<dataset>=" without a file takes a dataset out. Nothing changes if a pack is damaged
      or doesn't fit to the others.
  publish-packs.py <folder> back
      the release before the one in service. Nothing is deleted.

The folder is data/tiles/.engine, where the gateway looks (infra/caddy/Caddyfile). Browsers and apps see it as /data/:
  current.json                    {"format", "manifest"}: the release in service. The only file that changes
  <region>/<release>.json         {"format", "release", "region", "before", "datasets": {<dataset>: [{"file", "id", "len", "root"}]}}
                                  a dataset is a stack of packs, the newest first (one so far)
  packs/<dataset>-<id>.pack       releases share the packs that didn't change

Damage that a pack brings along is found in its root and in all blocks whose place the root says. In a search file
some blocks (Linked) are only checked by the app that loads one, so compare such a file with its build first.

Order: check every pack as a whole, link them in, write the release, switch current.json by a rename. Whoever reads
sees the old release or the new one, and after a cut the same call works again. Then what is older goes: a release
stays while it is the one in service or the one before that, and for KEEP_HOURS (24) after it left service (the time
of its file), because an app goes on with the release it began with. A pack stays while a release names it.
"""

import datetime
import fcntl
import hashlib
import json
import mmap
import os
import re
import struct
import sys
import time
import zlib

FORMAT = 1
MAGIC = b"OWMPACK2"
TRAILER = 32
PAGE = 128  # blocks of a directory page
SHEET = 4096  # bytes of a sheet
DENSE, KEYED, LINKED, SHEETS = range(4)
DATASET = re.compile(r"[a-z][a-z0-9]*(\.[a-z0-9]+)*")
REGION = re.compile(r"[a-z][a-z0-9-]*")
RELEASE = re.compile(r"[0-9]{8}-[0-9]{6}")
# (.new: left by a cut)
PACK = re.compile(DATASET.pattern + r"-[0-9a-f]{32}\.pack(\.new)?")


class Refused(Exception):
    pass


def log(text):
    print(f"==> {datetime.datetime.now():%H:%M:%S} {text}", flush=True)


class Reader:
    """engine/crates/owm-store/src/bytes.rs"""

    def __init__(self, data):
        self.data, self.at = data, 0

    def take(self, n):
        if self.at + n > len(self.data):
            raise Refused("its directory ends too early")
        self.at += n
        return self.data[self.at - n : self.at]

    def number(self, form):
        return struct.unpack(form, self.take(struct.calcsize(form)))[0]

    def varint(self):
        value = shift = 0
        while True:
            byte = self.take(1)[0]
            value |= (byte & 0x7F) << shift
            if byte < 0x80:
                return value
            shift += 7
            if shift > 63:
                raise Refused("its directory has a number that is too long")

    def steps(self, n):
        """The keys after the first one: only their length matters here."""
        self.take(1)
        for _ in range(n - 1):
            self.varint()


def fnv128(data):
    h = 0x6C62272E07BB014262B821756295C58D
    for byte in data:
        h = (h ^ byte) * 0x0000000001000000000000000000013B & (1 << 128) - 1
    return h


class Pack:
    """What engine/crates/owm-store/src/pack.rs reads. `whole`: also every block's checksum, except of linked blocks.

    Where those begin and end only other blocks say, and what these mean only their reader knows (it checks each
    one it loads). Nothing in the root changes with them or with sheets, so the name of such a pack comes from
    all of its bytes.
    """

    def __init__(self, path, whole=False):
        try:
            with open(path, "rb") as file:
                self.len = os.fstat(file.fileno()).st_size
                if self.len < TRAILER:
                    raise Refused("it is no pack")
                with mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as data, memoryview(data) as view:
                    if whole:
                        data.madvise(mmap.MADV_SEQUENTIAL)
                    self.read(view, whole)
        except (OSError, Refused) as error:
            raise Refused(f"{path}: {error}") from None

    def read(self, view, whole):
        end = bytes(view[-TRAILER:])
        magic, self.root, table = struct.unpack("<8sQQ", end[:24])
        if magic != MAGIC:
            raise Refused("it is no pack, or of a format this script doesn't know")
        if not self.root <= table <= self.len - TRAILER:
            raise Refused("its end is damaged")
        self.crc = struct.unpack("<I", end[-4:])[0]
        if zlib.crc32(view[self.root : -4]) != self.crc:
            raise Refused("its root is damaged")
        table = bytes(view[table:-TRAILER])
        self.meta = {}
        kinds = set()
        r = Reader(table)
        for _ in range(r.varint()):
            name = r.take(r.varint()).decode()
            r.take(3)  # version, codec
            kind = r.take(1)[0]
            kinds.add(kind)
            keyed = kind == KEYED
            count, at = r.varint(), r.varint()
            self.meta[name] = r.take(r.varint())
            if kind not in (DENSE, KEYED):
                if kind not in (LINKED, SHEETS):
                    raise Refused(f"section {name} is of a kind this script doesn't know")
                if whole and kind == SHEETS:
                    self.check_sheets(view, name, count, at)
                continue
            pages = [(r.varint(), r.number("<I")) for _ in range(-(-count // PAGE))]
            if keyed and pages:
                r.take(8)
                r.steps(len(pages))
            if whole:
                self.check(view, name, keyed, count, at, pages)
        if r.at != len(table):
            raise Refused("its section table is damaged")
        if kinds <= {DENSE, KEYED}:
            self.id = f"{fnv128(table):032x}"
        else:
            self.id = hashlib.sha256(view).hexdigest()[:32]

    def check_sheets(self, view, name, count, at):
        if at + count * SHEET > self.root:
            raise Refused(f"section {name} is longer than the file")
        for place in range(at, at + count * SHEET, SHEET):
            # (`own_crc` in crc.rs: mixed with the block's place)
            crc = zlib.crc32(view[place + 4 : place + SHEET]) ^ (place * 0x9E3779B97F4A7C15 >> 32 & 0xFFFFFFFF)
            if struct.unpack("<I", view[place : place + 4])[0] != crc:
                raise Refused(f"section {name}: a sheet is damaged")

    def check(self, view, name, keyed, count, at, pages):
        for number, (length, crc) in enumerate(pages):
            stored = bytes(view[at : at + length])
            at += length
            if len(stored) != length or zlib.crc32(stored) != crc:
                raise Refused(f"section {name}: directory page {number} is damaged")
            r = Reader(stored)
            n = min(PAGE, count - number * PAGE)
            place = r.varint()
            lengths = [r.varint() for _ in range(n)]
            if keyed:
                r.steps(n)
            crcs = struct.unpack(f"<{n}I", r.take(4 * n))
            if place + sum(lengths) > self.root:
                raise Refused(f"section {name}: a block of page {number} is outside of the file")
            for length, crc in zip(lengths, crcs):
                if zlib.crc32(view[place : place + length]) != crc:
                    raise Refused(f"section {name}: a block of page {number} is damaged")
                place += length


def write(path, value):
    """Complete on the disk before it has its name."""
    new = f"{path}.new"
    with open(new, "w") as file:
        json.dump(value, file, separators=(",", ":"))
        file.write("\n")
        file.flush()
        os.fsync(file.fileno())
    os.rename(new, path)
    sync(os.path.dirname(path))


def sync(folder):
    fd = os.open(folder, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def read_json(path):
    try:
        with open(path) as file:
            value = json.load(file)
    except (OSError, ValueError) as error:
        raise Refused(f"{path} can't be read: {error}") from None
    if value.get("format") != FORMAT:
        raise Refused(f"{path} has a format this script doesn't know")
    return value


class Folder:
    def __init__(self, root):
        self.root = root
        self.packs = os.path.join(root, "packs")
        os.makedirs(self.packs, exist_ok=True)
        # (a second publisher waits: each one starts from the other's release)
        self.lock = open(os.path.join(root, ".lock"), "a")
        fcntl.flock(self.lock, fcntl.LOCK_EX)

    def path(self, *parts):
        return os.path.join(self.root, *parts)

    def current(self):
        """The path of the release in service, and what it says."""
        if not os.path.exists(self.path("current.json")):
            return None, None
        name = read_json(self.path("current.json"))["manifest"]
        return name, read_json(self.path(name))

    def releases(self):
        """All there are, by path, in the order they were made."""
        found = []
        for region in os.listdir(self.root):
            if REGION.fullmatch(region) and region != "packs" and os.path.isdir(self.path(region)):
                found += [f"{region}/{f}" for f in os.listdir(self.path(region)) if RELEASE.fullmatch(f[:-5]) and f.endswith(".json")]
        return sorted(found, key=when)

    def switch(self, manifest, old):
        if old:
            os.utime(self.path(old))  # (it leaves service now: `clean`)
        write(self.path("current.json"), {"format": FORMAT, "manifest": manifest})


def when(manifest):
    return manifest.split("/")[1].removesuffix(".json")


def stamp(at):
    return at.strftime("%Y%m%d-%H%M%S")


def next_name(releases):
    """The time, but always after the last release's: a name is never used twice, whatever the clock does."""
    name = stamp(now())
    if releases and name <= when(releases[-1]):
        name = stamp(datetime.datetime.strptime(when(releases[-1]), "%Y%m%d-%H%M%S") + datetime.timedelta(seconds=1))
    return name


def now():
    return datetime.datetime.now(datetime.timezone.utc)


def fits(folder, datasets, new):
    """A dataset made from another one names it. (`Data::fits` in engine/crates/owm-route)"""

    def base(name):
        # the lowest pack of the stack
        entry = datasets[name][-1]
        return new.get(entry["id"]) or Pack(folder.path(entry["file"]))

    for name in datasets:
        if not name.startswith("hierarchy."):
            continue
        if "graph" not in datasets:
            raise Refused(f"{name} needs the dataset graph")
        if base(name).meta.get("links") != struct.pack("<I", base("graph").crc):
            raise Refused(f'{name} was made from another graph: publish the two together, or take it out ("{name}=")')


def publish(folder, region, changes):
    before, old = folder.current()
    if old and old["region"] != region:
        raise Refused(f"the release in service is of the region {old['region']}")
    datasets = dict(old["datasets"]) if old else {}
    new, moves = {}, []
    for name, path in changes.items():
        if not path:
            if datasets.pop(name, None) is None:
                raise Refused(f"there is no dataset {name} to take out")
            continue
        log(f"checking {name}: {path}")
        pack = Pack(path, whole=True)
        if os.path.islink(path) or os.path.realpath(path).startswith(os.path.realpath(folder.root) + os.sep):
            raise Refused(f"{path} is a link, or in service already")
        if os.stat(path).st_dev != os.stat(folder.packs).st_dev:
            raise Refused(f"{path} is on another disk than {folder.packs}")
        file = f"packs/{name}-{pack.id}.pack"
        datasets[name] = [{"file": file, "id": pack.id, "len": pack.len, "root": pack.root}]
        new[pack.id] = pack
        moves.append((path, folder.path(file)))
    if not datasets:
        raise Refused("a release without a dataset")
    fits(folder, datasets, new)
    for path, target in moves:
        # one that is there already stays: with the input in its place, whoever writes the input again
        # after a failure would write into what is in service
        if whole(target, path):
            continue
        os.chmod(path, 0o644)
        with open(path, "rb") as file:
            os.fsync(file.fileno())
        remove(f"{target}.new")
        os.link(path, f"{target}.new")
        os.rename(f"{target}.new", target)
        remove(f"{target}.new")  # (a rename to another link of the same file does nothing)
    sync(folder.packs)
    if old and datasets == old["datasets"]:
        log(f"{before} has the same packs already")
        return finish(folder, moves)
    release = next_name(folder.releases())
    os.makedirs(folder.path(region), exist_ok=True)
    manifest = f"{region}/{release}.json"
    value = {"format": FORMAT, "release": release, "region": region, "before": before, "datasets": datasets}
    write(folder.path(manifest), value)
    folder.switch(manifest, before)
    log(f"{manifest} is in service: {', '.join(sorted(datasets))}")
    finish(folder, moves)


def finish(folder, moves):
    """Also for a call that was cut after the switch and comes again."""
    try:
        for path, _ in moves:
            remove(path)
        clean(folder)
    except (OSError, ValueError, KeyError, Refused) as error:
        sys.exit(f"ERROR: the release is in service, but what is older couldn't be deleted: {error!r}")


def whole(target, path):
    """Is the pack of this name there, undamaged, and not also the input of a call that failed?"""
    if not os.path.exists(target) or (os.stat(target).st_nlink > 1 and not os.path.samefile(target, path)):
        return False
    try:
        return target.endswith(f"-{Pack(target, whole=True).id}.pack")
    except Refused:
        return False


def remove(path):
    if os.path.lexists(path):
        os.remove(path)


def clean(folder):
    current, value = folder.current()
    releases = folder.releases()
    since = time.time() - 3600 * float(os.environ.get("KEEP_HOURS", 24))
    keep = {current, value["before"]}
    keep.update(r for r in releases if os.stat(folder.path(r)).st_mtime > since)
    # everything is read before anything is deleted: a release that can't be read stops it
    named = {
        pack["file"]
        for r in releases
        if r in keep
        for stack in read_json(folder.path(r))["datasets"].values()
        for pack in stack
    }
    for r in releases:
        if r not in keep:
            os.remove(folder.path(r))
            log(f"deleted the release {r}")
    for f in sorted(os.listdir(folder.packs)):
        if PACK.fullmatch(f) and f"packs/{f}" not in named:
            os.remove(os.path.join(folder.packs, f))
            log(f"deleted {f}")


def back(folder):
    current, value = folder.current()
    if not value or not value["before"]:
        raise Refused("there is no release before the one in service")
    before = value["before"]
    for stack in read_json(folder.path(before))["datasets"].values():
        for entry in stack:
            pack = Pack(folder.path(entry["file"]))
            if (pack.id, pack.len, pack.root) != (entry["id"], entry["len"], entry["root"]):
                raise Refused(f"{entry['file']} isn't the pack that {before} names")
    folder.switch(before, current)
    log(f"{before} is in service again, instead of {current}")


def main(args):
    if len(args) < 2 or args[1] not in ("publish", "back") or (args[1] == "back") != (len(args) == 2):
        sys.exit(__doc__)
    if args[1] == "back":
        return back(Folder(args[0]))
    if len(args) < 4 or not REGION.fullmatch(args[2]) or args[2] == "packs":
        sys.exit(__doc__)
    changes = {}
    for change in args[3:]:
        name, equals, path = change.partition("=")
        if not equals or not DATASET.fullmatch(name) or name in changes:
            raise Refused(f"not <dataset>=<pack file>, or twice: {change}")
        changes[name] = path
    publish(Folder(args[0]), args[2], changes)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (Refused, OSError) as error:
        sys.exit(f"ERROR: {error}. No other release was put into service")
