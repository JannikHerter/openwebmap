import { type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { distanceM } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { nearbyPlaces, type Place } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";

export function isAirport(place: Place): boolean {
  return !place.isPin && !place.isMyLocation && place.category === "aeroway=aerodrome";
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
 * Airside parts that OSM tags as terminals too: piers, gates, satellites, the links between
 * them. Passengers reach them through security, not by car or train: no directions there.
 */
const AIRSIDE = /\b(pier|flugsteig|satellit|gate\b|connector|link\b|concourse|jetée)/i;

/**
 * The terminals of an airport among the ones found around it: inside its area (not the next
 * airfield's), not airside, not a part of another one found ("Terminal 1 Starwalk" is part of
 * "Terminal 1", in any language), one per name, the numbered terminals first, each group in
 * natural order ("Terminal 2" before "Terminal 10").
 */
export function terminalsOf(airport: Place, found: Place[]): Place[] {
  const b = airport.bbox;
  const inside = (p: Place) =>
    !b ||
    (p.lngLat[0] >= b[0] && p.lngLat[0] <= b[2] && p.lngLat[1] >= b[1] && p.lngLat[1] <= b[3]);
  const byName = new Map<string, Place>();
  for (const p of found) {
    if (p.name && inside(p) && !AIRSIDE.test(p.name) && !byName.has(p.name)) byName.set(p.name, p);
  }
  const names = [...byName.keys()];
  const partOfAnother = (p: Place) => names.some((n) => p.name.startsWith(`${n} `));
  const main = (p: Place) => (MAIN_TERMINAL.test(p.name) ? 0 : 1);
  return [...byName.values()]
    .filter((p) => !partOfAnother(p))
    .sort(
      (a, c) => main(a) - main(c) || a.name.localeCompare(c.name, undefined, { numeric: true }),
    );
}

/** The card and its Directions dialog share one lookup, even on a tap before it answers. */
export function AirportTerminals({
  place,
  picker,
}: {
  place: Place;
  picker: RefObject<HTMLDialogElement | null>;
}) {
  const dispatch = useDispatch();
  const [terminals, setTerminals] = useState<Place[] | null>();
  // the same airport once its details arrive (a new object): no new request unless they bring
  // its area; the list stays until the new one is there (PlaceCard keys this by airport)
  const [lng, lat] = place.lngLat;
  const radiusKm = terminalRadiusKm(place);
  const current = useRef(place);
  current.current = place;
  useEffect(() => {
    const controller = new AbortController();
    nearbyPlaces([lng, lat], ["aeroway:terminal"], {
      radiusKm,
      limit: 50,
      signal: controller.signal,
    })
      .then((found) => {
        if (!controller.signal.aborted) setTerminals(terminalsOf(current.current, found));
      })
      .catch(() => {
        if (!controller.signal.aborted) setTerminals((previous) => previous ?? null);
      });
    return () => controller.abort();
  }, [lng, lat, radiusKm]);

  return (
    <>
      {/* The search bar stays visible when the phone's collapsed sheet hides the card. */}
      {createPortal(
        <dialog ref={picker} className="location-dialog" aria-label={t("chooseTerminal")}>
          <header>
            <h2>{t("chooseTerminal")}</h2>
            <button
              type="button"
              className="icon-button"
              aria-label={t("close")}
              onClick={() => picker.current?.close()}
            >
              <Icon name="close" />
            </button>
          </header>
          <p>
            <bdi>{place.name}</bdi>
          </p>
          {!terminals?.length ? (
            <p role="status">
              {t(terminals === null ? "stateFailed" : terminals ? "noTerminals" : "loading")}
            </p>
          ) : null}
          {terminals?.map((p) => (
            <button
              key={p.id}
              type="button"
              className="action"
              onClick={() => dispatch({ type: "openDirections", to: p })}
            >
              <bdi>{p.name}</bdi>
            </button>
          ))}
          <button
            type="button"
            className="action"
            onClick={() => dispatch({ type: "openDirections", to: place })}
          >
            <Icon name="pin" size={18} />
            {t("airportPoint")}
          </button>
        </dialog>,
        document.body,
      )}
      {terminals?.length ? <TerminalCards terminals={terminals} /> : null}
    </>
  );
}

function TerminalCards({ terminals }: { terminals: Place[] }) {
  const dispatch = useDispatch();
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
