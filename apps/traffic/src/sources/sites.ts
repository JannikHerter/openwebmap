import type { Position, SourceId, TrafficEvent } from "@openwebmap/shared";
import type { Period, TextDates } from "../closure-dates.ts";
import { lineLengthM } from "../polyline.ts";
import { type Classified, days } from "./situations.ts";

/**
 * Shared by the feeds of roadworks and closures that are small files, one record per stretch of
 * road, with a line of coordinates and plain text (German states, Berlin, CIFS): what a parser
 * reads from a record (`Site`), and how that becomes an event and a closure.
 */
export interface Site {
  /** Unique in the source, or shared by the pieces of one site. */
  id: string;
  /** What the pieces of one site have in common, where that isn't their id. */
  siteKey?: string;
  /** English fallback title; the apps translate `measure`. */
  title: string;
  /** What the record says is done to the road (`TrafficEvent.measure`), if the apps know it. */
  measure?: string;
  kind: TrafficEvent["kind"];
  cause?: string;
  /** "B101" */
  road?: string;
  /** The text that names the street; the closure has to lie on it (`contradicts`). */
  street?: string;
  /** The letter of the road's number, where only that is known. */
  roadLetter?: string;
  /** The publisher's texts. */
  description: string[];
  /**
   * What the router does while it is in force: "hard" = the road is closed, "soft" = a heavy
   * penalty (closed for through traffic, or probably closed), "none" = only shown.
   */
  closes: "hard" | "soft" | "none";
  /** The line is in driving direction and only that direction is closed. */
  oneWay?: boolean;
  line: Position[];
  /** Epoch ms; NaN when the record doesn't say. `end` is the first moment it is over. */
  start: number;
  end: number;
  /** Closed in several periods, open between them; `start` and `end` are the first and last. */
  periods?: Period[];
  /** The works around a closure go on after its `end`, until then. */
  worksEnd?: number;
  /** When the publisher last changed it (epoch ms, or NaN). */
  changed: number;
  /** In force only at some hours or days between `start` and `end`: whether it is at `now`. */
  activeAt?: (now: number) => boolean;
}

/**
 * How far from the publisher's line the closed road may be. The lines lie on the road, but say
 * nothing about the driving direction (see `closureEdges`).
 */
const LINE_SNAP_M = 12;

/** A closure nobody has touched for a year may be over. */
const UNTOUCHED_MS = days(365);

/** Pipes and cables are laid metre by metre: nobody digs up more than this at once. */
const PIPES = /(?<!um)leitung|kabel|kanal|breitband|glasfaser|hausanschl/i;
const PIPES_M = 1000;

/** How far a record that closes its road is trusted for routing. */
function trusted(site: Site, now: number): Site["closes"] {
  if (site.closes !== "hard") return site.closes;
  const doubtful =
    now - site.changed > UNTOUCHED_MS ||
    // (on working days: nobody works on a public holiday, or in the rain)
    !!site.activeAt ||
    (PIPES.test(site.description.join(" ")) && lineLengthM(site.line) > PIPES_M);
  return doubtful ? "soft" : "hard";
}

/** The later start, the earlier end; whichever is known. */
export const later = (a: number, b: number) => (a > b || Number.isNaN(b) ? a : b);
export const earlier = (a: number, b: number) => (a < b || Number.isNaN(b) ? a : b);

const ALWAYS: Period = { start: Number.NaN, end: Number.NaN };

/**
 * `site` closed only in the periods its text gives, where those are narrower than the record's; as
 * works without a closure when the two have no day in common. A penalty at most when the text's
 * dates aren't all understood, or it only gives an end before the record's.
 */
export function closedWithin(site: Site, dates: TextDates): Site {
  if (site.closes === "none") return site;
  const periods = (dates.periods.length ? dates.periods : [ALWAYS])
    .map((p) => ({ start: later(site.start, p.start), end: earlier(site.end, p.end) }))
    .filter((p) => p.start < p.end);
  const [first, last] = [periods[0], periods.at(-1)];
  if (!first || !last) {
    const { oneWay: _, ...works } = site;
    return { ...works, ...WORKS, closes: "none" };
  }
  const unsure =
    dates.unsure || dates.periods.some((p) => Number.isNaN(p.start) && p.end < site.end);
  const worksEnd = site.worksEnd ?? site.end;
  return {
    ...site,
    closes: unsure ? "soft" : site.closes,
    start: first.start,
    end: last.end,
    ...(periods.length > 1 ? { periods } : {}),
    ...(last.end < worksEnd ? { worksEnd } : {}),
  };
}

/** Works that leave the road open. */
export const WORKS = {
  kind: "roadworks",
  title: "Roadworks",
  measure: "ConstructionWorks",
} as const;

const iso = (ms: number) => (Number.isFinite(ms) ? new Date(ms).toISOString() : undefined);

/** Texts of a record without empty and repeated ones, each on one line. */
export function textLines(...texts: Array<string | null | undefined | false>): string[] {
  const lines = texts
    .map((t) => (t || "").replace(/\s+/g, " ").trim().slice(0, 500))
    // ("-", "A", "F": what people type into a mandatory field)
    .filter((t) => t.length > 2);
  return [...new Set(lines)];
}

/** One record at `now`; undefined when it is over or has no line. */
function siteItem(source: SourceId, site: Site, now: number): Classified | undefined {
  if (site.periods) {
    const { periods, ...once } = site;
    // the current one or the next
    return siteItem(source, { ...once, ...periods.find((p) => p.end > now) }, now);
  }
  const { line, start, end, worksEnd, changed } = site;
  const first = line[0];
  if (!first) return undefined;
  if (end <= now) {
    if (worksEnd === undefined || worksEnd <= now) return undefined;
    const { worksEnd: _, ...works } = { ...site, ...WORKS, closes: "none" as const, start: end };
    return siteItem(source, { ...works, end: worksEnd }, now);
  }
  const active = !(start > now) && (site.activeAt?.(now) ?? true);
  const closes = trusted(site, now);
  const event: TrafficEvent = {
    id: `${source}:${site.id}`,
    source,
    kind: site.kind,
    title: site.title,
    description: site.description,
    active,
    blocking: active && closes === "hard",
    geometry:
      line.length > 1
        ? { type: "LineString", coordinates: line }
        : { type: "Point", coordinates: first },
    updatedAt: new Date(Number.isFinite(changed) ? Math.min(changed, now) : now).toISOString(),
  };
  if (site.measure) event.measure = site.measure;
  if (site.road) event.road = site.road;
  if (site.cause) event.cause = site.cause;
  const startsAt = iso(start);
  const endsAt = iso(end);
  if (startsAt) event.startsAt = startsAt;
  if (endsAt) event.endsAt = endsAt;
  if (closes === "none" || line.length < 2) return { event, lines: [], rampOnly: false };
  if (active && closes === "soft") event.penalized = true;
  if (closes === "hard") event.routable = true;
  return {
    event,
    lines: active ? [line] : [],
    allLines: [line],
    rampOnly: false,
    ...(site.oneWay ? { oneWay: true } : {}),
    road: {
      ...(site.road ? { number: site.road } : {}),
      ...(site.roadLetter ? { letter: site.roadLetter } : {}),
      ...(site.street ? { text: site.street } : {}),
    },
    maxSnapM: LINE_SNAP_M,
    ...(active ? { closure: closes } : {}),
  };
}

/** The same for two records of one closure: once per direction (the line reversed), once per lane. */
function twinKey(s: Site): string {
  const line = s.line.join(" ");
  const back = s.oneWay ? line : s.line.toReversed().join(" ");
  const [drawn] = [line, back].sort();
  const periods = s.periods?.flatMap((p) => [p.start, p.end]) ?? [];
  return [s.closes, s.oneWay, s.start, s.end, ...periods, s.title, ...s.description, drawn].join(
    "|",
  );
}

const siteKey = (s: Site) => [s.siteKey ?? s.id, s.closes, s.start, s.end].join("|");

/** A piece this short beside one four times as long is only the mouth of a side road. */
const MOUTH_M = 50;

/**
 * Without the mouths of the side roads along a closed road. The long piece closes the junctions
 * already, and closing a road means closing it to its next junction: the first ten metres of an
 * open road (once it was the signed detour) would close all of it.
 */
function withoutMouths(sites: readonly Site[]): Site[] {
  const lengths = sites.map((s) => (s.closes === "none" ? 0 : lineLengthM(s.line)));
  const longest = new Map<string, number>();
  sites.forEach((s, i) => {
    const key = siteKey(s);
    longest.set(key, Math.max(longest.get(key) ?? 0, lengths[i] as number));
  });
  return sites.filter((s, i) => {
    const m = lengths[i] as number;
    return s.closes === "none" || m >= MOUTH_M || (longest.get(siteKey(s)) as number) < 4 * m;
  });
}

/**
 * The records in force or still to come. One given twice is one event; the pieces of a site that
 * share an id get a number each.
 */
export function siteItems(source: SourceId, sites: readonly Site[], now: number): Classified[] {
  const seen = new Set<string>();
  const pieces = new Map<string, number>();
  const out: Classified[] = [];
  for (const site of withoutMouths(sites)) {
    const twin = twinKey(site);
    if (seen.has(twin)) continue;
    seen.add(twin);
    const piece = (pieces.get(site.id) ?? 0) + 1;
    pieces.set(site.id, piece);
    const id = piece > 1 ? `${site.id}~${piece}` : site.id;
    const item = siteItem(source, { ...site, id }, now);
    if (item) out.push(item);
  }
  return out;
}

/** The last change in a file (epoch ms). One dated in the future says nothing. */
export function newestChange(
  sites: ReadonlyArray<Pick<Site, "changed">>,
  now: number,
): number | undefined {
  let newest: number | undefined;
  for (const { changed } of sites)
    if (changed <= now && !(newest !== undefined && changed <= newest)) newest = changed;
  return newest;
}

/** Weeks, because nobody at a road authority may change anything over Christmas. */
const STOPPED_MS = days(21);

/**
 * Fails a poll whose newest change is weeks old: the publisher's file has stopped, and its
 * closures expire like those of a server that doesn't answer. Returns the newest change, for the
 * snapshot (`dataAt`).
 */
export function verifyAlive(
  sites: ReadonlyArray<Pick<Site, "changed">>,
  now: number,
  limitMs = STOPPED_MS,
): number {
  const newest = newestChange(sites, now);
  if (newest === undefined) throw new Error("no dated records in the feed");
  if (now - newest <= limitMs) return newest;
  throw new Error(`nothing new in the feed since ${new Date(newest).toISOString()}`);
}

/** … and the operator hears of it the day before (`FeedStatus.maxDataAgeS`). */
export const QUIET_S = 20 * 86_400;

/** The files have 0.1 to 1 MB. */
const MAX_BYTES = 20 * 1024 * 1024;

/** The body, unless it is far too big for such a file: then it isn't read to its end. */
async function bodyOf(res: Response): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of res.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) throw new Error(`GET ${res.url} -> more than ${MAX_BYTES} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * A small file that is written once a day or so: asked for with the last answer's validators, so
 * an unchanged one costs a "304" and isn't read again. Servers without validators send it anew.
 */
export class SiteFile<T = Site[]> {
  private validators: Record<string, string> = {};
  private content: T | undefined;
  /** When the file was written, as its server says (epoch ms); undefined when it doesn't. */
  writtenAt: number | undefined;
  private readonly url: string;
  private readonly parse: (body: Buffer) => T;

  constructor(url: string, parse: (body: Buffer) => T) {
    this.url = url;
    this.parse = parse;
  }

  async read(userAgent: string): Promise<T> {
    const res = await fetch(this.url, {
      headers: { "user-agent": userAgent, ...this.validators },
      signal: AbortSignal.timeout(60_000),
    });
    if (res.status === 304 && this.content !== undefined) return this.content;
    if (!res.ok) throw new Error(`GET ${this.url} -> HTTP ${res.status}`);
    const content = this.parse(await bodyOf(res));
    const etag = res.headers.get("etag");
    const modified = res.headers.get("last-modified");
    // (only now: a file that couldn't be read is asked for again)
    this.content = content;
    const written = Date.parse(modified ?? "");
    this.writtenAt = Number.isFinite(written) ? written : undefined;
    this.validators = {
      ...(etag ? { "if-none-match": etag } : {}),
      ...(modified ? { "if-modified-since": modified } : {}),
    };
    return content;
  }
}

/** The features of a GeoJSON answer; throws on anything else (an error page, a login). */
export function geoJsonFeatures<P>(body: Buffer): Array<{ properties: P; geometry: unknown }> {
  const { features } = JSON.parse(body.toString("utf8")) as { features?: unknown };
  if (!Array.isArray(features)) throw new Error("no features in the answer");
  return features.filter((f) => f?.properties);
}

/** The lines of a GeoJSON LineString or MultiLineString, longitude first. */
export function linesOf(geometry: unknown): Position[][] {
  const g = geometry as { type?: string; coordinates?: unknown } | null;
  const parts =
    g?.type === "LineString"
      ? [g.coordinates]
      : g?.type === "MultiLineString" && Array.isArray(g.coordinates)
        ? g.coordinates
        : [];
  return parts
    .filter((part): part is unknown[] => Array.isArray(part))
    .map((part) =>
      part.flatMap((p): Position[] =>
        Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) ? [[p[0], p[1]]] : [],
      ),
    )
    .filter((line) => line.length >= 2);
}
