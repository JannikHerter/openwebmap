import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { bboxOf } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import type { HistorySnapshot } from "../lib/url.ts";
import { requestIndoorLevel, showIndoorPlaces } from "../map/indoorPlan.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { categoryIcon } from "../ui/categories.ts";
import { Icon } from "../ui/Icon.tsx";
import { fitPadding, mapPadding } from "../ui/layout.ts";
import { onHoursChange } from "./currentHours.ts";
import {
  filteredFloors,
  INSIDE_KINDS,
  type Inside,
  insideKind,
  isVenue,
  levelsOfPlace,
  MAX_INSIDE,
  placesInside,
} from "./inside.ts";
import { OpenLine } from "./OpenLine.tsx";
import { evaluateOpenStates, type OpenState, placesWithHours } from "./openingHours.ts";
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
  const { directory } = useAppState();
  const [filters, setFilters] = useState(directory);
  const section = useRef<HTMLElement>(null);
  const [open, setOpen] = useState<Map<string, OpenState>>(new Map());

  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    const items = placesWithHours(inside.places);
    const refresh = () =>
      evaluateOpenStates(items)
        .then((states) => {
          if (cancelled) return;
          setOpen(states);
          stop = onHoursChange(
            items.map((p) => [p.lngLat, states.get(p.id)]),
            refresh,
          );
        })
        .catch(() => {});
    void refresh();
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [inside]);

  useEffect(() => showIndoorPlaces(inside.places), [inside]);
  const expanded = !!filters;
  useLayoutEffect(() => {
    const list = section.current;
    const card = list?.closest(".place-card");
    const body = card?.closest(".panel-body");
    if (!expanded || !list || !card || !body) return;
    // Only the card: scrollIntoView would also push the whole app up, under the search bar.
    // Details can still arrive above the directory. Keep it in view until the user takes over.
    const align = () => {
      body.scrollTop += list.getBoundingClientRect().top - body.getBoundingClientRect().top;
    };
    const size = new ResizeObserver(align);
    size.observe(card);
    align();
    const input = new AbortController();
    const stop = () => {
      size.disconnect();
      input.abort();
    };
    for (const event of ["pointerdown", "wheel", "keydown"])
      window.addEventListener(event, stop, { capture: true, passive: true, signal: input.signal });
    return stop;
  }, [expanded]);
  const kinds = useMemo(() => {
    const present = new Set(inside.places.map(insideKind));
    return INSIDE_KINDS.filter((k) => present.has(k));
  }, [inside]);
  const floors = useMemo(
    () => (filters ? filteredFloors(inside.places, filters) : []),
    [inside, filters],
  );

  function openResult(p: Place) {
    // Like Nearby, remember the controls only when leaving the list. Never put the query in a URL.
    const previous = (window.history.state as { owm?: HistorySnapshot } | null)?.owm;
    if (previous?.view === "place") {
      window.history.replaceState({ owm: { ...previous, directory: filters } }, "");
    }
    section.current?.closest(".panel-body")?.scrollTo(0, 0);
    dispatch({ type: "showPlace", place: p, fromDirectory: true });
  }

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
      fitPadding(map),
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
      // One OSM object can be listed once per tag: an artwork that is also a fountain.
      <li key={`${p.id}|${p.category}`}>
        <button type="button" className="list-item" onClick={() => openResult(p)}>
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
    <section ref={section} className="at-this-place" aria-labelledby="at-this-place-heading">
      <div className="directory-heading">
        <h3 id="at-this-place-heading">{t("atThisPlace")}</h3>
        {filters && (
          <button type="button" className="link-button" onClick={() => setFilters(undefined)}>
            {t("showFewer")}
          </button>
        )}
      </div>
      {filters && (
        <div className="directory-controls">
          <input
            type="search"
            aria-label={t("searchInside")}
            placeholder={t("searchInside")}
            autoComplete="off"
            value={filters.query}
            onChange={(e) => setFilters({ ...filters, query: e.target.value })}
          />
          {kinds.length > 1 && (
            <div className="directory-kinds">
              {[null, ...kinds].map((kind) => {
                const active = filters.kind === kind;
                return (
                  <button
                    type="button"
                    key={kind ?? "all"}
                    className={`chip-button${active ? " active" : ""}`}
                    aria-pressed={active}
                    onClick={() => setFilters({ ...filters, kind: active ? null : kind })}
                  >
                    {active && <span aria-hidden="true">✓</span>}
                    {t(kind ?? "insideAll")}
                  </button>
                );
              })}
            </div>
          )}
          {total >= MAX_INSIDE && (
            <span className="muted small">{t("insideLimit", { n: MAX_INSIDE })}</span>
          )}
          {!floors.length && <span role="status">{t("noResults")}</span>}
        </div>
      )}
      {filters ? (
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
      {!filters && total > FIRST ? (
        <button
          type="button"
          className="link-button view-all"
          onClick={() => setFilters({ query: "", kind: null })}
        >
          {t("viewAllN", { n: total >= MAX_INSIDE ? `${MAX_INSIDE}+` : total })}
        </button>
      ) : null}
    </section>
  );
}
