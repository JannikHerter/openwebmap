import type { Position } from "@openwebmap/shared";
import { datesIn } from "../closure-dates.ts";
import { closingOf } from "../closure-text.ts";
import { germanTime } from "../schedule.ts";
import {
  closedWithin,
  earlier,
  geoJsonFeatures,
  linesOf,
  type Site,
  SiteFile,
  siteItems,
  textLines,
  verifyAlive,
  WORKS,
} from "./sites.ts";
import { applyItems, days } from "./situations.ts";
import type { SourceSnapshot, TrafficSource } from "./types.ts";

/**
 * Closures and roadworks in Berlin's streets, from the city's traffic information centre (VIZ).
 * Open, no registration, dl-de/by-2-0.
 * https://data.europa.eu/data/datasets/06371f92-ebef-4769-a402-467e036c7a82
 *
 * Two files of the same reports: the reporting office's (`tic3/…_tic.json`, "TIC") has all of
 * them and is kept up to date, the editors' (`daten/…_viz.json`, "VIZ") has half of them with
 * details, and points to the other by `lms_id`. They need each other:
 *
 * - TIC says "gesperrt" for one direction as well as for both, and even "Vollsperrung" for one
 *   carriageway. Alone it closes nothing.
 * - VIZ says which direction, but had not changed for 17 days when the other had that morning
 *   (2026-12-25), and still listed closures the other had dropped. Alone it closes nothing either.
 *
 * So a road is closed where TIC still lists the closure and VIZ says how much of the road it is,
 * until the first of their two ends.
 *
 * Quirks:
 * - TIC's `tstore` is when a report began, not when it last changed (it equals `validity.from` in 87
 *   of 102 reports): a change since VIZ described it shows only in TIC's own text.
 * - `daten/baustellen_sperrungen.json` is a third file, dead since July 2025.
 * - VIZ keeps "Vollsperrung" on streets that are only narrowed by now: the text decides.
 * - The line of a closed direction runs in driving direction in VIZ, in TIC mostly.
 * - TIC's times are local ("05.10.2026 07:00", often without a start), VIZ's too, in ISO form.
 *   Neither lists what is still to come.
 * - Motorways are left out: the `autobahn` source has them.
 */

/** New reports come in every day. */
const TIC_STOPPED_MS = days(7);

const BASE = "https://api.viz.berlin.de";
const TIC_URL = `${BASE}/tic3/baustellen_sperrungen_tic.json`;
const VIZ_URL = `${BASE}/daten/baustellen_sperrungen_viz.json`;

interface Report {
  id?: string;
  /** VIZ: the report in the other file. */
  lms_id?: string | null;
  tstore?: string;
  subtype?: string;
  /** VIZ: "Vollsperrung", "Fahrtrichtungssperrung", "keine Sperrung" */
  severity?: string | null;
  /** VIZ: "Beidseitig", "Einseitig" */
  direction?: string | null;
  street?: string | null;
  /** VIZ: "Richtung Attilastraße zwischen …"; TIC repeats the street. */
  section?: string | null;
  content?: string | null;
  validity?: { from?: string | null; to?: string | null } | null;
}

interface Feature {
  properties: Report;
  geometry: unknown;
}

/** "05.10.2026 07:00" or "2026-10-05T07:00", local time → epoch ms, NaN for "" and null. */
export function berlinTime(text: string | null | undefined): number {
  const de = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})/.exec(text ?? "");
  if (de) {
    const [d, mo, y, h, min] = de.slice(1).map(Number) as [number, number, number, number, number];
    return germanTime(y, mo, d, h, min);
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(text ?? "");
  if (!iso) return Number.NaN;
  const [y, mo, d, h, min] = iso.slice(1).map(Number) as [number, number, number, number, number];
  return germanTime(y, mo, d, h, min);
}

/** The lines of a report, else its point as a "line" of one position (shown, never routed). */
function shapesOf(geometry: unknown): Position[][] {
  const g = geometry as { type?: string; coordinates?: unknown; geometries?: unknown[] } | null;
  const parts = g?.type === "GeometryCollection" ? (g.geometries ?? []) : [g];
  const lines = parts.flatMap(linesOf);
  if (lines.length > 0) return lines;
  for (const part of parts as Array<typeof g>) {
    const [x, y] = part?.type === "Point" ? (part.coordinates as number[]) : [];
    if (Number.isFinite(x) && Number.isFinite(y)) return [[[x as number, y as number]]];
  }
  return [];
}

/** "Im Anschluss folgen weitere Arbeiten (bis Anfang 2027)": the closure ends with its date. */
const NEXT_PHASE =
  /,? ?\bim Anschluss folgen weitere (Arbeiten|Bauphasen)( \(?bis \p{L}+ \d{4}\)?)?\.?/iu;

/**
 * That one direction is left open speaks against a closure (`closingOf`), but not where the record
 * says which one is closed.
 */
const withoutDirection = (text: string) =>
  text.replace(
    /\b(Fahrtrichtung|Richtungsfahrbahn|Einbahnstraße(nregelung)?|stadt(ein|aus)wärt\w*|FR|Richtung(?=[^.,]*gesperrt))\b/g,
    "",
  );

/**
 * The closed street, without the others that say where on it: "Richtung Horstwalder Straße zwischen
 * Bahnhofstraße und Briesinger Straße". (A crossing is closed itself.)
 */
const closedStreet = ({ street, section }: Report) => {
  const where = (section ?? "").replace(
    /(?<![\p{L}-])(Richtung|zwischen|von|ab|bis|Höhe|Ecke|vor)(?![\p{L}-]).*$/u,
    "",
  );
  return [street, where.trim()].filter(Boolean).join(", ");
};

/** Which part of the road an editors' record closes, as far as all of its fields agree. */
export function closedPart(p: Report): "both" | "one" | "none" {
  const text = (p.content ?? "").replace(NEXT_PHASE, "");
  const section = p.section ?? "";
  // (a turn, a ramp or the mouth of a side street that is closed)
  if (/\b(Ein|Aus|Auf|Ab)fahrt\w* [^.]*gesperrt|abbiegen|verengt/i.test(text)) return "none";
  const oneWay = /^(in )?Richtung |^stadt(aus|ein)wärts/.test(section);
  if (closingOf(oneWay ? withoutDirection(text) : text) !== "hard") return "none";
  if (p.severity === "Vollsperrung" && p.direction === "Beidseitig" && !oneWay) {
    return /Vollsperrung|voll gesperrt/i.test(text) && /^in beiden Richtungen/.test(section)
      ? "both"
      : "none";
  }
  const closed = p.severity === "Vollsperrung" || p.severity === "Fahrtrichtungssperrung";
  const said = /Fahrtrichtung[^.]*gesperrt|Vollsperrung|verkehr gesperrt/i.test(text);
  return closed && said && oneWay ? "one" : "none";
}

/** Whether two drawings of a street run the same way. */
function sameWay(a: Position[], b: Position[]): boolean {
  const [ax, ay] = heading(a);
  const [bx, by] = heading(b);
  return ax * bx + ay * by > 0;
}

function heading(line: Position[]): [number, number] {
  const [from, to] = [line[0] as Position, line.at(-1) as Position];
  return [(to[0] - from[0]) * Math.cos((from[1] * Math.PI) / 180), to[1] - from[1]];
}

/** "LMS-BR/r_LMS-BR/330651_LMS-BR/72" → "LMS-BR-330651", "17/2025" → "VIZ-17-2025" */
function siteId(id: string): string {
  const m = /r_([\w-]+?)\/(\d+)_/.exec(id);
  return m ? `${m[1]}-${m[2]}` : `VIZ-${id.replaceAll("/", "-")}`;
}

const MOTORWAY = /^A ?\d/;

/**
 * Whether the reporting office's own text agrees: it may have changed since the editors described
 * the closure. (Of a street closed one way it says "Einbahnstraßenregelung" as well.)
 */
function shutInTic(t: Report, part: "both" | "one" | "none"): boolean {
  const text = t.content ?? "";
  const said = part === "one" ? withoutDirection(text) : text;
  return /gesperrt|sperrung/i.test(said) && closingOf(said) === "hard";
}

/** Closed only when both texts say so: a penalty where they say something about time that isn't clear. */
function inItsTime(site: Site, t: Report | undefined, v: Report | undefined): Site {
  if (site.closes === "none") return site;
  const text = [v?.content?.replace(NEXT_PHASE, ""), t?.content].filter(Boolean).join("\n");
  const dates = datesIn(text, site);
  if (dates.periods.length) return closedWithin(site, dates);
  return dates.unsure ? { ...site, closes: "soft" } : site;
}

/** One report out of its records in the two files, of which one may be missing. */
function reportSites(tic: Feature | undefined, viz: Feature | undefined): Site[] {
  const [t, v] = [tic?.properties, viz?.properties];
  const street = (t?.street ?? "").replace(/^[^,]*\bBerlin, /, "");
  const place = v ? [v.street, v.section].filter(Boolean).join(", ") : street;
  const text = v?.content ?? t?.content ?? "";
  const [ticLines, vizLines] = [shapesOf(tic?.geometry), shapesOf(viz?.geometry)];
  const lines = vizLines.length > 0 ? vizLines : ticLines;

  // "Sperrung" is what TIC calls both; without VIZ nobody knows which
  const barred = t ? t.subtype === "Sperrung" : v?.subtype === "Sperrung";
  let part = v ? closedPart(v) : "none";
  const shown = part;
  if (!t || !barred || !shutInTic(t, part)) part = "none";
  // the wrong direction closed would be worse than none
  const drawnAlike = (line: Position[]) =>
    ticLines.some((other) => other.length > 1 && sameWay(line, other));

  const kind: Pick<Site, "kind" | "title" | "measure"> =
    barred && shown === "both"
      ? { kind: "closure", title: "Road closed", measure: "roadClosed" }
      : barred && shown === "one"
        ? { kind: "closure", title: "Carriageway closed", measure: "carriagewayClosures" }
        : barred && !/LKW/i.test(t?.content ?? "") && v?.severity !== "keine Sperrung"
          ? { kind: "closure", title: place }
          : /bau|arbeiten|verengt|Fahrstreifen/i.test(`${text} ${t?.content ?? ""}`)
            ? WORKS
            : { kind: "other", title: place };

  const start = berlinTime(v?.validity?.from ?? t?.validity?.from);
  const ends = [t, v].map((p) => berlinTime(p?.validity?.to));
  const end = earlier(...(ends as [number, number]));
  // the reporting office lists the report on: shown without a closure, perhaps without an end
  const listed = t ? berlinTime(t.validity?.to) : Number.NaN;
  const worksEnd = t && Number.isNaN(listed) ? Number.POSITIVE_INFINITY : listed;
  const changed = Math.max(...[t, v].map((p) => Date.parse(p?.tstore ?? "") || 0));
  const road = /^(B\d+[A-Z]?)\b/.exec(t?.street ?? "")?.[1];
  const id = siteId(t?.id ?? v?.id ?? "");
  return lines.map((line) => {
    const oneWay = part === "one";
    const site: Site = {
      id,
      ...kind,
      closes: part === "none" || (oneWay && !drawnAlike(line)) ? "none" : "hard",
      ...(oneWay ? { oneWay } : {}),
      ...(road ? { road } : {}),
      description: textLines(kind.title !== place && place, text, v && t?.content),
      line,
      start,
      end,
      ...(worksEnd > end ? { worksEnd } : {}),
      ...(v ? { street: closedStreet(v) } : {}),
      changed,
    };
    return inItsTime(site, t, v);
  });
}

/** The reports of both files. Pure, unit-tested. */
export function parseBerlin(tic: readonly Feature[], viz: readonly Feature[]): Site[] {
  const details = new Map(viz.map((f) => [f.properties.lms_id, f]));
  const reports = tic
    .filter(({ properties: p }) => p.id && !/besteht nicht mehr/.test(p.content ?? ""))
    .map((f): [Feature, Feature | undefined] => [f, details.get(f.properties.id)]);
  // (one with an `lms_id` that is gone from the newer file is over)
  const alone = viz.filter(({ properties: p }) => p.id && !p.lms_id);
  return [
    ...reports.flatMap(([t, v]) => (onMotorway(t) ? [] : reportSites(t, v))),
    ...alone.flatMap((v) => (onMotorway(v) ? [] : reportSites(undefined, v))),
  ];
}

/** By its name, or from the motorway authority's office. */
const onMotorway = ({ properties: p }: Feature) =>
  MOTORWAY.test(p.street ?? "") || /^AdbNO/.test(p.id ?? "");

export function createBerlinSource(): TrafficSource {
  const tic = new SiteFile(TIC_URL, (body): Feature[] => geoJsonFeatures<Report>(body));
  const viz = new SiteFile(VIZ_URL, (body): Feature[] => geoJsonFeatures<Report>(body));
  return {
    info: {
      id: "berlin",
      name: "Verkehrsinformationszentrale Berlin",
      country: "DE",
      publisher: "Digitale Plattform Stadtverkehr Berlin",
      license: "dl-de/by-2-0",
      attribution:
        "Digitale Plattform Stadtverkehr Berlin / Baustellen, Sperrungen und sonstige Störungen von besonderem verkehrlichem Interesse (dl-de/by-2-0)",
      homepage: "https://viz.berlin.de/",
      provides: ["events", "closures"],
      // the reporting office's file is written every few minutes, its reports change by the day;
      // unchanged files are a "304"
      pollIntervalS: 3600,
      maxDataAgeS: 6 * 86_400,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const reports = await tic.read(ctx.userAgent);
      const sites = parseBerlin(reports, await viz.read(ctx.userAgent));
      const now = ctx.now();
      // the reporting office's alone: without it, closures that are over would stay
      const begun = reports.map(({ properties }) => ({
        changed: Date.parse(properties.tstore ?? ""),
      }));
      const dataAt = verifyAlive(begun, now, TIC_STOPPED_MS);
      const snapshot = await applyItems(siteItems("berlin", sites, now), ctx, "berlin");
      return { ...snapshot, dataAt };
    },
  };
}
