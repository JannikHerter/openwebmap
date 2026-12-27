/**
 * Checks a slim basemap (scripts/data/convert-tiles.sh) against the archive it was made from,
 * without the slimming's own rules or code: in every tile looked at, each layer of our styles
 * must take the same features in the same order, with the same shape, and MapLibre's own
 * evaluator must give the same value for each of its layout and paint properties. Exits with 1
 * and the first differences if not (docs/map-style.md#slim-tiles).
 *
 *   node apps/web/scripts/compare-slim.ts <full.pmtiles> <slim.pmtiles>
 *     --tiles=40     per zoom: half of them the heaviest, the rest spread evenly
 *     --shard=1/4    only this part of the tiles, to run some side by side
 *     --styles=<dir> more styles: every .json in it, e.g. an older Android app's assets/style
 */
import { type FileHandle, open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { VectorTile, type VectorTileFeature, type VectorTileLayer } from "@mapbox/vector-tile";
import { expression, featureFilter, latest } from "@maplibre/maplibre-gl-style-spec";
import { isCoarserTile } from "@openwebmap/shared/coarser-tile";
import type { LayerSpecification } from "maplibre-gl";
import { PbfReader } from "pbf";
import { type Entry, type Header, PMTiles, tileIdToZxy } from "pmtiles";
import { MAP_MAXZOOM } from "../../places/src/offline-corridor.ts";
import { BASEMAP_SOURCE, buildStyle } from "../src/map/style.ts";
import { layersOf } from "./basemap-keep.ts";
import { LANG, nativeAssets, ORIGIN } from "./export-native-style.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const [fullPath, slimPath] = args.filter((a) => !a.startsWith("--"));
if (!fullPath || !slimPath) throw new Error("usage: compare-slim.ts <full> <slim> [options]");
const perZoom = Number(flag("tiles") ?? 40);
const [part = 1, parts = 1] = (flag("shard") ?? "1/1").split("/").map(Number);

/** What the apps read of a drawn feature (clicks, 3D buildings): MapInteractions.tsx and others. */
const READ_WHEN_DRAWN: Record<string, string[]> = {
  pois: ["kind", "overture", "name", "name:de", "name:en", "name:ar"],
  places: ["kind", "name", "name:de", "name:en", "name:ar"],
  buildings: ["kind", "height", "min_height"],
  roads: ["name"],
};

class Archive {
  readonly file: FileHandle;
  readonly tiles: PMTiles;
  constructor(file: FileHandle) {
    this.file = file;
    this.tiles = new PMTiles({
      getKey: () => String(file.fd),
      getBytes: async (offset, length) => ({ data: await this.bytes(offset, length) }),
    });
  }
  async bytes(offset: number, length: number): Promise<ArrayBuffer> {
    const { buffer, bytesRead } = await this.file.read(new Uint8Array(length), 0, length, offset);
    return buffer.buffer.slice(0, bytesRead);
  }
  async *entries(
    h: Header,
    at = h.rootDirectoryOffset,
    n = h.rootDirectoryLength,
  ): AsyncGenerator<Entry> {
    for (const e of await this.tiles.cache.getDirectory(this.tiles.source, at, n, h))
      if (e.runLength) yield e;
      else yield* this.entries(h, h.leafDirectoryOffset + e.offset, e.length);
  }
  /** Undefined: left out, the apps enlarge the coarser one (docs/map-style.md#tiles-left-out). */
  async layers(
    z: number,
    x: number,
    y: number,
  ): Promise<Record<string, VectorTileLayer> | undefined> {
    const tile = await this.tiles.getZxy(z, x, y);
    if (!tile) throw new Error(`no tile ${z}/${x}/${y}`);
    if (isCoarserTile(new Uint8Array(tile.data))) return;
    return new VectorTile(new PbfReader(new Uint8Array(tile.data))).layers;
  }
}

/** A style layer's questions to a feature. */
interface Reader {
  id: string;
  layer: string;
  minzoom: number;
  maxzoom: number;
  filter: ReturnType<typeof featureFilter>;
  values: Array<{ name: string; evaluate: (zoom: number, f: Subject, tile: Tile) => unknown }>;
}
type Subject = Parameters<ReturnType<typeof featureFilter>["filter"]>[1];
type Tile = NonNullable<Parameters<ReturnType<typeof featureFilter>["filter"]>[2]>;

const readers = new Map<string, Reader>();
function read(layers: LayerSpecification[], style: string) {
  for (const l of layers) {
    if (!("source" in l) || l.source !== BASEMAP_SOURCE || !l["source-layer"]) continue;
    const { id, metadata, ...rest } = l;
    const extra = (metadata as Record<string, unknown> | undefined)?.["owm:transit-filter"];
    for (const filter of extra ? [l.filter, extra] : [l.filter]) {
      const key = JSON.stringify([rest, filter]);
      if (readers.has(key)) continue;
      readers.set(key, {
        id: `${style} ${id}`,
        layer: l["source-layer"],
        minzoom: l.minzoom ?? 0,
        maxzoom: l.maxzoom ?? 24,
        filter: featureFilter(filter as Parameters<typeof featureFilter>[0], id),
        values: [
          ...Object.entries(l.layout ?? {}).map((e) => ["layout", ...e] as const),
          ...Object.entries(l.paint ?? {}).map((e) => ["paint", ...e] as const),
        ].flatMap(([group, name, value]) => {
          if (!/"(get|has|geometry-type|id|properties)"/.test(JSON.stringify(value))) return [];
          const spec = (latest as unknown as Record<string, Record<string, unknown>>)[
            `${group}_${l.type}`
          ]?.[name];
          const made = expression.createExpression(value, name, spec as never);
          if (made.result === "error")
            throw new Error(`${style} ${id} ${name}: ${JSON.stringify(made.value)}`);
          return [
            {
              name,
              evaluate: (zoom, f, tile) => made.value.evaluate({ zoom }, f as never, {}, tile, []),
            },
          ];
        }),
      });
    }
  }
}

function styles() {
  for (const dark of [false, true])
    for (const base of ["map", "satellite"] as const)
      for (const lite of [false, true])
        for (const driving3d of [false, true])
          for (const more of [false, true])
            for (const shields of ["tiles", "expressions"] as const)
              for (const lang of ["de", "ar"])
                read(
                  buildStyle({
                    ...{ dark, base, lite, driving3d, shields, lang, origin: ORIGIN, globe: more },
                    ...{ terrain: more, terrain3d: more, transit: more, hiking: more },
                    ...{ cycling: more, indoor: more },
                  }).layers,
                  "web",
                );
  for (const [name, json] of Object.entries(nativeAssets())) readJson(json, `android ${name}`);
}
function readJson(json: string, name: string) {
  // as the app fills them in (export-native-style.ts)
  const filled = json.replaceAll(`name:${LANG}`, "name:de").replaceAll('"owm:local-names"', "true");
  read(layersOf(filled), name);
}

const subject = (f: VectorTileFeature): Subject =>
  ({
    type: f.type,
    id: f.id,
    properties: f.properties,
    geometry: f.loadGeometry(),
  }) as unknown as Subject;

const counts = {
  tiles: 0,
  leftOut: 0,
  layers: 0,
  features: 0,
  drawn: 0,
  values: 0,
  ids: 0,
  noIds: 0,
};
const wrong: string[] = [];
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

interface Drawn {
  feature: VectorTileFeature;
  subject: Subject;
  shape: string;
}
function features(layer: VectorTileLayer | undefined): Drawn[] {
  return Array.from({ length: layer?.length ?? 0 }, (_, i) => {
    const feature = (layer as VectorTileLayer).feature(i);
    const s = subject(feature);
    return { feature, subject: s, shape: JSON.stringify(s.geometry) };
  });
}

function compare(where: string, tile: Tile, full: Drawn[], slim: Drawn[], r: Reader, last: number) {
  const { z } = tile;
  for (let zoom = Math.max(z, Math.floor(r.minzoom)); zoom < Math.min(last, r.maxzoom); zoom++) {
    const takes = (f: Drawn) => r.filter.filter({ zoom } as never, f.subject, tile);
    const [a, b] = [full.filter(takes), slim.filter(takes)];
    counts.layers++;
    if (a.length !== b.length) wrong.push(`${where} ${r.id} at ${zoom}: ${a.length} ≠ ${b.length}`);
    a.forEach((f, i) => {
      const g = b[i];
      if (!g) return;
      counts.drawn++;
      const say = (what: string) =>
        wrong.push(`${where} ${r.id} at ${zoom}, feature ${i}: ${what}`);
      if (f.shape !== g.shape || f.feature.type !== g.feature.type) say("another shape");
      for (const name of READ_WHEN_DRAWN[r.layer] ?? [])
        if (f.feature.properties[name] !== g.feature.properties[name]) say(name);
      if (r.layer === "pois" && f.feature.id !== g.feature.id) say("id");
      // a tile's values are worked out for its own zoom and the next
      for (const v of r.values)
        for (const at of [zoom, zoom + 1]) {
          counts.values++;
          const [x, y] = [f, g].map((h) => v.evaluate(at, h.subject, tile));
          if (!same(x, y)) say(`${v.name} ${JSON.stringify(x)} ≠ ${JSON.stringify(y)}`);
        }
    });
  }
}

/** The outlines around building parts need their ids (buildings3d.ts `outlinesWithParts`). */
function compareIds(where: string, full: Drawn[], slim: Drawn[]) {
  const box = (f: Drawn) => f.feature.bbox();
  const parts = full.filter((f) => f.feature.properties.kind === "building_part").map(box);
  const kept = new Map<string, unknown[]>();
  for (const f of slim) kept.set(f.shape, [...(kept.get(f.shape) ?? []), f.feature.id]);
  for (const f of full) {
    if (f.feature.type !== 3) continue;
    const ids = kept.get(f.shape);
    if (!ids) continue;
    const [w = 0, s = 0, e = 0, n = 0] = box(f);
    const touches = parts.some(
      ([pw = 0, ps = 0, pe = 0, pn = 0]) => pw <= e && w <= pe && ps <= n && s <= pn,
    );
    const cut = Math.min(w, s) <= 0 || Math.max(e, n) >= f.feature.extent;
    if (ids.includes(f.feature.id)) counts.ids++;
    else if (touches || cut || ids.some((id) => id !== undefined))
      wrong.push(`${where} buildings: id ${f.feature.id} is ${ids}`);
    else counts.noIds++;
  }
}

const [full, slim] = await Promise.all(
  [fullPath, slimPath].map(async (p) => new Archive(await open(p))),
);
if (!full || !slim) throw new Error("no archives");
styles();
for (const dir of args.filter((a) => a.startsWith("--styles=")).map((a) => a.slice(9)))
  for (const f of await readdir(dir))
    if (f.endsWith(".json")) readJson(await readFile(join(dir, f), "utf8"), join(dir, f));

const header = await full.tiles.getHeader();
const zooms = new Map<number, Entry[]>();
for await (const e of full.entries(header)) {
  const [z] = tileIdToZxy(e.tileId);
  const list = zooms.get(z);
  if (list) list.push(e);
  else zooms.set(z, [e]);
}
for (const [z, entries] of zooms) {
  const heavy = [...entries].sort((a, b) => b.length - a.length).slice(0, Math.ceil(perZoom / 2));
  const step = Math.max(1, Math.floor(entries.length / (perZoom - heavy.length || 1)));
  const spread = entries.filter((_, i) => i % step === Math.floor(step / 2));
  const chosen = [...new Set([...heavy, ...spread])].filter((_, i) => i % parts === part - 1);
  for (const e of chosen) {
    const [, x, y] = tileIdToZxy(e.tileId);
    const where = `${z}/${x}/${y}`;
    const [a, b] = await Promise.all([full.layers(z, x, y), slim.layers(z, x, y)]);
    if (!a || !b) {
      if (!a || z <= 10) wrong.push(`${where} is left out`);
      counts.leftOut++;
      continue;
    }
    counts.tiles++;
    // the deepest tiles, and the deepest of a downloaded region, are drawn further in too
    const last = z === header.maxZoom || z === MAP_MAXZOOM ? 23 : z + 1;
    const decoded = new Map<string, [Drawn[], Drawn[]]>();
    for (const r of readers.values()) {
      if (r.minzoom >= last || r.maxzoom <= z || !a[r.layer]) continue;
      const pair = decoded.get(r.layer) ?? [features(a[r.layer]), features(b[r.layer])];
      if (!decoded.has(r.layer)) counts.features += pair[0].length;
      decoded.set(r.layer, pair);
      compare(where, { z, x, y } as Tile, ...pair, r, last);
    }
    const buildings = decoded.get("buildings");
    if (buildings && z >= 14) compareIds(where, ...buildings);
  }
}
console.log(JSON.stringify({ readers: readers.size, ...counts, wrong: wrong.length }));
for (const w of wrong.slice(0, 20)) console.error(w);
process.exit(wrong.length ? 1 : 0);
