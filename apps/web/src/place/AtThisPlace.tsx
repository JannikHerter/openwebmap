import { useEffect, useMemo, useRef, useState } from "react";
import { bboxOf } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { requestIndoorLevel } from "../map/indoor.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import type { Place } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";
import { categoryIcon } from "../ui/categories.ts";
import { Icon } from "../ui/Icon.tsx";
import { mapPadding } from "../ui/layout.ts";
import { groupByFloor, type Inside, isVenue, levelsOfPlace, placesInside } from "./inside.ts";
import { OpenLine } from "./OpenLine.tsx";
import { evaluateOpenStates, type OpenState } from "./openingHours.ts";
import { cuisineLabel, kindLabel } from "./osmLabels.ts";

/** Places shown before "View all". */
const FIRST = 4;
/** The indoor layer's floor picker shows from this zoom on (IndoorLevels). */
const INDOOR_ZOOM = 17;

function floorText(p: Place): string | undefined {
  const levels = levelsOfPlace(p);
  if (!levels.length) return undefined;
  return t("indoorLevelN", { n: levels.join(" / ") });
}

/** One request for the accessibility section and the full directory. */
export function usePlacesInside(place: Place): Inside | null {
  const [result, setResult] = useState<{ key: string; inside: Inside }>();
  const venue = isVenue(place);
  // the same place once its details arrive (a new object, same venue): no new request
  const key = venue
    ? `${place.osm?.type}${place.osm?.id}|${place.category}|${place.lngLat.join(",")}`
    : "";
  const current = useRef(place);
  current.current = place;

  useEffect(() => {
    setResult(undefined);
    if (!key) return;
    const controller = new AbortController();
    placesInside(current.current, controller.signal)
      .then((inside) => {
        if (!controller.signal.aborted && inside?.places.length) setResult({ key, inside });
      })
      // no section when the search can't answer (an older geocoder, offline)
      .catch(() => {});
    return () => controller.abort();
  }, [key]);

  return result?.key === key ? result.inside : null;
}

/**
 * "At this place": the shops, cafés and services inside a mall, station, museum or airport,
 * with their floor and whether they're open; all of them by floor, each floor on the indoor map.
 */
export function AtThisPlace({ inside }: { inside: Inside }) {
  const dispatch = useDispatch();
  const map = useMap();
  const [, setLayers] = useMapLayers();
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<Map<string, OpenState>>(new Map());
  const floors = useMemo(() => groupByFloor(inside.places), [inside]);

  useEffect(() => {
    let cancelled = false;
    evaluateOpenStates(
      inside.places
        .filter((p) => p.tags?.opening_hours)
        .map((p) => ({
          id: p.id,
          value: p.tags?.opening_hours ?? "",
          lngLat: p.lngLat,
          region: {
            ...(p.country ? { country: p.country } : {}),
            ...(p.state ? { state: p.state } : {}),
          },
        })),
    )
      .then((states) => {
        if (!cancelled) setOpen(states);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [inside]);

  /** The indoor map at this floor: around the venue, close enough for the floor picker. */
  /**
   * The floor's places in view (a venue's box can span several terminals or campuses); when
   * they are too far apart for the floor picker's zoom, its most important place.
   */
  function showFloor(level: string, places: Place[]) {
    if (!map) return;
    setLayers({ indoor: true });
    requestIndoorLevel(level);
    const [w, s, e, n] = bboxOf(places.map((p) => p.lngLat));
    // (the camera's zoom only: its centre already allows for the padding flyTo adds)
    const camera = map.cameraForBounds(
      [
        [w, s],
        [e, n],
      ],
      { padding: mapPadding(40) },
    );
    const zoom = camera?.zoom ?? INDOOR_ZOOM;
    map.flyTo({
      center: zoom < INDOOR_ZOOM && places[0] ? places[0].lngLat : [(w + e) / 2, (s + n) / 2],
      zoom: Math.max(INDOOR_ZOOM, Math.min(19, zoom)),
      padding: mapPadding(40),
      duration: 800,
    });
  }

  const item = (p: Place) => {
    const detail = [kindLabel(p.category), cuisineLabel(p.tags?.cuisine), floorText(p)]
      .filter(Boolean)
      .join(" · ");
    return (
      <li key={p.id}>
        <button
          type="button"
          className="list-item"
          onClick={() => dispatch({ type: "showPlace", place: p })}
        >
          <Icon name={categoryIcon(p.category)} />
          <span>
            <span className="result-name">{p.name}</span>
            {detail ? <span className="result-address">{detail}</span> : null}
            <OpenLine state={open.get(p.id)} />
          </span>
        </button>
      </li>
    );
  };

  const total = inside.places.length;
  return (
    <section className="at-this-place" aria-labelledby="at-this-place-heading">
      <h3 id="at-this-place-heading">{t("atThisPlace")}</h3>
      {all ? (
        floors.map((f) => (
          <div key={f.level ?? "none"} className="floor-group">
            <div className="floor-heading">
              <h4>
                {f.level === undefined ? t("floorUnknown") : t("indoorLevelN", { n: f.level })}
              </h4>
              {f.level !== undefined && map ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => showFloor(f.level as string, f.places)}
                >
                  <Icon name="indoor" size={15} /> {t("floorPlan")}
                </button>
              ) : null}
            </div>
            <ul className="place-list">{f.places.map(item)}</ul>
          </div>
        ))
      ) : (
        <ul className="place-list">{inside.places.slice(0, FIRST).map(item)}</ul>
      )}
      {total > FIRST ? (
        <button type="button" className="link-button view-all" onClick={() => setAll(!all)}>
          {all ? t("showFewer") : t("viewAllN", { n: total >= 200 ? "200+" : total })}
        </button>
      ) : null}
    </section>
  );
}
