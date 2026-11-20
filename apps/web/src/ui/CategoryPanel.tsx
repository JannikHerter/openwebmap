import type { GeoJSONSource, MapGeoJSONFeature } from "maplibre-gl";
import { useEffect, useMemo, useState } from "react";
import { formatDistance } from "../lib/format.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { BASEMAP_SOURCE } from "../map/style.ts";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { CategoryChips } from "./CategoryChips.tsx";
import { CATEGORIES, type CategoryDef } from "./categories.ts";
import { Icon } from "./Icon.tsx";
import { mapPadding } from "./layout.ts";

const HIGHLIGHT_SOURCE = "owm-category";
/**
 * Protomaps only puts most shops/restaurants/cafés into the zoom-15 tiles (the most detailed
 * level of the basemap), so the list needs the map at zoom ≥ 15.
 */
const POI_DETAIL_ZOOM = 15;

type Nearby = Place & { distance: number; def: CategoryDef };

/** "Near Eisenmarkt 4" — a pin that could not be resolved to an address is named generically. */
export function nearbyTitle(anchor: Place): string {
  const unresolvedPin = anchor.isPin && /^-?\d+\.\d+, -?\d+\.\d+$/.test(anchor.name);
  return unresolvedPin ? t("nearbyPin") : t("nearbyPlace", { place: anchor.name });
}

/**
 * "Restaurants and cafés nearby". Uses the POIs that are already in the basemap tiles of the
 * visible area: no server round trip. Several categories can be active at once. When opened
 * from a place (or dropped pin), results are sorted by distance from that place and the map
 * is centred on it; otherwise from the map centre.
 */
export function CategoryPanel() {
  const map = useMap();
  const dispatch = useDispatch();
  const { categories, anchor } = useAppState();
  const defs = useMemo(() => CATEGORIES.filter((c) => categories.includes(c.id)), [categories]);
  const [places, setPlaces] = useState<Nearby[]>([]);
  const [tooFar, setTooFar] = useState(false);

  // Centre on the anchor once (and zoom in far enough for POIs)
  useEffect(() => {
    if (!map) return;
    if (anchor) {
      map.easeTo({
        center: anchor.lngLat,
        zoom: Math.max(map.getZoom(), POI_DETAIL_ZOOM + 0.5),
        padding: mapPadding(40),
        duration: 600,
      });
    } else if (map.getZoom() < POI_DETAIL_ZOOM) {
      map.easeTo({ zoom: POI_DETAIL_ZOOM, duration: 500 });
    }
  }, [map, anchor]);

  useEffect(() => {
    if (!map) return;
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
    const kindToDef = new Map<string, CategoryDef>();
    for (const d of defs) for (const k of d.kinds) kindToDef.set(k, d);

    const update = () => {
      const origin: LngLat = anchor?.lngLat ?? [map.getCenter().lng, map.getCenter().lat];
      const features = kindToDef.size
        ? map.querySourceFeatures(BASEMAP_SOURCE, {
            sourceLayer: "pois",
            filter: ["in", ["get", "kind"], ["literal", [...kindToDef.keys()]]],
          })
        : [];
      const bounds = map.getBounds();
      const seen = new Set<string>();
      const found: Nearby[] = [];
      for (const f of features as MapGeoJSONFeature[]) {
        if (f.geometry.type !== "Point") continue;
        const lngLat = f.geometry.coordinates as LngLat;
        const name = f.properties.name as string | undefined;
        const def = kindToDef.get(String(f.properties.kind));
        if (!name || !def || !bounds.contains(lngLat)) continue;
        const id = `${name}:${lngLat[0].toFixed(4)},${lngLat[1].toFixed(4)}`;
        if (seen.has(id)) continue; // features repeat across tile boundaries
        seen.add(id);
        found.push({
          id: `poi:${id}`,
          name,
          lngLat,
          category: `amenity=${String(f.properties.kind)}`,
          distance: distanceM(origin, lngLat),
          def,
        });
      }
      found.sort((a, b) => a.distance - b.distance);
      const top = found.slice(0, 60);
      setPlaces(top);
      setTooFar(map.getZoom() < POI_DETAIL_ZOOM - 0.5);
      (map.getSource(HIGHLIGHT_SOURCE) as GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: top.map((p) => ({
          type: "Feature",
          properties: {},
          geometry: { type: "Point", coordinates: p.lngLat },
        })),
      });
    };
    update();
    map.on("moveend", update);
    map.on("idle", update);
    return () => {
      map.off("moveend", update);
      map.off("idle", update);
    };
  }, [map, defs, anchor]);

  // remove the highlight dots when leaving the view
  useEffect(
    () => () => {
      if (!map) return;
      if (map.getLayer("owm-category-dots")) map.removeLayer("owm-category-dots");
      if (map.getSource(HIGHLIGHT_SOURCE)) map.removeSource(HIGHLIGHT_SOURCE);
    },
    [map],
  );

  const title = anchor ? nearbyTitle(anchor) : t("nearby");

  return (
    <section className="category">
      <h2>{title}</h2>
      <CategoryChips
        selected={categories}
        onSelect={(category) => dispatch({ type: "toggleCategory", category })}
      />
      {defs.length === 0 ? <p className="muted">{t("chooseCategory")}</p> : null}
      {defs.length > 0 && places.length === 0 ? (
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
              <Icon name={p.def.icon} />
              <span>
                <span className="result-name">{p.name}</span>
                <span className="result-address">
                  {t(p.def.label)} · {formatDistance(p.distance)}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
