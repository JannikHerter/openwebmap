import { VectorTile } from "@mapbox/vector-tile";
import { isCoarserTile } from "@openwebmap/shared/coarser-tile";
import { PbfReader } from "pbf";
import { PMTiles } from "pmtiles";
import { distanceM, type LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import {
  BASEMAP_URL,
  type Bbox,
  cacheName,
  countTiles,
  type OfflineArea,
  rangeKey,
  readAreas,
  tileRange,
} from "./offline.ts";

const MAX_SEARCH_TILES = 128;

interface Label {
  name: string;
  words: string[];
  kind: string;
  lngLat: LngLat;
}

function words(name: string) {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .replace(/([aou])e/g, "$1")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** An automatic update moves the area to a new cache (updates.ts). */
const cacheId = (area: OfflineArea) => area.cacheId ?? area.id;

/** Reopen the ranges saveArea wrote. Never fetch a missing range or mix archive versions. */
async function labelsOf(area: OfflineArea): Promise<Label[]> {
  const key = cacheName(cacheId(area));
  const map = new PMTiles({
    getKey: () => key,
    async getBytes(offset, length) {
      const url = rangeKey(BASEMAP_URL, `bytes=${offset}-${offset + length - 1}`);
      const hit = await caches.match(url, { cacheName: key });
      if (!hit) throw new Error("Missing saved map range");
      return { data: await hit.arrayBuffer() };
    },
  });
  const maxZoom = Math.min(area.maxZoom, (await map.getHeader()).maxZoom);
  let z = Math.min(14, maxZoom);
  while (z > area.minZoom && countTiles(area.bbox, z, z) > MAX_SEARCH_TILES) z--;
  const labels = await labelsAt(map, area.bbox, z);
  // Zoom 15 adds shops and landmarks, but some names only occur at 14. Read both
  // when they fit, keeping the coarser names even if a detail range is missing.
  if (z === 14 && maxZoom >= 15 && countTiles(area.bbox, 14, 15) <= MAX_SEARCH_TILES) {
    return labels.concat(await labelsAt(map, area.bbox, 15).catch(() => []));
  }
  return labels;
}

async function labelsAt(map: PMTiles, bbox: Bbox, z: number): Promise<Label[]> {
  const { minX, minY, maxX, maxY } = tileRange(bbox, z);
  const [west, south, east, north] = bbox;
  const labels: Label[] = [];
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      const tile = await map.getZxy(z, x, y);
      const bytes = tile && new Uint8Array(tile.data);
      if (!bytes || isCoarserTile(bytes)) continue;
      const { layers } = new VectorTile(new PbfReader(bytes));
      for (const layer of [layers.places, layers.pois]) {
        if (!layer) continue;
        for (let i = 0; i < layer.length; i++) {
          const feature = layer.feature(i);
          const { name, kind } = feature.properties;
          if (feature.type !== 1 || typeof name !== "string" || !name.trim()) continue;
          const point = feature.toGeoJSON(x, y, z).geometry;
          if (point.type !== "Point") continue;
          const [lon, lat] = point.coordinates as LngLat;
          if (lon < west || lon > east || lat < south || lat > north) continue;
          const label: Label = { name, words: words(name), kind: String(kind), lngLat: [lon, lat] };
          labels.push(label);
          if (kind === "locality") {
            // Match one translation at a time, keeping the local name for display and deduplication.
            const seen = new Set([label.words.join(" ")]);
            for (const [key, value] of Object.entries(feature.properties)) {
              if (!key.startsWith("name:") || typeof value !== "string") continue;
              const alias = words(value);
              const phrase = alias.join(" ");
              if (!phrase || seen.has(phrase)) continue;
              seen.add(phrase);
              labels.push({ ...label, words: alias });
            }
          }
        }
      }
    }
  }
  return labels;
}

// Share the first read between keystrokes. What a cache holds never changes.
const saved = new Map<string, Promise<Label[]>>();

export async function searchSavedMaps(
  query: string,
  near: LngLat | undefined,
  limit: number,
  signal?: AbortSignal,
): Promise<Place[]> {
  const areas = readAreas();
  for (const id of saved.keys()) if (!areas.some((a) => cacheId(a) === id)) saved.delete(id);
  if (!areas.length) throw new Error("No saved maps");
  const wanted = words(query);
  const hits: Label[] = [];
  for (const area of areas) {
    signal?.throwIfAborted();
    const id = cacheId(area);
    let pending = saved.get(id);
    if (!pending) {
      pending = labelsOf(area).catch(() => {
        saved.delete(id);
        return [];
      });
      saved.set(id, pending);
    }
    const labels = await pending;
    signal?.throwIfAborted();
    // “Marienplatz München” can match “Marienplatz” near the town's label.
    const towns = labels.filter(
      (p) => p.kind === "locality" && p.words[0] && wanted.includes(p.words[0]),
    );
    for (const p of labels) {
      const missing = wanted.filter((w) => !p.words.some((word) => word.startsWith(w)));
      if (missing.length === wanted.length) continue;
      if (
        !missing.length ||
        towns.some(
          (town) =>
            missing.every((w) => town.words.includes(w)) && distanceM(p.lngLat, town.lngLat) < 5000,
        )
      ) {
        hits.push(p);
      }
    }
  }
  const phrase = wanted.join(" ");
  const exact = (p: Label) => Number(p.words.join(" ") === phrase);
  const extra = (p: Label) => p.words.filter((word) => !wanted.includes(word)).length;
  const rank = (p: Label) => {
    if (p.kind === "pedestrian" || p.kind === "locality") return 0;
    if (["platform", "bus_stop", "subway_entrance"].includes(p.kind)) return 2;
    return 1;
  };
  hits.sort(
    (a, b) =>
      exact(b) - exact(a) ||
      extra(a) - extra(b) ||
      rank(a) - rank(b) ||
      (near ? distanceM(a.lngLat, near) - distanceM(b.lngLat, near) : 0),
  );
  const results: Place[] = [];
  for (const { name, lngLat, kind } of hits) {
    // Tile buffers, overlapping downloads and the platforms of the same station.
    if (results.some((p) => p.name === name && distanceM(p.lngLat, lngLat) < 500)) continue;
    results.push({
      id: lngLat.join(","),
      name,
      lngLat,
      kind: kind === "locality" ? "city" : "house",
      ...(kind === "station" ? { category: "railway=station" } : {}),
    });
    if (results.length >= limit) break;
  }
  return results;
}
