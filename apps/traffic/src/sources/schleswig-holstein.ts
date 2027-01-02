import { datesIn } from "../closure-dates.ts";
import { type Closing, closingOf } from "../closure-text.ts";
import { germanTime, type RecurringWindow, scheduleActive } from "../schedule.ts";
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
 * Roadworks and closures in Schleswig-Holstein (Landesbetrieb Straßenbau und Verkehr, LBV.SH),
 * municipal streets included. WFS with GeoJSON output, layer `Baustellen_SH`. Open, no
 * registration, CC BY 4.0. https://opendata.schleswig-holstein.de/dataset/baustellen-schleswig-holstein
 *
 * One feature per stretch of road and state of its lanes. `Verkehrseinschränkung` is the measure
 * of the whole site, `Fahrbahnquerschnitt` what is done to the lanes here (`closedLanes`).
 *
 * Quirks:
 * - "Vollsperrung" also stands on stretches where only the cycle path is closed, so it closes a
 *   road only where the cross-section says that every lane is closed too, and the text
 *   (`Hinweise_zur_Verkehrsführung`) doesn't speak against it.
 * - `Betroffene_Fahrtrichtung` is the same in every record and `Länge_in_m` the site's.
 * - `Dauer_der_Bauphase` is UTC ("2026-10-12 23:00:00" is a midnight in summer or winter time,
 *   whichever was in force at the editor's), but day by day sites carry local times ("30.11.26-16.01.27:
 *   Mo,Di: 8:00-16:00").
 * - `Aktualität` 0 are the records the publisher holds for current, the others (14, 30, 99) not.
 * - The service has layers of Lower Saxony, Mecklenburg-Vorpommern and the motorways as well:
 *   not covered by the licence record, or the `autobahn` source's. Its `Verkehrsstoerungen` were
 *   four reports on motorways, two of them works we have from there, the others minutes old.
 */

const URL =
  "https://dienste.gdi-sh.de/WFS_SH_Baustelleninformationen?Service=WFS&Version=2.0.0&Request=GetFeature&outputFormat=GEOJSON&typeNames=Baustelleninformationen:Baustellen_SH";

interface Properties {
  GmlID?: string;
  OBJECTID?: number;
  Straßenname?: string | null;
  Länge_in_m?: number | null;
  Dauer_der_Bauphase?: string | null;
  Art_der_Maßnahme?: string | null;
  Verkehrseinschränkung?: string | null;
  Hinweise_zur_Verkehrsführung?: string | null;
  Umleitungsempfehlung?: string | null;
  Letztes_Aktualisierungsdatum?: string | null;
  Fahrbahnquerschnitt?: string | null;
  Aktualität?: number | string;
}

/**
 * The lanes a cross-section closes. The code lists the road from left to right: `2` is the line
 * between the two directions, `x` a closed lane, `G`, `F`, `R`, `H`, `L` pavement, cycle path,
 * edge strips and lay-bys (any case); everything else (`o`, `u`, `w`, `s` …) a lane still in use.
 * "x2x" is closed both ways, "2x" the carriageway of one direction, in the line's.
 */
export function closedLanes(code: string | null | undefined): "both" | "line" | "back" | undefined {
  const sides = (code ?? "").replace(/[gfrhl]/gi, "").split("2");
  if (sides.length !== 2 || !sides.every((s) => /^x*$/.test(s))) return undefined;
  const [left, right] = sides;
  if (left && right) return "both";
  return right ? "line" : left ? "back" : undefined;
}

const DAYS = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];

interface Period {
  start: number;
  end: number;
  activeAt?: (now: number) => boolean;
}

/** `Dauer_der_Bauphase`, both forms. */
export function sitePeriod(text: string | null | undefined): Period | undefined {
  const through =
    /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) bis (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)$/.exec(
      text?.trim() ?? "",
    );
  if (through)
    return {
      start: Date.parse(`${through[1]}T${through[2]}Z`),
      end: Date.parse(`${through[3]}T${through[4]}Z`),
    };
  const recurring: RecurringWindow[] = [];
  let [start, end] = [Number.NaN, Number.NaN];
  for (const part of (text ?? "").split(";")) {
    const m =
      /^\s*(\d\d)\.(\d\d)\.(\d\d)-(\d\d)\.(\d\d)\.(\d\d): ([A-Za-z,]+): (\d{1,2}):(\d\d)-(\d{1,2}):(\d\d)/.exec(
        part,
      );
    // (further single days, "24.12. 8:00-14:00", have no year: left out)
    if (!m) continue;
    const n = m.map(Number);
    const [d1, m1, y1, d2, m2, y2] = n.slice(1, 7) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const [h1, min1, h2, min2] = n.slice(8, 12) as [number, number, number, number];
    recurring.push({
      fromDay: Date.UTC(2000 + y1, m1 - 1, d1),
      toDay: Date.UTC(2000 + y2, m2 - 1, d2),
      weekdays: new Set((m[7] as string).split(",").map((d) => DAYS.indexOf(d))),
      startMinute: h1 * 60 + min1,
      endMinute: h2 * 60 + min2,
    });
    const from = germanTime(2000 + y1, m1, d1);
    const to = germanTime(2000 + y2, m2, d2, 24);
    if (!(start <= from)) start = from;
    if (!(end >= to)) end = to;
  }
  if (!recurring.length) return undefined;
  const schedule = { windows: [], recurring };
  return { start, end, activeAt: (now) => scheduleActive(schedule, now) === true };
}

const MEASURES: Array<[RegExp, Pick<Site, "kind" | "title" | "measure">]> = [
  [
    /^Halbseit|^Fahrbahneinengung/,
    { kind: "roadworks", title: "Lanes closed", measure: "laneClosures" },
  ],
];
const CLOSED = { kind: "closure", title: "Road closed", measure: "roadClosed" } as const;

/** Signs and pavements: nothing a driver has to know on the map. */
const MINOR = /^(Halt|Park|Sperrung (Geh|Rad))/;

/**
 * Works beside the road, or "other": without a word in the hints that the road is closed, that is
 * doubtful. (Two streets "closed" for the B76's "Sonstiges" were the signed detour of its works.)
 */
const BESIDE =
  /Geh-\/Radwege|Parkplätze|neben der Fahrbahn|Baustellen(zufahrt|einrichtung)|Sonstiges|Grünpflege/;

/** The hints, with the line breaks the service drops ("KanalsanierungVollsperrung"). */
const hints = (p: Properties) =>
  (p.Hinweise_zur_Verkehrsführung ?? "").replace(
    /([a-zäöüß\d)])([A-ZÄÖÜ][a-zäöüß]|volsperrung|vollsperrung)/g,
    "$1. $2",
  );

/**
 * The hints name the street in "Town, Street, works. Vollsperrung …" and "… im Bereich Town,
 * Street. …". "Verbindungsstr. Wulfen-Burg" and "Sperrung gemäß VZ-Plan" name none.
 */
function streetOf(p: Properties): string | undefined {
  const text = hints(p).replace(/\bVerbindungsstr[^,.]*\.?[^,.]*/i, "");
  return /, *\p{Lu}/u.test(text) ? text : undefined;
}

function closingOfRecord(p: Properties): Closing {
  if (p.Verkehrseinschränkung !== "Vollsperrung" || !closedLanes(p.Fahrbahnquerschnitt))
    return "none";
  const text = hints(p);
  const closing = closingOf(text);
  if (closing !== "hard") return closing;
  return BESIDE.test(p.Art_der_Maßnahme ?? "") && !/sperrung (der|von) Fahrbahn/i.test(text)
    ? "none"
    : "hard";
}

/** Pure, unit-tested. */
export function parseSchleswigHolstein(body: Buffer): Site[] {
  return geoJsonFeatures<Properties>(body).flatMap(({ properties: p, geometry }): Site[] => {
    const measure = p.Verkehrseinschränkung ?? "";
    const period = sitePeriod(p.Dauer_der_Bauphase);
    if (Number(p.Aktualität) !== 0 || !period || MINOR.test(measure)) return [];
    const closes = closingOfRecord(p);
    const lanes = closedLanes(p.Fahrbahnquerschnitt);
    const road = /^[BLK] ?\d/.test(p.Straßenname ?? "")
      ? p.Straßenname?.replace(/\s/g, "")
      : undefined;
    const site: Omit<Site, "line"> = {
      id: String(p.OBJECTID ?? p.GmlID),
      siteKey: [p.Straßenname, p.Länge_in_m, p.Dauer_der_Bauphase].join("|"),
      ...(closes !== "none" ? CLOSED : (MEASURES.find(([re]) => re.test(measure))?.[1] ?? WORKS)),
      closes,
      description: textLines(
        hints(p),
        measure,
        p.Art_der_Maßnahme,
        p.Umleitungsempfehlung &&
          !/keine Beschreibung/.test(p.Umleitungsempfehlung) &&
          `Umleitung: ${p.Umleitungsempfehlung}`,
      ),
      changed: Date.parse(`${p.Letztes_Aktualisierungsdatum?.replace(" ", "T")}Z`),
      ...period,
    };
    if (road) site.road = road;
    const street = streetOf(p);
    if (street) site.street = street;
    if (closes !== "none" && lanes !== "both") site.oneWay = true;
    const dates = datesIn(hints(p), period);
    return linesOf(geometry).map((line) =>
      closedWithin(
        { ...site, line: closes !== "none" && lanes === "back" ? line.toReversed() : line },
        dates,
      ),
    );
  });
}

export function createSchleswigHolsteinSource(): TrafficSource {
  const file = new SiteFile(URL, parseSchleswigHolstein);
  return {
    info: {
      id: "schleswig-holstein",
      name: "Baustellen Schleswig-Holstein",
      country: "DE",
      publisher: "Landesbetrieb Straßenbau und Verkehr Schleswig-Holstein (LBV.SH)",
      license: "CC BY 4.0",
      attribution: "© LBV.SH (CC BY 4.0)",
      homepage: "https://opendata.schleswig-holstein.de/dataset/baustellen-schleswig-holstein",
      provides: ["events", "closures"],
      // planned works; ~750 KB, the server knows no conditional requests
      pollIntervalS: 3600,
      maxDataAgeS: QUIET_S,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const sites = await file.read(ctx.userAgent);
      const now = ctx.now();
      const dataAt = verifyAlive(sites, now);
      const snapshot = await applyItems(
        siteItems("schleswig-holstein", sites, now),
        ctx,
        "schleswig-holstein",
      );
      return { ...snapshot, dataAt };
    },
  };
}
