import type { Finding, StandingSign } from "./compare.ts";

/** What OpenStreetMap says about a way today. The router's copy is days to weeks older. */
export type OsmWay = {
  id: number;
  visible?: boolean;
  timestamp: string;
  tags?: Record<string, string>;
};

export type Standing =
  /** The road still has no limit or another one. */
  | "open"
  /** The road says the sign's limit by now, or in one direction, or at some hours. */
  | "already mapped"
  | "road is gone";

/** The tags that hold for cars (not `maxspeed:hgv`, not `check_date:maxspeed`). */
const LIMIT_KEY =
  /^(maxspeed(:(forward|backward|both_ways|lanes|conditional|variable|type)(:.*)?)?|(zone|source):maxspeed(:.*)?)$/;

/** Numbers that are no limit: the hours of `30 @ (22:00-06:00)`, the date of a survey. */
const CONDITION_OR_DATE = /@\s*(\([^)]*\)|[^;]*)|\d{4}[\d-]*/g;

export function standing({ signKph }: Finding<StandingSign>, way: OsmWay | undefined): Standing {
  if (!way || way.visible === false) return "road is gone";
  const known = Object.entries(way.tags ?? {}).some(
    ([key, value]) =>
      LIMIT_KEY.test(key) &&
      value
        .replace(CONDITION_OR_DATE, "")
        .split(/\D+/)
        .some((n) => Number(n || NaN) === signKph),
  );
  if (known) return "already mapped";
  return "open";
}

/**
 * The day of the road's last edit, if it came after the sign was seen. A hint for the person who
 * looks, no more: of 75 errors confirmed by eye in Amsterdam, 56 had survived a later edit.
 */
export function editedSince({ sign }: Finding<StandingSign>, way: OsmWay | undefined) {
  return way && Date.parse(way.timestamp) > Date.parse(sign.lastSeen)
    ? way.timestamp.slice(0, 10)
    : undefined;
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
