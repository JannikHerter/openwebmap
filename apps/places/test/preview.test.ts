import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WARM_LIGHT } from "../../web/src/map/basemap/palette.ts";
import { decodePng, encodeIndexedPng } from "../src/png.ts";
import { decodeGlyphs, drawText, Font } from "../src/preview/glyphs.ts";
import {
  COLORS,
  drawMap,
  IMAGE_HEIGHT,
  IMAGE_WIDTH,
  interpolate,
  mapPng,
  project,
  type TileSource,
} from "../src/preview/map-image.ts";
import { decodeTile } from "../src/preview/mvt.ts";
import {
  addressLine,
  appQuery,
  parsePlaceLink,
  previewPage,
  previewZoom,
} from "../src/preview/page.ts";
import { quantize } from "../src/preview/quantize.ts";
import { Canvas, dashed, hex } from "../src/preview/raster.ts";
import { LinkPreviews, PreviewBusy } from "../src/preview/service.ts";
import { createApp, previewLang, requestOrigin } from "../src/server.ts";

/** A protobuf writer, just enough to build vector tiles and glyph files for the tests. */
class Pb {
  bytes: number[] = [];
  varint(n: number): this {
    let v = n;
    while (v >= 0x80) {
      this.bytes.push((v % 0x80) | 0x80);
      v = Math.floor(v / 0x80);
    }
    this.bytes.push(v);
    return this;
  }
  key(field: number, wire: number): this {
    return this.varint(field * 8 + wire);
  }
  uint(field: number, n: number): this {
    return this.key(field, 0).varint(n);
  }
  sint(field: number, n: number): this {
    return this.uint(field, n < 0 ? -2 * n - 1 : 2 * n);
  }
  raw(field: number, data: number[] | Uint8Array): this {
    this.key(field, 2).varint(data.length);
    this.bytes.push(...data);
    return this;
  }
  str(field: number, s: string): this {
    return this.raw(field, [...new TextEncoder().encode(s)]);
  }
  msg(field: number, m: Pb): this {
    return this.raw(field, m.bytes);
  }
  packed(field: number, ns: number[]): this {
    const inner = new Pb();
    for (const n of ns) inner.varint(n);
    return this.raw(field, inner.bytes);
  }
}

const zz = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);

/** MVT geometry commands for lines (or rings, closed with ClosePath). */
function commands(parts: Array<Array<[number, number]>>, close: boolean): number[] {
  const out: number[] = [];
  let x = 0;
  let y = 0;
  for (const part of parts) {
    part.forEach(([px, py], i) => {
      if (i === 0) out.push((1 << 3) | 1);
      if (i === 1) out.push(((part.length - 1) << 3) | 2);
      out.push(zz(px - x), zz(py - y));
      x = px;
      y = py;
    });
    if (close) out.push((1 << 3) | 7);
  }
  return out;
}

interface TestFeature {
  type: 2 | 3;
  props: Record<string, string | number>;
  parts: Array<Array<[number, number]>>;
}

function tile(layers: Record<string, TestFeature[]>, extent = 4096): Uint8Array {
  const t = new Pb();
  for (const [name, features] of Object.entries(layers)) {
    const keys: string[] = [];
    const values: Array<string | number> = [];
    const l = new Pb().uint(15, 2).str(1, name);
    for (const f of features) {
      const tags: number[] = [];
      for (const [k, v] of Object.entries(f.props)) {
        if (!keys.includes(k)) keys.push(k);
        if (!values.includes(v)) values.push(v);
        tags.push(keys.indexOf(k), values.indexOf(v));
      }
      l.msg(
        2,
        new Pb()
          .packed(2, tags)
          .uint(3, f.type)
          .packed(4, commands(f.parts, f.type === 3)),
      );
    }
    for (const k of keys) l.str(3, k);
    for (const v of values)
      l.msg(4, typeof v === "string" ? new Pb().str(1, v) : new Pb().sint(6, v));
    l.uint(5, extent);
    t.msg(3, l);
  }
  return Uint8Array.from(t.bytes);
}

const pixel = (c: Canvas, x: number, y: number) => {
  const i = (y * c.width + x) * 4;
  return [c.data[i], c.data[i + 1], c.data[i + 2]];
};

describe("vector tiles", () => {
  it("decodes layers, properties and geometry", () => {
    const bytes = tile({
      roads: [
        {
          type: 2,
          props: { kind: "minor_road", kind_detail: "residential", min_zoom: -3 },
          parts: [
            [
              [0, 0],
              [100, 50],
              [200, 50],
            ],
          ],
        },
      ],
      water: [
        {
          type: 3,
          props: { kind: "water" },
          parts: [
            [
              [10, 10],
              [20, 10],
              [20, 20],
            ],
          ],
        },
      ],
    });
    const layers = decodeTile(bytes);
    expect(layers.map((l) => l.name)).toEqual(["roads", "water"]);
    const road = layers[0]?.features[0];
    expect(road?.props).toEqual({ kind: "minor_road", kind_detail: "residential", min_zoom: -3 });
    expect(road?.geometry).toEqual([
      [
        [0, 0],
        [100, 50],
        [200, 50],
      ],
    ]);
    // ClosePath closes the ring
    expect(layers[1]?.features[0]?.geometry[0]).toEqual([
      [10, 10],
      [20, 10],
      [20, 20],
      [10, 10],
    ]);
    // layers not asked for are skipped
    expect(decodeTile(bytes, new Set(["water"])).map((l) => l.name)).toEqual(["water"]);
  });
});

describe("rasteriser", () => {
  const red = hex("#ff0000");

  it("fills a polygon with exact edges and a hole", () => {
    const c = new Canvas(10, 10, [255, 255, 255]);
    c.fill(
      [
        [
          [1, 1],
          [9, 1],
          [9, 9],
          [1, 9],
        ],
        // the hole, wound the other way
        [
          [4, 4],
          [4, 6],
          [6, 6],
          [6, 4],
        ],
      ],
      red,
    );
    expect(pixel(c, 2, 2)).toEqual([255, 0, 0]);
    expect(pixel(c, 0, 0)).toEqual([255, 255, 255]);
    expect(pixel(c, 5, 5)).toEqual([255, 255, 255]);
    expect(pixel(c, 9, 5)).toEqual([255, 255, 255]);
  });

  it("anti-aliases a half-covered pixel", () => {
    const c = new Canvas(4, 4, [255, 255, 255]);
    c.fill(
      [
        [
          [0, 0],
          [1.5, 0],
          [1.5, 4],
          [0, 4],
        ],
      ],
      [0, 0, 0],
    );
    expect(pixel(c, 0, 1)).toEqual([0, 0, 0]);
    expect(pixel(c, 1, 1)?.[0]).toBeCloseTo(127.5, -1);
    expect(pixel(c, 2, 1)).toEqual([255, 255, 255]);
  });

  it("clips shapes that reach past the image", () => {
    const c = new Canvas(10, 10, [255, 255, 255]);
    c.fill(
      [
        [
          [-50, -50],
          [5, -50],
          [5, 50],
          [-50, 50],
        ],
      ],
      red,
    );
    expect(pixel(c, 0, 0)).toEqual([255, 0, 0]);
    expect(pixel(c, 4, 9)).toEqual([255, 0, 0]);
    expect(pixel(c, 5, 5)).toEqual([255, 255, 255]);
  });

  it("strokes overlapping pieces of a line in one even colour", () => {
    const c = new Canvas(20, 20, [255, 255, 255]);
    // a line back over itself: quads and round joins overlap, but don't add up past the colour
    c.stroke(
      [
        [
          [2, 10],
          [18, 10],
          [10, 10],
        ],
      ],
      4,
      [0, 0, 255],
      0.5,
    );
    expect(pixel(c, 10, 10)).toEqual([128, 128, 255]);
    expect(pixel(c, 10, 2)).toEqual([255, 255, 255]);
  });

  it("cuts lines into dashes", () => {
    const pieces = dashed(
      [
        [0, 0],
        [10, 0],
      ],
      [3, 2],
    );
    expect(pieces.map((p) => p.map(([x]) => x))).toEqual([
      [0, 3],
      [5, 8],
    ]);
  });
});

describe("palette PNG", () => {
  it("keeps few colours exactly and round-trips through the PNG", () => {
    const c = new Canvas(30, 10, hex("#f3eee4"));
    c.fill(
      [
        [
          [10, 0],
          [20, 0],
          [20, 10],
          [10, 10],
        ],
      ],
      hex("#a7d3e7"),
    );
    const { palette, indices } = quantize(c.image());
    const png = decodePng(encodeIndexedPng(30, 10, palette, indices));
    expect(png.width).toBe(30);
    expect([...png.data.subarray(0, 4)]).toEqual([0xf3, 0xee, 0xe4, 255]);
    const mid = (5 * 30 + 15) * 4;
    expect([...png.data.subarray(mid, mid + 4)]).toEqual([0xa7, 0xd3, 0xe7, 255]);
  });

  it("reduces many colours to 256", () => {
    const c = new Canvas(64, 64, [0, 0, 0]);
    for (let y = 0; y < 64; y++)
      for (let x = 0; x < 64; x++) c.blend(x, y, [x * 4, y * 4, (x + y) * 2], 1);
    const { palette } = quantize(c.image());
    expect(palette.length / 3).toBeLessThanOrEqual(256);
    expect(palette.length / 3).toBeGreaterThan(200);
  });
});

/** A font file with one glyph: a 4 × 6 px block (its distance field: 255 inside, 0 out). */
function font(): Uint8Array {
  const w = 4;
  const h = 6;
  const bitmap = new Uint8Array((w + 6) * (h + 6));
  for (let y = 3; y < 3 + h; y++) for (let x = 3; x < 3 + w; x++) bitmap[y * (w + 6) + x] = 255;
  const glyph = new Pb()
    .uint(1, 65)
    .raw(2, bitmap)
    .uint(3, w)
    .uint(4, h)
    .sint(5, 1)
    .sint(6, -19)
    .uint(7, 6);
  return Uint8Array.from(
    new Pb().msg(1, new Pb().str(1, "Test").str(2, "0-255").msg(3, glyph)).bytes,
  );
}

describe("glyphs", () => {
  it("decodes a range file and draws a glyph on its baseline", () => {
    const glyphs = decodeGlyphs(font());
    const a = glyphs.get(65);
    expect(a).toMatchObject({ width: 4, height: 6, left: 1, top: -19, advance: 6 });
    const c = new Canvas(20, 20, [255, 255, 255]);
    // at 24 px: the block's top is 25 + top = 6 px above the baseline, its bottom on it
    drawText(c, [a as NonNullable<typeof a>], 2, 15, 24, [0, 0, 0]);
    expect(pixel(c, 4, 12)).toEqual([0, 0, 0]);
    expect(pixel(c, 4, 17)).toEqual([255, 255, 255]);
    expect(pixel(c, 4, 7)).toEqual([255, 255, 255]);
    expect(pixel(c, 12, 12)).toEqual([255, 255, 255]);
  });
});

describe("map image", () => {
  it("starts all reads together and paints overlapping rails in the same order", async () => {
    // At 0,0 four tiles meet. Two rail strokes overlap in the northern tiles'
    // buffer, where painting the translucent one first rounds differently.
    function rail(x: number, y: number, props: TestFeature["props"]) {
      const line: TestFeature = {
        type: 2,
        props: { kind: "rail", ...props },
        parts: [
          [
            [x - 64, y],
            [x + 64, y],
          ],
        ],
      };
      return tile({ roads: [line] });
    }
    const west = rail(4096, 3072, { kind_detail: "rail" });
    const east = rail(0, 3076, { kind_detail: "tram", is_tunnel: 1 });
    const render = (reverse: boolean) => {
      const finish: Array<() => void> = [];
      const source: TileSource = {
        header: { maxZoom: 16 },
        tile: (_, x, y) =>
          new Promise((resolve) => {
            finish.push(() => resolve(y !== 32767 ? undefined : x === 32767 ? west : east));
          }),
      };
      const drawing = drawMap(source, { lon: 0, lat: 0, zoom: 16 });
      expect(finish).toHaveLength(4);
      for (const done of reverse ? finish.reverse() : finish) done();
      return drawing;
    };
    const a = await render(false);
    const b = await render(true);
    expect(pixel(a, 600, 61)).not.toEqual(hex(COLORS.earth));
    expect(Buffer.from(a.data).equals(b.data)).toBe(true);
  });

  it("draws the same labelled PNG in a worker and notices a replaced archive", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owm-preview-"));
    const basemap = join(dir, "map.pmtiles");
    const service = new LinkPreviews({ basemap, fontDir: dir, geocoderUrl: "" });
    const draw = () => service.image(0, 0, 12, "A");
    // A PMTiles v3 archive with one uncompressed zoom-zero tile.
    function replace(bytes: Uint8Array) {
      const header = Buffer.alloc(127);
      header.write("PMTiles");
      header[7] = 3;
      const root = new Pb().varint(1).varint(0).varint(1).varint(bytes.length).varint(1).bytes;
      header.writeBigUInt64LE(127n, 8);
      header.writeBigUInt64LE(BigInt(root.length), 16);
      header.writeBigUInt64LE(BigInt(127 + root.length), 56);
      header[97] = header[98] = header[99] = 1;
      writeFileSync(`${basemap}.next`, Buffer.concat([header, Buffer.from(root), bytes]));
      renameSync(`${basemap}.next`, basemap);
    }
    try {
      writeFileSync(join(dir, "0-255.pbf"), font());
      const lake: TestFeature = {
        type: 3,
        props: {},
        parts: [
          [
            [2047, 2047],
            [2049, 2047],
            [2049, 2049],
            [2047, 2049],
          ],
        ],
      };
      const water = tile({ water: [lake] });
      replace(water);
      const expected = await mapPng(
        { header: { maxZoom: 0 }, tile: async () => water },
        { lon: 0, lat: 0, zoom: 12, name: "A", font: new Font(dir) },
      );
      const [a, b] = await Promise.all([draw(), draw()]);
      expect(a.equals(expected)).toBe(true);
      expect(b).toBe(a);
      expect(await draw()).toBe(a);
      replace(Uint8Array.of(0xff));
      await expect(draw()).rejects.toThrow("truncated tile");
      replace(tile({}));
      const next = await draw();
      expect(next.equals(a)).toBe(false);
      expect(await draw()).toBe(next);
    } finally {
      service.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("uses the web style's colours", () => {
    const p = WARM_LIGHT;
    expect(COLORS).toEqual({
      earth: p.earth,
      farmland: p.cover.farmland,
      green: p.green,
      area: {
        residential: p.area.residential,
        commercial: p.area.commercial,
        industrial: p.area.industrial,
        hospital: p.area.hospital,
        school: p.area.school,
        pitch: p.area.pitch,
        pitchOutline: p.area.pitchOutline,
        sand: p.area.sand,
        rock: p.area.rock,
        wetland: p.area.wetland,
        military: p.area.military,
        pedestrian: p.area.pedestrian,
        platform: p.area.platform,
        aerodrome: p.area.aerodrome,
        runway: p.area.runway,
        parking: p.area.parking,
      },
      water: p.water,
      waterLine: p.waterLine,
      building: p.building,
      buildingOutline: p.buildingOutline,
      road: {
        motorway: p.road.motorway,
        trunk: p.road.trunk,
        primary: p.road.primary,
        secondary: p.road.secondary,
        tertiary: p.road.tertiary,
        minor: p.road.minor,
        service: p.road.service,
        pedestrian: p.road.pedestrian,
        casing: p.road.casing,
        casingMajor: p.road.casingMajor,
        tunnel: p.road.tunnel,
        bridgeCasing: p.road.bridgeCasing,
      },
      path: p.path,
      rail: p.rail,
      label: { halo: p.label.halo, place: p.label.place },
    });
  });

  it("interpolates widths like the style", () => {
    expect(interpolate(15, [13, 15, 18], [1, 2, 10])).toBe(2);
    expect(interpolate(10, [13, 18], [1, 10])).toBe(1);
    expect(interpolate(14, [13, 15], [0, 1], 1)).toBe(0.5);
    const mid = interpolate(16.5, [15, 18], [0, 1]);
    expect(mid).toBeGreaterThan(0.3);
    expect(mid).toBeLessThan(0.5);
  });

  it("draws water, a road and the pin from the tiles around the place", async () => {
    const lon = 9.6159;
    const lat = 47.7889;
    const z = 15;
    const [wx, wy] = project(lon, lat);
    const tx = Math.floor((wx / 512) * 2 ** z);
    const ty = Math.floor((wy / 512) * 2 ** z);
    // the place's tile: water everywhere, a primary road across it at the place's height
    const py = Math.round(((wy / 512) * 2 ** z - ty) * 4096);
    const bytes = tile({
      water: [
        {
          type: 3,
          props: { kind: "water" },
          parts: [
            [
              [-64, -64],
              [4160, -64],
              [4160, 4160],
              [-64, 4160],
            ],
          ],
        },
      ],
      roads: [
        {
          type: 2,
          props: { kind: "major_road", kind_detail: "primary" },
          parts: [
            [
              [-64, py + 400],
              [4160, py + 400],
            ],
          ],
        },
      ],
    });
    const asked: string[] = [];
    const source: TileSource = {
      header: { maxZoom: 15 },
      tile: async (tz, x, y) => {
        asked.push(`${tz}/${x}/${y}`);
        return x === tx && y === ty ? bytes : undefined;
      },
    };
    const c = await drawMap(source, { lon, lat, zoom: 15.5 });
    expect([c.width, c.height]).toEqual([IMAGE_WIDTH, IMAGE_HEIGHT]);
    expect(asked).toContain(`15/${tx}/${ty}`);
    // 400 tile units at z15.5 with 2 device px per CSS px: 400/4096 × 512 × √2 × 2 ≈ 141 px
    const roadY = Math.round(IMAGE_HEIGHT / 2 + (400 / 4096) * 512 * Math.SQRT2 * 2);
    const inTile = (x: number, y: number) => {
      const fx =
        ((wx / 512) * 2 ** z - tx) * 4096 + ((x - IMAGE_WIDTH / 2) / (512 * Math.SQRT2 * 2)) * 4096;
      const fy =
        ((wy / 512) * 2 ** z - ty) * 4096 +
        ((y - IMAGE_HEIGHT / 2) / (512 * Math.SQRT2 * 2)) * 4096;
      return fx > 0 && fx < 4096 && fy > 0 && fy < 4096;
    };
    // a spot in the tile, away from the road and the pin
    const sx = IMAGE_WIDTH / 2 - 300;
    const sy = IMAGE_HEIGHT / 2 + 40;
    expect(inTile(sx, sy) && inTile(sx, roadY)).toBe(true);
    expect(pixel(c, sx, sy)).toEqual(hex(COLORS.water));
    expect(pixel(c, sx, roadY)).toEqual(hex(COLORS.road.primary));
    // the pin's red just above its tip
    expect(pixel(c, IMAGE_WIDTH / 2, IMAGE_HEIGHT / 2 - 12)).toEqual(hex("#dc2626"));
  });
});

describe("link preview page", () => {
  it("reads the app's place links", () => {
    const q = (s: string) => parsePlaceLink(new URLSearchParams(s));
    expect(q("place=9.615905,47.788937&name=Scheffelplatz&osm=w51015477")).toEqual({
      lon: 9.615905,
      lat: 47.788937,
      name: "Scheffelplatz",
      osm: "w51015477",
    });
    expect(q("place=9.6,47.7")).toEqual({ lon: 9.6, lat: 47.7 });
    expect(q("place=9.6,47.7&osm=x1&name=%20%20")).toEqual({ lon: 9.6, lat: 47.7 });
    expect(q("place=abc")).toBeUndefined();
    expect(q("place=200,10")).toBeUndefined();
    expect(q("dir=1,2;3,4")).toBeUndefined();
    expect(q(`place=1,2&name=${"x".repeat(500)}`)?.name).toHaveLength(120);
  });

  it("keeps a station's category", () => {
    const link = parsePlaceLink(new URLSearchParams("place=6.95,50.94&name=K&cat=railway=station"));
    expect(link?.cat).toBe("railway=station");
    expect(appQuery(link as NonNullable<typeof link>)).toBe(
      "place=6.950000,50.940000&name=K&cat=railway%3Dstation",
    );
    expect(parsePlaceLink(new URLSearchParams("place=1,2&cat=<x>"))?.cat).toBeUndefined();
  });

  it("passes a place from Overture Maps on to the app", () => {
    const link = parsePlaceLink(
      new URLSearchParams("place=7.06,50.88&name=Praxis&ov=Foursquare&ovid=a1&cat=amenity=dentist"),
    );
    expect(appQuery(link as NonNullable<typeof link>)).toBe(
      "place=7.060000,50.880000&name=Praxis&ov=Foursquare&ovid=a1&cat=amenity%3Ddentist",
    );
    // an OSM id wins; no made-up words
    expect(parsePlaceLink(new URLSearchParams("place=1,2&osm=n1&ov=meta"))?.ov).toBeUndefined();
    expect(parsePlaceLink(new URLSearchParams("place=1,2&ov=<x>&ovid=a1"))).toEqual({
      lon: 1,
      lat: 2,
    });
  });

  it("gives a neighbour's street but not its house number", () => {
    const page = (osm_id: number) =>
      previewPage({
        link: { lon: 9.6, lat: 47.7, name: "P", osm: "w5" },
        address: { street: "S", housenumber: "4", city: "R", osm_type: "W", osm_id },
        zoom: 16,
        origin: "https://o",
        prefix: "/p",
      });
    expect(page(5)).toContain('<meta property="og:description" content="S 4, R">');
    expect(page(6)).toContain('<meta property="og:description" content="S, R">');
  });

  it("writes the link again as the app does", () => {
    expect(appQuery({ lon: 9.6, lat: 47.7, name: "A & B", osm: "n1" })).toBe(
      "place=9.600000,47.700000&name=A+%26+B&osm=n1",
    );
  });

  it("formats the address", () => {
    expect(
      addressLine({
        street: "Schützenstraße",
        postcode: "88212",
        city: "Ravensburg",
        country: "Germany",
      }),
    ).toBe("Schützenstraße, 88212 Ravensburg, Germany");
    expect(
      addressLine({
        street: "Downing Street",
        housenumber: "10",
        postcode: "SW1A 2AA",
        city: "London",
        country: "United Kingdom",
        countrycode: "GB",
      }),
    ).toBe("10 Downing Street, London SW1A 2AA, United Kingdom");
    expect(addressLine({ street: "A", housenumber: "4", city: "B" })).toBe("A 4, B");
    const nice = { street: "Rue Haute", housenumber: "4", city: "Nice", countrycode: "FR" };
    expect(addressLine(nice)).toBe("4 Rue Haute, Nice");
  });

  it("zooms to the place's extent when the geocoder found the place itself", () => {
    const link = { lon: 9.6159, lat: 47.7889, osm: "w51015477" };
    const extent: [number, number, number, number] = [9.615, 47.7892, 9.6168, 47.7885];
    expect(previewZoom(link, undefined)).toBe(16);
    // another object nearby: its extent says nothing about the place
    expect(previewZoom(link, { osm_type: "W", osm_id: 1, extent })).toBe(16);
    const z = previewZoom(link, { osm_type: "W", osm_id: 51015477, extent });
    expect(z).toBeGreaterThanOrEqual(16);
    expect(z).toBeLessThanOrEqual(17);
    // a whole city: not further out than 13
    expect(previewZoom(link, { osm_type: "W", osm_id: 51015477, extent: [9, 48, 10, 47] })).toBe(
      13,
    );
  });

  it("escapes the name and gives absolute URLs", () => {
    const html = previewPage({
      link: { lon: 9.6, lat: 47.7, name: `<script>"x"</script>` },
      address: { street: "S", city: "R" },
      zoom: 16,
      origin: "https://openwebmap.org",
      prefix: "/api/places",
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain(
      '<meta property="og:title" content="&lt;script&gt;&quot;x&quot;&lt;/script&gt;">',
    );
    expect(html).toContain('<meta property="og:description" content="S, R">');
    expect(html).toContain(
      'content="https://openwebmap.org/api/places/v1/preview/map.png?lon=9.600000&amp;lat=47.700000&amp;z=16&amp;name=',
    );
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
  });

  it("names a dropped pin by its address", () => {
    const html = previewPage({
      link: { lon: 9.6, lat: 47.7 },
      address: { street: "S", city: "R" },
      zoom: 16,
      origin: "https://o",
      prefix: "/p",
    });
    expect(html).toContain('<meta property="og:title" content="S, R">');
    expect(html).toContain('<meta property="og:description" content="47.70000, 9.60000">');
  });
});

describe("link preview endpoints", () => {
  const app = (image: (lon: number) => Promise<Buffer>) =>
    createApp({
      userAgent: "t",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      previews: {
        address: async () => ({ street: "Schützenstraße", city: "Ravensburg" }),
        image: (lon) => image(lon),
      },
    });

  it("serves the page with the gateway's origin", async () => {
    const res = await app(async () => Buffer.from([])).request(
      "/v1/preview/page?place=9.615905,47.788937&name=Scheffelplatz",
      { headers: { "x-forwarded-proto": "https", "x-forwarded-host": "openwebmap.org" } },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain('<meta property="og:title" content="Scheffelplatz">');
    expect(html).toContain('content="https://openwebmap.org/api/places/v1/preview/map.png?');
  });

  it("keeps a rough location in the preview link without claiming a nearby street", async () => {
    const res = await app(async () => Buffer.from([])).request(
      "/v1/preview/page?place=9.6,47.7&name=Cafe&approx=1",
      { headers: { "x-forwarded-host": "openwebmap.org" } },
    );
    const html = await res.text();
    expect(html).toContain("name=Cafe&amp;approx=1");
    expect(html).toContain("Approximate position");
    expect(html).not.toContain("Schützenstraße");
  });

  it("answers 404 without a place or a sensible host", async () => {
    const a = app(async () => Buffer.from([]));
    expect((await a.request("/v1/preview/page?dir=1,2")).status).toBe(404);
    const bad = await a.request("/v1/preview/page?place=1,2", {
      headers: { "x-forwarded-host": 'evil"><script>' },
    });
    expect(bad.status).toBe(404);
  });

  it("serves the image, and 503 when busy", async () => {
    const a = app(async (lon) => {
      if (lon > 10) throw new PreviewBusy("busy");
      return Buffer.from([1, 2, 3]);
    });
    const ok = await a.request("/v1/preview/map.png?lon=9.6&lat=47.7&z=16&name=X");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");
    expect([...new Uint8Array(await ok.arrayBuffer())]).toEqual([1, 2, 3]);
    expect((await a.request("/v1/preview/map.png?lon=11&lat=47.7")).status).toBe(503);
    expect((await a.request("/v1/preview/map.png?lat=47.7")).status).toBe(400);
  });

  it("takes the origin and language from the request", () => {
    expect(requestOrigin("https", "openwebmap.org")).toBe("https://openwebmap.org");
    expect(requestOrigin("http", "localhost:8080")).toBe("http://localhost:8080");
    expect(requestOrigin(undefined, "a b")).toBeUndefined();
    expect(previewLang("tr-TR,de;q=0.8")).toBe("de");
    expect(previewLang(undefined)).toBeUndefined();
  });
});
