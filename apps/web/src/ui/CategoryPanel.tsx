import type { GeoJSONSource, MapGeoJSONFeature } from "maplibre-gl";
import { useEffect, useState } from "react";
import { formatDistance } from "../lib/format.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { BASEMAP_SOURCE } from "../map/style.ts";
import type { Place } from "../search/photon.ts";
import { type CategoryId, useDispatch } from "../state.tsx";
import { CATEGORIES } from "./categories.ts";
import { Icon } from "./Icon.tsx";

const HIGHLIGHT_SOURCE = "owm-category";
/**
 * Protomaps only puts most shops/restaurants/cafés into the zoom-15 tiles (the most detailed
 * level of the basemap), so the list needs the map at zoom ≥ 15.
 */
const POI_DETAIL_ZOOM = 15;

/**
 * "Restaurants nearby" etc. Uses the POIs that are already in the basemap tiles of the
 * visible area: no server round trip, works for whatever the user is looking at.
 */
export function CategoryPanel({ category }: { category: CategoryId }) {
  const map = useMap();
  const dispatch = useDispatch();
  const def = CATEGORIES.find((c) => c.id === category);
  const [places, setPlaces] = useState<Array<Place & { distance: number }>>([]);
  const [tooFar, setTooFar] = useState(false);

  useEffect(() => {
    if (!map || !def) return;
    if (!map.getSource(HIGHLIGHT_SOURCE)) {
      map.addSource(HIGHLIGHT_SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "owm-category-dots",
        type: "circle",
        source: HIGHLIGHT_SOURCE,
        paint: {
          "circle-radius": 7,
          "circle-color": "#ea580c",
          "circle-stroke-color": "#fff",
          "circle-stroke-width": 2,
        },
      });
    }
    const update = () => {
      const center = map.getCenter();
      const c: LngLat = [center.lng, center.lat];
      const features = map.querySourceFeatures(BASEMAP_SOURCE, {
        sourceLayer: "pois",
        filter: ["in", ["get", "kind"], ["literal", def.kinds]],
      });
      const bounds = map.getBounds();
      const seen = new Set<string>();
      const found: Array<Place & { distance: number }> = [];
      for (const f of features as MapGeoJSONFeature[]) {
        if (f.geometry.type !== "Point") continue;
        const lngLat = f.geometry.coordinates as LngLat;
        const name = f.properties.name as string | undefined;
        if (!name || !bounds.contains(lngLat)) continue;
        const id = `${name}:${lngLat[0].toFixed(4)},${lngLat[1].toFixed(4)}`;
        if (seen.has(id)) continue; // features repeat across tile boundaries
        seen.add(id);
        found.push({
          id: `poi:${id}`,
          name,
          lngLat,
          category: `amenity=${String(f.properties.kind)}`,
          distance: distanceM(c, lngLat),
        });
      }
      found.sort((a, b) => a.distance - b.distance);
      const top = found.slice(0, 50);
      setPlaces(top);
      setTooFar(map.getZoom() < POI_DETAIL_ZOOM - 0.5);
      (map.getSource(HIGHLIGHT_SOURCE) as GeoJSONSource).setData({
        type: "FeatureCollection",
        features: top.map((p) => ({
          type: "Feature",
          properties: {},
          geometry: { type: "Point", coordinates: p.lngLat },
        })),
      });
    };
    if (map.getZoom() < POI_DETAIL_ZOOM) map.easeTo({ zoom: POI_DETAIL_ZOOM, duration: 500 });
    update();
    map.on("moveend", update);
    map.on("idle", update);
    return () => {
      map.off("moveend", update);
      map.off("idle", update);
      if (map.getLayer("owm-category-dots")) map.removeLayer("owm-category-dots");
      if (map.getSource(HIGHLIGHT_SOURCE)) map.removeSource(HIGHLIGHT_SOURCE);
    };
  }, [map, def]);

  if (!def) return null;
  return (
    <section className="category">
      <h2>
        <Icon name={def.icon} /> {t(def.label)} · {t("nearby")}
      </h2>
      {places.length === 0 ? (
        <p className="muted">{tooFar ? t("zoomInForPlaces") : t("noneInView")}</p>
      ) : null}
      <ul className="place-list">
        {places.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className="list-item"
              onClick={() => dispatch({ type: "showPlace", place: p })}
            >
              <Icon name={def.icon} />
              <span>
                <span className="result-name">{p.name}</span>
                <span className="result-address">{formatDistance(p.distance)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
