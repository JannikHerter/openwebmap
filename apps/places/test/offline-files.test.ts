import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { OfflineFiles, parseRange, parseRecipe } from "../src/offline-files.ts";
import type { RegionLayout } from "../src/offline-layout.ts";
import { createApp } from "../src/server.ts";

// A recipe as scripts/data/offline-virtual.py writes it: a JSON line, then its own bytes.
function recipe(
  sources: Array<{ path: string; file: string; gzip?: true }>,
  parts: number[],
  own: Buffer,
) {
  const size = parts.reduce((sum, v, i) => (i % 3 === 2 ? sum + v : sum), 0);
  const head = {
    format: sources.some((s) => s.gzip) ? 2 : 1,
    size,
    sources: sources.map(({ path, file, gzip }) => {
      const st = statSync(file, { bigint: true });
      // whole milliseconds of the nanoseconds, as Python's st_mtime_ns // 1_000_000
      return { path, size: Number(st.size), mtimeMs: Number(st.mtimeNs / 1_000_000n), gzip };
    }),
    parts,
  };
  return Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`), own]);
}

let dir = "";
let server: Server;
let base = "";
const logs: string[] = [];
// the main archive: 3 MB of counting bytes; the file: own bytes, a range of it, zeros, another range
const source = Buffer.alloc(3 << 20);
for (let i = 0; i < source.length; i++) source[i] = (i * 7) & 0xff;
const own = Buffer.from("HEADER-BYTES--TRAILER");
const expected = Buffer.concat([
  own.subarray(0, 14),
  source.subarray(1000, 1000 + 2_500_000),
  Buffer.alloc(700),
  source.subarray(5, 105),
  own.subarray(14),
]);
const NAME = "luxembourg.20261210T000000Zabcdef01.routing.tar";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "owm-offline-files-"));
  mkdirSync(join(dir, ".sources"));
  const src = join(dir, ".sources/routing.1.tar");
  writeFileSync(src, source);
  const parts = [-1, 0, 14, 0, 1000, 2_500_000, -2, 0, 700, 0, 5, 100, -1, 14, own.length - 14];
  writeFileSync(
    join(dir, `${NAME}.virtual`),
    recipe([{ path: ".sources/routing.1.tar", file: src }], parts, own),
  );
  // a source outside the folder: never read
  writeFileSync(join(dir, "..", `${NAME}-outside`), "secret");
  writeFileSync(
    join(dir, "koeln.20261210T000000Zabcdef01.pmtiles.virtual"),
    recipe(
      [{ path: `../${NAME}-outside`, file: join(dir, "..", `${NAME}-outside`) }],
      [0, 0, 6],
      Buffer.alloc(0),
    ),
  );
  // a source that changed after its recipe was written
  const changed = join(dir, ".sources/map.2.pmtiles");
  writeFileSync(changed, "0123456789");
  writeFileSync(
    join(dir, "bayern.20261210T000000Zabcdef01.pmtiles.virtual"),
    recipe([{ path: ".sources/map.2.pmtiles", file: changed }], [0, 0, 10], Buffer.alloc(0)),
  );
  const later = new Date(Date.now() + 60_000);
  utimesSync(changed, later, later);
  const files = new OfflineFiles(dir, (msg) => logs.push(msg));
  server = createServer((req, res) => {
    void files.serve(decodeURIComponent((req.url ?? "").slice(1)), req, res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(join(dir, "..", `${NAME}-outside`), { force: true });
});

const get = async (name: string, headers: Record<string, string> = {}, method = "GET") => {
  const res = await fetch(`${base}/${name}`, { headers, method });
  return { res, body: Buffer.from(await res.arrayBuffer()) };
};

describe("parseRange", () => {
  it("reads the ranges a file server serves, and leaves the rest to the whole file", () => {
    expect(parseRange(undefined, 100)).toBeNull();
    expect(parseRange("bytes=0-", 100)).toEqual([0, 99]);
    expect(parseRange("bytes=10-19", 100)).toEqual([10, 19]);
    expect(parseRange("bytes=90-200", 100)).toEqual([90, 99]);
    expect(parseRange("bytes=-10", 100)).toEqual([90, 99]);
    expect(parseRange("bytes=-500", 100)).toEqual([0, 99]);
    expect(parseRange("bytes=100-", 100)).toBe("unsatisfiable");
    expect(parseRange("bytes=-0", 100)).toBe("unsatisfiable");
    // several ranges, other units, nonsense: the whole file
    expect(parseRange("bytes=0-1,5-6", 100)).toBeNull();
    expect(parseRange("items=0-1", 100)).toBeNull();
    expect(parseRange("bytes=5-1", 100)).toBeNull();
  });
});

describe("parseRecipe", () => {
  it("refuses recipes whose parts don't make the file or reach outside their sources", () => {
    const line = (o: object) =>
      Buffer.from(`${JSON.stringify({ format: 1, sources: [], ...o })}\n`);
    expect(() => parseRecipe(line({ size: 3, parts: [-2, 0, 3] }))).not.toThrow();
    expect(() => parseRecipe(line({ size: 4, parts: [-2, 0, 3] }))).toThrow(/3 bytes/);
    expect(() => parseRecipe(line({ size: 3, parts: [-1, 0, 3] }))).toThrow(/out of bounds/);
    expect(() => parseRecipe(line({ size: 3, parts: [0, 0, 3] }))).toThrow(/out of bounds/);
    expect(() => parseRecipe(line({ format: 3, size: 0, parts: [] }))).toThrow(/format/);
    // a part of a packed source has the length it unpacks to, more than the source's own
    const sources = [{ path: "x", size: 10, mtimeMs: 0, gzip: true }];
    expect(() =>
      parseRecipe(line({ format: 2, sources, size: 99, parts: [0, 5, 99] })),
    ).not.toThrow();
    expect(() => parseRecipe(line({ format: 2, sources, size: 99, parts: [0, 11, 99] }))).toThrow(
      /out of bounds/,
    );
    expect(() => parseRecipe(line({ sources, size: 99, parts: [0, 5, 99] }))).toThrow(/format/);
  });
});

// These start real servers and send megabytes over them: seconds on a busy machine.
const SERVES = { timeout: 60_000 };

describe("OfflineFiles", SERVES, () => {
  it("sends the file the recipe describes, with the headers of a file server", async () => {
    const { res, body } = await get(NAME);
    expect(res.status).toBe(200);
    expect(body.equals(expected)).toBe(true);
    expect(res.headers.get("content-length")).toBe(String(expected.length));
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-type")).toBe("application/x-tar");
    expect(res.headers.get("etag")).toMatch(/^"v[0-9a-z]+-[0-9a-z]+"$/);
    const head = await get(NAME, {}, "HEAD");
    expect(head.res.status).toBe(200);
    expect(head.res.headers.get("content-length")).toBe(String(expected.length));
    expect(head.body.length).toBe(0);
  });

  it("sends any range of it, as the app asks to go on with a download", async () => {
    // across all part boundaries
    for (const [a, b] of [
      [0, 13],
      [13, 14],
      [10, 2_500_020],
      [2_500_010, 2_500_800],
      [expected.length - 30, expected.length - 1],
      [1_234_567, 1_234_567],
    ] as Array<[number, number]>) {
      const { res, body } = await get(NAME, { Range: `bytes=${a}-${b}` });
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe(`bytes ${a}-${b}/${expected.length}`);
      expect(body.equals(expected.subarray(a, b + 1))).toBe(true);
    }
    // the rest from a point, as OkHttpApi asks
    const { res, body } = await get(NAME, { Range: "bytes=2000000-" });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(
      `bytes 2000000-${expected.length - 1}/${expected.length}`,
    );
    expect(body.equals(expected.subarray(2_000_000))).toBe(true);
    // nothing from the end on: 416 with the size (the app takes that as "complete")
    const end = await get(NAME, { Range: `bytes=${expected.length}-` });
    expect(end.res.status).toBe(416);
    expect(end.res.headers.get("content-range")).toBe(`bytes */${expected.length}`);
  });

  it("unpacks a packed source's members while it sends them", async () => {
    // members of 1 MB, as offline-virtual.py's of 4: two parts of two members and one of one
    const members = [0, 1, 2, 3].map((i) => gzipSync(source.subarray(i << 19, (i + 2) << 19)));
    const at = members.map((_, i) => Buffer.concat(members.slice(0, i)).length);
    const path = ".sources/routing.b.tar.packed";
    writeFileSync(join(dir, path), Buffer.concat(members));
    const [two, one] = [2 << 20, 1 << 20];
    const parts = [0, at[2], two, 0, at[0], one, -1, 0, own.length];
    const whole = Buffer.concat([
      source.subarray(2 << 19, 4 << 19),
      source.subarray(3 << 19, 5 << 19),
      source.subarray(0, one),
      own,
    ]);
    const name = "saarland.20261210T000000Zabcdef01.routing.tar";
    writeFileSync(
      join(dir, `${name}.virtual`),
      recipe([{ path, file: join(dir, path), gzip: true }], parts as number[], own),
    );
    const { res, body } = await get(name);
    expect(res.headers.get("content-length")).toBe(String(whole.length));
    expect(body.equals(whole)).toBe(true);
    for (const [a, b] of [
      [0, 0],
      [one - 5, one + 5],
      [two - 5, two + 5],
      [two + one - 1, whole.length - 1],
      [1_234_567, 3_000_000],
    ] as Array<[number, number]>) {
      const range = await get(name, { Range: `bytes=${a}-${b}` });
      expect(range.res.status).toBe(206);
      expect(range.body.equals(whole.subarray(a, b + 1))).toBe(true);
    }
  });

  it("sends the whole file for a range of another version (If-Range), and 304 for its own ETag", async () => {
    const etag = (await get(NAME, {}, "HEAD")).res.headers.get("etag") as string;
    const same = await get(NAME, { Range: "bytes=5-9", "If-Range": etag });
    expect(same.res.status).toBe(206);
    const other = await get(NAME, { Range: "bytes=5-9", "If-Range": '"another"' });
    expect(other.res.status).toBe(200);
    expect(sha(other.body)).toBe(sha(expected));
    expect((await get(NAME, { "If-None-Match": etag })).res.status).toBe(304);
  });

  it("serves nothing for other names, sources outside its folder, or sources that changed", async () => {
    expect((await get("luxembourg.x.routing.tar.virtual")).res.status).toBe(404);
    expect(
      (await get(encodeURIComponent("../luxembourg.20261210T000000Zabcdef01.routing.tar"))).res
        .status,
    ).toBe(404);
    expect((await get("nederland.20261210T000000Zabcdef01.routing.tar")).res.status).toBe(404);
    const outside = await get("koeln.20261210T000000Zabcdef01.pmtiles");
    expect(outside.res.status).toBe(404);
    expect(outside.body.toString()).not.toContain("secret");
    expect((await get("bayern.20261210T000000Zabcdef01.pmtiles")).res.status).toBe(404);
    expect(logs.some((l) => l.includes("another file than its recipe was written for"))).toBe(true);
    // and the source it opened to look is closed again (Linux: this process's descriptors)
    if (existsSync("/proc/self/fd")) {
      const open = () => readdirSync("/proc/self/fd").length;
      const before = open();
      for (let i = 0; i < 40; i++)
        expect((await get("bayern.20261210T000000Zabcdef01.pmtiles")).res.status).toBe(404);
      expect(open() - before).toBeLessThan(20);
    }
  });

  it("serves a source whose time a float rounds up to the next millisecond", async () => {
    // …123.999999 ms: Node's mtimeMs (a double) says 124, the recipe (Python, integers) 123
    const src = join(dir, ".sources/map.3.pmtiles");
    writeFileSync(src, "0123456789");
    execFileSync("touch", ["-d", "2026-11-20 10:00:00.123999999", src]);
    const name = "hessen.20261210T000000Zabcdef01.pmtiles";
    writeFileSync(
      join(dir, `${name}.virtual`),
      recipe([{ path: ".sources/map.3.pmtiles", file: src }], [0, 0, 10], Buffer.alloc(0)),
    );
    const { res, body } = await get(name);
    expect(res.status).toBe(200);
    expect(body.toString()).toBe("0123456789");
  });

  it.each(["pois", "pistes"])("serves a region's %s like its map", async (layer) => {
    const src = join(dir, ".sources/pois.1.pmtiles");
    writeFileSync(src, "pois");
    const name = `hessen.20261210T000000Zabcdef01.${layer}.pmtiles`;
    writeFileSync(
      join(dir, `${name}.virtual`),
      recipe([{ path: ".sources/pois.1.pmtiles", file: src }], [0, 0, 4], Buffer.alloc(0)),
    );
    const { res, body } = await get(name);
    expect(res.status).toBe(200);
    expect(body.toString()).toBe("pois");
    // nothing else between the build and the file's kind
    expect((await get("hessen.20261210T000000Zabcdef01.x.y.pmtiles")).res.status).toBe(404);
  });

  it("ends, with its sources closed, when the client goes away during a read", async () => {
    // a response that closes while the first chunk is read from the archive: no "drain" and
    // no second "close" follow, so a write that waited for them would never return (and this
    // test would time out)
    const res = new EventEmitter() as EventEmitter & Record<string, unknown>;
    let writes = 0;
    res.destroyed = false;
    res.writeHead = () => {
      process.nextTick(() => res.emit("close"));
      return res;
    };
    res.write = () => {
      writes++;
      return false;
    };
    res.end = () => {};
    res.destroy = () => {};
    const files = new OfflineFiles(dir, () => {});
    // this process's descriptors on the archive (Linux; other tests' sockets come and go)
    const open = () =>
      existsSync("/proc/self/fd")
        ? readdirSync("/proc/self/fd").filter((fd) => {
            try {
              return readlinkSync(`/proc/self/fd/${fd}`).endsWith(".sources/routing.1.tar");
            } catch {
              return false;
            }
          }).length
        : 0;
    const before = open();
    await files.serve(NAME, { method: "GET", headers: { range: "bytes=14-" } }, res as never);
    expect(writes).toBe(0);
    expect(open()).toBeLessThanOrEqual(before);
  });

  it("stops reading when the client goes away", async () => {
    const controller = new AbortController();
    const res = await fetch(`${base}/${NAME}`, { signal: controller.signal });
    const reader = res.body?.getReader();
    await reader?.read();
    controller.abort();
    // the server is still there for the next one
    const { res: next } = await get(NAME, { Range: "bytes=0-9" });
    expect(next.status).toBe(206);
  });
});

describe("the places service's route", SERVES, () => {
  it("adds only the tapped build's layouts and binds map and packed ranges to their sources", async () => {
    const map = { path: ".sources/map.a.pmtiles", file: join(dir, ".sources/map.a.pmtiles") };
    const path = ".sources/routing.a.tar.packed";
    const packed = { path, file: join(dir, path) };
    writeFileSync(map.file, source);
    const first = Buffer.concat([
      gzipSync(source.subarray(0, 512)),
      gzipSync(source.subarray(512, 1024)),
    ]);
    const second = gzipSync(source.subarray(1024, 1536));
    const end = gzipSync(Buffer.alloc(10240 - 1536));
    const wire = Buffer.concat([first, second]);
    writeFileSync(packed.file, wire);
    writeFileSync(
      `${packed.file}.idx`,
      JSON.stringify({
        tiles: { a: [0, first.length, 1024], b: [first.length, second.length, 512] },
      }),
    );
    const block = 256 << 10;
    const regions = ["one", "two"].map((id, i) => {
      const built = `b${i}`;
      const name = `${id}.${built}`;
      // Different extractions of the same block in the basemap.
      writeFileSync(
        join(dir, `${name}.pmtiles.virtual`),
        recipe([map], [-1, 0, 3, 0, block - i, block + i], Buffer.from("own")),
      );
      // One read from the packed store spans two tiles and three members.
      writeFileSync(
        join(dir, `${name}.routing.tar.gz.virtual`),
        recipe([packed], [0, 0, wire.length, -1, 0, end.length], end),
      );
      return {
        id,
        built,
        mapBytes: 3 + block + i,
        routingBytes: 10240,
        routingGzBytes: wire.length + end.length,
      };
    });
    writeFileSync(join(dir, "regions.json"), JSON.stringify({ regions }));
    const offline = new OfflineFiles(dir, () => {});
    const app = createApp({
      userAgent: "t",
      secret: "s",
      publicPrefix: "/p",
      images: {} as never,
      offline,
    });
    const running = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise<void>((done) => running.once("listening", done));
    const url = `http://127.0.0.1:${(running.address() as AddressInfo).port}/v1/offline`;
    const list = async (id: string) => {
      const res = await fetch(`${url}/regions.json?layout=${id}`);
      expect(res.headers.get("cache-control")).toBe("no-cache");
      const body = await res.text();
      expect(body).not.toContain(".sources");
      const reply = JSON.parse(body);
      expect(reply.regions).toEqual(regions);
      return reply.layouts as RegionLayout[] | undefined;
    };
    try {
      expect(await list("missing")).toBeUndefined();
      const one = await list("one");
      const two = await list("two");
      expect(two?.map((t) => t.name)).toEqual(["two.b1.pmtiles", "two.b1.routing.tar.gz"]);
      expect(two?.map((t) => t.source)).toEqual(one?.map((t) => t.source));
      expect(two?.[0]?.parts).toEqual([-1, 3, 3, block - 1, 1, 1, block, block, block]);
      expect(two?.[1]?.parts).toEqual([
        0,
        first.length,
        1024,
        first.length,
        second.length,
        512,
        -1,
        end.length,
        10240 - 1536,
      ]);
      for (const { name, source, parts } of two ?? []) {
        const tag = sha(Buffer.from(`${name}:${source}:${parts.join(",")}`));
        const plain = await fetch(`${url}/${name}`, { method: "HEAD" });
        expect(plain.headers.has("x-corridor-layout")).toBe(false);
        const file = await fetch(`${url}/${name}?layout=1`, { headers: { Range: "bytes=0-2" } });
        expect(file.status).toBe(206);
        expect(file.headers.get("x-corridor-layout")).toBe(tag);
        expect(Buffer.from(await file.arrayBuffer())).toEqual(
          name.endsWith(".gz") ? first.subarray(0, 3) : Buffer.from("own"),
        );
      }
      // Check cached layouts too. A static file wins at the gateway.
      writeFileSync(join(dir, "two.b1.pmtiles"), source);
      expect((await list("two"))?.map((t) => t.name)).toEqual(["two.b1.routing.tar.gz"]);
      // Changed archive or an inconsistent list. Only the affected file loses reuse.
      writeFileSync(map.file, source.subarray(1));
      expect((await list("one"))?.map((t) => t.name)).toEqual(["one.b0.routing.tar.gz"]);
      writeFileSync(
        join(dir, "regions.json"),
        JSON.stringify({
          regions: regions.map((r) => ({ ...r, routingBytes: r.routingBytes + 1 })),
        }),
      );
      expect(await offline.regions("one")).toMatchObject({ layouts: [] });
      writeFileSync(join(dir, "regions.json"), JSON.stringify({ regions }));
      // An index missing a tile cannot describe the merged range.
      writeFileSync(
        `${packed.file}.idx`,
        JSON.stringify({ tiles: { a: [0, first.length, 1024] } }),
      );
      const after = new OfflineFiles(dir, () => {});
      expect(await after.regions("two")).toEqual({ regions, layouts: [] });
      expect((await after.head("two.b1.routing.tar.gz", { headers: {} })).status).toBe(200);
    } finally {
      running.close();
    }
  });

  it("answers /v1/offline/<file> on Node's own response, ranges included", async () => {
    const app = createApp({
      userAgent: "t",
      secret: "s",
      publicPrefix: "/p",
      images: {} as never,
      offline: new OfflineFiles(dir, () => {}),
    });
    const running = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise<void>((done) => running.once("listening", done));
    const url = `http://127.0.0.1:${(running.address() as AddressInfo).port}/v1/offline`;
    try {
      const whole = await fetch(`${url}/${NAME}`);
      expect(whole.status).toBe(200);
      expect(sha(Buffer.from(await whole.arrayBuffer()))).toBe(sha(expected));
      const rest = await fetch(`${url}/${NAME}`, { headers: { Range: "bytes=2400000-" } });
      expect(rest.status).toBe(206);
      expect(Buffer.from(await rest.arrayBuffer()).equals(expected.subarray(2_400_000))).toBe(true);
      // HEAD: the same headers, and nothing written twice (the server library logs
      // ERR_HTTP_HEADERS_SENT and destroys the connection when a handler's response is)
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const head = await fetch(`${url}/${NAME}`, { method: "HEAD" });
        expect(head.status).toBe(200);
        expect(head.headers.get("content-length")).toBe(String(expected.length));
        expect(head.headers.get("accept-ranges")).toBe("bytes");
        expect(head.headers.get("etag")).toBe(whole.headers.get("etag"));
        expect((await head.arrayBuffer()).byteLength).toBe(0);
        const part = await fetch(`${url}/${NAME}`, {
          method: "HEAD",
          headers: { Range: "bytes=2400000-" },
        });
        expect(part.status).toBe(206);
        expect(part.headers.get("content-range")).toBe(
          `bytes 2400000-${expected.length - 1}/${expected.length}`,
        );
        const past = await fetch(`${url}/${NAME}`, {
          method: "HEAD",
          headers: { Range: `bytes=${expected.length}-` },
        });
        expect(past.status).toBe(416);
        const missing = await fetch(`${url}/nederland.20261210T000000Zabcdef01.routing.tar`, {
          method: "HEAD",
        });
        expect(missing.status).toBe(404);
        // (the library reports on the next turn of the loop)
        await new Promise((done) => setTimeout(done, 50));
        expect(errors).not.toHaveBeenCalled();
      } finally {
        errors.mockRestore();
      }
      expect((await fetch(`${url}/nederland.20261210T000000Zabcdef01.routing.tar`)).status).toBe(
        404,
      );
    } finally {
      running.close();
    }
  });
});

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
