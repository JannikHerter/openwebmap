import { hash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { describeError } from "@openwebmap/shared/errors";
import { distanceM } from "@openwebmap/shared/geo";
import type { Matcher } from "../matcher.ts";
import { distanceToLineM } from "../polyline.ts";
import { germanTime } from "../schedule.ts";
import { coveredSpeeds } from "./french-cities-flow.ts";
import {
  type EdgeReading,
  type HamburgClass,
  type HamburgSegment,
  hamburgSnapshot,
  segmentKey,
} from "./hamburg-flow.ts";
import type { SourceContext, SourceSnapshot, TrafficSource } from "./types.ts";

/**
 * The traffic state of Barcelona's main streets: 534 sections, a new state every 5 minutes, open
 * data of the city (CC BY 4.0), no registration.
 * https://opendata-ajuntament.barcelona.cat/data/en/dataset/trams
 * https://opendata-ajuntament.barcelona.cat/data/en/dataset/transit-relacio-trams
 *
 * Quirks (from the 3,438 states of 1 to 23 December 2026):
 * - The lines are drawn in either direction. Which way the traffic drives is in the names only:
 *   "Numància (Diagonal a Travessera de les Corts)", see `orientSections`.
 * - Half of the states are "no data"; 136 sections never had a state 1 to 5.
 * - State 6, "closed", stays for weeks where nothing is closed: not used.
 * - Some sections are broken: one was "very dense" for the whole month, others change between
 *   "no data" and a jam, at night too (`FreeSections`).
 */

const STATES_URL = "https://www.bcn.cat/transit/dades/dadestrams.dat";
const SECTIONS_URL =
  "https://opendata-ajuntament.barcelona.cat/data/dataset/1090983a-1c40-4609-8620-14ad49aae3ab/resource/1d6c814c-70ef-4147-aa16-a49ddb952f72/download/transit_relacio_trams.csv";
/** The sections change about once a year. */
const SECTIONS_MAX_AGE_MS = 24 * 3600_000;
/** … and after a failed download the old ones do for another hour. */
const SECTIONS_RETRY_MS = 3600_000;
const MAX_AGE_MS = 20 * 60_000;
const FREE_WITHIN_MS = 24 * 3600_000;

/** 1 very fluid, 2 fluid, 3 dense, 4 very dense, 5 congested (0 no data, 6 closed: not used). */
const STATES: Record<string, HamburgClass> = {
  1: "fliessend",
  2: "fliessend",
  3: "dicht",
  4: "zäh",
  5: "stockend",
};

export interface Section {
  id: string;
  line: Position[];
  historyKey: string;
}

interface NamedSection extends Omit<Section, "historyKey"> {
  street: string;
  from: string;
  to: string;
}

const GENERIC =
  /\b(?:av|avinguda|c|carrer|pl|placa|pg|passeig|ctra|carretera|rda|ronda|gran via|de|del|dels|la|les|els|el|d|l)\b/g;

/** "Pl. Joan Carles I" and "Pl Joan Carles I", "Travessera de les Corts" and "Trav. Les Corts". */
function nameKey(name: string): string {
  const plain = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return plain.replace(GENERIC, " ").replace(/\s+/g, " ").trim() || plain;
}

/** `Tram,Descripció,Coordenades`: `1,"Diagonal (Ronda de Dalt a Doctor Marañón)","lon,lat,…"`. */
export function parseSections(csv: string): NamedSection[] {
  const out: NamedSection[] = [];
  for (const row of csv.split("\n")) {
    const [, id, name, coordinates] =
      /^(\d+),"([^"]*)","([\d.,\s-]+)"\s*$/.exec(row.replace(/\r$/, "")) ?? [];
    const [, street, from, to] = /^(.*?)\s*\((.*?) (?:a|-) (.*)\)$/.exec(name ?? "") ?? [];
    if (!id || !coordinates || !street || !from || !to) continue;
    const n = coordinates.split(",").map(Number);
    const line: Position[] = [];
    for (let i = 0; i + 1 < n.length; i += 2) {
      const at: Position = [n[i] as number, n[i + 1] as number];
      if (at.every(Number.isFinite)) line.push(at);
    }
    if (line.length < 2) continue;
    out.push({ id, line, street: nameKey(street), from: nameKey(from), to: nameKey(to) });
  }
  return out;
}

/** The name fits one end better than the other by this much, over both ends. */
const MIN_CLEAR_M = 150;
const FAR_M = 1000;

/**
 * Turns every line the way the traffic drives. A section goes from one cross street to another,
 * and other sections tell where those are: the ones on that street, and the ones that start or
 * end there. Left out: sections whose ends stay unclear (45 of 527), and three pairs with the
 * same name twice, where one of the two must run the other way.
 */
export function orientSections(sections: readonly NamedSection[]): Section[] {
  const byStreet = new Map<string, NamedSection[]>();
  const byEnd = new Map<string, NamedSection[]>();
  const add = (map: typeof byEnd, name: string, s: NamedSection) =>
    map.set(name, [...(map.get(name) ?? []), s]);
  for (const s of sections) {
    add(byStreet, s.street, s);
    add(byEnd, s.from, s);
    add(byEnd, s.to, s);
  }

  const away = (p: Position, name: string, of: NamedSection): number => {
    let best = FAR_M;
    for (const s of byStreet.get(name) ?? [])
      if (s !== of) best = Math.min(best, distanceToLineM(p, s.line));
    for (const s of byEnd.get(name) ?? []) {
      // (the same stretch the other way has both names at both ends)
      const twin =
        s.street === of.street &&
        ((s.from === of.from && s.to === of.to) || (s.from === of.to && s.to === of.from));
      if (!twin)
        best = Math.min(
          best,
          distanceM(p, s.line[0] as Position),
          distanceM(p, s.line.at(-1) as Position),
        );
    }
    return best;
  };
  const sameName = (a: NamedSection, b: NamedSection) =>
    a !== b && a.street === b.street && a.from === b.from && a.to === b.to;
  return sections.flatMap((s) => {
    if (byStreet.get(s.street)?.some((o) => sameName(s, o))) return [];
    const [first, last] = [s.line[0] as Position, s.line.at(-1) as Position];
    const asDrawn = away(first, s.from, s) + away(last, s.to, s);
    const turned = away(last, s.from, s) + away(first, s.to, s);
    if (Math.abs(asDrawn - turned) < MIN_CLEAR_M) return [];
    const line = asDrawn < turned ? s.line : s.line.toReversed();
    // The city can reuse a number. Only the same street, extent and direction inherit its history.
    const historyKey = hash(
      "sha256",
      JSON.stringify([s.id, s.street, s.from, s.to, line]),
      "base64url",
    );
    return { id: s.id, line, historyKey };
  });
}

/** `section#yyyymmddhhmmss#state#forecast`, in Barcelona's local time. */
export function parseStates(
  text: string,
  now: number,
): Array<{ id: string; state: string; at: number }> {
  return [...text.matchAll(/^(\d+)#(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)\d\d#(\d)#\d\s*$/gm)].flatMap(
    ([, id, y, mo, d, h, mi, state]) => {
      // (Spain's mainland and Germany keep the same time; in the hour that comes twice when the
      // clocks go back, the first one is taken for the second, and the poll fails)
      const at = germanTime(Number(y), Number(mo), Number(d), Number(h), Number(mi));
      return id && state && Math.abs(now - at) <= MAX_AGE_MS ? { id, state, at } : [];
    },
  );
}

/**
 * Which slow states to believe: those of sections that were free within the last day. A broken one
 * never is. Keep just the last free measurement, never a speed or a match from an old graph.
 */
export class FreeSections {
  private lastFree = new Map<string, number>();

  believes(key: string, state: string, at: number): boolean {
    if (STATES[state] === "fliessend") this.lastFree.set(key, at);
    const free = this.lastFree.get(key);
    return free !== undefined && free <= at && at - free <= FREE_WITHIN_MS;
  }

  async restore(ctx: SourceContext): Promise<void> {
    if (!ctx.stateDir) return;
    try {
      const saved = JSON.parse(await readFile(join(ctx.stateDir, "barcelona-free.json"), "utf8"));
      for (const [key, at] of Object.entries(saved)) {
        if (typeof at === "number" && Number.isSafeInteger(at)) this.lastFree.set(key, at);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        ctx.log(`barcelona-flow: cannot read free states: ${describeError(err)}`);
    }
  }

  async save(
    ctx: SourceContext,
    sections: ReadonlyMap<string, Section>,
    measuredAt: number,
  ): Promise<void> {
    const recent = new Map<string, number>();
    const latest = ctx.now() + MAX_AGE_MS;
    for (const { historyKey } of sections.values()) {
      const at = this.lastFree.get(historyKey);
      if (at !== undefined && at >= measuredAt - FREE_WITHIN_MS && at <= latest)
        recent.set(historyKey, at);
    }
    this.lastFree = recent;
    if (!ctx.stateDir) return;
    const file = join(ctx.stateDir, "barcelona-free.json");
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(Object.fromEntries(recent)));
      await rename(tmp, file);
    } catch (err) {
      ctx.log(`barcelona-flow: cannot save free states: ${describeError(err)}`);
    }
  }
}

export function barcelonaSegments(
  sections: ReadonlyMap<string, Section>,
  states: ReturnType<typeof parseStates>,
  free: FreeSections,
): HamburgSegment[] {
  return states.flatMap(({ id, state, at }) => {
    const section = sections.get(id);
    const known = STATES[state];
    if (!section || !known || !free.believes(section.historyKey, state, at)) return [];
    return {
      key: segmentKey(section.line),
      id: `barcelona-flow:${id}`,
      line: section.line,
      state: known,
      measuredAt: new Date(at).toISOString(),
    };
  });
}

/** Most of a match lies this close to the section's line (the city's lines run along the kerb). */
const MAX_OFF_M = 30;

/**
 * Whether a match follows the line, both ways round. The streets are mostly one-way: against its
 * direction Valhalla drives round the block instead of finding nothing.
 */
export function follows(line: Position[], shape: Position[]): boolean {
  const near = (points: Position[], other: Position[]) => {
    const off = every25m(points)
      .map((p) => distanceToLineM(p, other))
      .sort((a, b) => a - b);
    return (off[Math.floor(0.9 * (off.length - 1))] ?? Number.POSITIVE_INFINITY) <= MAX_OFF_M;
  };
  return near(line, shape) && near(shape, line);
}

function every25m(line: Position[]): Position[] {
  return line.flatMap((a, i) => {
    const b = line[i + 1];
    if (!b) return [a];
    const n = Math.max(1, Math.floor(distanceM(a, b) / 25));
    return Array.from(
      { length: n },
      (_, k): Position => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n],
    );
  });
}

type SectionMatcher = Pick<Matcher, "cached" | "match">;

/** The matcher, without the matches that leave the line. */
export function followingMatcher(matcher: SectionMatcher): SectionMatcher {
  type Match = ReturnType<Matcher["cached"]>;
  const checked = <M extends Match>(match: M, line: Position[]) =>
    match && !follows(line, match.shape) ? undefined : match;
  return {
    cached: (req) => checked(matcher.cached(req), req.coords),
    match: async (req) => checked(await matcher.match(req), req.coords),
  };
}

async function fetchText(url: string, ctx: SourceContext): Promise<string> {
  const res = await fetch(url, {
    headers: { "user-agent": ctx.userAgent },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.text();
}

export function createBarcelonaFlowSource(): TrafficSource {
  let sections: ReadonlyMap<string, Section> = new Map();
  let loadedAt = Number.NEGATIVE_INFINITY;
  const free = new FreeSections();

  async function loadSections(ctx: SourceContext): Promise<void> {
    if (ctx.now() - loadedAt < SECTIONS_MAX_AGE_MS) return;
    try {
      const loaded = orientSections(parseSections(await fetchText(SECTIONS_URL, ctx)));
      if (!loaded.length) throw new Error("no sections in the file");
      if (!sections.size) await free.restore(ctx);
      sections = new Map(loaded.map((s) => [s.id, s]));
      loadedAt = ctx.now();
    } catch (err) {
      if (!sections.size) throw err;
      loadedAt = ctx.now() - SECTIONS_MAX_AGE_MS + SECTIONS_RETRY_MS;
      ctx.log(`barcelona-flow: keeping the old sections: ${describeError(err)}`);
    }
  }

  return {
    info: {
      id: "barcelona-flow",
      name: "Barcelona – estat del trànsit",
      country: "ES",
      // Both apps show publisher and license. Keep the city's required wording there too.
      publisher: "Source of the data: Barcelona City Council",
      license: "CC BY 4.0 · modified by OpenWebMap",
      attribution: "Source of the data: Barcelona City Council (CC BY 4.0), modified",
      homepage: "https://opendata-ajuntament.barcelona.cat/data/en/dataset/trams",
      provides: ["flow"],
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      await loadSections(ctx);
      const states = parseStates(await fetchText(STATES_URL, ctx), ctx.now());
      // a file that is no longer written must not look like a city without traffic
      if (!states.length) throw new Error("barcelona-flow: no current states");
      const segments = barcelonaSegments(sections, states, free);
      // Expire by measurement time like believes(): two polls can see the same delayed file.
      const measuredAt = states.reduce((latest, s) => Math.max(latest, s.at), 0);
      await free.save(ctx, sections, measuredAt);
      const readings: EdgeReading[] = [];
      const { matchErrors, pending, ...snapshot } = await hamburgSnapshot(
        segments,
        followingMatcher(ctx.matcher),
        ctx.now(),
        undefined,
        "barcelona-flow",
        readings,
      );
      snapshot.edgeSpeeds = await coveredSpeeds(readings, ctx.matcher);
      if (matchErrors) ctx.log(`barcelona-flow: ${matchErrors} map-matching requests failed`);
      if (pending) ctx.log(`barcelona-flow: match budget used up, ${pending} sections next poll`);
      return snapshot;
    },
  };
}
