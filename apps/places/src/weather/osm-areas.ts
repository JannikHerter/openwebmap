import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { type Shape, shapeOf } from "./shapes.ts";

/**
 * Outlines for MeteoAlarm's warnings that name their area only by a code, for the countries
 * whose services warn for ordinary administrative areas: OpenStreetMap has those
 * (osm-areas.json, made by scripts/data/warning-areas.ts, © OpenStreetMap contributors, ODbL).
 * Nothing in it comes from EUMETNET's own outlines (meteoalarm-areas.ts).
 *
 * An outline that is wrong or too small says "no warning" where there is one. So an area counts
 * only if OSM has its official number (or, for Hungary's HU10, those of the two regions it was
 * split into), or if the warning names it exactly as OSM does.
 * Everything else (sea, coast, mountains, a service's own zones) stays without an
 * outline, and the map says so (docs/data-sources/weather.md#outlines-from-openstreetmap).
 */

export interface AreaRule {
  /** The codes for land areas, "TYPE:VALUE". MeteoAlarm's 8xx are sea and coast. */
  codes: RegExp;
  /**
   * `code`: `codes` has a group, the area's official number, which OSM has as well.
   * `name`: by the warning's own `areaDesc`.
   */
  by: "code" | "name";
  /** With `code`: the warning also has to name the area as OSM does (a tag can have a typo). */
  named?: boolean;
  /** Words a name may have or not: "county", or an "and" ("Emilia e Romagna"). */
  optional?: string[];
  /** One spelling for another before names are compared. */
  spelling?: [RegExp, string];
  /** One area can stand for several: "Keski-Suomi, Etelä-Savo", with a code for each. */
  list?: boolean;
}

// Met Éireann's CAP guide, pp. 8–9. A grouped area can name a province but
// give one FIPS code for each county. Never infer FIPS numbers from EMMA_ID.
const IRISH_COUNTIES = new Map(
  Object.entries({
    EI01: "carlow",
    EI02: "cavan",
    EI03: "clare",
    EI04: "cork",
    EI06: "donegal",
    EI07: "dublin",
    EI10: "galway",
    EI11: "kerry",
    EI12: "kildare",
    EI13: "kilkenny",
    EI14: "leitrim",
    EI15: "laois",
    EI16: "limerick",
    EI18: "longford",
    EI19: "louth",
    EI20: "mayo",
    EI21: "meath",
    EI22: "monaghan",
    EI23: "offaly",
    EI24: "roscommon",
    EI25: "sligo",
    EI26: "tipperary",
    EI27: "waterford",
    EI29: "westmeath",
    EI30: "wexford",
    EI31: "wicklow",
  }),
);

/** By country. What scripts/data/warning-areas.ts takes from OSM for each is there. */
export const AREA_RULES: Record<string, AreaRule> = {
  // the provinces KMI warns for (the coast is an area of its own)
  be: {
    codes: /^(?:EMMA_ID:BE0\d\d|NUTS2:BE\d\d)$/,
    by: "name",
    optional: ["provincie", "province"],
  },
  // the oblasti, which are NUTS 3
  bg: { codes: /^NUTS3:(BG\d{3})$/, by: "code" },
  cy: { codes: /^EMMA_ID:CY001$/, by: "name" },
  gr: { codes: /^EMMA_ID:GR016$/, by: "name" },
  // districts of municipalities with extended powers, by the statistical office's CISORP
  cz: { codes: /^(?:CISORP:|EMMA_ID:CZ0)(\d{4})$/, by: "code" },
  // the regions; in the north municipalities
  fi: { codes: /^EMMA_ID:FI0\d\d$/, by: "name", list: true },
  // the départements, by NUTS 3 codes from before 2016, which OSM doesn't have any more
  fr: { codes: /^NUTS3:FR[0-9A-Z]{3}$/, by: "name" },
  hr: { codes: /^(EMMA_ID:HR0\d\d|NUTS3:HR\d{3})$/, by: "name", optional: ["zupanija"] },
  // regions: all counties whose NUTS 3 code begins with the region's NUTS 2 code; HU10, which
  // OSM doesn't have any more, is its two successors HU11 and HU12
  hu: { codes: /^NUTS2:(HU\d\d)$/, by: "code" },
  ie: { codes: /^(?:EMMA_ID:EI0\d\d|FIPS:EI\d\d)$/, by: "name", optional: ["county", "co"] },
  it: { codes: /^EMMA_ID:IT0\d\d$/, by: "name", optional: ["e"] },
  lt: { codes: /^EMMA_ID:LT0\d\d$/, by: "name" },
  md: {
    codes: /^EMMA_ID:MD0\d\d$/,
    by: "name",
    optional: ["raionul", "municipiul", "mun"],
    // two ways to write one letter: Hîncești, Hâncești
    spelling: [/î/gi, "â"],
  },
  // the powiaty, by their number in the TERYT register
  pl: { codes: /^EMMA_ID:PL(\d{4})$/, by: "code", named: true, optional: ["powiat"] },
  // Mainland districts and the Azores (see below).
  pt: { codes: /^EMMA_ID:PT0\d\d$/, by: "name" },
  ro: {
    codes: /^(EMMA_ID:RO0\d\d|NUTS3:RO\d{3})$/,
    by: "name",
    optional: ["judetul", "municipiul"],
  },
  rs: { codes: /^EMMA_ID:RS003$/, by: "name", optional: ["city", "of", "grad", "град"] },
  sk: { codes: /^EMMA_ID:SK[1-7]\d\d$/, by: "name", optional: ["okres"] },
};

/**
 * Areas that are the sea or the coast, by country. MeteoAlarm's 8xx codes are for those, but
 * EUMETNET publishes no definition, and some services use them for land by the sea (Montenegro's
 * "Adriatic coast region", Croatia's Kvarner). So the service's own words have to say it too,
 * in its language and in English. A country whose names don't isn't here: unknown stays unknown.
 * Nor is Spain: after "Costa - " any place name follows, which may say more than the coast.
 */
const COAST: { codes: RegExp; name: RegExp; list?: boolean }[] = [
  // Met Éireann's guide, pp. 8–9: these are exclusively sea areas.
  { codes: /^EMMA_ID:EI8(?:0[5-9]|1\d|2[0-5])$/, name: /^.+$/ },
  // "Ahvenanmeri, Selkämeren eteläosa, Merenkurkku, Suomenlahden itäosa": a sea, a part of a sea
  // or gulf, the strait between two (not "Merijärvi", which is a town)
  {
    codes: /^EMMA_ID:FI8\d\d$/,
    name: /^(Merenkurkku|[\p{L}-]+meri|[\p{L}-]+(meren|lahden) \p{L}+osa)$/iu,
    list: true,
  },
  // "Southern Gulf of Riga", "Gulf of Riga East", "Central Baltic East", "Rīgas līča rietumu daļa",
  // "Baltijas jūras centrālā daļa"
  {
    codes: /^EMMA_ID:LV8\d\d$/,
    name: /^(((North|South|East|West)ern |Central )?(Gulf of Riga|Baltic( Sea)?)( (North|South|East|West))?|(Rīgas līča|Baltijas jūras) \p{L}+ daļa)$/iu,
  },
  // "Strefa brzegowa - część zachodnia", "Western coastal zone": of the Baltic
  {
    codes: /^EMMA_ID:PL8\d\d$/,
    name: /^(strefa brzegowa( - część \p{L}+)?|(\p{L}+ern )?coastal zone)$/iu,
  },
];

/** Whether an area is surely the sea or the coast: all its codes and all of its name say so. */
export const isCoast = (ids: readonly string[], areaDesc: string): boolean =>
  ids.length > 0 &&
  COAST.some(
    ({ codes, name, list }) =>
      ids.every((id) => codes.test(id)) &&
      (list ? areaDesc.split(",") : [areaDesc]).every((part) => name.test(part.trim())),
  );

/** How a name is compared: without accents, case, hyphens and optional words. */
export function foldName(name: string, rule: Pick<AreaRule, "optional" | "spelling">): string {
  const spelled = rule.spelling ? name.normalize("NFC").replace(...rule.spelling) : name;
  return spelled
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !rule.optional?.includes(word))
    .join(" ");
}

/** osm-areas.json */
export interface AreasFile {
  /** Whose data it is, and under which licence. */
  licence: string;
  /** Lines between two areas, or around one, as polylines of `AREA_PRECISION`. */
  lines: string[];
  /**
   * By country: an area's codes or folded names ("|" between them) and its outline. That is
   * polygons (";"), each of rings (" ", the outer one first) of line numbers (","), a line that
   * runs the other way as "~4". For a rule with `named` also its folded name.
   */
  areas: Record<string, [keys: string, outline: string, name?: string][]>;
}

/** Decimal places of the lines (about 100 m). */
export const AREA_PRECISION = 3;

/** What of a warning's area OSM has. */
export interface Placed {
  shapes: Shape[];
  /** How many of its areas have no outline. */
  missing: number;
}

export class OsmAreas {
  private readonly lines: string[];
  /** By country and code or name: the outlines as in the file. */
  private readonly keys = new Map<string, string[]>();
  private readonly names = new Map<string, string>();
  /** The outlines asked for so far. Warnings for one area share it (the map draws it once). */
  private readonly shapes = new Map<string, Shape[]>();

  constructor(file: AreasFile) {
    this.lines = file.lines;
    for (const [country, areas] of Object.entries(file.areas))
      for (const [keys, outline, name] of areas)
        for (const key of keys.split("|")) {
          if (name) this.names.set(`${country}:${key}`, name);
          const known = this.keys.get(`${country}:${key}`);
          if (known) known.push(outline);
          else this.keys.set(`${country}:${key}`, [outline]);
        }
  }

  /** The outlines of a code or name, always the same array. */
  private shapesOf(country: string, key: string): Shape[] | undefined {
    const id = `${country}:${key}`;
    let shapes = this.shapes.get(id);
    const outlines = this.keys.get(id);
    if (shapes || !outlines) return shapes;
    shapes = outlines.map((outline) =>
      shapeOf(
        outline
          .split(";")
          .map((polygon) => polygon.split(" ").map((ring) => this.ringOf(ring.split(",")))),
      ),
    );
    this.shapes.set(id, shapes);
    return shapes;
  }

  private ringOf(numbers: string[]): Float32Array {
    const points = numbers.flatMap((n, i) => {
      const back = n.startsWith("~");
      const line = decodePolyline(this.lines[Number(back ? n.slice(1) : n)] ?? "", AREA_PRECISION);
      if (back) line.reverse();
      // (each line begins where the last one ended)
      return i ? line.slice(1) : line;
    });
    return Float32Array.from(points.flat());
  }

  /** Whether a warning with one of these codes ("EMMA_ID:PL0201") may have an outline. */
  knows(ids: readonly string[]): boolean {
    return ids.some((id) =>
      Object.entries(AREA_RULES).some(([country, { codes, by }]) => {
        const code = codes.exec(id);
        return code && (by === "name" || this.keys.has(`${country}:${code[1]}`));
      }),
    );
  }

  /** The outlines of one `<area>`, by its codes and its name. */
  place(ids: readonly string[], areaDesc: string): Placed {
    const none = { shapes: [], missing: 1 };
    const found = Object.entries(AREA_RULES).find(([, r]) => ids.some((id) => r.codes.test(id)));
    if (!found) return none;
    const [country, rule] = found;
    const types = byType(ids);
    const count = Math.max(...types.map((list) => list.length));
    const collect = (keys: string[], count: number): Placed => {
      const parts = [...new Set(keys)].flatMap((key) => {
        const shapes = this.shapesOf(country, key);
        return shapes ? [shapes] : [];
      });
      // more names than codes: not the names of these codes
      if (parts.length > count) return none;
      const [only] = parts;
      return {
        shapes: parts.length === 1 && only ? only : parts.flat(),
        missing: count - parts.length,
      };
    };
    if (rule.by === "name") {
      if (country === "ie") {
        const fips = types.find(([id]) => id?.startsWith("FIPS:"));
        if (fips)
          return collect(
            fips.map((id) => IRISH_COUNTIES.get(id.slice(5)) ?? ""),
            count,
          );
      }
      // IPMA's island groups must match by code AND name. Never use a district or
      // an individual island in their place (or a group for some other code).
      if (
        country === "pt" &&
        (ids.some((id) => /^EMMA_ID:PT00[123]$/.test(id)) ||
          foldName(areaDesc, rule).startsWith("acores "))
      ) {
        if (ids.length !== 1) return none;
        return collect([`${ids[0]} ${foldName(areaDesc, rule)}`], 1);
      }
      const names = rule.list && count > 1 ? areaDesc.split(",") : [areaDesc];
      return collect(
        names.map((name) => foldName(name, rule)),
        count,
      );
    }
    const words = foldName(areaDesc, rule).split(" ");
    const isNamed = (code: string) =>
      !rule.named ||
      Boolean(
        this.names
          .get(`${country}:${code}`)
          ?.split(" ")
          .every((word) => words.includes(word)),
      );
    return types
      .map((list) =>
        collect(list.map((id) => rule.codes.exec(id)?.[1] ?? "").filter(isNamed), list.length),
      )
      .reduce((best, next) => (next.missing < best.missing ? next : best));
  }
}

/**
 * Codes ("EMMA_ID:HR025") by type. Those of one type are different areas, those of another type
 * the same ones again.
 */
export function byType(ids: readonly string[]): string[][] {
  const types = new Map<string, string[]>();
  for (const id of new Set(ids)) {
    const type = id.slice(0, id.indexOf(":"));
    const list = types.get(type);
    if (list) list.push(id);
    else types.set(type, [id]);
  }
  return [...types.values()];
}

/** The outlines in the repository. */
export const loadOsmAreas = (): OsmAreas =>
  new OsmAreas(
    JSON.parse(readFileSync(join(import.meta.dirname, "osm-areas.json"), "utf8")) as AreasFile,
  );
