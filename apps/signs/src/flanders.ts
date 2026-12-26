import type { Position } from "@openwebmap/shared";
import { lambert72ToWgs84 } from "@openwebmap/shared/lambert72";
import type { StandingSign } from "./compare.ts";
import type { SpeedSign } from "./limits.ts";

/**
 * The sign register of Flanders: 1.7 million signs with the day each was put up, open data of the
 * Flemish government (docs/data-sources/street-signs.md#flanders). A sign ("bord") has the code and
 * the value, the side of the post it hangs on ("aanzicht") the direction.
 */

const WFS = "https://opendata.apps.mow.vlaanderen.be/opendata-geoserver/ows";

export interface RegisterSign extends StandingSign {
  id: string;
  limit: SpeedSign;
}

interface Feature<P> {
  geometry: { coordinates: number[] } | null;
  properties: P;
}
export type Board = Feature<{
  UUID: string;
  bordcode: string;
  parameters: string | null;
  datum_plaatsing: string;
  id_aanzicht: number;
}>;
export type Side = Feature<{ id_aanzicht: number; hoek: number | null; status: string }>;

/** The picture of a C43 (red ring) inside a drawn zone sign ("Z"). */
const RING_ON_ZONE_SIGN = "4fabb6e064601dfc54170fa5";
const STARTS = "begin van de zone";
/** "neen" = not the end of the zone; "herhaling" = a repeated sign, which says the same. */
const MEANINGLESS = new Set(["neen", "zone", "c43", "herhaling", STARTS, RING_ON_ZONE_SIGN]);

/**
 * The limit of a sign, from its code and its free-form parameters ("Neen,50"). Whatever else the
 * parameters say (lorries, hours, the zone's end) may narrow the limit down: then none.
 */
export function limitOf(code: string, parameters: string | null): SpeedSign | undefined {
  const words = (parameters ?? "")
    .toLowerCase()
    .split(/[,[\]"]+/)
    .map((w) => w.trim())
    .filter(Boolean);
  if (code === "F4a") {
    return words.every((w) => w === "30") ? { kph: 30, zone: true } : undefined;
  }
  if (code === "Z" && !(words.includes(STARTS) && words.includes(RING_ON_ZONE_SIGN))) {
    return undefined;
  }
  if (code !== "C43" && code !== "ZC43" && code !== "Z") return undefined;
  // three digits from 200 on are the ring's diameter in millimetres
  const rest = words.filter((w) => !MEANINGLESS.has(w) && !/^[2-9]\d\d$/.test(w));
  const kph = Number(rest[0]);
  if (rest.length !== 1 || !(kph >= 10 && kph <= 120 && kph % 10 === 0)) return undefined;
  return { kph, zone: code !== "C43" };
}

/** "03/11/2026" → "2026-11-03T00:00:00.000Z" */
export function dayOf(date: string): string | undefined {
  const [, d, m, y] = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date) ?? [];
  const day = new Date(`${y}-${m}-${d}T00:00:00.000Z`);
  return Number.isNaN(day.getTime()) ? undefined : day.toISOString();
}

export function registerSigns(boards: Board[], sides: Side[]): RegisterSign[] {
  const side = new Map(sides.map((s) => [s.properties.id_aanzicht, s.properties]));
  const signs: RegisterSign[] = [];
  for (const { geometry, properties: p } of boards) {
    const limit = limitOf(p.bordcode, p.parameters);
    const lastSeen = dayOf(p.datum_plaatsing);
    const { hoek, status } = side.get(p.id_aanzicht) ?? {};
    const [x, y] = geometry?.coordinates ?? [];
    if (!limit || !lastSeen || typeof hoek !== "number" || status !== "ACTUEEL") continue;
    if (typeof x !== "number" || typeof y !== "number") continue;
    signs.push({
      id: p.UUID,
      code: p.bordcode,
      limit,
      lngLat: lambert72ToWgs84(x, y) as Position,
      // not documented: found by comparing 84 signs with photos of them
      facing: (((180 - (hoek * 180) / Math.PI) % 360) + 360) % 360,
      lastSeen,
    });
  }
  return signs.sort((a, b) => (a.id < b.id ? -1 : 1));
}

const SIDES_PER_REQUEST = 400;

/** The speed signs put up in a year, in few requests one after the other. */
export async function flandersSigns(year: number): Promise<RegisterSign[]> {
  const boards = await ask<Board>(
    "awv:Verkeersborden.Vlaanderen_Borden",
    "UUID,bordcode,parameters,datum_plaatsing,id_aanzicht,geometry",
    `datum_plaatsing LIKE '%/${year}' AND bordcode IN ('C43','ZC43','F4a','Z')`,
  );
  const speed = boards.filter((b) => limitOf(b.properties.bordcode, b.properties.parameters));
  const ids = [...new Set(speed.map((b) => b.properties.id_aanzicht))];
  const sides: Side[] = [];
  for (let i = 0; i < ids.length; i += SIDES_PER_REQUEST) {
    sides.push(
      ...(await ask<Side>(
        "awv:Verkeersborden.Vlaanderen_OpstellingenAanzichten",
        "id_aanzicht,hoek,status,geometry",
        `id_aanzicht IN (${ids.slice(i, i + SIDES_PER_REQUEST).join(",")})`,
      )),
    );
  }
  return registerSigns(speed, sides);
}

/** Positions in the default Lambert 72: in degrees the service rounds them to 100 m. */
async function ask<F>(layer: string, properties: string, filter: string): Promise<F[]> {
  const res = await fetch(WFS, {
    method: "POST",
    headers: { "user-agent": "street-sign-research/0.1" },
    body: new URLSearchParams({
      service: "WFS",
      version: "2.0.0",
      request: "GetFeature",
      typeNames: layer,
      outputFormat: "application/json",
      propertyName: properties,
      CQL_FILTER: filter,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Flanders' sign register answered ${res.status}`);
  return ((await res.json()) as { features: F[] }).features;
}
