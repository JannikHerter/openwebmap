// scripts/data/offline-virtual.py: the offline regions' files as recipes (ADR 0018). Against a
// small routing archive and a small map made here: the recipe's file is byte for byte what
// build-offline.sh wrote before (Python's tarfile, the tiles taken out of the archive), the
// packed one unpacks into it, and the map has the tiles `pmtiles extract --bbox` takes (compared
// with the real tool where data/bin/pmtiles is installed).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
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
spec = importlib.util.spec_from_file_location("ov", ${JSON.stringify(SCRIPT)})
ov = importlib.util.module_from_spec(spec); spec.loader.exec_module(ov)
`;

// Building both archives can take over 10 s under load. The scripts project's testTimeout
// doesn't apply to hooks, so give this setup the same minute.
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

def write_map(path, internal, meta, root, leaves):
    h = dict(root_offset=127, root_length=len(root), metadata_offset=127 + len(root), metadata_length=len(meta),
             leaf_offset=127 + len(root) + len(meta), leaf_length=len(leaves), data_length=len(data),
             addressed=len(entries), entries=len(out), contents=len(seen), clustered=1, internal=internal, tile_compression=2,
             tile_type=1, min_zoom=0, max_zoom=7, min_lon=-1800000000, min_lat=-850000000, max_lon=1800000000,
             max_lat=850000000, center_zoom=0, center_lon=0, center_lat=0)
    h["data_offset"] = h["leaf_offset"] + len(leaves)
    open(path, "wb").write(ov.write_header(h) + root + meta + leaves + data)

meta = b'{"name":"test"}'
write_map(sys.argv[1], 2, ov.gz(meta), *ov.build_directories(out, 16384 - ov.HEADER_LEN, 2))
# The same tiles in one uncompressed leaf, independent of the recipe's directory builder.
leaf = ov.encode_entries(out)
write_map(sys.argv[2], 1, meta, ov.encode_entries([(0, 0, len(leaf), 0)]), leaf)
`,
    join(dir, "basemap.pmtiles"),
    join(dir, "plain.pmtiles"),
  );
}, 60_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("offline-virtual.py", () => {
  it("links the main archives under their size and time, once", () => {
    const a = tool(
      "source",
      join(dir, "valhalla_tiles.tar"),
      join(dir, ".sources"),
      "routing",
    ).trim();
    const b = tool(
      "source",
      join(dir, "valhalla_tiles.tar"),
      join(dir, ".sources"),
      "routing",
    ).trim();
    expect(a).toBe(b);
    expect(a).toMatch(/\.sources\/routing\.[0-9a-f]+\.tar$/);
    expect(sha(a)).toBe(sha(join(dir, "valhalla_tiles.tar")));
  });

  it("makes a hard link of the symbolic link an OFFLINE_FILES=1 build left behind", () => {
    const store = join(dir, ".sources-files");
    const args = ["-I", SCRIPT, "source", join(dir, "valhalla_tiles.tar"), store, "routing"];
    const env = { ...process.env, OFFLINE_FILES: "1" };
    const link = execFileSync("python3", args, { encoding: "utf8", env }).trim();
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    // a recipe names this path: the places container can't follow a link out of the folder
    expect(tool("source", join(dir, "valhalla_tiles.tar"), store, "routing").trim()).toBe(link);
    expect(lstatSync(link).isSymbolicLink()).toBe(false);
    expect(lstatSync(link).ino).toBe(lstatSync(join(dir, "valhalla_tiles.tar")).ino);
  });

  it("links the archive itself when it is given as a symbolic link", () => {
    symlinkSync(join(dir, "valhalla_tiles.tar"), join(dir, "graph-link.tar"));
    const link = tool("source", join(dir, "graph-link.tar"), join(dir, ".sources-l"), "routing");
    expect(lstatSync(link.trim()).isSymbolicLink()).toBe(false);
    expect(lstatSync(link.trim()).ino).toBe(lstatSync(join(dir, "valhalla_tiles.tar")).ino);
  });

  it("describes the routing tar build-offline.sh wrote, byte for byte", () => {
    const src = tool(
      "source",
      join(dir, "valhalla_tiles.tar"),
      join(dir, ".sources"),
      "routing",
    ).trim();
    tool("routing", src, BBOX, join(dir, "lu.routing.tar.virtual"));
    tool("write", join(dir, "lu.routing.tar.virtual"), join(dir, "lu.routing.tar"));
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
      join(dir, "valhalla_tiles.tar"),
      join(dir, "lu-before.routing.tar"),
      BBOX,
    );
    expect(sha(join(dir, "lu.routing.tar"))).toBe(sha(join(dir, "lu-before.routing.tar")));
    expect(tool("size", join(dir, "lu.routing.tar.virtual")).trim()).toBe(
      String(readFileSync(join(dir, "lu.routing.tar")).length),
    );
  });

  it("packs the graph once, and each region's packed file unpacks into its tar", () => {
    const src = tool(
      "source",
      join(dir, "valhalla_tiles.tar"),
      join(dir, ".sources"),
      "routing",
    ).trim();
    tool("store", src);
    tool(
      "packed",
      src,
      join(dir, "lu.routing.tar.virtual"),
      join(dir, "lu.routing.tar.gz.virtual"),
    );
    tool("write", join(dir, "lu.routing.tar.gz.virtual"), join(dir, "lu.routing.tar.gz"));
    const packed = readFileSync(join(dir, "lu.routing.tar.gz"));
    const tar = readFileSync(join(dir, "lu.routing.tar"));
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
    const src = tool(
      "source",
      join(dir, "valhalla_tiles.tar"),
      join(dir, ".sources"),
      "routing",
    ).trim();
    writeFileSync(join(dir, "copy.tar"), readFileSync(src));
    tool("routing", join(dir, "copy.tar"), BBOX, join(dir, "copy.routing.tar.virtual"));
    writeFileSync(join(dir, "copy.tar"), Buffer.concat([readFileSync(src), Buffer.alloc(512)]));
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
