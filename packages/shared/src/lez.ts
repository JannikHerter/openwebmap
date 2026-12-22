/**
 * Low-emission zones (Umweltzonen, milieuzones, LEZ, zero-emission zones) for route warnings.
 * Built by scripts/data/build-lez.ts into data/tiles/lez.geojson (served at /tiles/lez.geojson).
 *
 * Sources: OpenStreetMap `boundary=low_emission_zone` (DE, BE, LU; ODbL) and, for the
 * Netherlands, the official NDW emission zones API (CC0, with validity dates and the 2025+
 * zero-emission zones). OSM's Dutch zones are dropped in favour of NDW.
 */

export type LezKind = "environmental" | "zero_emission";
/** Who is affected: all motor vehicles (possibly depending on Euro class), or goods vehicles. */
export type LezVehicles = "all" | "goods";

export interface LezProperties {
  name: string;
  kind: LezKind;
  vehicles: LezVehicles;
  /** Germany: a green emission sticker (grüne Plakette) is required. */
  sticker?: "green";
  validFrom?: string;
  validTo?: string;
  url?: string;
  source: "osm" | "ndw";
}

type Ring = Array<[number, number]>;
export interface LezFeature {
  type: "Feature";
  geometry:
    | { type: "Polygon"; coordinates: Ring[] }
    | { type: "MultiPolygon"; coordinates: Ring[][] };
  properties: LezProperties;
}

interface InFeature {
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: Record<string, unknown> | null;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function roundGeometry(g: InFeature["geometry"]): LezFeature["geometry"] | undefined {
  // 5 decimals ≈ 1 m: plenty for "does the route enter the zone", much smaller file
  const round = (c: unknown): unknown =>
    Array.isArray(c)
      ? typeof c[0] === "number"
        ? [Math.round(c[0] * 1e5) / 1e5, Math.round((c[1] as number) * 1e5) / 1e5]
        : c.map(round)
      : c;
  if (g?.type === "Polygon" || g?.type === "MultiPolygon")
    return { type: g.type, coordinates: round(g.coordinates) } as LezFeature["geometry"];
  return undefined;
}

/** A zone from OSM (osmium export), or undefined if it isn't one we use. */
export function fromOsm(f: InFeature): LezFeature | undefined {
  const p = f.properties ?? {};
  if (p.boundary !== "low_emission_zone") return undefined;
  const geometry = roundGeometry(f.geometry);
  if (!geometry) return undefined;
  const name =
    str(p.name) ??
    str(p["name:de"]) ??
    str(p["name:nl"]) ??
    str(p.description) ??
    str(p.short_name);
  if (!name) return undefined;
  const sign = str(p.traffic_sign) ?? "";
  // the Netherlands come from NDW (official, with dates)
  if (sign.startsWith("NL:") || /^milieuzone\b/i.test(name)) return undefined;
  const german =
    p.access === "green_sticker_germany" || /umweltzone/i.test(name) || sign.startsWith("DE:270");
  // a rule for one of these modes: conditional, or a plain value like hgv=delivery or hgv=no
  const restricts = (...modes: string[]) =>
    modes.some((mode) => {
      const value = str(p[mode]);
      return (
        p[`${mode}:conditional`] !== undefined ||
        (value !== undefined && !["yes", "designated", "permissive"].includes(value))
      );
    });
  const allVehicles =
    german || p.access === "yes" || restricts("access", "vehicle", "motor_vehicle", "motorcar");
  const goodsOnly = !allVehicles && (p.low_emission_zone === "hgv" || restricts("hgv", "goods"));
  const props: LezProperties = {
    name,
    kind: "environmental",
    vehicles: goodsOnly ? "goods" : "all",
    source: "osm",
  };
  if (german) props.sticker = "green";
  const url = str(p.website) ?? str(p["contact:website"]);
  if (url?.startsWith("https://")) props.url = url;
  const start = str(p.start_date);
  if (start && /^\d{4}-\d{2}-\d{2}$/.test(start)) props.validFrom = start;
  return { type: "Feature", geometry, properties: props };
}

/** A zone from the NDW emission zones API (NL). */
export function fromNdw(f: InFeature): LezFeature | undefined {
  const p = f.properties ?? {};
  const geometry = roundGeometry(f.geometry);
  const name = str(p.identification);
  if (!geometry || !name) return undefined;
  const zero = p.zoneType === "ZERO_EMISSION_ZONE";
  const props: LezProperties = {
    name,
    kind: zero ? "zero_emission" : "environmental",
    // Dutch ZE zones (2025+) are for vans and trucks; milieuzones depend on vehicle and Euro class
    vehicles: zero ? "goods" : "all",
    source: "ndw",
  };
  const from = str(p.validFrom);
  const to = str(p.validTo);
  if (from) props.validFrom = from.slice(0, 10);
  // "2999-01-01" = open-ended
  if (to && !to.startsWith("2999") && !to.startsWith("2099")) props.validTo = to.slice(0, 10);
  const url = str(p.urlForInformation);
  if (url?.startsWith("https://")) props.url = url;
  return { type: "Feature", geometry, properties: props };
}

/** Whether a zone is in force on a day (YYYY-MM-DD). */
export function lezActive(p: LezProperties, day: string): boolean {
  return (!p.validFrom || p.validFrom <= day) && (!p.validTo || day < p.validTo);
}
