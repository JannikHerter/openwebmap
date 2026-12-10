import { createHash, randomBytes } from "node:crypto";
import { SWEEP_MS } from "@openwebmap/shared/limits";
import { regionWithMargin } from "./region.ts";

/**
 * "Report a problem" → an anonymous OpenStreetMap note, sent by this service so the user's
 * browser never contacts openstreetmap.org (ADR 0004, ADR 0006). Our own limits keep the
 * shared server IP a good citizen: per (hashed) client IP and a daily total.
 */

export interface NoteInput {
  lat: number;
  lon: number;
  text: string;
}

/** The region we serve, with a margin: notes elsewhere aren't ours to send. */
const REGION = regionWithMargin(0.2);

export function validateNote(body: unknown): NoteInput | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const lat = Number(b.lat);
  const lon = Number(b.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return "lat/lon required";
  if (lon < REGION.west || lon > REGION.east || lat < REGION.south || lat > REGION.north)
    return "outside the region";
  const text = typeof b.text === "string" ? b.text.replace(/\r\n/g, "\n").trim() : "";
  if (text.length < 10) return "text too short";
  if (text.length > 1000) return "text too long";
  // a menu link, an old and a new website …; spam brings a list
  if (noteLinks(text) > 5) return "too many links";
  return { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6, text };
}

/**
 * Web links in a note, not counting a link to an OSM object (a menu note names its object).
 * OSM shows them as links to everyone, which is what spam is after (ADR 0006). Anywhere in a
 * word: "_https://…" is still a link to a reader, and a word boundary would let it through.
 */
export function noteLinks(text: string): number {
  let n = 0;
  for (const m of text.matchAll(/(?:(?:https?|ftp):\/\/|www\.)([^\s/?#)]+)([^\s)]*)/gi)) {
    const host = (m[1] ?? "").toLowerCase().replace(/^www\./, "");
    // only an object: a diary or a profile on openstreetmap.org is anyone's to write
    const object = /^\/(?:node|way|relation)\/\d+\/?$/i.test(m[2] ?? "");
    if (host !== "openstreetmap.org" || !object) n++;
  }
  return n;
}

/** Text as it appears on OSM: the user's words plus where it came from. */
export function noteText(text: string): string {
  return `${text}\n\n#OpenWebMap (via openwebmap)`;
}

export class NoteLimiter {
  private perClient = new Map<string, number[]>();
  private today = "";
  private todayCount = 0;
  private readonly perHour: number;
  private readonly perDay: number;
  /** Random per process: the hashes can't be turned back into addresses by trying them all. */
  private readonly salt = randomBytes(16).toString("hex");

  constructor(perHour = 5, perDay = 300) {
    this.perHour = perHour;
    this.perDay = perDay;
    // a client's hash goes an hour after its last note, also when no one else sends one
    setInterval(() => this.sweep(Date.now()), SWEEP_MS).unref();
  }

  /** How many clients it remembers (tests). */
  get size(): number {
    return this.perClient.size;
  }

  sweep(now: number) {
    for (const [key, times] of this.perClient)
      if (times.every((t) => now - t >= 3_600_000)) this.perClient.delete(key);
  }

  /** True if a note from this client may be sent now (and counts it). */
  take(clientIp: string, now = Date.now()): boolean {
    const day = new Date(now).toISOString().slice(0, 10);
    if (day !== this.today) {
      this.today = day;
      this.todayCount = 0;
      this.perClient.clear();
    }
    if (this.todayCount >= this.perDay) return false;
    // never keep IPs: only a short hash for the hour window
    const key = createHash("sha256")
      .update(`${this.salt}:${day}:${clientIp}`)
      .digest("hex")
      .slice(0, 16);
    const recent = (this.perClient.get(key) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= this.perHour) return false;
    recent.push(now);
    this.perClient.set(key, recent);
    this.todayCount++;
    return true;
  }
}

/** Creates the note via the OSM API 0.6; returns its id. */
export async function createOsmNote(
  apiBase: string,
  note: NoteInput,
  userAgent: string,
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const body = new URLSearchParams({
    lat: String(note.lat),
    lon: String(note.lon),
    text: noteText(note.text),
  });
  const res = await fetchImpl(`${apiBase}/api/0.6/notes.json`, {
    method: "POST",
    headers: { "user-agent": userAgent, "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`OSM notes API: HTTP ${res.status}`);
  const data = (await res.json()) as { properties?: { id?: number } };
  const id = data.properties?.id;
  if (typeof id !== "number") throw new Error("OSM notes API: no note id");
  return id;
}
