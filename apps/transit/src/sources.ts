// How the live feeds are doing, for GET /v1/sources in the shape of the traffic service's: the
// realtime feeds (realtime.ts) and the shared vehicles (gbfs/). The monitor tells the operator
// about a line that is too old (scripts/monitor/feeds.py).
//
// A country's own realtime feed ("nl-1") has a line of its own. The operators' feeds
// ("fr-astuce-2") share one per country: of France's 246 about 20 are always down, which is
// their operators' business. Such a line is as old as the feed in the middle: it ages once more
// than half of its feeds have stopped, as when the proxy they all come through is down.
import type { FeedStatus } from "@openwebmap/shared";
import { IDLE_INTERVAL_S } from "./gbfs/polling.ts";
import type { GbfsStore } from "./gbfs/store.ts";
import type { RtRelay } from "./realtime.ts";

const HOUR = 3600;
/** A country without any delays is worse than one without a town's scooters. */
const REALTIME_MAX_AGE_S = 12 * HOUR;
const SHARING_MAX_AGE_S = 24 * HOUR;
/** Operators with fewer systems share a line. */
const MIN_SYSTEMS = 3;
const MAX_NAMED = 10;

interface Part {
  id: string;
  /** Its last good answer, or the time in its data when that is older (ms). */
  at?: number;
  /** It has data we use now. */
  works: boolean;
}

/** What the publisher's page and licence are: the timetables' page names each. */
const CREDITS = {
  license: "per feed, see the homepage",
  attribution: "the publishers on the homepage",
  homepage: "/api/transit/v1/credits",
};

/** The time by which at least half of the parts had news. */
function middle(parts: Part[]): number | undefined {
  const newestFirst = parts.map((p) => p.at ?? 0).sort((a, b) => b - a);
  return newestFirst[Math.ceil(parts.length / 2) - 1] || undefined;
}

type Info = Pick<
  FeedStatus,
  "id" | "name" | "country" | "publisher" | "provides" | "pollIntervalS" | "maxAgeS"
>;

function groupStatus(info: Info, parts: Part[]): FeedStatus {
  const at = middle(parts);
  const down = parts.filter((p) => !p.works).map((p) => p.id);
  const more = down.length > MAX_NAMED ? ` and ${down.length - MAX_NAMED} more` : "";
  return {
    ...info,
    ...CREDITS,
    itemCount: parts.length - down.length,
    feedCount: parts.length,
    ...(at !== undefined && { lastSuccessAt: new Date(at).toISOString() }),
    ...(down.length > 0 && {
      lastError: `no current data: ${down.slice(0, MAX_NAMED).join(", ")}${more}`,
    }),
  };
}

function realtimeSources(status: ReturnType<RtRelay["status"]>, now: number): FeedStatus[] {
  const ago = (s: number | null) => (s === null ? undefined : now - s * 1000);
  const realtime = { provides: ["realtime"], pollIntervalS: 60, maxAgeS: REALTIME_MAX_AGE_S };
  const own: FeedStatus[] = [];
  const operators = new Map<string, Part[]>();
  for (const f of status) {
    const country = f.id.slice(0, 2).toUpperCase();
    const at = ago(f.confirmedAgeS);
    const dataAt = ago(f.feedAgeS);
    if (/^[a-z]{2}-\d+$/.test(f.id)) {
      own.push({
        id: `realtime-${f.id}`,
        name: `Delays and alerts ${f.id}`,
        country,
        publisher: f.host,
        ...realtime,
        ...CREDITS,
        itemCount: f.served ? 1 : 0,
        ...(at !== undefined && { lastSuccessAt: new Date(at).toISOString() }),
        ...(dataAt !== undefined && { dataAt: new Date(dataAt).toISOString() }),
        ...(f.error && { lastError: f.error }),
      });
      continue;
    }
    const parts = operators.get(country) ?? [];
    operators.set(country, parts);
    parts.push({
      id: f.id,
      works: f.served,
      ...(at !== undefined && { at: Math.min(at, dataAt ?? at) }),
    });
  }
  const groups = [...operators].map(([country, parts]) =>
    groupStatus(
      {
        id: `realtime-${country.toLowerCase()}-operators`,
        name: `Delays and alerts of operators, ${country}`,
        country,
        publisher: "public transport operators",
        ...realtime,
      },
      parts,
    ),
  );
  return [...own, ...groups];
}

/**
 * The shared vehicles: a line per operator that runs the servers of several systems
 * ("sharing-nextbike.net"), one for all the others. A system nobody plans near is asked every few
 * hours only (gbfs/polling.ts), so its age counts against a day, and one that answers without any
 * vehicle and station has no news.
 */
function sharingSources(
  status: ReturnType<GbfsStore["status"]>,
  hosts: ReadonlyMap<string, string>,
  now: number,
): FeedStatus[] {
  const hostOf = (f: { feedId: string }) => hosts.get(f.feedId) ?? "";
  const systems = new Map<string, number>();
  for (const f of status) systems.set(hostOf(f), (systems.get(hostOf(f)) ?? 0) + 1);
  const lines = new Map<string, typeof status>();
  for (const f of status) {
    const host = (systems.get(hostOf(f)) ?? 0) >= MIN_SYSTEMS ? hostOf(f) : "";
    lines.set(host, [...(lines.get(host) ?? []), f]);
  }
  return [...lines].map(([host, feeds]) =>
    groupStatus(
      {
        id: host ? `sharing-${host}` : "sharing-others",
        name: `Shared bikes, scooters and cars (GBFS), ${host || "other operators"}`,
        country: "EU",
        publisher: host || "sharing operators",
        provides: ["sharing"],
        pollIntervalS: IDLE_INTERVAL_S,
        maxAgeS: SHARING_MAX_AGE_S,
      },
      feeds.map((f) => {
        const at = f.liveAt ? Date.parse(f.liveAt) : undefined;
        return {
          id: f.feedId,
          works: at !== undefined && !f.stale && now - at < SHARING_MAX_AGE_S * 1000,
          ...(at !== undefined && { at }),
        };
      }),
    ),
  );
}

export function transitSources(
  realtime: ReturnType<RtRelay["status"]> | undefined,
  sharing: ReturnType<GbfsStore["status"]> | undefined,
  sharingHosts: ReadonlyMap<string, string> = new Map(),
  now = Date.now(),
): FeedStatus[] {
  return [
    ...realtimeSources(realtime ?? [], now),
    ...sharingSources(sharing ?? [], sharingHosts, now),
  ];
}
