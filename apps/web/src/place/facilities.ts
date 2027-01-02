import type { Facility } from "@openwebmap/shared";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";

export async function fetchFacilities(
  [lon, lat]: LngLat,
  km: number,
  signal?: AbortSignal,
): Promise<Facility[]> {
  const res = await fetch(`/api/places/v1/facilities?lon=${lon}&lat=${lat}&km=${km}`, {
    signal: withTimeout(signal),
  });
  if (!res.ok) return [];
  const rows = await res.json();
  return Array.isArray(rows) ? rows : [];
}

/** No OSM tags come from a register. In particular its hours aren't an open-now signal. */
export function facilityLine(f: Facility) {
  const report = f.report;
  return [
    report && `${t(report.working ? "facilityWorking" : "facilityOut")} · ${report.date}`,
    f.access,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A single close match can carry the register's details. At a greater distance, or
 * with two possible matches, avoid a second pin but don't guess which object it is.
 * See also Android Facilities.kt. */
export function withFacilities<T extends Place>(
  places: T[],
  rows: Facility[],
  center: LngLat,
  km: number,
  add: (p: Place, distance: number) => T | undefined,
): T[] {
  const list = [...places];
  const candidates = new Map<number, Facility[]>();
  const extra: Facility[] = [];
  for (const f of rows) {
    const category = `amenity=${f.kind}`;
    const distance = distanceM(center, f.lngLat);
    if (distance > km * 1000) continue;
    const matches: number[] = [];
    const gap = f.duplicateM ?? 45;
    for (const [i, p] of places.entries()) {
      if (p.category === category && distanceM(p.lngLat, f.lngLat) <= gap) matches.push(i);
    }
    const i = matches[0];
    if (i !== undefined) {
      const p = places[i];
      if (matches.length === 1 && p && distanceM(p.lngLat, f.lngLat) <= 12)
        candidates.set(i, [...(candidates.get(i) ?? []), f]);
      continue;
    }
    if (
      f.report?.working === false ||
      extra.some((other) => other.kind === f.kind && distanceM(other.lngLat, f.lngLat) < 15)
    )
      continue;
    const item = add(
      { id: f.id, name: f.location, lngLat: f.lngLat, category, facility: f },
      distance,
    );
    if (item) {
      extra.push(f);
      list.push(item);
    }
  }
  for (const [i, near] of candidates) {
    const p = places[i],
      facility = near[0];
    if (
      p &&
      facility &&
      near.length === 1 &&
      (!p.tags?.access || ["yes", "public", "permissive"].includes(p.tags.access))
    )
      list[i] = { ...p, facility };
  }
  return list;
}
