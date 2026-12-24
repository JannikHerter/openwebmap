import type { Finding, StandingSign } from "./compare.ts";

/** What OpenStreetMap says about a way today. The router's copy is days to weeks older. */
export type OsmWay = {
  id: number;
  visible?: boolean;
  timestamp: string;
  tags?: Record<string, string>;
};

export type Standing =
  /** Nobody touched the road since the photo: the sign is the newer source. */
  | "open"
  /** The road says the sign's limit by now, or in one direction, or at some hours. */
  | "already mapped"
  /** Somebody edited the road after the photo. They may have seen a newer sign. */
  | "edited since"
  | "road is gone";

export function standing(
  { signKph, sign }: Finding<StandingSign>,
  way: OsmWay | undefined,
): Standing {
  if (!way || way.visible === false) return "road is gone";
  const known = Object.entries(way.tags ?? {}).some(
    ([key, value]) =>
      key.includes("maxspeed") && value.split(/\D+/).some((n) => Number(n || NaN) === signKph),
  );
  if (known) return "already mapped";
  return Date.parse(way.timestamp) > Date.parse(sign.lastSeen) ? "edited since" : "open";
}

const WAYS_PER_REQUEST = 200;

/** Reads the ways in few requests, one after the other. It never writes. */
export async function osmWays(ids: Iterable<number>, base: string): Promise<Map<number, OsmWay>> {
  const list = [...new Set(ids)];
  const ways = new Map<number, OsmWay>();
  for (let i = 0; i < list.length; i += WAYS_PER_REQUEST) {
    const part = list.slice(i, i + WAYS_PER_REQUEST);
    const res = await fetch(`${base}/api/0.6/ways.json?ways=${part.join(",")}`, {
      headers: { "user-agent": "street-sign-research/0.1" },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`OSM API answered ${res.status}`);
    const { elements } = (await res.json()) as { elements: OsmWay[] };
    for (const way of elements) ways.set(way.id, way);
  }
  return ways;
}
