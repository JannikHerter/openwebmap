// The area around a route (src/offline-corridor.ts): against a small routing archive and map
// made with scripts/data/offline-virtual.py. For a rectangle of cells the files are those the
// script makes for the box inside them: the packed routing tiles unpack into its tar, the map
// has its entries and tiles' bytes (with the cells' box as its bounds).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type CorridorInfo,
  cellAt,
  cellsName,
  OfflineCorridors,
  type PackedIndex,
  parseCells,
  routingTiles,
} from "../src/offline-corridor.ts";
import { OfflineFiles, type Recipe } from "../src/offline-files.ts";
import { createApp } from "../src/server.ts";

const SCRIPT = resolve(import.meta.dirname, "../../../scripts/data/offline-virtual.py");
// inside the cells 5.75–6.5 E, 49.5–50.25 N (a box on their edges would take the next ones too)
const BBOX = "5.76,49.51,6.49,50.24";
const CELLS: number[] = [];
for (let lon = 5.76; lon < 6.5; lon += 0.25)
  for (let lat = 49.51; lat < 50.25; lat += 0.25) CELLS.push(cellAt(lon, lat));
const NAME = cellsName(CELLS);

let dir = "";
const py = (code: string, ...args: string[]) =>
  execFileSync("python3", ["-I", "-c", code, ...args], { encoding: "utf8" });
const tool = (...args: string[]) =>
  execFileSync("python3", ["-I", SCRIPT, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const LOAD = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("ov", ${JSON.stringify(SCRIPT)})
ov = importlib.util.module_from_spec(spec); spec.loader.exec_module(ov)
`;

/** The file a recipe makes, read from its sources (paths relative to `dir`). */
function assemble(recipe: Recipe): Buffer {
  const files = recipe.sources.map((s) => readFileSync(join(dir, s.path)));
  const out: Buffer[] = [];
  for (let i = 0; i < recipe.parts.length; i += 3) {
    const [s, off, n] = recipe.parts.slice(i, i + 3) as [number, number, number];
    out.push(
      s === -1
        ? recipe.own.subarray(off, off + n)
        : s === -2
          ? Buffer.alloc(n)
          : (files[s] as Buffer).subarray(off, off + n),
    );
  }
  return Buffer.concat(out);
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-offline-corridor-"));
  mkdirSync(join(dir, ".sources"));
  // a routing archive: the box's tiles (and so the cells'), some missing, one elsewhere
  py(
    `${LOAD}
import io, random, tarfile
names = ov.wanted_tiles([float(v) for v in sys.argv[2].split(",")])
random.seed(7)
with tarfile.open(sys.argv[1], "w") as t:
    def add(name, data):
        m = tarfile.TarInfo(name); m.size = len(data); m.mtime = 1795192936; m.mode = 0o644
        t.addfile(m, io.BytesIO(data))
    add("index.bin", bytes(100))
    add("2/000/999/999.gph", b"elsewhere" * 50)
    for i, name in enumerate(names):
        if i % 5 == 3:
            continue
        add(name, bytes(random.getrandbits(4) for _ in range([70_000, 1024, 3, 9000][i % 4])))
`,
    join(dir, "valhalla_tiles.tar"),
    BBOX,
  );
  // a map like the basemap: zooms 0-7 of the world, repeated tiles (runs), clustered
  py(
    `${LOAD}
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
meta = ov.gz(b'{"name":"test"}')
root, leaves = ov.build_directories(out, 16384 - ov.HEADER_LEN, 2)
h = dict(root_offset=127, root_length=len(root), metadata_offset=127 + len(root), metadata_length=len(meta),
         leaf_offset=127 + len(root) + len(meta), leaf_length=len(leaves), data_length=len(data),
         addressed=len(entries), entries=len(out), contents=len(seen), clustered=1, internal=2, tile_compression=2,
         tile_type=1, min_zoom=0, max_zoom=7, min_lon=-1800000000, min_lat=-850000000, max_lon=1800000000,
         max_lat=850000000, center_zoom=0, center_lon=0, center_lat=0)
h["data_offset"] = h["leaf_offset"] + len(leaves)
open(sys.argv[1], "wb").write(ov.write_header(h) + root + meta + leaves + data)
`,
    join(dir, "basemap.pmtiles"),
  );
  // A retried transfer can replace the archive but keep its size and timestamp.
  // Once cleanup removes the first link, corridors must find the replacement.
  function replaceMap() {
    const path = join(dir, "basemap.pmtiles");
    const pin = () => tool("source", path, join(dir, ".sources"), "map");
    utimesSync(path, 100, 100);
    const old = pin();
    rmSync(path);
    copyFileSync(old, path);
    utimesSync(path, 100, 100);
    const fresh = pin();
    expect(fresh).not.toBe(old);
    rmSync(old);
    expect(pin()).toBe(fresh);
    return fresh;
  }
  // an older graph's store is there too, packed later than the newest one's
  const graph = join(dir, "valhalla_tiles.tar");
  const routing = tool("source", graph, join(dir, ".sources"), "routing");
  tool("store", graph, routing);
  const older = join(dir, ".sources/routing.0a.tar.packed");
  const idx = JSON.parse(readFileSync(`${routing}.packed.idx`, "utf8")) as PackedIndex;
  writeFileSync(older, "older");
  writeFileSync(
    `${older}.idx`,
    JSON.stringify({ tar: { size: 1, mtimeMs: idx.tar.mtimeMs - 1 }, tiles: {} }),
  );
  tool("routing", routing, BBOX, join(dir, "lu.routing.tar.virtual"));
  tool("write", join(dir, "lu.routing.tar.virtual"), join(dir, "lu.routing.tar"));
  const map = replaceMap();
  tool("map", map, BBOX, "7", join(dir, "lu.pmtiles.virtual"));
  tool("write", join(dir, "lu.pmtiles.virtual"), join(dir, "lu.pmtiles"));
}, 60_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("cells", () => {
  it("have one name each", () => {
    expect(parseCells(NAME)).toEqual([...CELLS].sort((a, b) => a - b));
    expect(cellsName([...CELLS].reverse())).toBe(NAME);
    // not ascending, written another way, out of the grid, nonsense
    const [a, b] = NAME.split("-") as [string, string];
    expect(parseCells(`${b}-${a}`)).toBeNull();
    expect(parseCells(`0${a}`)).toBeNull();
    expect(parseCells("zzzz")).toBeNull();
    expect(parseCells("../x")).toBeNull();
    expect(parseCells(Array.from({ length: 257 }, (_, i) => i.toString(36)).join("-"))).toBeNull();
  });

  it("take the level-0 and level-1 tiles over them", () => {
    // Luxembourg (offline-virtual.py's wanted_tiles for a box of that point)
    expect(routingTiles([cellAt(6.1, 49.6)])).toEqual([
      "0/003/106.gph",
      "1/050/226.gph",
      "2/000/804/264.gph",
    ]);
  });
});

describe("a corridor's files", () => {
  // Starts Python twice, which can take over 5 s on a busy machine (like beforeAll).
  it("are those of the box inside its cells", { timeout: 60_000 }, async () => {
    const corridors = new OfflineCorridors(dir, 7);
    const info = await corridors.info(NAME);
    expect(info).toMatchObject({ bbox: [5.75, 49.5, 6.5, 50.25], cells: CELLS.length });
    const built = info?.built as string;
    expect(built).toMatch(/^[0-9a-f]{16}$/);

    const packed = await corridors.file(built, NAME, "routing.tar.gz");
    const tar = gunzipSync(assemble(packed as Recipe));
    expect(tar.equals(readFileSync(join(dir, "lu.routing.tar")))).toBe(true);
    expect(info?.routingBytes).toBe(tar.length);
    expect(info?.routingGzBytes).toBe(packed?.size);

    const map = assemble((await corridors.file(built, NAME, "pmtiles")) as Recipe);
    const theirs = readFileSync(join(dir, "lu.pmtiles"));
    expect(map.length).toBe(info?.mapBytes);
    // the same tiles' bytes in the same order (the directories are packed by Node's zlib, which
    // writes other bytes than Python's for the same entries), and the same tiles under each id
    const data = (b: Buffer) => b.subarray(Number(b.readBigUInt64LE(56)));
    expect(data(map).equals(data(theirs))).toBe(true);
    writeFileSync(join(dir, "corridor.pmtiles"), map);
    // every entry, the leaves' too, as the script reads them
    const entries = (path: string) =>
      py(
        `${LOAD}
import json
b = open(sys.argv[1], "rb").read()
h = ov.read_header(b)
out = []
for e in ov.decode_entries(b[h["root_offset"]:h["root_offset"] + h["root_length"]], h["internal"]):
    if e[3]:
        out.append(e)
    else:
        at = h["leaf_offset"] + e[1]
        out += ov.decode_entries(b[at:at + e[2]], h["internal"])
print(json.dumps(out))
`,
        path,
      );
    const ours = entries(join(dir, "corridor.pmtiles"));
    // (one tile on each zoom: one of 2.8° on zoom 7)
    expect(JSON.parse(ours)).toHaveLength(8);
    expect(ours).toBe(entries(join(dir, "lu.pmtiles")));
    // its bounds: the cells' box, not the box inside them
    expect([102, 106, 110, 114].map((at) => map.readInt32LE(at))).toEqual([
      57_500_000, 495_000_000, 65_000_000, 502_500_000,
    ]);
  });

  it("are of one build: another one's are gone", async () => {
    const corridors = new OfflineCorridors(dir, 7);
    expect(await corridors.file("0123456789abcdef", NAME, "pmtiles")).toBeNull();
    // cells with no routing tiles at all: no corridor
    expect(await corridors.info(cellsName([cellAt(-30, 0)]))).toBeNull();
    // Just east of the fixture, the parent tiles still reach here but no local streets do.
    expect(await corridors.info(cellsName([cellAt(6.65, 49.8)]))).toBeNull();
  });

  it("describes each source slice in file order, down to individual packed tiles", async () => {
    const corridors = new OfflineCorridors(dir, 7);
    const info = (await corridors.info(NAME, true)) as CorridorInfo;
    const parts = info.layout as NonNullable<CorridorInfo["layout"]>;
    const sources = await corridors.sources();
    const map = assemble((await corridors.file(info.built, NAME, "pmtiles")) as Recipe);
    const routing = assemble((await corridors.file(info.built, NAME, "routing.tar.gz")) as Recipe);
    const graph = readFileSync(join(dir, sources?.packed.path as string));
    const base = readFileSync(join(dir, "basemap.pmtiles"));
    // The map's header and the tar's end are specific to these cells.
    expect(parts.map[0]).toBe(-1);
    expect(parts.routing.at(-3)).toBe(-1);
    const tiles = routingTiles(CELLS).filter((name) => sources?.idx.tiles[name]);
    expect(parts.routing.length).toBe(3 * (tiles.length + 1));
    for (const [file, layout, source, size] of [
      [map, parts.map, base, info.mapBytes],
      [routing, parts.routing, graph, info.routingBytes],
    ] as const) {
      let at = 0;
      let raw = 0;
      for (let i = 0; i < layout.length; i += 3) {
        const [offset, bytes, length] = layout.slice(i, i + 3) as [number, number, number];
        const data = file.subarray(at, at + bytes);
        if (offset >= 0) expect(data.equals(source.subarray(offset, offset + bytes))).toBe(true);
        expect(file === routing ? gunzipSync(data).length : data.length).toBe(length);
        at += bytes;
        raw += length;
      }
      expect(at).toBe(file.length);
      expect(raw).toBe(size);
    }
  });
});

describe("the places service's routes", () => {
  // (a real server: seconds on a busy machine)
  it("say what a corridor is and serve its files, ranges included", {
    timeout: 60_000,
  }, async () => {
    const app = createApp({
      userAgent: "t",
      secret: "s",
      publicPrefix: "/p",
      images: {} as never,
      offline: new OfflineFiles(dir, () => {}),
      corridors: new OfflineCorridors(dir, 7),
    });
    const running = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise<void>((done) => running.once("listening", done));
    const url = `http://127.0.0.1:${(running.address() as AddressInfo).port}/v1/offline/corridor`;
    try {
      const res = await fetch(`${url}/${NAME}.json`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-cache");
      const info = (await res.json()) as { built: string; mapBytes: number };
      expect(info).not.toHaveProperty("layout");
      const detailed = (await (await fetch(`${url}/${NAME}.json?layout=1`)).json()) as CorridorInfo;
      expect(detailed).toMatchObject(info);
      for (const [kind, parts] of [
        ["pmtiles", detailed.layout?.map],
        ["routing.tar.gz", detailed.layout?.routing],
      ] as const) {
        const part = await fetch(`${url}/${info.built}/${NAME}.${kind}?layout=1`, {
          headers: { Range: "bytes=0-4" },
        });
        expect(part.status).toBe(206);
        const tag = createHash("sha256")
          .update(`${NAME}.${info.built}.${kind}:${parts?.join(",")}`)
          .digest("hex");
        expect(part.headers.get("x-corridor-layout")).toBe(tag);
        expect((await part.arrayBuffer()).byteLength).toBe(5);
      }
      const whole = Buffer.from(
        await (await fetch(`${url}/${info.built}/${NAME}.pmtiles`)).arrayBuffer(),
      );
      expect(whole.length).toBe(info.mapBytes);
      const rest = await fetch(`${url}/${info.built}/${NAME}.pmtiles`, {
        headers: { Range: "bytes=100-" },
      });
      expect(rest.status).toBe(206);
      expect(Buffer.from(await rest.arrayBuffer()).equals(whole.subarray(100))).toBe(true);
      const head = await fetch(`${url}/${info.built}/${NAME}.routing.tar.gz`, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("accept-ranges")).toBe("bytes");
      expect((await fetch(`${url}/0123456789abcdef/${NAME}.pmtiles`)).status).toBe(404);
      expect((await fetch(`${url}/${info.built}/${NAME}.routing.tar`)).status).toBe(404);
      expect((await fetch(`${url}/zz-0.json`)).status).toBe(404);
    } finally {
      running.close();
    }
  });
});
