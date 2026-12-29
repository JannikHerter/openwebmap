import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { BBox, Position, TrafficEvent } from "@openwebmap/shared";
import { germanTime } from "../schedule.ts";
import { streamRecords, type XmlNode } from "../xml.ts";
import { emptySnapshot, type SourceContext, type SourceInfo, type TrafficSource } from "./types.ts";

/** Display only, with one continuous, half-open window. No matching or penalties. */
export interface Notice {
  id: string;
  line: Position[];
  start: number;
  end: number;
  changed?: number;
  road?: string;
  description: string[];
  kind?: TrafficEvent["kind"];
  measure?: string;
  title?: string;
}

export interface Bulletin {
  notices: Notice[];
  dataAt?: number;
}

export const DAY = 86400;

export function noticeSource(
  info: Omit<SourceInfo, "provides" | "attribution">,
  read: (ctx: SourceContext) => Promise<Bulletin>,
): TrafficSource {
  return {
    timedNotices: true,
    info: { ...info, provides: ["events"], attribution: `${info.publisher} (${info.license})` },
    async poll(ctx) {
      const { notices, dataAt } = await read(ctx);
      const now = ctx.now();
      const snapshot = emptySnapshot();
      if (dataAt !== undefined) {
        if (!(dataAt <= now + 60_000 && now - dataAt <= (info.maxDataAgeS ?? DAY) * 1000))
          throw new Error(`${info.id}: stale or invalid publication time`);
        snapshot.dataAt = dataAt;
      }
      const seen = new Set<string>();
      for (const n of notices) {
        const first = n.line[0];
        if (!first || !n.id || !(n.start < n.end && n.end > now) || seen.has(n.id)) continue;
        seen.add(n.id);
        const kind = n.kind ?? "roadworks";
        const closed = kind === "closure";
        snapshot.events.push({
          id: `${info.id}:${n.id}`,
          source: info.id,
          kind,
          road: n.road,
          title: n.title ?? (closed ? "Road closed" : "Roadworks"),
          measure:
            n.measure ??
            (closed ? "roadClosed" : kind === "roadworks" ? "MaintenanceWorks" : undefined),
          description: n.description,
          startsAt: new Date(n.start).toISOString(),
          endsAt: new Date(n.end).toISOString(),
          active: n.start <= now,
          blocking: false,
          updatedAt: new Date(
            Math.min(
              now,
              n.changed !== undefined && Number.isFinite(n.changed) ? n.changed : (dataAt ?? now),
            ),
          ).toISOString(),
          geometry:
            n.line.length === 1
              ? { type: "Point", coordinates: first }
              : { type: "LineString", coordinates: n.line },
        });
      }
      snapshot.itemCount = snapshot.events.length;
      return snapshot;
    },
  };
}

/** For publishers without ids. Never put free text in a URL. */
export const noticeId = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);

export function inside(p: unknown, [w, s, e, n]: BBox): p is Position {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    p.every(Number.isFinite) &&
    p[0] >= w &&
    p[0] <= e &&
    p[1] >= s &&
    p[1] <= n
  );
}

export function string(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function instant(value: unknown): number {
  const text = string(value);
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(text) &&
    new Date(Date.parse(text.slice(0, 10))).toJSON()?.startsWith(text.slice(0, 10))
    ? Date.parse(text)
    : Number.NaN;
}

/** Inclusive civil dates in central Europe. Advance by a calendar day even at a clock change. */
export function midnight(date: string, next = false): number {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day || new Date(date).toJSON()?.slice(0, 10) !== date) return Number.NaN;
  return germanTime(year, month, day + Number(next));
}

export async function download(url: string, ctx: SourceContext) {
  const res = await fetch(url, {
    headers: { "user-agent": ctx.userAgent },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok || !res.body) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body) {
    size += part.length;
    if (size > 12 * 1024 * 1024) throw new Error("traffic file too large");
    parts.push(part);
  }
  return {
    bytes: Buffer.concat(parts),
    modified: Date.parse(res.headers.get("last-modified") ?? ""),
  };
}

export async function json(url: string, ctx: SourceContext): Promise<unknown> {
  return JSON.parse((await download(url, ctx)).bytes.toString("utf8"));
}

export async function xml(bytes: Uint8Array, root: string): Promise<XmlNode> {
  let result: XmlNode | undefined;
  const count = await streamRecords(Readable.from([bytes]), root, (node) => {
    result = node;
  });
  if (!result || count !== 1) throw new Error(`expected one ${root}`);
  return result;
}

export function fields(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Fail a truncated snapshot rather than silently losing part of the country. */
export function features(value: unknown) {
  const page = fields(value);
  if (
    page.type !== "FeatureCollection" ||
    !Array.isArray(page.features) ||
    page.features.length !== page.numberMatched ||
    (page.numberReturned !== undefined && page.features.length !== page.numberReturned)
  )
    throw new Error("invalid or incomplete WFS snapshot");
  return page.features.map((f) => ({ p: fields(f?.properties), geometry: fields(f?.geometry) }));
}
