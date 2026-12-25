import type { Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { germanTime } from "../schedule.ts";
import {
  geoJsonFeatures,
  linesOf,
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

/** "2026-12-31" → epoch ms of its start, or of its end. */
function day(text: string | undefined, end = false): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text ?? "");
  return m ? germanTime(Number(m[1]), Number(m[2]), Number(m[3]), end ? 24 : 0) : Number.NaN;
}

const RANGE = /(\d{2})\.(\d{2})\.(\d{4})\s*(?:bis|-|–)\s*(\d{2})\.(\d{2})\.(\d{4})/g;

export interface TextClosure {
  start: number;
  end: number;
}

/**
 * The closure of `road` that the text describes, with its dates (NaN where it gives none);
 * undefined when it describes none, or one of another road.
 */
export function closureInText(text: string, road: string): TextClosure | undefined {
  // the detour is a list of road numbers of its own
  const [what = ""] = text.split(/\n\s*[^\n]*Umleitung[^\n]*:/);
  // the whole project's time says nothing about the closure
  const lines = what.split("\n").filter((l) => !/Gesamt(zeitraum|dauer|maßnahme)/.test(l));
  const told = lines.join("\n");
  const at = told.indexOf("VOLLSPERRUNG");
  if (at < 0) return undefined;
  // "VOLLSPERRUNG auf der L30, …", "VOLLSPERRUNG vom … bis …\nauf der B5 ab …"
  const [item = ""] = told.slice(at).split(/\n\s*>/);
  const first = /\b([ABLK]) ?(\d{1,4}[a-zA-Z]?)\b/.exec(item);
  if (!first || `${first[1]}${first[2]}` !== road) return undefined;
  if (/Abzweig|kommunale/i.test(item.slice(0, first.index))) return undefined;

  const window: TextClosure = { start: Number.NaN, end: Number.NaN };
  // a range above the word belongs to it as well ("3. Bauabschnitt vom … bis …\n> VOLLSPERRUNG"),
  // but not one of another item ("> Halbseitige Sperrung vom …")
  const above = told.slice(0, at).split(/\n\s*>/);
  const heading = [above[0], above.length > 1 ? above.at(-1) : ""]
    .filter((s) => !/halbseitig/i.test(s ?? ""))
    .join("\n");
  for (const m of `${heading}\n${item}`.matchAll(RANGE)) {
    const [d1, m1, y1, d2, m2, y2] = m.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const start = germanTime(y1, m1, d1);
    const end = germanTime(y2, m2, d2, 24);
    if (!(window.start > start)) window.start = start;
    if (!(window.end < end)) window.end = end;
  }
  return window;
}

/** The later start, the earlier end; whichever is known. */
const later = (a: number, b: number) => (a > b || Number.isNaN(b) ? a : b);
const earlier = (a: number, b: number) => (a < b || Number.isNaN(b) ? a : b);

/** Cars may pass again, on the road or on a track beside it, which the dates don't say. */
const REOPENED = /Teilfreigabe|\b(prov\w*|örtliche) Umfahrung/i;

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
  const drawn = new Set(shut.map(({ line }) => line.join(" ")));

  return features.map(({ p, line, road, shut: closed, text }): Site => {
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
    const closure = road && closed ? closureInText(text, road) : undefined;
    if (!closure) return site;
    // (two sites can share a section: the L70 was "closed" by one record and open to cars by
    // the other)
    if (shut.some((o) => o.road === road && REOPENED.test(o.text) && sameSection(o.line, line)))
      return site;
    const start = later(site.start, closure.start);
    const end = earlier(site.end, closure.end);
    if (!(start < end)) return site;
    return {
      ...site,
      kind: "closure",
      title: "Road closed",
      measure: "roadClosed",
      closes: "hard",
      ...(drawn.has(line.toReversed().join(" ")) ? {} : { oneWay: true }),
      start,
      end,
      ...(end < site.end ? { worksEnd: site.end } : {}),
    };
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
      license: "Datenlizenz Deutschland – Namensnennung 2.0",
      attribution: "© Landesbetrieb Straßenwesen Brandenburg (dl-de/by-2-0), Daten geändert",
      homepage: "https://ogc-api.geobasis-bb.de/datasets/baustelleninfo",
      provides: ["events", "closures"],
      // written once a day; ~110 KB gzipped, the server knows no conditional requests
      pollIntervalS: 3600,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const sites = await file.read(ctx.userAgent);
      const now = ctx.now();
      verifyAlive(sites, now);
      return applyItems(siteItems("brandenburg", sites, now), ctx, "brandenburg");
    },
  };
}
