import { readFileSync } from "node:fs";
import { VectorTile } from "@mapbox/vector-tile";
import { featureFilter } from "@maplibre/maplibre-gl-style-spec";
import { fromVectorTileJs, GeoJSONWrapper } from "@maplibre/vt-pbf";
import { PbfReader } from "pbf";
import { expect, it } from "vitest";
import { drawMap, PREVIEW_READS } from "../../places/src/preview/map-image.ts";
import { androidVersion, KEEP_FILE, keepOf, keepText, readKeep, rulesOf } from "./basemap-keep.ts";

const repo = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

it("the keep list has what every style and reader needs of the basemap's tiles", () => {
  // Stale: `pnpm --filter @openwebmap/web basemap-keep`. The served tiles lack what is new in it
  // until they are built again: ship what needs it after that (docs/map-style.md#slim-tiles).
  expect(readFileSync(KEEP_FILE, "utf8") === keepText(keepOf(readKeep().rules))).toBe(true);
}, 60_000);

it("the rules of released Android versions stay when the style moves on", () => {
  const rules = readKeep().rules;
  const versions = new Set(rules.flatMap((r) => r.by).filter((b) => b.startsWith("android-")));
  expect([...versions]).toEqual(expect.arrayContaining(["android-0.8.0", "android-0.10.0"]));
  expect(versions).toContain(`android-${androidVersion()}`);
  const gone = {
    ...{ layer: "transit", zooms: [3, 9] as [number, number], filter: ["has", "old"] },
    ...{ reads: ["old"], by: ["web", "android-0.7.0", "android-0.8.0"] },
  };
  expect(keepOf([...rules, gone]).rules).toContainEqual({ ...gone, by: ["android-0.8.0"] });
  expect(keepOf([{ ...gone, by: ["android-0.7.0"] }]).rules).not.toContainEqual(
    expect.objectContaining({ filter: gone.filter }),
  );
}, 60_000);

it("knows the last zoom of a downloaded region's tiles, which are drawn further in too", () => {
  const zoom = /^MAP_MAXZOOM="\$\{MAP_MAXZOOM:-(\d+)\}"/m.exec(
    repo("scripts/data/build-offline.sh"),
  );
  expect(readKeep().deepest).toContain(Number(zoom?.[1]));
});

it("refuses what it can't read the attributes from", () => {
  const layer = (paint: object, filter: unknown = true) =>
    rulesOf(
      [
        { id: "x", type: "line", source: "protomaps", "source-layer": "roads", filter, paint },
      ] as never,
      "test",
    );
  expect(
    layer({ "line-color": ["get", "colour"] }, ["in", "kind", "rail", "path"])[0],
  ).toMatchObject({
    filter: ["match", ["get", "kind"], ["path", "rail"], true, false],
    reads: expect.arrayContaining(["colour"]),
  });
  for (const test of [
    ["within", {}],
    ["!", ["boolean", ["global-state", "terrain"], false]],
  ]) {
    expect(layer({}, ["all", ["has", "ref"], test])[0]?.filter).toEqual([
      "all",
      ["has", "ref"],
      ["maybe"],
    ]);
  }
  expect(() => layer({ "line-color": ["get", ["concat", "a", "b"]] })).toThrow("which attribute");
  expect(() => layer({ "line-width": { property: "width" } })).toThrow("legacy");
  expect(() => layer({ "line-color": ["get", "a", ["properties"]] })).toThrow();
});

/**
 * Every kind and detail the picture's code names, on every tile layer it opens, each in a place
 * of its own: drawn from the whole tile and from what PREVIEW_READS says it reads.
 */
it.each([13, 15])(
  "the link preview reads no more than PREVIEW_READS says (zoom %i)",
  async (zoom) => {
    const code = repo("apps/places/src/preview/map-image.ts");
    const words = [
      ...new Set([...code.matchAll(/"([a-z_]+)"/g)].map((m) => m[1] as string)),
      "other",
    ];
    const flags = [{}, { is_tunnel: true }, { is_bridge: true }, { is_link: true }];
    const roadKinds = ["highway", "major_road", "minor_road", "rail", "path", "other"];
    type Thing = { layer: string; type: number; tags: Record<string, string | boolean> };
    const things: Thing[] = [
      ...["landuse", "water", "buildings"].flatMap((layer) =>
        [2, 3].flatMap((type) => words.map((kind) => ({ layer, type, tags: { kind } }))),
      ),
      ...words.map((kind) => ({ layer: "roads", type: 2, tags: { kind } })),
      ...roadKinds.flatMap((kind) =>
        words.flatMap((kind_detail) =>
          flags.map((flag) => ({ layer: "roads", type: 2, tags: { kind, kind_detail, ...flag } })),
        ),
      ),
    ];
    const across = Math.ceil(Math.sqrt(things.length * 2));
    const picture = async (change: (t: Thing) => Thing | undefined) => {
      const layers: Record<string, GeoJSONWrapper> = {};
      for (const name of new Set(things.map((t) => t.layer))) {
        const features = things.flatMap((t, i) => {
          const kept = t.layer === name && change(t);
          if (!kept) return [];
          // the picture shows the tile's middle: 1200 × 630 of its 1024 pixels squared
          const x = 100 + ((i % across) * 3900) / across;
          const y = 900 + (Math.floor(i / across) * 2300) / (across / 2);
          const [w, h] = [2200 / across, 1500 / across];
          const ring = [
            [x, y],
            [x + w, y],
            [x + w, y + h],
            ...(t.type === 3
              ? [
                  [x, y + h],
                  [x, y],
                ]
              : []),
          ];
          const geometry = [ring.map((p) => p.map(Math.round))];
          return [{ type: t.type, geometry, tags: kept.tags }];
        });
        const layer = new GeoJSONWrapper(features as never);
        layer.name = name;
        layers[name] = layer;
      }
      const bytes = fromVectorTileJs({ layers });
      expect(Object.keys(new VectorTile(new PbfReader(bytes)).layers)).toHaveLength(4);
      const middle = 2 ** (zoom - 1);
      const lon = 180 / 2 ** zoom;
      return drawMap(
        {
          header: { maxZoom: 15 },
          tile: async (_, x, y) => (x === middle && y === middle ? bytes : undefined),
        },
        { lon, lat: -lon, zoom },
      );
    };
    const rules = PREVIEW_READS.filter((r) => zoom >= r.zooms[0] && zoom < r.zooms[1]).map((r) => ({
      ...r,
      takes: featureFilter(r.filter as Parameters<typeof featureFilter>[0], r.layer),
    }));
    const cut = (t: Thing) => {
      const taking = rules.filter(
        (r) =>
          r.layer === t.layer &&
          r.takes.filter({ zoom }, { type: t.type, properties: t.tags, geometry: [] } as never),
      );
      const reads = new Set(taking.flatMap((r) => r.reads));
      const tags = Object.fromEntries(Object.entries(t.tags).filter(([k]) => reads.has(k)));
      return taking.length ? { ...t, tags } : undefined;
    };
    const whole = Buffer.from((await picture((t) => t)).data);
    expect(whole.equals((await picture(cut)).data)).toBe(true);
    // and it would show
    const without = (t: Thing) => (t.tags.kind_detail === "steps" ? undefined : cut(t));
    if (zoom === 15) expect(whole.equals((await picture(without)).data)).toBe(false);
  },
  60_000,
);
