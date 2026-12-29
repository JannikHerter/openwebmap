import { transverseMercator } from "@openwebmap/shared/projections";
import { datesIn } from "../closure-dates.ts";
import { type Closing, closingOf } from "../closure-text.ts";
import { germanTime } from "../schedule.ts";
import { unzipFile } from "../zip.ts";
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
 * Roadworks and closures in Saxony (Baustelleninformationssystem, LISt GmbH for the state's
 * ministry): what the state, the districts and the towns ordered, municipal streets included.
 * GeoJSON in a ZIP archive, written once a night. Open, no registration, CC BY 4.0.
 * https://www.baustellen.sachsen.de/
 *
 * One feature per closed stretch: `Sperrung_Art_Klartext` is the category, `Sperrung_Grund`,
 * `Bemerkung` and `Ortslage` are free text. ETRS89 / UTM 33N.
 *
 * Quirks:
 * - Only "Vollsperrung" may close a road, and only when its texts don't say otherwise
 *   (`closingOf`). "Sperrung einer Fahrtrichtung" doesn't say which one.
 * - Motorways (`Strassenklasse` A) are left out: the `autobahn` source has them, with the
 *   traffic led over the other carriageway, which this file doesn't say.
 * - Dates are local days, some with an hour ("22.06.2026", "04.05.2026  06 Uhr"); the last day
 *   counts to its end.
 * - A site with several stretches repeats its id.
 */

const URL =
  "https://www.list.smwa.sachsen.de/gdi/download/baustelleninfo/Baustelleninfo_Sachsen_geojson.zip";

/** ETRS89 / UTM zone 33N (EPSG:25833) */
export const utm33ToWgs84 = transverseMercator({ lon0: 15, k0: 0.9996, x0: 500_000, y0: 0 });

interface Properties {
  ID?: string;
  Sperrung_Art_Klartext?: string;
  Strassenklasse?: string | null;
  Strasse?: string | null;
  Ort?: string | null;
  Ortslage?: string | null;
  Sperrung_von?: string;
  Sperrung_bis?: string;
  Sperrung_Grund?: string | null;
  Bemerkung?: string | null;
  Umleitung_ueber?: string | null;
  Letzte_Aenderung?: string;
}

/** Category → what the apps say; the others are shown under the publisher's own words. */
const KINDS: Record<string, Pick<Site, "kind" | "title" | "measure">> = {
  Vollsperrung: { kind: "closure", title: "Road closed", measure: "roadClosed" },
  "Sperrung einer Fahrtrichtung": {
    kind: "closure",
    title: "Carriageway closed",
    measure: "carriagewayClosures",
  },
  "Sperrung einer Richtungsfahrbahn": {
    kind: "closure",
    title: "Carriageway closed",
    measure: "carriagewayClosures",
  },
  "Halbseitige Sperrung": { kind: "roadworks", title: "Lanes closed", measure: "laneClosures" },
};

/** "04.05.2026  06 Uhr", "31.12.2026" → epoch ms; a last day without an hour counts to its end. */
export function saxonTime(text: string | undefined, end = false): number {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{1,2}))?/.exec(text?.trim() ?? "");
  if (!m) return Number.NaN;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const hour = m[4] === undefined ? (end ? 24 : 0) : Number(m[4]);
  return germanTime(y, mo, d, 0, hour * 60);
}

/** "B101" out of "B 101", "K 8655 Hainewalder Str." or the place, where the number often is. */
function roadOf({ Strassenklasse, Strasse, Ort, Ortslage }: Properties): string | undefined {
  if (!/^[BSK]$/.test(Strassenklasse ?? "")) return undefined;
  // (further into the description of the place it is the road at the next junction)
  for (const text of [Strasse, Ort, /^[BSK] ?\d+/.exec(Ortslage ?? "")?.[0]]) {
    const m = /(?:^|[^A-Za-z])([BSK]) ?(\d{1,4}[a-z]?)\b/.exec(text ?? "");
    if (m) return `${m[1]}${m[2]}`;
  }
  return undefined;
}

function closingOfRecord(p: Properties): Closing {
  if (p.Sperrung_Art_Klartext !== "Vollsperrung") return "none";
  const text = [p.Strasse, p.Ort, p.Ortslage, p.Sperrung_Grund, p.Bemerkung]
    .filter(Boolean)
    .join(". ");
  return closingOf(text, /\b[BSK] ?\d{1,4}\b/.test(p.Umleitung_ueber ?? ""));
}

/**
 * The texts that name the street, if `Strasse` has more than a number ("K 8921" with "Kreisstraße"
 * for a town). The place is among them for closures on both sides of a corner.
 */
function streetOf({ Strasse, Ort, Ortslage }: Properties): string | undefined {
  const street = (Strasse ?? "").replace(/\b(OD|[ABSK]) ?\d+[a-z]?\b/g, "");
  return /\p{L}{3}/u.test(street) ? [Strasse, Ort, Ortslage].filter(Boolean).join(", ") : undefined;
}

/** The file's records. Pure, unit-tested. */
export function parseSaxony(body: Buffer): Site[] {
  return geoJsonFeatures<Properties>(body).flatMap(({ properties: p, geometry }): Site[] => {
    const category = p.Sperrung_Art_Klartext ?? "";
    if (!p.ID || p.Strassenklasse === "A" || /Halte/.test(category)) return [];
    const line = linesOf(geometry)[0]?.map(([x, y]) => utm33ToWgs84(x, y));
    if (!line) return [];
    const closes = closingOfRecord(p);
    const truckBan = /LKW/i.test(category);
    const kind = KINDS[category];
    const site: Site = {
      id: p.ID,
      ...(truckBan
        ? { kind: "other", title: category }
        : // (a "Vollsperrung" whose text says that the road is open is works, not a closure)
          kind && (kind.measure !== "roadClosed" || closes !== "none")
          ? kind
          : WORKS),
      closes,
      description: textLines(
        [p.Strasse, p.Ort].filter(Boolean).join(", "),
        p.Ortslage,
        category,
        p.Sperrung_Grund,
        p.Bemerkung,
        p.Umleitung_ueber && `Umleitung: ${p.Umleitung_ueber}`,
      ),
      line,
      start: saxonTime(p.Sperrung_von),
      end: saxonTime(p.Sperrung_bis, true),
      changed: Date.parse(p.Letzte_Aenderung ?? ""),
    };
    const road = roadOf(p);
    if (road) site.road = road;
    else if (/^[BSK]$/.test(p.Strassenklasse ?? "")) site.roadLetter = p.Strassenklasse as string;
    const street = streetOf(p);
    if (street) site.street = street;
    const texts = [p.Strasse, p.Ort, p.Ortslage, p.Sperrung_Grund, p.Bemerkung];
    return [closedWithin(site, datesIn(texts.filter(Boolean).join("\n"), site))];
  });
}

export function createSaxonySource(): TrafficSource {
  const file = new SiteFile(URL, (zip) => parseSaxony(unzipFile(zip, /Sperrungen_\w*\.geojson$/)));
  return {
    info: {
      id: "saxony",
      name: "Baustelleninformationssystem Sachsen",
      country: "DE",
      publisher: "LISt GmbH, Freistaat Sachsen",
      license: "CC BY 4.0",
      attribution: "Baustelleninformationssystem Sachsen (CC BY 4.0)",
      homepage: "https://www.baustellen.sachsen.de/",
      provides: ["events", "closures"],
      // written once a night; an unchanged file is a "304"
      pollIntervalS: 3600,
      maxDataAgeS: QUIET_S,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const sites = await file.read(ctx.userAgent);
      const now = ctx.now();
      const dataAt = verifyAlive(sites, now);
      const snapshot = await applyItems(siteItems("saxony", sites, now), ctx, "saxony");
      return { ...snapshot, dataAt };
    },
  };
}
