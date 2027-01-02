// CI measures the style from a bare checkout without workspace links, and without React.
import {
  BUILT_IN_REGION,
  type NamedTiles,
  parseRegion,
  REGION_PATH,
  type ServedRegion,
  sameRegion,
} from "../../../../packages/shared/src/served-region.ts";

/*
 * What the server has data for (ServedRegion). The app starts with what the server said last
 * time, or with the values it was built with, and asks once the map is there: the first map
 * never waits for it. A change applies right away (`onRegionChange`).
 */
const KEY = "owm:region";

function stored(): ServedRegion | undefined {
  try {
    return parseRegion(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return undefined;
  }
}

function store(region: ServedRegion | undefined) {
  try {
    if (region) localStorage.setItem(KEY, JSON.stringify(region));
    else localStorage.removeItem(KEY);
  } catch {
    // storage full or disabled: asked again at the next start
  }
}

let current = stored() ?? BUILT_IN_REGION;
let tiles = current.tiles;
const listeners = new Set<() => void>();

export const servedRegion = (): ServedRegion => current;

/** The layers with an address per tile. Apart from the region, as a new build of them is no reason
 * to draw the map again: the next tiles just come from there (map/pmtiles.ts). */
export const servedTiles = (): Readonly<Record<string, NamedTiles>> => tiles;

export function onRegionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let asked: Promise<void> | undefined;

/**
 * Asks the server once per page. Offline, what is known stays. The embed doesn't `keep` the
 * answer for the next start: it writes no storage (ADR 0016).
 */
export function refreshRegion({ keep = true } = {}): Promise<void> {
  asked ??= fetch(REGION_PATH, { cache: "no-cache", signal: AbortSignal.timeout(20_000) })
    .then(async (res) => {
      // the gateway has no file yet (204, or an older one's 404): the values of this build
      const none = res.status === 204 || res.status === 404;
      if (!res.ok && !none) return;
      const region = none ? undefined : parseRegion(await res.json());
      if (!region && !none) return;
      if (keep) store(region);
      const next = region ?? BUILT_IN_REGION;
      tiles = next.tiles;
      if (sameRegion(next, current)) return;
      current = next;
      for (const listener of listeners) listener();
    })
    .catch(() => {});
  return asked;
}
