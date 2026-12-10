import { useEffect, useState } from "react";
import { distanceM } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { nearbyPlaces, type Place } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";

/** An airport, also one mapped on a place's area (Luxembourg Airport: place=locality). */
export function isAirport(place: Place): boolean {
  return place.category === "aeroway=aerodrome" || place.tags?.aeroway === "aerodrome";
}

/** The code people know an airport by: IATA ("FRA"), else ICAO ("EDKB" for an airfield). */
export function airportCode(tags: Record<string, string>): string | undefined {
  return tags.iata?.trim() || tags.icao?.trim() || undefined;
}

/**
 * How far around its centre an airport's terminals are looked for: the whole airport; without
 * its area (opened from a link) 4 km, which reaches Frankfurt's Terminal 1 from the airport's
 * centre point (3.2 km).
 */
export function terminalRadiusKm(airport: Place): number {
  const b = airport.bbox;
  if (!b) return 4;
  const corners: [number, number][] = [
    [b[0], b[1]],
    [b[2], b[3]],
    [b[0], b[3]],
    [b[2], b[1]],
  ];
  const far = Math.max(...corners.map((c) => distanceM(airport.lngLat, c)));
  return Math.min(10, Math.max(1, far / 1000));
}

/** A numbered or lettered terminal ("Terminal 1", "BER Terminal 1", "Terminal B"), not a pier. */
const MAIN_TERMINAL = /\bterminal \S{1,3}$/i;

/**
 * The terminals of an airport among the ones found around it (OSM tags piers and lounges as
 * terminals too): inside its area (not the next airfield's), one per name, the numbered
 * terminals first, each group in natural order ("Terminal 2" before "Terminal 10").
 */
export function terminalsOf(airport: Place, found: Place[]): Place[] {
  const b = airport.bbox;
  const inside = (p: Place) =>
    !b ||
    (p.lngLat[0] >= b[0] && p.lngLat[0] <= b[2] && p.lngLat[1] >= b[1] && p.lngLat[1] <= b[3]);
  const byName = new Map<string, Place>();
  for (const p of found) {
    if (p.name && inside(p) && !byName.has(p.name)) byName.set(p.name, p);
  }
  const main = (p: Place) => (MAIN_TERMINAL.test(p.name) ? 0 : 1);
  return [...byName.values()].sort(
    (a, c) => main(a) - main(c) || a.name.localeCompare(c.name, undefined, { numeric: true }),
  );
}

/** An airport's terminals, each a button to its own card (and directions to it). */
export function AirportTerminals({ place }: { place: Place }) {
  const dispatch = useDispatch();
  const [terminals, setTerminals] = useState<Place[]>([]);
  useEffect(() => {
    setTerminals([]);
    const controller = new AbortController();
    nearbyPlaces(place.lngLat, ["aeroway:terminal"], {
      radiusKm: terminalRadiusKm(place),
      limit: 50,
      signal: controller.signal,
    })
      .then((found) => setTerminals(terminalsOf(place, found)))
      .catch(() => {});
    return () => controller.abort();
  }, [place]);

  if (!terminals.length) return null;
  return (
    <section className="airport-terminals" aria-label={t("terminals")}>
      <h3>{t("terminals")}</h3>
      <ul>
        {terminals.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className="chip-button"
              onClick={() => dispatch({ type: "showPlace", place: p })}
            >
              {p.name}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
