import type { Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { LineIndex } from "../along.ts";
import { datesIn, type Period, type TextDates } from "../closure-dates.ts";
import { type Closing, closingOf, MAX_TEXT } from "../closure-text.ts";
import { germanTime } from "../schedule.ts";
import {
  closedWithin,
  geoJsonFeatures,
  linesOf,
  QUIET_S,
  type Site,
  SiteFile,
  siteItems,
  textLines,
  verifyAlive,
  WORKS,
} from "./sites.ts";
import { applyItems } from "./situations.ts";
import type { SourceSnapshot, TrafficSource } from "./types.ts";

/**
 * Roadworks and closures on Brandenburg's federal, state and some district roads
 * (Landesbetrieb Straßenwesen Brandenburg). OGC API Features (GeoJSON), written once a day.
 * Open, no registration, Datenlizenz Deutschland – Namensnennung 2.0.
 * https://ogc-api.geobasis-bb.de/datasets/baustelleninfo
 *
 * One feature per section of a site and direction. `Status_Fahrstreifen` says whether the
 * section's lanes are closed; the text (`Verkehrsinformation`) is the same for all sections of a
 * site and tells what is closed, where and when.
 *
 * Quirks:
 * - The status alone closes nothing: sections are "gesperrt" too where one carriageway is led
 *   over the other, where only a side street is closed ("VOLLSPERRUNG auf der Dorfstraße,
 *   Abzweig von der L863") and after the closed phase is over. It takes the status, a
 *   "VOLLSPERRUNG" of the record's own road in the text, and the text's dates.
 * - A section closed in both directions comes twice, drawn once each way: one event
 *   (`siteItems`). One that comes once closes only the direction of its line.
 * - The field for the road number is spelled "Straßenummner".
 */

const URL =
  "https://ogc-api.geobasis-bb.de/datasets/baustelleninfo/collections/baustelleninfo/items?f=json&limit=2000";

interface Properties {
  ID?: string;
  Baustellen_Beginn?: string;
  Baustellen_Ende?: string;
  Ortsangabe?: string | null;
  Straßenummner?: string | null;
  Verkehrsinformation?: string | null;
  Status_Fahrstreifen?: string | null;
  Zeitstempel?: string;
}

const CLOSED = { kind: "closure", title: "Road closed", measure: "roadClosed" } as const;

/** "2026-12-31" → epoch ms of its start, or of its end. */
function day(text: string | undefined, end = false): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text ?? "");
  return m ? germanTime(Number(m[1]), Number(m[2]), Number(m[3]), end ? 24 : 0) : Number.NaN;
}

export interface TextClosure {
  dates: TextDates;
  closes: Closing;
}

/** Cars may pass again, on the road or on a track beside it, which the dates don't say. */
const REOPENED = /Teilfreigabe|\b(prov\w*|örtliche) Umfahrung/i;

/**
 * What takes back a closure wherever it stands in the text. Not "halbseitig" or a traffic light:
 * those are about another part of the site (the junction at the end of the closure), and the
 * closure's own paragraph is read more strictly (`closingOf`).
 */
const TAKEN_BACK =
  /(?<!Fußgängerverkehr |Radverkehr )(wieder frei|freigegeben|aufgehoben)|\bAn(lieger|wohner)[^.!]{0,40}\bfrei\b|\bnachts\b|\bnur (am|an|von|zwischen|in)\b/i;

/** The detour's heading, kept with it: "Umleitung ab 05.01.2027:". */
const DETOUR = /\n(?=[^\n]*Umleitung[^\n]*:)/;

const TOTAL = /Gesamt(zeitraum|dauer|maßnahme)/;
/** "Geplanter Gesamtzeitraum der Baumaßnahme: 23.06.2025 bis 31.12.2027", and nothing else. */
const PROJECT =
  /^\W*(Geplante[rs]? )?Gesamt(zeitraum|dauer)( der (Baum|M)aßnahme)?:? *(vom )?[\d.]+ (bis|-|–) [\d.]+\s*$/;

/**
 * The closure of `road` that the text describes, with its dates; undefined when it describes none,
 * or one of another road.
 */
export function closureInText(
  whole: string,
  road: string,
  record?: Period,
): TextClosure | undefined {
  // the detour is a list of road numbers of its own, up to the next paragraph
  const [what = "", ...detours] = whole.slice(0, MAX_TEXT).split(DETOUR);
  // the whole project's time says nothing about the closure
  const lines = what.split("\n").filter((l) => !PROJECT.test(l));
  const told = lines.filter((l) => !TOTAL.test(l)).join("\n");
  const at = told.indexOf("VOLLSPERRUNG");
  if (at < 0) return undefined;
  // "VOLLSPERRUNG auf der L30, …", "VOLLSPERRUNG vom … bis …\nauf der B5 ab …"
  const [item = "", ...later] = told.slice(at).split(/\n\s*>/);
  const first = /\b([ABLK]) ?(\d{1,4}[a-zA-Z]?)\b/.exec(item);
  if (!first || `${first[1]}${first[2]}` !== road) return undefined;
  if (/Abzweig|kommunale/i.test(item.slice(0, first.index))) return undefined;

  const [paragraph = ""] = item.split(/\n\s*\n/);
  const closing = closingOf(paragraph);
  const closes = closing === "hard" && TAKEN_BACK.test(whole) ? "soft" : closing;
  // what stands above it ("3. Bauabschnitt vom … bis …\n> VOLLSPERRUNG"), but not another item
  // ("> Halbseitige Sperrung vom …")
  const above = told.slice(0, at).split(/\n\s*>/);
  const near = (s: string, i: number) =>
    (i === 0 || i === above.length - 1) && !/halbseitig/i.test(s);
  const heading = above.filter(near).join("\n\n");
  const own = datesIn(paragraph, record);
  // the dates of its own count before those above it; anything about time elsewhere casts a doubt
  const has = own.periods.length > 0 || own.unsure;
  const dates = has ? own : datesIn(`${heading}\n${item}`, record);
  const others = [
    ...(has ? [heading, item.slice(paragraph.length)] : []),
    ...above.filter((s, i) => !near(s, i)),
    ...later,
    ...lines.filter((l) => TOTAL.test(l)),
    ...detours,
  ];
  const unsure =
    whole.length > MAX_TEXT ||
    dates.unsure ||
    others.map((t) => datesIn(t, record)).some((d) => d.unsure || d.periods.length > 0);
  return { dates: { ...dates, unsure }, closes };
}

const SAME_SECTION_M = 100;

/** Whether two lines run between the same places, whichever way each is drawn. */
function sameSection(a: Position[], b: Position[]): boolean {
  const [a1, a2, b1, b2] = [a[0], a.at(-1), b[0], b.at(-1)] as [
    Position,
    Position,
    Position,
    Position,
  ];
  const near = (p: Position, q: Position) => distanceM(p, q) < SAME_SECTION_M;
  return (near(a1, b1) && near(a2, b2)) || (near(a1, b2) && near(a2, b1));
}

/** As far apart as two drawings of one lane may be. */
const SAME_LINE_M = 15;
/** Two sections that follow each other share an end. */
const OVERLAP_M = 30;

/** Whether `open` runs along the closed line for more than an end. */
function runsAlong(open: Position[], closed: Position[]): boolean {
  const along = (a: Position[], b: Position[]) => {
    const index = new LineIndex(b, SAME_LINE_M);
    let m = 0;
    for (let i = 1; i < a.length; i++) {
      const [p, q] = [a[i - 1], a[i]] as [Position, Position];
      if (index.near(p) && index.near(q)) m += distanceM(p, q);
    }
    return m > OVERLAP_M;
  };
  // (a segment longer than the overlap has no end in it: then the other line's segments do)
  return along(open, closed) || along(closed, open);
}

/** Pure, unit-tested. */
export function parseBrandenburg(body: Buffer): Site[] {
  const features = geoJsonFeatures<Properties>(body).flatMap(({ properties, geometry }) => {
    const line = linesOf(geometry)[0];
    return properties.ID && line
      ? [
          {
            p: properties,
            line,
            road: properties.Straßenummner?.replace(/\s/g, ""),
            shut: properties.Status_Fahrstreifen === "Fahrstreifen gesperrt",
            text: properties.Verkehrsinformation ?? "",
          },
        ]
      : [];
  });
  const shut = features.filter((f) => f.shut);
  // (the status is one of a direction: "Fahrstreifen offen in positive Richtung")
  const open = features.filter((f) => !f.shut && /offen/.test(f.p.Status_Fahrstreifen ?? ""));
  const drawn = new Set(shut.map(({ line }) => line.join(" ")));

  return features.map(({ p, line, road, shut: gesperrt, text }): Site => {
    const [works = "", ...more] = text.split(/\n+/);
    const site: Site = {
      id: p.ID as string,
      ...WORKS,
      closes: "none",
      description: textLines(p.Ortsangabe?.replace(/ \d+ m\.$/, ""), works, more.join(" ")),
      line,
      start: day(p.Baustellen_Beginn),
      end: day(p.Baustellen_Ende, true),
      changed: Date.parse(p.Zeitstempel ?? ""),
    };
    if (road) site.road = road;
    const closure = road && gesperrt ? closureInText(text, road, site) : undefined;
    if (!closure) return site;
    // (two sites can share a section: the L70 was "closed" by one record and open to cars by
    // the other)
    if (shut.some((o) => o.road === road && REOPENED.test(o.text) && sameSection(o.line, line)))
      return site;
    const closed: Site = {
      ...site,
      ...CLOSED,
      closes: closure.closes,
      ...(drawn.has(line.toReversed().join(" ")) ? {} : { oneWay: true }),
    };
    if (closure.closes === "none") return site;
    const within = closedWithin(closed, closure.dates);
    // the record contradicts itself, or another one it: a lane is open along part of the section
    const passable =
      within.closes === "hard" &&
      open.some(
        (o) =>
          o.road === road &&
          day(o.p.Baustellen_Beginn) < within.end &&
          day(o.p.Baustellen_Ende, true) > within.start &&
          runsAlong(o.line, line),
      );
    return passable ? { ...within, closes: "soft" } : within;
  });
}

export function createBrandenburgSource(): TrafficSource {
  const file = new SiteFile(URL, parseBrandenburg);
  return {
    info: {
      id: "brandenburg",
      name: "Baustelleninformationen Brandenburg",
      country: "DE",
      publisher: "Landesbetrieb Straßenwesen Brandenburg",
      license: "Datenlizenz Deutschland – Namensnennung – Version 2.0 · Daten geändert",
      attribution: "© Landesbetrieb Straßenwesen Brandenburg (dl-de/by-2-0), Daten geändert",
      homepage: "https://ogc-api.geobasis-bb.de/datasets/baustelleninfo",
      provides: ["events", "closures"],
      // written once a day; ~110 KB gzipped, the server knows no conditional requests
      pollIntervalS: 3600,
      maxDataAgeS: QUIET_S,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const sites = await file.read(ctx.userAgent);
      const now = ctx.now();
      const dataAt = verifyAlive(sites, now);
      const snapshot = await applyItems(siteItems("brandenburg", sites, now), ctx, "brandenburg");
      return { ...snapshot, dataAt };
    },
  };
}
