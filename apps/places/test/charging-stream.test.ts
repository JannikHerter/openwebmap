import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  BnetzaParser,
  CsvRows,
  csvRows,
  DotNlParser,
  forEachJsonArrayItem,
  JsonArrayItems,
  parseBnetza,
  parseBnetzaBytes,
  parseChargy,
  parseDotNl,
  parseDotNlGzip,
} from "../src/charging/parse.ts";
import { ChargingStore } from "../src/charging/store.ts";

const bytes = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name));

/** All items of `key`, parsed; the same for the text in one piece and cut into small ones. */
function items(json: string, key: string): unknown[] {
  const out: unknown[] = [];
  forEachJsonArrayItem(Buffer.from(json), key, (t) => out.push(JSON.parse(t)));
  for (const size of [1, 2, 3, 7, 50]) {
    const cut: unknown[] = [];
    const reader = new JsonArrayItems(key, (t) => cut.push(JSON.parse(t)));
    const all = Buffer.from(json);
    for (let i = 0; i < all.length; i += size) reader.push(all.subarray(i, i + size));
    reader.end();
    expect(cut).toEqual(out);
  }
  return out;
}

describe("reading big feeds in pieces", () => {
  it("finds the items of one array of a JSON document, wherever the text is cut", () => {
    const doc = {
      type: "FeatureCollection",
      name: "features",
      meta: { features: ["not", "these"] },
      features: [
        {
          id: 1,
          properties: { text: 'a "quoted" } ] , text \\ with \\u00e9 escapes, é', list: [1, [2]] },
        },
        null,
        12.5,
        "a string, with a comma",
        { empty: {} },
        [],
      ],
      after: { features: [9] },
    };
    for (const json of [JSON.stringify(doc), JSON.stringify(doc, null, 1)])
      expect(items(json, "features")).toEqual(doc.features);
    expect(items(JSON.stringify({ features: [] }), "features")).toEqual([]);
    expect(items(JSON.stringify({ other: [1] }), "features")).toEqual([]);
    expect(items(JSON.stringify({ features: null, x: [1] }), "features")).toEqual([]);
    expect(items(JSON.stringify([{ features: [1] }]), "features")).toEqual([]);
  });

  it("refuses an incomplete document", () => {
    const json = JSON.stringify({ features: [{ a: 1 }, { b: 2 }] });
    expect(() => items(json.slice(0, -3), "features")).toThrow();
    expect(() => items(json.slice(0, 20), "features")).toThrow();
    expect(() => items(`${json} x`, "features")).toThrow();
    const cut = new JsonArrayItems("features", () => {});
    cut.push(Buffer.from(json.slice(0, -5))); // in the middle of the last item
    expect(() => cut.end()).toThrow();
  });

  it("parses the gzipped DOT-NL file feature by feature, as the whole document", () => {
    const text = bytes("dotnl-locations.geojson");
    expect(parseDotNlGzip(gzipSync(text))).toStrictEqual(parseDotNl(JSON.parse(text.toString())));
    // a feature without id is numbered by its position, as before
    const doc = JSON.parse(text.toString()) as { features: Array<{ id?: string }> };
    for (const f of doc.features) delete f.id;
    const noIds = Buffer.from(JSON.stringify(doc));
    expect(parseDotNlGzip(gzipSync(noIds))).toStrictEqual(parseDotNl(doc));
  });

  it("reads CSV rows the same, wherever the text is cut", () => {
    const text = 'a;"b ""q"" c";d\r\n"x\r\ny";2\r\n\r\nlast;"';
    const whole = csvRows(text);
    expect(whole).toEqual([["a", 'b "q" c', "d"], ["x\r\ny", "2"], [""], ["last", ""]]);
    for (let cut = 0; cut <= text.length; cut++)
      for (const step of [1, 2, 3, 7]) {
        const rows: string[][] = [];
        const csv = new CsvRows((r) => rows.push(r));
        csv.push(text.slice(0, cut));
        for (let i = cut; i < text.length; i += step) {
          csv.push(text.slice(i, i + step));
          csv.push(""); // an empty piece changes nothing, also right after a "\r"
        }
        csv.end();
        expect(rows).toEqual(whole);
      }
  });

  it("doesn't make an empty piece after a CR an extra row", () => {
    const rows: string[][] = [];
    const csv = new CsvRows((r) => rows.push(r));
    for (const piece of ["a;b\r", "", "\nc\r", "", "", "\n"]) csv.push(piece);
    csv.end();
    expect(rows).toEqual([["a", "b"], ["c"]]);
  });

  it("reads the UTF-8 register even when the BOM and Straße span chunks", () => {
    const file = Buffer.from(
      "\uFEFFLadesäulenregister Bundesnetzagentur\r\n1141481;EnBW GmbH;;In Betrieb;;;;;Rudolf-Diesel-Straße;3a;;19243;Wittenburg;;;53,500512;11,097561;A24 Rudolf-Diesel-Straße;;;;;;CCS;400",
    );
    const expected = parseBnetzaBytes(file);
    expect(expected[0]).toMatchObject({
      id: "bnetza:1141481",
      name: "A24 Rudolf-Diesel-Straße",
      address: "Rudolf-Diesel-Straße 3a, 19243 Wittenburg",
    });
    const parser = new BnetzaParser();
    for (let i = 0; i < file.length; i++) parser.push(file.subarray(i, i + 1));
    expect(parser.end()).toStrictEqual(expected);
  });

  it("parses the older Windows-1252 register in pieces, as from the whole text", () => {
    const file = bytes("bnetza-register.csv");
    const expected = parseBnetzaBytes(file);
    // windows-1252, as WHATWG's "latin1" is: 0x96 is an en dash (also on Node 25, see BnetzaParser)
    expect(expected.map((l) => l.operator)).toContain("smopi® – Multi Chargepoint Solution GmbH");
    expect(parseBnetza(new TextDecoder("latin1").decode(file, { stream: true }))).toStrictEqual(
      expected,
    );
    for (const size of [1, 13, 1000]) {
      const parser = new BnetzaParser();
      for (let i = 0; i < file.length; i += size) parser.push(file.subarray(i, i + size));
      expect(parser.end()).toStrictEqual(expected);
    }
  });

  it("streams a big feed into the cache, and keeps the old file when a download fails", async () => {
    const file = bytes("bnetza-register.csv");
    const dir = mkdtempSync(join(tmpdir(), "owm-charging-stream-"));
    try {
      let fail = false;
      const fakeFetch = (async () =>
        new Response(
          new ReadableStream({
            start(c) {
              for (let i = 0; i < file.length; i += 512) c.enqueue(file.subarray(i, i + 512));
              if (fail) c.error(new Error("connection reset"));
              else c.close();
            },
          }),
          { status: 200 },
        )) as unknown as typeof fetch;
      const feed = {
        source: "bnetza" as const,
        url: "https://example.org/register.csv",
        parse: (b: Buffer) => parseBnetzaBytes(b),
        parser: () => new BnetzaParser(),
        everyS: 86_400,
      };
      const expected = parseBnetzaBytes(file);
      const store = new ChargingStore("test", fakeFetch, dir);
      await store.refresh(feed);
      expect(readFileSync(join(dir, "charging-bnetza.bin"))).toEqual(file);
      fail = true;
      await expect(store.refresh(feed)).rejects.toThrow();
      expect(readFileSync(join(dir, "charging-bnetza.bin"))).toEqual(file);
      const restarted = new ChargingStore("test", fakeFetch, dir);
      expect(restarted.loadCached(feed)).toBe(true);
      const [lon, lat] = expected[0]?.lngLat ?? [0, 0];
      expect(restarted.inBbox(lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01).locations).toEqual(
        store.inBbox(lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01).locations,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("unpacks a gzipped feed as it arrives, and keeps the old data when it is cut off", async () => {
    const text = bytes("dotnl-locations.geojson");
    const file = gzipSync(text);
    const dir = mkdtempSync(join(tmpdir(), "owm-charging-gzip-"));
    try {
      let body = file;
      const fakeFetch = (async () =>
        new Response(
          new ReadableStream({
            start(c) {
              for (let i = 0; i < body.length; i += 100) c.enqueue(body.subarray(i, i + 100));
              c.close();
            },
          }),
          { status: 200 },
        )) as unknown as typeof fetch;
      const feed = {
        source: "ndw" as const,
        url: "https://example.org/locations.geojson.gz",
        parse: (b: Buffer) => parseDotNlGzip(b),
        parser: () => new DotNlParser(),
        gzip: true,
        everyS: 300,
      };
      const expected = parseDotNl(JSON.parse(text.toString()));
      const all = (s: ChargingStore) =>
        s.inBbox(3, 50, 8, 54).locations.sort((a, b) => a.id.localeCompare(b.id));
      const store = new ChargingStore("test", fakeFetch, dir);
      await store.refresh(feed);
      expect(all(store)).toEqual(expected.sort((a, b) => a.id.localeCompare(b.id)));
      expect(readFileSync(join(dir, "charging-ndw.bin"))).toEqual(file); // as downloaded
      body = file.subarray(0, file.length / 2);
      await expect(store.refresh(feed)).rejects.toThrow();
      expect(all(store)).toEqual(expected);
      expect(readdirSync(dir)).toEqual(["charging-ndw.bin"]);
      const restarted = new ChargingStore("test", fakeFetch, dir);
      expect(restarted.loadCached(feed)).toBe(true);
      expect(all(restarted)).toEqual(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the unchanged locations of the file before, not their new copies", () => {
    const doc = JSON.parse(bytes("dotnl-locations.geojson").toString()) as {
      features: Array<{ properties: { availabilities: Array<{ available: number }> } }>;
    };
    const before = parseDotNl(doc as never);
    for (const a of doc.features[0]?.properties.availabilities ?? []) a.available = 0;
    const parser = new DotNlParser(before);
    parser.push(Buffer.from(JSON.stringify(doc)));
    const after = parser.end();
    expect(after).toStrictEqual(parseDotNl(doc as never));
    expect(after[0]).not.toBe(before[0]);
    expect(after[0]).not.toEqual(before[0]);
    expect(after.slice(1).every((l, i) => l === before[i + 1])).toBe(true);
  });

  it("asks for a saved file by its ETag after a restart, and for another address without", async () => {
    const file = bytes("bnetza-register.csv");
    const dir = mkdtempSync(join(tmpdir(), "owm-charging-etag-"));
    try {
      const asked: Array<[string, string | null]> = [];
      let etag: string | null = '"v1"';
      const fakeFetch = (async (url: string, init: RequestInit) => {
        const tag = new Headers(init.headers).get("if-none-match");
        asked.push([url, tag]);
        return tag && tag === etag
          ? new Response(null, { status: 304 })
          : new Response(new Uint8Array(file), { headers: etag ? { etag } : {} });
      }) as unknown as typeof fetch;
      const feed = (url: string) => ({
        source: "bnetza" as const,
        url,
        parse: (b: Buffer) => parseBnetzaBytes(b),
        parser: () => new BnetzaParser(),
        everyS: 86_400,
      });
      const restart = async (url: string) => {
        const store = new ChargingStore("test", fakeFetch, dir);
        const cached = store.loadCached(feed(url));
        await store.refresh(feed(url));
        return [cached, store.inBbox(5, 47, 16, 56).locations.length];
      };
      const n = parseBnetzaBytes(file).length;
      expect(await restart("https://example.org/a.csv")).toEqual([false, n]);
      expect(await restart("https://example.org/a.csv")).toEqual([true, n]); // 304
      expect(await restart("https://example.org/b.csv")).toEqual([true, n]);
      etag = null; // a server that stopped sending one: the old tag must not stay
      expect(await restart("https://example.org/b.csv")).toEqual([true, n]);
      expect(await restart("https://example.org/b.csv")).toEqual([true, n]);
      expect(asked).toEqual([
        ["https://example.org/a.csv", null],
        ["https://example.org/a.csv", '"v1"'],
        ["https://example.org/b.csv", null],
        ["https://example.org/b.csv", '"v1"'],
        ["https://example.org/b.csv", null],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses a download it can't cache (read-only or full disk), and leaves no .part behind", async () => {
    const file = bytes("bnetza-register.csv");
    const kml = bytes("chargy.kml");
    const dir = mkdtempSync(join(tmpdir(), "owm-charging-nocache-"));
    try {
      let read = 0;
      const body = (data: Buffer) =>
        new ReadableStream({
          pull(c) {
            if (read >= data.length) return c.close();
            c.enqueue(data.subarray(read, read + 700));
            read += 700;
          },
        });
      const fakeFetch = (async (url: string) =>
        new Response(body(url.endsWith(".kml") ? kml : file), {
          status: 200,
        })) as unknown as typeof fetch;
      // the cache directory doesn't exist (and can't be created): every write fails
      const cacheDir = join(dir, "missing", "deeper");
      const store = new ChargingStore("test", fakeFetch, cacheDir);
      await store.refresh({
        source: "bnetza",
        url: "https://example.org/register.csv",
        parse: (b: Buffer) => parseBnetzaBytes(b),
        parser: () => new BnetzaParser(),
        everyS: 86_400,
      });
      expect(read).toBeGreaterThanOrEqual(file.length); // the whole body was read
      const expected = parseBnetzaBytes(file);
      const [lon, lat] = expected[0]?.lngLat ?? [0, 0];
      expect(store.inBbox(lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01).locations.length).toBe(
        expected.filter(
          (l) => Math.abs(l.lngLat[0] - lon) <= 0.01 && Math.abs(l.lngLat[1] - lat) <= 0.01,
        ).length,
      );
      read = 0;
      await store.refresh({
        source: "chargy",
        url: "https://example.org/x.kml",
        parse: (b: Buffer) => parseChargy(b.toString("utf8")),
        everyS: 300,
      });
      expect(store.inBbox(5, 49, 7, 51).locations.length).toBe(3);
      expect(readdirSync(dir, { recursive: true })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!existsSync("/dev/full"))(
    "removes the .part file when a write fails, and still uses the data",
    async () => {
      const file = bytes("bnetza-register.csv");
      const dir = mkdtempSync(join(tmpdir(), "owm-charging-full-"));
      try {
        const fakeFetch = (async () =>
          new Response(
            new ReadableStream({
              start(c) {
                for (let i = 0; i < file.length; i += 512) c.enqueue(file.subarray(i, i + 512));
                c.close();
              },
            }),
            { status: 200 },
          )) as unknown as typeof fetch;
        // a full disk: the .part file is /dev/full, every write fails with ENOSPC
        symlinkSync("/dev/full", join(dir, "charging-bnetza.bin.part"));
        const store = new ChargingStore("test", fakeFetch, dir);
        await store.refresh({
          source: "bnetza",
          url: "https://example.org/register.csv",
          parse: (b: Buffer) => parseBnetzaBytes(b),
          parser: () => new BnetzaParser(),
          everyS: 86_400,
        });
        expect(readdirSync(dir)).toEqual([]);
        const [lon, lat] = parseBnetzaBytes(file)[0]?.lngLat ?? [0, 0];
        expect(
          store.inBbox(lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01).locations.length,
        ).toBeGreaterThan(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
