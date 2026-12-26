// The map and place cards read the same grid, rule index and live files as plans.
// Do not put these answers in a cache. See docs/data-sources/transit.md#sharing-on-the-map.
import { distanceLonLatM } from "@openwebmap/shared/geo";
import type {
  SharingKind,
  SharingMap,
  SharingPoint,
  SharingZone,
} from "@openwebmap/shared/sharing";
import type { Turn } from "../motis.ts";
import type { SharingCredits } from "../sharing-credits.ts";
import { MAX_STATUS_AGE_S } from "./packed.ts";
import { type Circle, circleBox, type GbfsStore, type GbfsSystem, type GbfsView } from "./store.ts";
import type { FormFactor, StationInformation } from "./types.ts";

const LICENCES = new Set([
  "CC0",
  "CC BY 4.0",
  "DL-DE-BY-2.0",
  "NLOD 2.0",
  "Licence Ouverte 1.0",
  "Licence Ouverte 2.0",
  "ODbL 1.0",
  "CDLA-Permissive-2.0",
  "Opendata BY",
]);

export function canDisplay(credits: SharingCredits, id: string): boolean {
  const credit = credits.get(id);
  // MobiData lists a licence, but these operators also give their own terms.
  return !!credit && LICENCES.has(credit.licence) && !/(^|-)(lime|hopp)/i.test(id);
}

function kind(form: FormFactor): SharingKind {
  switch (form) {
    case "BICYCLE":
    case "CARGO_BICYCLE":
      return "bike";
    case "CAR":
      return "car";
    case "SCOOTER_STANDING":
    case "SCOOTER_SEATED":
      return "scooter";
    default:
      return "vehicle";
  }
}

function fleet(sys: GbfsSystem): SharingKind {
  // GBFS 1.x bike systems have no vehicle_types.
  if (!sys.types.size) return "bike";
  const kinds = new Set([...sys.types.values()].map((t) => kind(t.formFactor)));
  return kinds.size === 1 ? ([...kinds][0] as SharingKind) : "vehicle";
}

const normal = (s?: string | null) =>
  s
    ?.toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim() ?? "";

/** OSM operator names can be shorter than the legal name (which can even include an address). */
export function matchesStation(
  q: URLSearchParams,
  system: string,
  operator: string | undefined,
  station: StationInformation,
  metres: number,
  publisher?: string,
): boolean {
  const names = [system, operator].map(normal);
  const owners = ["brand", "operator", "network"].map((k) => normal(q.get(k))).filter(Boolean);
  const same = owners.some((o) =>
    names.some((n) => o === n || (o.length >= 4 && n.startsWith(`${o} `))),
  );
  const name = normal(q.get("name"));
  const named = name.length >= 4 && name === normal(station.name);
  if (owners.length && !same) {
    // When the feed names only its city, require the exact station name AND
    // the OSM operator among the named publishers. A credit alone is not a match.
    const owner = normal(q.get("operator"));
    if (operator || !named || !owner || !publisher?.split(/[,/]/).some((p) => normal(p) === owner))
      return false;
  }
  const ref = normal(q.get("ref"));
  if (ref) return metres <= 50 && [normal(station.id), normal(station.shortName)].includes(ref);
  return metres <= 25 && (same || named);
}

// Allow the apps one minute until refresh, plus time to transport the answer.
function recent(at: number | undefined, now: number): at is number {
  return at !== undefined && now - at < (MAX_STATUS_AGE_S - 90) * 1000;
}

function stations(
  view: GbfsView,
  circle: Circle,
  now: number,
  credits: SharingCredits,
  card?: URLSearchParams,
) {
  const points: SharingPoint[] = [];
  const { lat, lon, radiusM } = circle;
  for (const sys of view.nearbySystems()) {
    const { feedId, systemName, operator } = sys.meta;
    const type = fleet(sys);
    if (card && type !== card.get("card")) continue;
    sys.stationGrid.candidates(lat, lon, radiusM, (i) => {
      const st = sys.stations[i] as StationInformation;
      const d = distanceLonLatM(lon, lat, st.lon, st.lat);
      if (
        d > radiusM ||
        (card && !matchesStation(card, systemName, operator, st, d, credits.get(feedId)?.name))
      )
        return;
      const point: SharingPoint = {
        provider: feedId,
        lat: st.lat,
        lon: st.lon,
        kind: type,
        station: st.name.slice(0, 160),
      };
      const status = sys.status[i];
      const file = sys.times.stationStatusAt;
      const at = file === undefined ? undefined : Math.min(file, status?.reportedAt ?? file);
      if (status?.isInstalled && recent(at, now)) {
        point.at = at;
        if (status.isRenting && !status.unknownCount) point.available = status.numVehiclesAvailable;
        if (status.isReturning && !status.unknownDocks && status.numDocksAvailable !== undefined)
          point.docks = status.numDocksAvailable;
      }
      points.push(point);
    });
  }
  return points;
}

/**
 * Sample the planner's first-applicable rule (holes, overlapping areas, global rules).
 * A simple overlay of the forbidden polygons would paint over permitted islands. Never
 * infer a ban from a return constraint. Only show rules common to all vehicle types.
 * Merge adjacent cells so a whole restricted view costs one rectangle.
 */
export function restrictions(
  sys: GbfsSystem,
  { lat, lon, radiusM }: Circle,
): SharingZone[] | undefined {
  const g = sys.geofence;
  if (!g.zones.length && !g.globalRules.length) return;
  const types = [...sys.types.keys()];
  if (!types.length) types.push("");
  if (types.length > 32) return;
  const ids = [...new Map(types.map((id) => [g.rulesKey(id), id])).values()];
  if (ids.length > 4) return;
  const { dLat, dLon } = circleBox(lat, radiusM);
  const cells = 96;
  const x = (i: number) => lon + dLon * ((2 * i) / cells - 1);
  const y = (i: number) => lat + dLat * ((2 * i) / cells - 1);
  const out: SharingZone[] = [];
  let previous = new Map<string, SharingZone>();
  for (let j = 0; j < cells; j++) {
    const row = new Map<string, SharingZone>();
    let start = 0;
    let last = 0;
    for (let i = 0; i <= cells; i++) {
      let mask = i === cells ? 0 : 3;
      for (const id of ids) {
        if (!mask) break;
        const r = g.at(y(j + 0.5), x(i + 0.5), id, false);
        if (r.rideThroughAllowed) mask &= ~1;
        if (r.rideEndAllowed) mask &= ~2;
      }
      if (mask === last) continue;
      if (last) {
        const key = [start, i, last].join("/");
        let box = previous.get(key);
        if (box) box[3] = y(j + 1);
        else {
          box = [
            x(start),
            y(j),
            x(i),
            y(j + 1),
            last === 3 ? "both" : last === 1 ? "ride" : "park",
          ];
          out.push(box);
          if (out.length > 1000) return;
        }
        row.set(key, box);
      }
      start = i;
      last = mask;
    }
    previous = row;
  }
  return out;
}

export async function sharingMap(
  store: GbfsStore,
  credits: SharingCredits,
  circle: Circle,
  query: URLSearchParams,
  signal: AbortSignal,
  turn: Turn = (read) => read(),
): Promise<SharingMap> {
  const empty = { points: [], providers: [] };
  const card = query.has("card");
  const selected = card ? null : query.get("provider");
  const allowed = (id: string) => canDisplay(credits, id);
  // A card looks at static station information first. Other operators in the same street
  // (and places without a confident match) need no poll at all.
  // Reserve space for unpacking the view, never while waiting for the poller.
  const read = () => turn(() => store.near([circle], allowed), signal);
  let wanted = selected;
  if (card) {
    const found = stations(await read(), circle, Date.now(), credits, query);
    if (found.length !== 1) return empty;
    wanted = found[0]?.provider ?? null;
  }
  if (signal.aborted) return empty;
  await store.freshen([circle], (id) => allowed(id) && (!wanted || id === wanted));
  if (signal.aborted) return empty;
  const view = await read();
  const now = Date.now();
  const points = stations(view, circle, now, credits, card ? query : undefined);
  if (card && (points.length !== 1 || points[0]?.provider !== wanted)) return empty;
  const { lat, lon, radiusM } = circle;
  const systems = [...view.nearbySystems()];
  if (!card) {
    const times = new Map(systems.map((s) => [s.meta.feedId, s.times.vehicleStatusAt]));
    for (const p of view.pickupsNear(lat, lon, radiusM)) {
      const at = times.get(p.feedId);
      if (p.kind !== "vehicle" || p.stationId !== undefined || !recent(at, now)) continue;
      points.push({ provider: p.feedId, lat: p.lat, lon: p.lon, kind: kind(p.formFactor), at });
    }
    const distance = (p: SharingPoint) => distanceLonLatM(lon, lat, p.lon, p.lat);
    points.sort((a, b) => distance(a) - distance(b));
  }
  const ids = new Set(points.map((p) => p.provider));
  const providers = systems.flatMap(({ meta: { feedId: id, systemName, operator } }) => {
    const credit = credits.get(id);
    return credit && (ids.has(id) || (!card && selected === id))
      ? [
          {
            id,
            name: systemName.slice(0, 120),
            ...(operator && { operator: operator.slice(0, 160) }),
            credit,
          },
        ]
      : [];
  });
  const chosen = selected && systems.find((s) => s.meta.feedId === selected);
  const zones = chosen && restrictions(chosen, circle);
  return {
    providers,
    points: points.filter((p) => !chosen || p.provider === selected).slice(0, 300),
    ...(zones && { zones }),
  };
}
