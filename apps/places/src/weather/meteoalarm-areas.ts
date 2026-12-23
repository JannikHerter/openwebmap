import { type Shape, shapeOf, simplifyRing } from "./shapes.ts";

/**
 * The outlines behind MeteoAlarm's area codes (EMMA_ID and its aliases: NUTS, …), for the
 * countries whose warnings name their area only by a code. EUMETNET publishes them for
 * redistributors, but its terms grant no use of the file (only of the warnings), so this is
 * off unless PLACES_METEOALARM_AREAS=1: only with EUMETNET's permission
 * (docs/data-sources/licence-requests.md). Read from the publisher at runtime, kept in memory
 * and never passed on; nothing derived from it belongs into the repository.
 */
const FILES = "https://gitlab.com/meteoalarm-pm-group/documents/-/raw/master";
/** The Redistribution Hub names the newest ones (meteoalarm.org → Redistribution Hub). */
export const OUTLINES_URL = `${FILES}/MeteoAlarm_Geocodes_2026_11_13.json`;
export const ALIASES_URL = `${FILES}/MeteoAlarm_Geocodes-Aliases_2026_11_13.csv`;

/** "EMMA_ID:BE001", "NUTS2:BE34" → the area. */
export type CodeAreas = Map<string, Shape>;

/** About 200 m: the outlines are finer than the forecasts, 31 MB in all. */
const TOLERANCE = 0.002;
const MAX_FEATURE_CHARS = 20_000_000;

interface Feature {
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: { code?: string; country?: string; type?: string } | null;
}

/**
 * The features of a GeoJSON collection one by one as the text arrives, so that the whole file
 * (31 MB, ~200 MB parsed) is never in memory.
 */
export async function* streamFeatures(chunks: AsyncIterable<string>): AsyncGenerator<Feature> {
  let buffer = "";
  let at = 0;
  let start = -1;
  let depth = 0;
  let inString = false;
  let inFeatures = false;
  for await (const chunk of chunks) {
    buffer += chunk;
    if (!inFeatures) {
      const list = /"features"\s*:\s*\[/.exec(buffer);
      if (!list) continue;
      inFeatures = true;
      at = list.index + list[0].length;
    }
    for (; at < buffer.length; at++) {
      const c = buffer.charCodeAt(at);
      if (inString) {
        if (c === 92) at++;
        else if (c === 34) inString = false;
      } else if (c === 34) inString = true;
      else if (c === 123) {
        if (depth++ === 0) start = at;
      } else if (c === 125 && --depth === 0) {
        yield JSON.parse(buffer.slice(start, at + 1)) as Feature;
        start = -1;
      } else if (c === 93 && depth === 0) return;
    }
    if (start < 0) {
      // (an escape may have stepped past the end: `at` stays relative to the next chunk)
      at -= buffer.length;
      buffer = "";
    } else {
      buffer = buffer.slice(start);
      at -= start;
      start = 0;
    }
    if (buffer.length > MAX_FEATURE_CHARS) throw new Error("area outlines: a feature too large");
  }
  throw new Error("area outlines: the file ended early");
}

async function* textChunks(res: Response): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  if (res.body) for await (const part of res.body) yield decoder.decode(part, { stream: true });
}

/** The outlines of these countries' areas, by code and alias. */
export async function loadCodeAreas(
  countries: readonly string[],
  userAgent: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CodeAreas> {
  const wanted = new Set(countries.map((c) => c.toUpperCase()));
  const get = async (url: string) => {
    const res = await fetchImpl(url, {
      headers: { "user-agent": userAgent },
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  };
  const areas: CodeAreas = new Map();
  for await (const { geometry, properties } of streamFeatures(
    textChunks(await get(OUTLINES_URL)),
  )) {
    if (!properties?.code || !wanted.has(properties.country ?? "")) continue;
    const polygons = (
      geometry?.type === "Polygon" ? [geometry.coordinates] : (geometry?.coordinates ?? [])
    ) as number[][][][];
    const rings = polygons
      .map((p) => p.map((ring) => simplifyRing(ring, TOLERANCE)).filter((r) => r.length >= 8))
      .filter((p) => p.length);
    if (rings.length) areas.set(`${properties.type}:${properties.code}`, shapeOf(rings));
  }
  const [, ...rows] = (await (await get(ALIASES_URL)).text()).split(/\r?\n/);
  for (const row of rows) {
    const [code, alias, type] = row.split(",");
    const shape = areas.get(`EMMA_ID:${code}`);
    if (shape && alias && type) areas.set(`${type}:${alias}`, shape);
  }
  return areas;
}
