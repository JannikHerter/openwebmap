// scripts/data/offline-virtual.py: the offline regions' files as recipes (ADR 0018). Against a
// small routing archive and a small map made here: the recipe's file is byte for byte what
// build-offline.sh wrote before (Python's tarfile, the tiles taken out of the archive), the
// packed one unpacks into it, and the map has the tiles `pmtiles extract --bbox` takes (compared
// with the real tool where data/bin/pmtiles is installed).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../offline-virtual.py");
const PMTILES = resolve(import.meta.dirname, "../../../data/bin/pmtiles");
const BBOX = "5.7,49.4,6.6,50.2";

let dir = "";
const py = (code: string, ...args: string[]) =>
  execFileSync("python3", ["-I", "-c", code, ...args], { encoding: "utf8" });
const tool = (...args: string[]) =>
  execFileSync("python3", ["-I", SCRIPT, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

// the helpers of the script, for the tests' own Python
const LOAD = `
import importlib.util, sys
# Creating __pycache__ changes scripts/data while pnpm check records other tests.
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("ov", ${JSON.stringify(SCRIPT)})
ov = importlib.util.module_from_spec(spec); spec.loader.exec_module(ov)
`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-offline-virtual-"));
  mkdirSync(join(dir, ".sources"));
  // a routing archive like valhalla_build_extract's: index.bin, the region's tiles (one larger
  // than a gzip member, one with an exact number of blocks) and tiles elsewhere
  py(
    `${LOAD}
import io, random, tarfile
names = ov.wanted_tiles([float(v) for v in sys.argv[2].split(",")])
random.seed(7)
with tarfile.open(sys.argv[1], "w") as t:
    def add(name, data):
        m = tarfile.TarInfo(name); m.size = len(data); m.mtime = 1795192936.586812; m.mode = 0o644
        m.uname = m.gname = "ubuntu"; m.uid = m.gid = 1000
        t.addfile(m, io.BytesIO(data))
    add("index.bin", bytes(100))
    add("2/000/999/999.gph", b"elsewhere" * 50)
    for i, name in enumerate(reversed(names[::2])):
        size = [5 << 20, 1024, 3, 70_000][i % 4]
        add(name, bytes(random.getrandbits(4) for _ in range(size)))
`,
    join(dir, "valhalla_tiles.tar"),
    BBOX,
  );
  // a map like the basemap: zooms 0-7 of the whole world (21,845 tiles: leaf directories), the
  // same tile repeated in places (runs), clustered
  py(
    `${LOAD}
import struct
entries, data, seen = [], bytearray(), {}
for z in range(8):
    for x in range(1 << z):
        for y in range(1 << z):
            content = b"sea" if (x + y) % 5 == 0 else f"tile {z}/{x}/{y}".encode() * 3
            entries.append((ov.zxy_to_id(z, x, y), content))
entries.sort()
out = []
for tid, content in entries:
    if content in seen and out and out[-1][1] == seen[content] and out[-1][0] + out[-1][3] == tid:
        out[-1] = (out[-1][0], out[-1][1], out[-1][2], out[-1][3] + 1)
        continue
    if content not in seen:
        seen[content] = len(data); data += content
    out.append((tid, seen[content], len(content), 1))

def write_map(path, internal, meta, root, leaves, maxzoom=7):
    h = dict(root_offset=127, root_length=len(root), metadata_offset=127 + len(root), metadata_length=len(meta),
             leaf_offset=127 + len(root) + len(meta), leaf_length=len(leaves), data_length=len(data),
             addressed=len(entries), entries=len(out), contents=len(seen), clustered=1, internal=internal, tile_compression=2,
             tile_type=1, min_zoom=0, max_zoom=maxzoom, min_lon=-1800000000, min_lat=-850000000, max_lon=1800000000,
             max_lat=850000000, center_zoom=0, center_lon=0, center_lat=0)
    h["data_offset"] = h["leaf_offset"] + len(leaves)
    open(path, "wb").write(ov.write_header(h) + root + meta + leaves + data)

meta = b'{"name":"test"}'
write_map(sys.argv[1], 2, ov.gz(meta), *ov.build_directories(out, 16384 - ov.HEADER_LEN, 2))
# The same tiles in one uncompressed leaf, independent of the recipe's directory builder.
leaf = ov.encode_entries(out)
write_map(sys.argv[2], 1, meta, ov.encode_entries([(0, 0, len(leaf), 0)]), leaf)
# The world overview covers Luxembourg, but the only detailed tile is far away.
tid = ov.zxy_to_id(14, 1500, 7000)
entries.append((tid, b"sea"))
out.append((tid, seen[b"sea"], 3, 1))
write_map(sys.argv[3], 2, ov.gz(meta), *ov.build_directories(out, 16384 - ov.HEADER_LEN, 2), maxzoom=14)
`,
    join(dir, "basemap.pmtiles"),
    join(dir, "plain.pmtiles"),
    join(dir, "overview.pmtiles"),
  );
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Only stops a build-offline.sh that hangs: one takes seconds, on a busy machine half a minute
 * and more. A test here runs it up to a dozen times, so those have a limit of their own. */
const BUILD_LIMIT_MS = 120_000;

describe("offline-virtual.py", () => {
  it("selects exactly the tiles of a rectangle at every zoom, including runs across gaps", () => {
    // Independent enumeration at small zooms. A single shared payload spanning
    // the whole directory must still give precisely those tiles.
    py(`${LOAD}
import random
rng = random.Random(488)
for z in range(9):
    n = 1 << z
    for bbox in [[-180,-85,180,85], [0,0,0,0], [5.7,49.4,6.6,50.2]] + [
        [rng.uniform(-180,0),rng.uniform(-85,0),rng.uniform(0,180),rng.uniform(0,85)]
        for i in range(8)
    ]:
        low = rng.randint(0,z)
        west,south,east,north = bbox
        x,y = ov.lonlat_fraction(west,north,z)
        u,v = ov.lonlat_fraction(east,south,z)
        wanted = set()
        for level in range(low,z+1):
            step = 1 << (z-level)
            for a in range(int(x)//step,min(n-1,int(u))//step+1):
                for b in range(int(y)//step,min(n-1,int(v))//step+1):
                    wanted.add(ov.zxy_to_id(level,a,b))
        spans = ov.tile_ranges(bbox,low,z)
        assert all(a < b for a,b in zip(spans[1],spans[0][1:]))
        entries, _ = ov.relevant_entries(spans,z,[(0,12,53,ov.zoom_offset(z+1))])
        assert all((off,length)==(12,53) for _,off,length,_ in entries)
        assert [i for t,_,_,run in entries for i in range(t,t+run)] == sorted(wanted), (z,low,bbox)

# The selection stays compact even if a run describes billions of tiles.
last = ov.zoom_offset(17)
assert ov.tile_ranges([-180,-85.05112878,180,85.05112878],0,16) == ([0],[last])
`);
  });

  const GRAPH = () => join(dir, "valhalla_tiles.tar");
  /** The graph's packed store, made once (`source` names it, `store` packs it). */
  const packedStore = () => {
    const src = tool("source", GRAPH(), join(dir, ".sources"), "routing").trim();
    if (!existsSync(`${src}.packed.idx`)) tool("store", GRAPH(), src);
    return src;
  };

  it("links the maps under their size and time, once", () => {
    const link = () =>
      tool("source", join(dir, "basemap.pmtiles"), join(dir, ".sources"), "map").trim();
    const a = link();
    expect(link()).toBe(a);
    expect(a).toMatch(/\.sources\/map\.[0-9a-f]+\.pmtiles$/);
    expect(lstatSync(a).ino).toBe(lstatSync(join(dir, "basemap.pmtiles")).ino);
  });

  it("names the routing graph's store after it and leaves the graph where it is", () => {
    const src = packedStore();
    expect(src).toMatch(/\.sources\/routing\.[0-9a-f]+\.tar$/);
    expect(existsSync(src)).toBe(false);
    expect(packedStore()).toBe(src);
    // the same through a link to it, as packed-files.sh leaves one
    symlinkSync(GRAPH(), join(dir, "graph-link.tar"));
    expect(
      tool("source", join(dir, "graph-link.tar"), join(dir, ".sources"), "routing").trim(),
    ).toBe(src);
    // another graph with the same size and time (a transfer keeps them) gets a store of its own
    const other = readFileSync(GRAPH());
    // (a byte of a tile, right behind its header of 512 bytes)
    const at = other.toString("latin1").search(/2\/\d{3}\/\d{3}\/\d{3}\.gph/) + 512;
    other.writeUInt8((other.readUInt8(at) + 1) & 0xff, at);
    writeFileSync(join(dir, "other.tar"), other);
    execFileSync("touch", ["-r", GRAPH(), join(dir, "other.tar")]);
    const theirs = tool("source", join(dir, "other.tar"), join(dir, ".sources"), "routing").trim();
    expect(theirs).not.toBe(src);
    expect(theirs).toMatch(/\.sources\/routing\.[0-9a-f]+\.tar$/);
  });

  it("goes on with a store from before the fingerprints while the graph's link is there", () => {
    const store = join(dir, ".sources-old");
    const src = tool("source", GRAPH(), store, "routing").trim();
    tool("store", GRAPH(), src);
    const { fingerprint, ...old } = JSON.parse(readFileSync(`${src}.packed.idx`, "utf8"));
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
    writeFileSync(`${src}.packed.idx`, JSON.stringify(old));
    // whose store is it? without the link nobody knows
    expect(tool("source", GRAPH(), store, "routing").trim()).not.toBe(src);
    linkSync(GRAPH(), src);
    expect(tool("source", GRAPH(), store, "routing").trim()).toBe(src);
    // and from now on without it
    rmSync(src);
    expect(tool("source", GRAPH(), store, "routing").trim()).toBe(src);
  });

  it("makes a hard link of the symbolic link an OFFLINE_FILES=1 build left behind", () => {
    const store = join(dir, ".sources-files");
    const map = join(dir, "basemap.pmtiles");
    const args = ["-I", SCRIPT, "source", map, store, "map"];
    const env = { ...process.env, OFFLINE_FILES: "1" };
    const link = execFileSync("python3", args, { encoding: "utf8", env }).trim();
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    // a recipe names this path: the places container can't follow a link out of the folder
    expect(tool("source", map, store, "map").trim()).toBe(link);
    expect(lstatSync(link).isSymbolicLink()).toBe(false);
    expect(lstatSync(link).ino).toBe(lstatSync(map).ino);
  });

  it("links the map itself when it is given as a symbolic link", () => {
    symlinkSync(join(dir, "basemap.pmtiles"), join(dir, "map-link.pmtiles"));
    const link = tool("source", join(dir, "map-link.pmtiles"), join(dir, ".sources-l"), "map");
    expect(lstatSync(link.trim()).isSymbolicLink()).toBe(false);
    expect(lstatSync(link.trim()).ino).toBe(lstatSync(join(dir, "basemap.pmtiles")).ino);
  });

  it("describes the routing tar build-offline.sh wrote, byte for byte", () => {
    // build-offline.sh before ADR 0018: the wanted tiles out of the archive, in their order
    py(
      `${LOAD}
import tarfile
with tarfile.open(sys.argv[2] + ".part", "w") as tar, tarfile.open(sys.argv[1]) as src:
    members = {m.name: m for m in src if m.isfile()}
    for rel in ov.wanted_tiles([float(v) for v in sys.argv[3].split(",")]):
        member = members.get(rel)
        if member is not None:
            tar.addfile(member, src.extractfile(member))
import os; os.replace(sys.argv[2] + ".part", sys.argv[2])
`,
      GRAPH(),
      join(dir, "lu-before.routing.tar"),
      BBOX,
    );
    const recipe = join(dir, "lu-files.routing.tar.virtual");
    const tar = join(dir, "lu-files.routing.tar");
    tool("routing", GRAPH(), BBOX, recipe);
    tool("write", recipe, tar);
    expect(sha(tar)).toBe(sha(join(dir, "lu-before.routing.tar")));
    expect(Number(tool("size", recipe))).toBe(readFileSync(tar).length);
  });

  it("packs a tile piece by piece into the same bytes, and a cut tile not at all", () => {
    py(
      `${LOAD}
import io, os, tarfile, zlib
M = ov.MEMBER
sizes = [0, 1, 511, 512, M - 513, M - 512, M - 511, M, M + 1, 2 * M - 512, 2 * M - 1, 2 * M + 9]
path = sys.argv[1]
with tarfile.open(path, "w", format=tarfile.USTAR_FORMAT) as t:
    for i, n in enumerate(sizes):
        info = tarfile.TarInfo(f"{i}.gph")
        info.size = n
        t.addfile(info, io.BytesIO(bytes(j % 251 for j in range(1000)) * (n // 1000) + b"x" * (n % 1000)))
raw = open(path, "rb").read()
for m in ov.tar_members(path).values():
    start = m.offset_data - 512
    whole = raw[start : m.offset_data + (m.size + 511) // 512 * 512]
    want = b""
    for i in range(0, len(whole), M):
        c = zlib.compressobj(ov.LEVEL, zlib.DEFLATED, 31)
        want += c.compress(whole[i : i + M]) + c.flush()
    assert ov._pack((path, m)) == (m.name, len(whole), want), m.size

os.truncate(path, m.offset_data + M + 7)
try:
    ov._pack((path, m))
    raise AssertionError("packed a cut tile")
except OSError as e:
    assert "changed while it was packed" in str(e), e
`,
      join(dir, "sizes.tar"),
    );
  });

  it("drops of the graph only what packing itself brought into the page cache", () => {
    py(
      `${LOAD}
import io, mmap, os, tarfile
P = mmap.PAGESIZE
path = sys.argv[1]
with tarfile.open(path, "w", format=tarfile.USTAR_FORMAT) as t:
    for name, n in [("empty.gph", 0), ("tile.gph", 10 * P)]:
        info = tarfile.TarInfo(name)
        info.size = n
        t.addfile(info, io.BytesIO(b"x" * n))
empty, tile = ov.tar_members(path).values()
with open(path + ".sparse", "wb") as f:
    f.truncate(4 * P)
    f.seek(2 * P)
    f.write(b"x" * P)
with open(path + ".sparse", "rb") as f:
    # only the written page has ever been in the memory
    assert [b & 1 for b in ov.cached(f, 0, 4 * P)] == [0, 0, 1, 0]
    assert [b & 1 for b in ov.cached(f, 2 * P, 3 * P + 1)] == [1, 0]
dropped, ahead = [], []
def advise(fd, start, length, advice):
    if advice == os.POSIX_FADV_DONTNEED:
        dropped.append((start // P, length // P, start % P, length % P))
    elif advice == os.POSIX_FADV_RANDOM:
        ahead.append(length)
ov.os.posix_fadvise = advise
asked = []
def cached(f, start, end):
    asked.append((start, end))
    # the tile's data begins in page 0 and ends in page 10; pages 0, 4 and 5 were there
    return bytes([1, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0])
ov.cached = cached
ov._pack((path, empty))
assert not dropped and not asked, dropped
ov._pack((path, tile))
assert asked == [(0, tile.offset_data + 10 * P)], asked
assert dropped == [(1, 3, 0, 0), (6, 5, 0, 0)], dropped
assert ahead == [0], ahead
`,
      join(dir, "cached.tar"),
    );
  });

  it("lets only a few packed tiles wait, and writes them to the disk and out of the memory", () => {
    py(
      `${LOAD}
import os
from concurrent.futures import ThreadPoolExecutor
started = []
def work(i):
    started.append(i)
    return i
with ThreadPoolExecutor(2) as pool:
    results = ov.in_order(pool, work, range(50), 4)
    first = [next(results) for _ in range(3)]
    pool.submit(work, 99).result()
    assert max(i for i in started if i != 99) <= 5, started
    assert first + list(results) == list(range(50))

# the store itself: with threads, so that it runs with what is replaced here
calls, limits, in_order = [], [], ov.in_order
def limited(pool, function, jobs, ahead):
    limits.append(ahead)
    return in_order(pool, function, jobs, ahead)
ov.in_order = limited
ov.ProcessPoolExecutor = lambda workers, initializer: ThreadPoolExecutor(workers)
ov.passing = lambda f, start, length: ov.closing(open(os.devnull))
ov.os.fdatasync = lambda fd: calls.append(("disk", os.fstat(fd).st_size))
ov.os.posix_fadvise = lambda fd, start, length, advice: (
    advice == os.POSIX_FADV_DONTNEED and calls.append(("drop", start, length)))
ov.DROP = 1 << 10
os.environ["PACK_JOBS"] = "2"
ov.store(sys.argv[1], sys.argv[2])
assert limits == [4], limits
assert calls and calls[1::2] == [("drop", 0, 0)] * (len(calls) // 2), calls
sizes = [size for what, size in calls[::2]]
assert sizes == sorted(set(sizes)) and all(sizes), calls
`,
      GRAPH(),
      join(dir, "waiting"),
    );
  });

  it("leaves no worker behind when the build is killed", async () => {
    const code = `${LOAD}
import multiprocessing, time
multiprocessing.set_start_method("fork")
def block(job):
    print("packing", flush=True)
    time.sleep(300)
ov._pack = block
ov.store(sys.argv[1], sys.argv[2])
`;
    const args = ["-I", "-c", code, GRAPH(), join(dir, "killed")];
    const build = spawn("python3", args, { detached: true });
    try {
      // the workers have the same output: it ends when the last of them has
      const over = once(build, "close");
      let out = "";
      for await (const text of build.stdout) {
        out += text;
        if (out.includes("packing")) build.kill("SIGKILL");
      }
      await over;
      expect(out).toContain("packing");
      expect(build.signalCode).toBe("SIGKILL");
    } finally {
      try {
        process.kill(-(build.pid as number), "SIGKILL");
      } catch {
        // none is left
      }
    }
  });

  it("packs the graph once, and each region's packed file unpacks into its tar", () => {
    const src = packedStore();
    tool("routing", GRAPH(), BBOX, join(dir, "lu.routing.tar.virtual"));
    tool("write", join(dir, "lu.routing.tar.virtual"), join(dir, "lu.routing.tar"));
    const bytes = tool("packed", src, BBOX, join(dir, "lu.routing.tar.gz.virtual"));
    tool("write", join(dir, "lu.routing.tar.gz.virtual"), join(dir, "lu.routing.tar.gz"));
    const packed = readFileSync(join(dir, "lu.routing.tar.gz"));
    const tar = readFileSync(join(dir, "lu.routing.tar"));
    expect(Number(bytes)).toBe(tar.length);
    expect(gunzipSync(packed).equals(tar)).toBe(true);
    // gzip members, none of more than 4 MiB of the tar (the app goes on from a member's end)
    const sizes = py(
      `
import sys, zlib
data, at, sizes = open(sys.argv[1], "rb").read(), 0, []
while at < len(data):
    d = zlib.decompressobj(31)
    sizes.append(len(d.decompress(data[at:])))
    at = len(data) - len(d.unused_data)
print(max(sizes), len(sizes))
`,
      join(dir, "lu.routing.tar.gz"),
    )
      .trim()
      .split(" ")
      .map(Number);
    expect(sizes[0]).toBeLessThanOrEqual(4 << 20);
    expect(sizes[1]).toBeGreaterThan(3);
  });

  it("refuses to describe a file from an archive that changed", () => {
    writeFileSync(join(dir, "copy.tar"), readFileSync(GRAPH()));
    tool("routing", join(dir, "copy.tar"), BBOX, join(dir, "copy.routing.tar.virtual"));
    writeFileSync(join(dir, "copy.tar"), Buffer.concat([readFileSync(GRAPH()), Buffer.alloc(512)]));
    expect(() =>
      tool("write", join(dir, "copy.routing.tar.virtual"), join(dir, "copy.routing.tar")),
    ).toThrow(/changed/);
  });

  const MAP_BOX = "5.7,47.4,16.6,55.2";
  const entries = (path: string) =>
    JSON.parse(
      py(
        `${LOAD}
import gzip, json
f = open(sys.argv[1], "rb"); h = ov.read_header(f.read(127))
assert h["root_offset"] + h["root_length"] <= 16384
def rd(o, n):
    assert 0 <= o <= o + n <= h["data_offset"] + h["data_length"]
    f.seek(o); return f.read(n)
meta = rd(h["metadata_offset"], h["metadata_length"])
if h["internal"] == 2:
    meta = gzip.decompress(meta)
out = []
for e in ov.decode_entries(rd(h["root_offset"], h["root_length"]), h["internal"]):
    for t in (ov.decode_entries(rd(h["leaf_offset"] + e[1], e[2]), h["internal"]) if e[3] == 0 else [e]):
        out.append([t[0], t[3], rd(h["data_offset"] + t[1], t[2]).decode()])
h = {k: v for k, v in h.items() if k not in ("root_length", "leaf_offset", "leaf_length", "data_offset", "metadata_offset")}
print(json.dumps({"header": h, "metadata": json.loads(meta), "tiles": out}))
`,
        path,
      ),
    ) as {
      header: Record<string, number>;
      metadata: unknown;
      tiles: Array<[number, number, string]>;
    };

  it.each([0, 6])("keeps uncompressed directories and metadata up to zoom %i", (zoom) => {
    // At zoom 0 the tile is in the root. At zoom 6 the world's entries need leaves.
    const path = join(dir, `plain-${zoom}.pmtiles`);
    tool("map", join(dir, "plain.pmtiles"), "-180,-85,180,85", String(zoom), `${path}.virtual`);
    tool("write", `${path}.virtual`, path);
    const ours = entries(path);
    expect(ours.header.internal).toBe(1);
    expect(ours.metadata).toEqual({ name: "test" });
    expect(ours.tiles[0]?.[2]).toBe("sea");
    expect(ours.tiles.reduce((count, [, run]) => count + run, 0)).toBe((4 ** (zoom + 1) - 1) / 3);
  });

  it("cuts the map: the box's tiles and their parents", () => {
    tool("map", join(dir, "basemap.pmtiles"), MAP_BOX, "6", join(dir, "de.pmtiles.virtual"));
    tool("write", join(dir, "de.pmtiles.virtual"), join(dir, "de.pmtiles"));
    const ours = entries(join(dir, "de.pmtiles"));
    expect(ours.header.internal).toBe(2);
    expect(ours.metadata).toEqual({ name: "test" });
    // zoom 6: x 33-38, y 20-22 (the box's tiles); every tile up to zoom 6 there, and its parents
    expect(ours.header.max_zoom).toBe(6);
    expect(ours.tiles.some(([, , t]) => t === "tile 6/33/20".repeat(3))).toBe(true);
    expect(ours.tiles.some(([, , t]) => t === "tile 6/39/20".repeat(3))).toBe(false);
    expect(ours.tiles.some(([, , t]) => t === "tile 1/1/0".repeat(3))).toBe(true);
  });

  it("refuses a region without tiles or without a usable zoom", () => {
    const file = join(dir, "limited.pmtiles");
    const output = join(dir, "empty.virtual");
    const source = readFileSync(join(dir, "basemap.pmtiles"));
    source[100] = 4;
    writeFileSync(file, source);
    expect(() => tool("map", file, BBOX, "3", output)).toThrow(/map starts at z4/);
    expect(() => tool("map", file, "-40,55,40,-55", "5", output)).toThrow(/no map tiles/);
    expect(existsSync(output)).toBe(false);
    // A region can have no points of the optional layer even with a valid basemap.
    const sparse = join(dir, "sparse.pmtiles");
    tool("pois", file, BBOX, "7", `${sparse}.virtual`);
    tool("write", `${sparse}.virtual`, sparse);
    const elsewhere = "-158,21,-157,22";
    expect(() => tool("map", sparse, elsewhere, "7", output)).toThrow(/no map tiles/);
    expect(tool("pois", sparse, elsewhere, "7", output)).toContain("no extra POI tiles");
    expect(existsSync(output)).toBe(false);
  });

  it("requires local roads and full map detail, including where the overview extends further", () => {
    const output = join(dir, "partial.virtual");
    const roads = join(dir, "motorways.tar");
    py(
      `${LOAD}
import io, tarfile
with tarfile.open(sys.argv[1], "w") as t:
    m = tarfile.TarInfo(ov.wanted_tiles(list(map(float, sys.argv[2].split(","))))[0])
    m.size = 5
    t.addfile(m, io.BytesIO(b"roads"))
`,
      roads,
      BBOX,
    );
    expect(() => tool("routing", roads, BBOX, output)).toThrow(/no local routing tiles/);
    const overview = join(dir, "overview.pmtiles");
    expect(() => tool("map", overview, BBOX, "14", output)).toThrow(/last zoom is 7/);
    const truncated = join(dir, "short.pmtiles");
    writeFileSync(truncated, readFileSync(join(dir, "basemap.pmtiles")).subarray(0, -50));
    expect(() => tool("map", truncated, "-180,-85,180,85", "7", output)).toThrow(/ends before/);
    expect(existsSync(output)).toBe(false);
    tool("pois", overview, BBOX, "14", output);
    const optional = join(dir, "optional.pmtiles");
    tool("write", output, optional);
    expect(entries(optional).header.max_zoom).toBe(7);
  });

  it("keeps the previous catalogue if the host cuts incomplete or mismatched search data", () => {
    const root = join(dir, "host");
    const out = join(root, "data/tiles/offline");
    mkdirSync(join(root, "data/geocoder/index"), { recursive: true });
    writeFileSync(join(root, "data/geocoder/index/meta.json"), "{}");
    // Stub only the geocoder container. Use the real map, tar and catalogue builders.
    writeFileSync(
      join(root, "docker"),
      `#!/bin/bash
set -eu
while [[ "$1" != offline ]]; do shift; done
python3 -I - "data/tiles/offline/$(basename "$9")" "$5" "$7" "$MODE" <<'PY'
import json, sqlite3, sys, zlib
file, box, rid, mode = sys.argv[1:]
db = sqlite3.connect(file)
db.execute("CREATE TABLE meta(k, v)")
meta = {"format": "1" if mode == "old" else "2", "region": rid if mode != "wrong" else "elsewhere",
        "bbox": json.dumps(list(map(float, box.split(",")))), "docs": "1", "word_block": "16", "doc_block": "16"}
db.executemany("INSERT INTO meta VALUES (?,?)", meta.items())
for name in "rec doc hn part pc nw npx cw cpx wl rev tri".split():
    db.execute(f"CREATE TABLE {name}(i,z,b,id,j,s,w,k,n,p,c,d,t)")
db.execute("INSERT INTO rec(i,z) VALUES (0,?)", [zlib.compress(bytes(16))])
if mode != "missing":
    db.execute("INSERT INTO doc(b,z) VALUES (0,?)", [zlib.compress(b'{}\\n')])
db.commit()
if mode == "swap":
    open("data/geocoder/index/meta.json","w").write('{"new":true}')
PY
`,
      { mode: 0o755 },
    );
    const build = (mode: string, searchOnly = false, texts = "0") =>
      spawnSync("bash", [join(import.meta.dirname, "../build-offline.sh"), "luxembourg"], {
        env: {
          PATH: `${root}:${process.env.PATH}`,
          GEOCODER_IMAGE: "test",
          PACK_JOBS: "1",
          OFFLINE_WIKI: texts,
          OFFLINE_ROOT: root,
          BASEMAP: join(dir, "basemap.pmtiles"),
          POIS: join(dir, "basemap.pmtiles"),
          VALHALLA_TILES_TAR: join(dir, "valhalla_tiles.tar"),
          MODE: mode,
          SEARCH_ONLY: searchOnly ? "1" : "0",
        },
        encoding: "utf8",
        timeout: BUILD_LIMIT_MS,
      });
    const first = build("good");
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const catalog = join(out, "regions.json");
    const saved = readFileSync(catalog, "utf8");
    const entry = JSON.parse(saved).regions[0];
    expect(entry.searchFormat).toBe(2);
    const routing = join(out, `luxembourg.${entry.built}.routing.tar`);
    expect(existsSync(`${routing}.virtual`)).toBe(false);
    expect(Number(tool("size", `${routing}.gz.virtual`))).toBe(entry.routingGzBytes);
    tool("write", `${routing}.gz.virtual`, join(root, "download.gz"));
    expect(gunzipSync(readFileSync(join(root, "download.gz"))).length).toBe(entry.routingBytes);
    const pois = join(out, `luxembourg.${entry.built}.pois.pmtiles.virtual`);
    expect(entry.poisBytes).toBeGreaterThan(0);
    expect(Number(tool("size", pois))).toBe(entry.poisBytes);
    const search = join(out, `luxembourg.${entry.built}.search.sqlite`);
    const hash = sha(search);
    for (const [mode, error] of [
      ["old", "format-2 search index"],
      ["wrong", "format-2 search index"],
      ["swap", "index changed"],
      ["missing", "format-2 search index"],
    ] as const) {
      const failed = build(mode);
      expect(failed.status).not.toBe(0);
      expect(failed.stderr).toContain(error);
      expect(readFileSync(catalog, "utf8")).toEqual(saved);
      expect(sha(search)).toBe(hash);
      expect(existsSync(pois)).toBe(true);
    }
    // Older runs could leave an invalid file before advertising its size.
    // The failed retry must leave it unlisted, the next good one must recover.
    delete entry.searchBytes;
    delete entry.searchFormat;
    writeFileSync(catalog, JSON.stringify({ regions: [entry] }));
    writeFileSync(search, "damaged orphan");
    expect(build("missing", true).status).not.toBe(0);
    expect(JSON.parse(readFileSync(catalog, "utf8")).regions[0].searchBytes).toBeUndefined();
    const retry = build("good", true);
    expect(retry.status, retry.stderr).toBe(0);
    expect(JSON.parse(readFileSync(catalog, "utf8")).regions[0].searchFormat).toBe(2);
    expect(sha(search)).toBe(hash);
    // OFFLINE_WIKI: a cache that isn't there or a slip stops the run before it cuts anything
    expect(build("good", false, "cached").stderr).toContain("no data/offline-wiki/cache.sqlite");
    expect(build("good", false, "cache").stderr).toContain("OFFLINE_WIKI is 1, cached or 0");
    expect(sha(search)).toBe(hash);
    mkdirSync(join(root, "data/offline-wiki"));
    execFileSync("python3", [
      "-I",
      "-c",
      'import runpy, sys; runpy.run_path(sys.argv[1])["open_cache"](sys.argv[2]).close()',
      join(import.meta.dirname, "../offline-wiki-texts.py"),
      join(root, "data/offline-wiki/cache.sqlite"),
    ]);
    const cached = build("good", false, "cached");
    expect(cached.status, cached.stderr).toBe(0);
    expect(cached.stderr).toContain("places with a text");
    // the region people have now would lose its texts: not published
    const now = readFileSync(catalog, "utf8");
    py(
      "import sqlite3, sys; d = sqlite3.connect(sys.argv[1]); d.execute(\"UPDATE meta SET v = 10 WHERE k = 'wiki_texts'\"); d.commit()",
      join(out, `luxembourg.${JSON.parse(now).regions[0].built}.search.sqlite`),
    );
    const fewer = build("good", false, "cached");
    expect(fewer.status).not.toBe(0);
    expect(fewer.stderr).toContain("0 texts, the region the app offers now has 10");
    expect(readFileSync(catalog, "utf8")).toBe(now);
  }, 600_000);

  it("lists each region when it is built and removes its older files then", () => {
    const root = join(dir, "one-by-one");
    const out = join(root, "data/tiles/offline");
    mkdirSync(join(root, "data/geocoder/index"), { recursive: true });
    writeFileSync(join(root, "data/geocoder/index/meta.json"), "{}");
    // the geocoder's container; before the second region it notes what is on the disk
    writeFileSync(
      join(root, "docker"),
      `#!/bin/bash
set -eu
while [[ "$1" != offline ]]; do shift; done
if [[ $7 == two ]]; then ls data/tiles/offline >before-two; [[ -z $FAIL ]] || exit 1; fi
python3 -I - "data/tiles/offline/$(basename "$9")" "$5" "$7" <<'PY'
import json, sqlite3, sys, zlib
file, box, rid = sys.argv[1:]
db = sqlite3.connect(file)
db.execute("CREATE TABLE meta(k, v)")
meta = {"format": "2", "region": rid, "bbox": json.dumps(list(map(float, box.split(",")))), "docs": "1", "word_block": "16", "doc_block": "16"}
db.executemany("INSERT INTO meta VALUES (?,?)", meta.items())
for name in "rec doc hn part pc nw npx cw cpx wl rev tri".split():
    db.execute(f"CREATE TABLE {name}(i,z,b,id,j,s,w,k,n,p,c,d,t)")
db.execute("INSERT INTO rec(i,z) VALUES (0,?)", [zlib.compress(bytes(16))])
db.execute("INSERT INTO doc(b,z) VALUES (0,?)", [zlib.compress(b'{}\\n')])
db.commit()
PY
`,
      { mode: 0o755 },
    );
    const build = (env: Record<string, string> = {}) =>
      spawnSync("bash", [join(import.meta.dirname, "../build-offline.sh"), "luxembourg", "two"], {
        env: {
          PATH: `${root}:${process.env.PATH}`,
          GEOCODER_IMAGE: "test",
          OFFLINE_WIKI: "0",
          OFFLINE_ROOT: root,
          REGION: `two\tTwo\t${BBOX}`,
          BASEMAP: join(dir, "basemap.pmtiles"),
          VALHALLA_TILES_TAR: join(dir, "valhalla_tiles.tar"),
          FAIL: "",
          ...env,
        },
        encoding: "utf8",
        timeout: BUILD_LIMIT_MS,
      });
    const listed = () =>
      JSON.parse(readFileSync(join(out, "regions.json"), "utf8")).regions as {
        id: string;
        built: string;
      }[];
    const files = (list: string[], id: string) => list.filter((f) => f.startsWith(`${id}.`));
    const first = build();
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const [lux, two] = listed();
    expect([lux?.id, two?.id]).toEqual(["luxembourg", "two"]);
    const complete = files(readdirSync(out), "luxembourg").length;

    // the second region fails: the first is new, the second as it was, both with all their files
    const cut = build({ FAIL: "1" });
    expect(cut.status).not.toBe(0);
    const after = listed();
    expect(after.map((r) => r.id)).toEqual(["luxembourg", "two"]);
    expect(after[0]?.built).not.toBe(lux?.built);
    expect(after[1]).toEqual(two);
    // the first one's older files were gone before the second one's were cut
    const then = files(readFileSync(join(root, "before-two"), "utf8").split("\n"), "luxembourg");
    expect(then).toHaveLength(complete);
    expect(then.every((f) => f.startsWith(`luxembourg.${after[0]?.built}.`))).toBe(true);
    expect(existsSync(join(out, `two.${two?.built}.search.sqlite`))).toBe(true);

    // a list that got lost: the regions not built yet are in the next one all the same
    rmSync(join(out, "regions.json"));
    expect(build({ FAIL: "1" }).status).not.toBe(0);
    after[0] = listed()[0] as (typeof after)[0];
    expect(listed()[1]).toEqual(two);

    // the same with a damaged build of the other one: the run goes on to build it anew
    rmSync(join(out, "regions.json"));
    writeFileSync(join(out, `two.${two?.built}.search.sqlite`), "damaged");
    expect(build().status).toBe(0);
    after.splice(0, 2, ...listed());
    expect(after.map((r) => r.id)).toEqual(["luxembourg", "two"]);

    // no room: nothing is cut, the list stays
    const full = build({ DISK_MARGIN_GB: "9999999" });
    expect(full.status).not.toBe(0);
    expect(full.stderr).toContain("not enough disk for luxembourg");
    expect(listed()).toEqual(after);

    const again = build({ DISK_MARGIN_GB: "0" });
    expect(again.status, again.stdout + again.stderr).toBe(0);
    expect(files(readdirSync(out), "two")).toHaveLength(complete);
    expect(files(readdirSync(out), "luxembourg")).toHaveLength(complete);

    // back to a map from before the islands: theirs leaves the list, with its files and the archive
    // only they read (an extra one stays, as above)
    const list = JSON.parse(readFileSync(join(out, "regions.json"), "utf8"));
    const like = list.regions.find((r: { id: string }) => r.id === "two");
    writeFileSync(
      join(out, "regions.json"),
      JSON.stringify({ regions: [...list.regions, { ...like, id: "madeira" }] }),
    );
    for (const f of files(readdirSync(out), "two")) {
      const content = readFileSync(join(out, f));
      const recipe = f.endsWith(".pmtiles.virtual");
      writeFileSync(
        join(out, f.replace(/^two/, "madeira")),
        recipe
          ? content
              .toString("latin1")
              .replace(/\.sources\/[^"]+\.pmtiles/, ".sources/newer.pmtiles")
          : content,
        recipe ? "latin1" : undefined,
      );
    }
    writeFileSync(join(out, ".sources/newer.pmtiles"), "the newer map");
    const back = build({ REGION_ISLANDS: "" });
    expect(back.status, back.stdout + back.stderr).toBe(0);
    expect(listed().map((r) => r.id)).toEqual(["luxembourg", "two"]);
    expect(files(readdirSync(out), "madeira")).toEqual([]);
    expect(existsSync(join(out, ".sources/newer.pmtiles"))).toBe(false);

    // a region whose files somebody deleted leaves the list with the next run of another one
    for (const f of files(readdirSync(out), "two")) rmSync(join(out, f));
    const without = build({ REGION: "", OFFLINE_FILES: "1", PACK_JOBS: "1" });
    expect(without.status, without.stdout + without.stderr).toBe(0);
    expect(listed().map((r) => r.id)).toEqual(["luxembourg"]);
    const tar = join(out, `luxembourg.${listed()[0]?.built}.routing.tar`);
    expect(existsSync(tar)).toBe(false);
    const download = readFileSync(`${tar}.gz`);
    expect(listed()[0]).toMatchObject({
      routingBytes: gunzipSync(download).length,
      routingGzBytes: download.length,
    });
  }, 600_000);

  it("takes the search files of a release, only whole ones of the index that is live here", () => {
    const root = join(dir, "taking");
    const out = join(root, "data/tiles/offline");
    const release = join(root, "release");
    mkdirSync(join(root, "data/geocoder/index"), { recursive: true });
    mkdirSync(release);
    const live = (built: string) =>
      writeFileSync(join(root, "data/geocoder/index/meta.json"), JSON.stringify({ built }));
    live("7");
    // nothing may be cut
    writeFileSync(join(root, "docker"), '#!/bin/bash\necho "$*" >cut-here\nexit 1\n', {
      mode: 0o755,
    });
    // each file's first connection drops half way
    const curl = execFileSync("bash", ["-c", "command -v curl"], { encoding: "utf8" }).trim();
    writeFileSync(
      join(root, "curl"),
      `#!/bin/bash
while [[ $1 != -o ]]; do args+=("$1"); shift; done
[[ " \${args[*]} " == *" -C - "* ]] && echo "$(stat -c %s "$2" 2>/dev/null || echo 0)" >>downloads
if [[ ! -e $2 ]]; then head -c 1000 "\${3#file://}" >"$2"; exit 18; fi
exec ${curl} "\${args[@]}" "$@"
`,
      { mode: 0o755 },
    );
    const file = join(release, "two.search.sqlite");
    py(
      `import json, sqlite3, sys, zlib
db = sqlite3.connect(sys.argv[1])
db.execute("CREATE TABLE meta(k, v)")
box = json.dumps(list(map(float, sys.argv[2].split(","))))
db.executemany("INSERT INTO meta VALUES (?,?)", {"format": "2", "region": "two", "bbox": box, "docs": "1", "word_block": "16", "doc_block": "16"}.items())
for name in "rec doc hn part pc nw npx cw cpx wl rev tri".split():
    db.execute(f"CREATE TABLE {name}(i,z,b,id,j,s,w,k,n,p,c,d,t)")
db.execute("INSERT INTO rec(i,z) VALUES (0,?)", [zlib.compress(bytes(16))])
db.execute("INSERT INTO doc(b,z) VALUES (0,?)", [zlib.compress(b'{}')])
db.commit()
`,
      file,
      BBOX,
    );
    const entry = {
      id: "two",
      bbox: BBOX.split(",").map(Number),
      size: readFileSync(file).length,
      sha256: sha(file),
    };
    const offer = (change: object = {}, list: object = {}) =>
      writeFileSync(
        join(release, "offline-search.json"),
        JSON.stringify({ format: 1, index: "7", regions: [{ ...entry, ...change }], ...list }),
      );
    const build = (env: Record<string, string> = {}, region = "two") =>
      spawnSync("bash", [join(import.meta.dirname, "../build-offline.sh"), region], {
        env: {
          PATH: `${root}:${process.env.PATH}`,
          OFFLINE_SEARCH: `file://${release}`,
          OFFLINE_ROOT: root,
          REGION: `two\tTwo\t${BBOX}`,
          BASEMAP: join(dir, "basemap.pmtiles"),
          VALHALLA_TILES_TAR: join(dir, "valhalla_tiles.tar"),
          PACK_JOBS: "1",
          RETRY_S: "0",
          ...env,
        },
        encoding: "utf8",
        timeout: 60_000,
      });
    const refused = (error: string, env: Record<string, string> = {}) => {
      const r = build(env);
      expect(r.status, r.stdout).not.toBe(0);
      expect(r.stderr).toContain(error);
    };

    // before any work: the graph isn't packed for nothing
    refused(`file://${release} can't be read`);
    offer({}, { index: "8" });
    refused("are of the search index 8, live is 7");
    expect(existsSync(join(out, ".sources"))).toBe(false);
    offer();
    const first = build();
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const catalog = readFileSync(join(out, "regions.json"), "utf8");
    const [listed] = JSON.parse(catalog).regions;
    expect(listed.searchBytes).toBe(entry.size);
    const taken = join(out, `two.${listed.built}.search.sqlite`);
    expect(sha(taken)).toBe(entry.sha256);
    expect(readFileSync(join(root, "downloads"), "utf8")).toBe("0\n1000\n");

    // whole, but no search file
    const other = readFileSync(file);
    writeFileSync(file, "x".repeat(2000));
    offer({ size: 2000, sha256: sha(file) });
    refused("format-2 search index");
    writeFileSync(file, other);

    for (const id of ["tow", "tw."]) {
      expect(build({}, id).stderr).toContain(`no such region: ${id}`);
    }
    offer({ bbox: [1, 2, 3, 4] });
    refused("two: cut with another box");
    offer({}, { regions: [] });
    refused("two: missing");
    offer({ sha256: "0".repeat(64) });
    refused("differs from its checksum");
    offer();
    refused("not enough disk for two", { DISK_MARGIN_GB: "9999999" });
    refused("not with OFFLINE_SEARCH", { SEARCH_ONLY: "1" });
    expect(readFileSync(join(out, "regions.json"), "utf8")).toBe(catalog);
    expect(sha(taken)).toBe(entry.sha256);
    expect(existsSync(join(root, "cut-here"))).toBe(false);

    // on a serving box nothing is cut by accident, and with a limit when it is asked for
    mkdirSync(join(root, "infra"));
    writeFileSync(join(root, "infra/.env"), "OWM_IMAGES=ghcr.io/x\nOWM_VERSION=1\n");
    const unset = spawnSync("bash", [join(import.meta.dirname, "../build-offline.sh"), "two"], {
      env: { PATH: `${root}:${process.env.PATH}`, OFFLINE_ROOT: root },
      encoding: "utf8",
    });
    expect(unset.status).not.toBe(0);
    expect(unset.stderr).toContain("OFFLINE_SEARCH says where the search files come from");
    expect(existsSync(join(root, "cut-here"))).toBe(false);
    expect(build({ OFFLINE_SEARCH: "", OFFLINE_WIKI: "0" }).status).not.toBe(0);
    expect(readFileSync(join(root, "cut-here"), "utf8")).toMatch(
      /--memory 2g .*ghcr\.io\/x\/geocoder:1 offline /,
    );
    expect(readFileSync(join(out, "regions.json"), "utf8")).toBe(catalog);
  }, 180_000);

  // (shown as skipped where the pmtiles tool isn't installed; CI's check job installs it)
  it.skipIf(!existsSync(PMTILES))("cuts the map as pmtiles extract does, same bytes", () => {
    execFileSync(
      PMTILES,
      [
        "extract",
        join(dir, "basemap.pmtiles"),
        join(dir, "de-go.pmtiles"),
        `--bbox=${MAP_BOX}`,
        "--maxzoom=6",
      ],
      {
        stdio: "ignore",
      },
    );
    expect(entries(join(dir, "de.pmtiles"))).toEqual(entries(join(dir, "de-go.pmtiles")));
  });
});
