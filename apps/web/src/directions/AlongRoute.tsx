import type { GeoJSONSource, MapLayerMouseEvent } from "maplibre-gl";
import { useEffect, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { type Failure, failureOf } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import type { Place } from "../search/photon.ts";
import { type CategoryId, useAppState, useDispatch } from "../state.tsx";
import { CATEGORIES } from "../ui/categories.ts";
import { Icon } from "../ui/Icon.tsx";
import { type AlongPlace, insertIndex, searchAlongRoute } from "./alongRoute.ts";
import type { Route, StreetMode } from "./valhalla.ts";

const SOURCE = "owm-along";
const MAX_WAYPOINTS = 6;

const BY_MODE: Record<StreetMode, CategoryId[]> = {
  auto: ["fuel", "charging", "restaurant", "cafe", "parking"],
  bicycle: ["cafe", "restaurant", "supermarket"],
  pedestrian: ["cafe", "restaurant", "supermarket", "pharmacy"],
};

function useAlongLayer(places: AlongPlace[] | undefined) {
  const map = useMap();
  const dispatch = useDispatch();
  const visible = !!places?.length;
  useEffect(() => {
    if (!map || !visible) return;
    if (!map.getSource(SOURCE)) {
      map.addSource(SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: "owm-along-dots",
        type: "circle",
        source: SOURCE,
        paint: {
          "circle-radius": 7,
          "circle-color": "#7c3aed",
          "circle-stroke-color": "#fff",
          "circle-stroke-width": 2,
        },
      });
      map.addLayer({
        id: "owm-along-labels",
        type: "symbol",
        source: SOURCE,
        minzoom: 10,
        layout: {
          "text-field": ["get", "name"],
          "text-font": ["Noto Sans Medium"],
          "text-size": 12,
          "text-offset": [0, 1.1],
          "text-anchor": "top",
          "text-max-width": 9,
          "text-optional": true,
        },
        paint: { "text-color": "#5b21b6", "text-halo-color": "#fff", "text-halo-width": 1.5 },
      });
    }
    return () => {
      for (const id of ["owm-along-labels", "owm-along-dots"])
        if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map, visible]);

  useEffect(() => {
    if (!map || !places?.length) return;
    (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: places.map((p) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: p.lngLat },
        properties: { id: p.id, name: p.name },
      })),
    });
    const onClick = (e: MapLayerMouseEvent) => {
      const place = places.find((p) => p.id === e.features?.[0]?.properties?.id);
      if (place) dispatch({ type: "showPlace", place, fromAlongRoute: true });
    };
    map.on("click", "owm-along-dots", onClick);
    return () => {
      map.off("click", "owm-along-dots", onClick);
    };
  }, [map, places, dispatch]);
}

/** "Fuel / charging / food along the route", each result can be added as a stop. */
export function AlongRoute({ route }: { route: Route }) {
  const { formatDistance } = useDistances();
  const { mode, waypoints } = useAppState();
  const dispatch = useDispatch();
  const [category, setCategory] = useState<CategoryId | undefined>();
  const [places, setPlaces] = useState<AlongPlace[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | Failure>("idle");
  useAlongLayer(category ? places : undefined);

  // Keep the search when a faster route arrives. Only a new mode changes the categories.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on mode change
  useEffect(() => {
    setCategory(undefined);
  }, [mode]);

  useEffect(() => {
    setPlaces([]);
    if (!category) return;
    const def = CATEGORIES.find((c) => c.id === category);
    if (!def) return;
    const controller = new AbortController();
    setStatus("loading");
    searchAlongRoute(route.shape, def.osmTags, controller.signal)
      .then((found) => {
        setPlaces(found);
        setStatus("ready");
      })
      .catch((err: unknown) => {
        if ((err as Error).name !== "AbortError") setStatus(failureOf(err));
      });
    return () => controller.abort();
  }, [category, route.shape]);

  const full = waypoints.length >= MAX_WAYPOINTS;
  const addStop = (p: AlongPlace) => {
    const points = waypoints.map((w) => w?.lngLat ?? p.lngLat);
    const at = insertIndex(route.shape, points, p.alongM);
    const next: Array<Place | null> = [...waypoints];
    const { alongM: _a, offRouteM: _o, ...place } = p;
    next.splice(at, 0, place);
    dispatch({ type: "setWaypoints", waypoints: next });
  };

  return (
    <section className="along-route" aria-label={t("alongRoute")}>
      <h3>{t("alongRoute")}</h3>
      <div className="chips along-chips">
        {BY_MODE[mode === "transit" ? "pedestrian" : mode].map((id) => {
          const def = CATEGORIES.find((c) => c.id === id);
          if (!def) return null;
          return (
            <button
              key={id}
              type="button"
              className={`chip-button${category === id ? " active" : ""}`}
              aria-pressed={category === id}
              onClick={() => setCategory(category === id ? undefined : id)}
            >
              <Icon name={def.icon} size={16} /> {t(def.label)}
            </button>
          );
        })}
      </div>
      {category && status === "loading" ? <p className="status">{t("searchingAlong")}</p> : null}
      {category && status === "error" ? <p className="status error">{t("searchError")}</p> : null}
      {category && status === "too-many" ? (
        <p className="status error">{t("tooManyRequests")}</p>
      ) : null}
      {category && status === "ready" && !places.length ? (
        <p className="muted">{t("nothingAlong")}</p>
      ) : null}
      {category && status === "ready" && places.length ? (
        <ul className="along-list">
          {places.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="list-item"
                onClick={() => dispatch({ type: "showPlace", place: p, fromAlongRoute: true })}
              >
                <span>
                  <span className="result-name">{p.name}</span>
                  <span className="result-address">
                    {t("alongAt", { dist: formatDistance(p.alongM) })}
                    {p.offRouteM > 150
                      ? ` · ${t("offRoute", { dist: formatDistance(p.offRouteM) })}`
                      : ""}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="icon-button small"
                disabled={full}
                title={full ? t("maxStops") : t("addAsStop")}
                aria-label={`${t("addAsStop")}: ${p.name}`}
                onClick={() => addStop(p)}
              >
                <Icon name="plus" size={16} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
