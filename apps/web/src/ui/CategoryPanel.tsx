import type { GeoJSONSource, MapLayerMouseEvent, Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useMemo, useState } from "react";
import {
  availability,
  fetchCharging,
  freshStatus,
  namesOperator,
  nearestLocation,
  placeFromLocation,
} from "../charging/charging.ts";
import { type ChargerFilter, hasChargerData, matchesCharger } from "../charging/filters.ts";
import { formatDistance, formatTime } from "../lib/format.ts";
import { bboxOf, distanceM, type LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { assignSites, fetchParking, freeLabel, sameCarPark } from "../parking/parking.ts";
import { evaluateOpenStates, type OpenState } from "../place/openingHours.ts";
import { cuisineLabel, kindLabel } from "../place/osmLabels.ts";
import { nearbyPlaces, type Place, tidyName } from "../search/photon.ts";
import { lastPosition, searchPivot } from "../search/pivot.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { CategoryChips } from "./CategoryChips.tsx";
import { CATEGORIES, type CategoryDef } from "./categories.ts";
import { Icon } from "./Icon.tsx";
import { mapPadding } from "./layout.ts";

const SOURCE = "owm-nearby";
const RADIUS_KM = 1;
/** Wider and wider until the list has ENOUGH places (20 km: the next town or two). */
const RADIUS_STEPS_KM = [RADIUS_KM, 3, 8, 20];
const ENOUGH = 20;

type Nearby = Place & { distance: number; def: CategoryDef };

/** "Near Eisenmarkt 4" — a pin that could not be resolved to an address is named generically. */
export function nearbyTitle(anchor: Place): string {
  const unresolvedPin = anchor.isPin && /^-?\d+\.\d+, -?\d+\.\d+$/.test(anchor.name);
  return unresolvedPin ? t("nearbyPin") : t("nearbyPlace", { place: anchor.name });
}

function ensureLayers(map: MapLibreMap) {
  if (map.getSource(SOURCE)) return;
  map.addSource(SOURCE, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    promoteId: "id",
  });
  map.addLayer({
    id: "owm-nearby-dots",
    type: "circle",
    source: SOURCE,
    paint: {
      "circle-radius": ["case", ["boolean", ["feature-state", "hover"], false], 10, 7],
      "circle-color": ["case", ["get", "open"], "#ea580c", "#9a6b4f"],
      "circle-stroke-color": "#fff",
      "circle-stroke-width": 2,
    },
  });
  map.addLayer({
    id: "owm-nearby-labels",
    type: "symbol",
    source: SOURCE,
    layout: {
      "text-field": ["get", "name"],
      "text-font": ["Noto Sans Medium"],
      "text-size": 12,
      "text-offset": [0, 1.1],
      "text-anchor": "top",
      "text-max-width": 9,
      "text-optional": true,
    },
    paint: {
      "text-color": "#9a3412",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
    },
  });
}

function removeLayers(map: MapLibreMap) {
  for (const id of ["owm-nearby-labels", "owm-nearby-dots"])
    if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(SOURCE)) map.removeSource(SOURCE);
}

/** Live free spaces for the car parks in the list (DE: MobiData BW, NL: RDW). */
function useParkingAvailability(places: Array<Place & { def: CategoryDef }>) {
  const [byId, setById] = useState<Map<string, { free: number; total?: number }>>(new Map());
  const parks = places.filter((p) => p.def.id === "parking");
  const key = parks.map((p) => p.id).join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the car parks
  useEffect(() => {
    setById(new Map());
    if (!parks.length) return;
    const xs = parks.map((p) => p.lngLat[0]);
    const ys = parks.map((p) => p.lngLat[1]);
    const pad = 0.002;
    const controller = new AbortController();
    fetchParking(
      [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad],
      controller.signal,
    )
      .then((res) => {
        const map = new Map<string, { free: number; total?: number }>();
        for (const [id, site] of assignSites(parks, res.sites)) {
          const label = freeLabel(site);
          if (label) map.set(id, label);
        }
        setById(map);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [key]);
  return byId;
}

/** Live "2 of 4 free" for the charging stations in the list (NL/LU feeds). */
function useChargingAvailability(places: Array<Place & { def: CategoryDef }>) {
  const [byId, setById] = useState<Map<string, { free: number; total: number }>>(new Map());
  const chargers = places.filter((p) => p.def.id === "charging");
  const key = chargers.map((p) => p.id).join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the stations
  useEffect(() => {
    setById(new Map());
    if (!chargers.length) return;
    const xs = chargers.map((p) => p.lngLat[0]);
    const ys = chargers.map((p) => p.lngLat[1]);
    const pad = 0.002;
    const controller = new AbortController();
    fetchCharging(
      [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad],
      controller.signal,
    )
      .then((res) => {
        const map = new Map<string, { free: number; total: number }>();
        for (const p of chargers) {
          const loc = nearestLocation(res.locations, p.lngLat, 60, p.name);
          // a status not reported for a day isn't shown as live (the card says how old it is)
          const a = loc && freshStatus(loc) ? availability(loc) : undefined;
          if (a) map.set(p.id, a);
        }
        setById(map);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [key]);
  return byId;
}

function OpenLine({ state }: { state: OpenState | undefined }) {
  if (!state || state.state === "unknown") return null;
  const open = state.state === "open";
  return (
    <span className={`result-open ${state.state}`}>
      {open ? t("openNow") : t("closedNow")}
      {state.nextChange
        ? ` · ${t(open ? "closesAt" : "opensAt", { time: formatTime(state.nextChange) })}`
        : ""}
    </span>
  );
}

const CHARGER_FILTERS: Array<{ id: ChargerFilter; label: string }> = [
  { id: "type2", label: "Type 2" },
  { id: "ccs", label: "CCS" },
  { id: "chademo", label: "CHAdeMO" },
  { id: "fast", label: "chargerFast" },
];

/** Below this zoom the map centre is no place to search around. */
const AREA_MIN_ZOOM = 11;

/** The user's position if they already allowed it (no prompt), else undefined. */
async function knownPosition(): Promise<LngLat | undefined> {
  try {
    const permission = await navigator.permissions?.query({ name: "geolocation" });
    if (permission?.state !== "granted") return undefined;
    return await new Promise((resolve) =>
      navigator.geolocation.getCurrentPosition(
        (p) => resolve([p.coords.longitude, p.coords.latitude]),
        () => resolve(undefined),
        { maximumAge: 600_000, timeout: 5_000 },
      ),
    );
  } catch {
    return undefined;
  }
}

/**
 * Moves the map so the nearest results are in the part not covered by the panel or the
 * bottom sheet (on phones they'd often sit behind it). Leaves the map alone if they already are.
 */
function showNearest(map: MapLibreMap, center: LngLat, list: Array<{ lngLat: LngLat }>) {
  const nearest = list.slice(0, 10).map((p) => p.lngLat);
  if (!nearest.length) return;
  // mirrored around the centre, so the search centre stays in the middle
  const pts = nearest.flatMap(([lon, lat]): LngLat[] => [
    [lon, lat],
    [2 * center[0] - lon, 2 * center[1] - lat],
  ]);
  const { top = 0, bottom = 0, left = 0, right = 0 } = mapPadding(24);
  const { width, height } = map.getCanvas().getBoundingClientRect();
  const inView = pts.every((p) => {
    const { x, y } = map.project(p);
    return x >= left && x <= width - right && y >= top && y <= height - bottom;
  });
  if (inView) return;
  const [w, s, e, n] = bboxOf(pts);
  map.fitBounds(
    [
      [w, s],
      [e, n],
    ],
    { padding: mapPadding(40), maxZoom: 16, duration: 600 },
  );
}

/**
 * "Restaurants and cafés nearby": places of the selected categories around the selected
 * place (or the map centre), with opening status and cuisine, nearest first. Several
 * categories can be active at once; "open now" filters the list.
 */
export function CategoryPanel() {
  const map = useMap();
  const dispatch = useDispatch();
  const { categories, anchor } = useAppState();
  const defs = useMemo(() => CATEGORIES.filter((c) => categories.includes(c.id)), [categories]);
  const [center, setCenter] = useState<LngLat | undefined>(anchor?.lngLat);
  const [results, setResults] = useState<Nearby[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error" | "zoom-in">("loading");
  const [openStates, setOpenStates] = useState<Map<string, OpenState>>(new Map());
  const [openOnly, setOpenOnly] = useState(false);
  const [moved, setMoved] = useState(false);
  const [hovered, setHovered] = useState<string | undefined>();
  const [chargerFilters, setChargerFilters] = useState<ReadonlySet<ChargerFilter>>(new Set());

  // search centre: the anchor, or the map centre when opened from the home screen
  useEffect(() => {
    if (anchor) {
      setCenter(anchor.lngLat);
      map?.easeTo({
        center: anchor.lngLat,
        zoom: Math.max(map.getZoom(), 15.5),
        padding: mapPadding(40),
        duration: 600,
      });
    } else if (map && map.getZoom() >= AREA_MIN_ZOOM) {
      // around the user while they are on the map, else around the map's middle
      const c = map.getCenter();
      const b = map.getBounds();
      setCenter(
        searchPivot(
          [c.lng, c.lat],
          [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
          lastPosition(),
          Date.now(),
        ),
      );
      if (map.getZoom() < 14) map.easeTo({ zoom: 15, duration: 500 });
    } else if (map) {
      // the whole country in view: its centre is nowhere in particular (a Sauerland forest)
      let cancelled = false;
      knownPosition().then((pos) => {
        if (cancelled) return;
        if (!pos) return setStatus("zoom-in");
        setCenter(pos);
        map.easeTo({ center: pos, zoom: 15, padding: mapPadding(40), duration: 600 });
      });
      return () => {
        cancelled = true;
      };
    }
  }, [map, anchor]);

  // offer "search this area" after panning away (home-screen mode only)
  useEffect(() => {
    if (!map || anchor) return;
    const onMove = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return; // our own moves (fitting the results) don't count
      const c = map.getCenter();
      if (!center) return setMoved(map.getZoom() >= AREA_MIN_ZOOM);
      setMoved(distanceM(center, [c.lng, c.lat]) > RADIUS_KM * 400);
    };
    map.on("moveend", onMove);
    return () => {
      map.off("moveend", onMove);
    };
  }, [map, anchor, center]);

  // load places for the selected categories
  useEffect(() => {
    if (!center) return;
    if (!defs.length) {
      setResults([]);
      setStatus("ready");
      return;
    }
    const controller = new AbortController();
    setStatus("loading");
    const tagToDef = new Map<string, CategoryDef>();
    for (const d of defs) for (const tag of d.osmTags) tagToDef.set(tag, d);
    // In a city 1 km has plenty; in a small town it has two supermarkets: go wider until
    // the list has enough to choose from (each step is one fast lookup)
    let radiusKm = RADIUS_KM;
    const find = async (): Promise<Place[]> => {
      for (const km of RADIUS_STEPS_KM) {
        radiusKm = km;
        const found = await nearbyPlaces(center, [...tagToDef.keys()], {
          radiusKm: km,
          limit: 50,
          signal: controller.signal,
        });
        if (found.length >= ENOUGH || km === RADIUS_STEPS_KM[RADIUS_STEPS_KM.length - 1])
          return found;
      }
      return [];
    };
    find()
      .then(async (places) => {
        const list: Nearby[] = [];
        for (const p of places) {
          const def = tagToDef.get((p.category ?? "").replace("=", ":"));
          if (def) list.push({ ...p, def, distance: distanceM(center, p.lngLat) });
        }
        const chargingDef = defs.find((d) => d.id === "charging");
        if (chargingDef) {
          // stations of the live feeds (NL, LU) that the search index doesn't know
          // a little more than the radius: the availability lookup for the list (its places'
          // box, padded) then lies inside this answer and is served from it
          const dLat = radiusKm / 111 + 0.003;
          const dLon = dLat / Math.cos((center[1] * Math.PI) / 180);
          const feed = await fetchCharging(
            [center[0] - dLon, center[1] - dLat, center[0] + dLon, center[1] + dLat],
            controller.signal,
          ).catch(() => undefined);
          const known = list.filter((p) => p.def.id === "charging");
          for (const loc of feed?.locations ?? []) {
            const at: LngLat = [loc.lngLat[0], loc.lngLat[1]];
            const distance = distanceM(center, at);
            if (distance > radiusKm * 1000) continue;
            // the same site as an OSM one: close, or a bit further with the operator's name
            if (
              known.some((p) => {
                const d = distanceM(p.lngLat, at);
                return d < 40 || (d < 200 && namesOperator(p.name, loc));
              })
            )
              continue;
            list.push({ ...placeFromLocation(loc, t("charging")), def: chargingDef, distance });
          }
        }
        const parkingDef = defs.find((d) => d.id === "parking");
        if (parkingDef) {
          // car parks with live counts that the search index doesn't have
          // a little more than the radius: the availability lookup for the list (its places'
          // box, padded) then lies inside this answer and is served from it
          const dLat = radiusKm / 111 + 0.003;
          const dLon = dLat / Math.cos((center[1] * Math.PI) / 180);
          const feed = await fetchParking(
            [center[0] - dLon, center[1] - dLat, center[0] + dLon, center[1] + dLat],
            controller.signal,
          ).catch(() => undefined);
          const known = list.filter((p) => p.def.id === "parking");
          for (const site of feed?.sites ?? []) {
            const at: LngLat = [site.lngLat[0], site.lngLat[1]];
            const distance = distanceM(center, at);
            if (distance > radiusKm * 1000) continue;
            // the same car park as an OSM one: close by, or a bit further under its name
            // ("Schwabentor" and the feed's "Schwabentor (P16)")
            if (
              known.some((p) => {
                const d = distanceM(p.lngLat, at);
                return d < 120 || (d < 300 && sameCarPark(p.name, site.name));
              })
            )
              continue;
            list.push({
              id: site.id,
              name: tidyName(site.name),
              lngLat: at,
              category: "amenity=parking",
              def: parkingDef,
              distance,
            });
          }
        }
        list.sort((a, b) => a.distance - b.distance);
        setResults(list);
        setStatus("ready");
        if (map) showNearest(map, center, list);
        const states = await evaluateOpenStates(
          list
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
        ).catch(() => new Map<string, OpenState>());
        if (!controller.signal.aborted) setOpenStates(states);
      })
      .catch((err: unknown) => {
        if ((err as Error).name !== "AbortError") setStatus("error");
      });
    return () => controller.abort();
  }, [center, defs, map]);

  const visible = useMemo(
    () =>
      results.filter(
        (p) =>
          (!openOnly || openStates.get(p.id)?.state === "open") &&
          (p.def.id !== "charging" || matchesCharger(p.tags, chargerFilters)),
      ),
    [results, openOnly, openStates, chargerFilters],
  );
  const charging = useChargingAvailability(visible);
  const parking = useParkingAvailability(visible);

  // result pins with names on the map; click opens the place
  useEffect(() => {
    if (!map) return;
    ensureLayers(map);
    const onStyle = () => ensureLayers(map);
    const onClick = (e: MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.id;
      const place = visible.find((p) => p.id === id);
      if (place) dispatch({ type: "showPlace", place });
    };
    const enter = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const leave = () => {
      map.getCanvas().style.cursor = "";
    };
    map.on("style.load", onStyle);
    map.on("click", "owm-nearby-dots", onClick);
    map.on("mouseenter", "owm-nearby-dots", enter);
    map.on("mouseleave", "owm-nearby-dots", leave);
    (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: visible.map((p) => ({
        type: "Feature",
        properties: { id: p.id, name: p.name, open: openStates.get(p.id)?.state !== "closed" },
        geometry: { type: "Point", coordinates: p.lngLat },
      })),
    });
    return () => {
      map.off("style.load", onStyle);
      map.off("click", "owm-nearby-dots", onClick);
      map.off("mouseenter", "owm-nearby-dots", enter);
      map.off("mouseleave", "owm-nearby-dots", leave);
    };
  }, [map, visible, openStates, dispatch]);

  // list hover ↔ map highlight
  useEffect(() => {
    if (!map || !hovered || !map.getSource(SOURCE)) return;
    map.setFeatureState({ source: SOURCE, id: hovered }, { hover: true });
    return () => {
      if (map.getSource(SOURCE))
        map.setFeatureState({ source: SOURCE, id: hovered }, { hover: false });
    };
  }, [map, hovered]);

  useEffect(
    () => () => {
      if (map) removeLayers(map);
    },
    [map],
  );

  // Hide the basemap's own POIs of the selected categories, so names aren't shown twice
  useEffect(() => {
    if (!map) return;
    if (!map.getLayer("pois")) return;
    const original = map.getFilter("pois");
    const kinds = defs.flatMap((d) => d.kinds);
    if (kinds.length) {
      const hide = ["!", ["in", ["get", "kind"], ["literal", kinds]]];
      map.setFilter("pois", (original ? ["all", original, hide] : hide) as never);
    }
    return () => {
      if (map.getLayer("pois")) map.setFilter("pois", original ?? null);
    };
  }, [map, defs]);

  const title = anchor ? nearbyTitle(anchor) : t("nearby");

  return (
    <section className="category">
      <h2>{title}</h2>
      <CategoryChips
        selected={categories}
        onSelect={(category) => dispatch({ type: "toggleCategory", category })}
        leading={
          <button
            type="button"
            className={`chip-button${openOnly ? " active" : ""}`}
            aria-pressed={openOnly}
            onClick={() => setOpenOnly((v) => !v)}
          >
            <Icon name="clock" size={16} /> {t("openNow")}
          </button>
        }
      />
      {categories.includes("charging") ? (
        <fieldset className="charger-filters">
          <legend>{t("chargerFilters")}</legend>
          {CHARGER_FILTERS.filter(
            ({ id }) =>
              chargerFilters.has(id) ||
              results.some((p) => p.def.id === "charging" && hasChargerData(p.tags, id)),
          ).map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`chip-button${chargerFilters.has(id) ? " active" : ""}`}
              aria-pressed={chargerFilters.has(id)}
              onClick={() =>
                setChargerFilters((prev) => {
                  const next = new Set(prev);
                  if (!next.delete(id)) next.add(id);
                  return next;
                })
              }
            >
              {label === "chargerFast" ? t("chargerFast") : label}
            </button>
          ))}
        </fieldset>
      ) : null}
      {moved && !anchor ? (
        <button
          type="button"
          className="action search-area"
          onClick={() => {
            if (!map) return;
            const c = map.getCenter();
            setCenter([c.lng, c.lat]);
            setMoved(false);
          }}
        >
          <Icon name="search" size={16} /> {t("searchThisArea")}
        </button>
      ) : null}
      {defs.length === 0 ? <p className="muted">{t("chooseCategory")}</p> : null}
      {status === "zoom-in" && !moved ? <p className="muted">{t("nearbyZoomIn")}</p> : null}
      {status === "loading" && defs.length ? <p className="muted">{t("searching")}</p> : null}
      {status === "error" ? <p className="status error">{t("searchError")}</p> : null}
      {status === "ready" && defs.length > 0 && visible.length === 0 ? (
        <p className="muted">{t("noneInView")}</p>
      ) : null}
      <ul className="place-list">
        {visible.map((p) => {
          const detail = [kindLabel(p.category), cuisineLabel(p.tags?.cuisine)]
            .filter(Boolean)
            .join(" · ");
          return (
            <li
              key={p.id}
              onMouseEnter={() => setHovered(p.id)}
              onMouseLeave={() => setHovered(undefined)}
            >
              <button
                type="button"
                className="list-item"
                onClick={() => dispatch({ type: "showPlace", place: p })}
              >
                <Icon name={p.def.icon} />
                <span>
                  <span className="result-name">{p.name}</span>
                  <span className="result-address">
                    {detail ? `${detail} · ` : ""}
                    {formatDistance(p.distance)}
                  </span>
                  <OpenLine state={openStates.get(p.id)} />
                  {parking.get(p.id) ? (
                    <span
                      className={`charging-badge ${(parking.get(p.id)?.free ?? 0) > 0 ? "free" : "busy"}`}
                    >
                      {(parking.get(p.id)?.free ?? 0) > 0
                        ? parking.get(p.id)?.free === 1
                          ? t("parkingFreeOne")
                          : t("parkingFree", { n: parking.get(p.id)?.free ?? 0 })
                        : t("parkingFull")}
                    </span>
                  ) : null}
                  {charging.get(p.id) ? (
                    <span
                      className={`charging-badge ${(charging.get(p.id)?.free ?? 0) > 0 ? "free" : "busy"}`}
                    >
                      {(charging.get(p.id)?.free ?? 0) > 0
                        ? t("chargingFree", {
                            n: charging.get(p.id)?.free ?? 0,
                            total: charging.get(p.id)?.total ?? 0,
                          })
                        : t("chargingBusy", { total: charging.get(p.id)?.total ?? 0 })}
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
