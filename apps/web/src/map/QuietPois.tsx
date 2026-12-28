import type { FilterSpecification } from "maplibre-gl";
import { useEffect } from "react";
import { type AppState, useAppState } from "../state.tsx";
import { CATEGORIES, isKind } from "../ui/categories.ts";
import { kindsUpTo, POI_LAYERS } from "./basemap/pois.ts";
import { useMapLayers } from "./layers.ts";
import { useMap } from "./MapView.tsx";
import { withPart } from "./poiFilter.ts";
import { TRANSIT_POIS } from "./transitLayer.ts";

const LANDMARKS = kindsUpTo(1);
const WELL_KNOWN = [...kindsUpTo(2), ...TRANSIT_POIS];

/**
 * The POIs left on the map while someone looks for something: with a list landmarks to find
 * their way by (and the stops with the public transport layer on), around a place of the
 * search also the well-known ones and the stops. Undefined: all of them.
 */
function quietPois(state: AppState, transit: boolean): unknown {
  const { view, categories, brand, place, searched } = state;
  const listed = state.nearbyList || state.fromAsk;
  const kinds = transit ? [...LANDMARKS, ...TRANSIT_POIS] : LANDMARKS;
  if (view === "category" && (categories.length || brand)) {
    // the list has its own pins with names: not the same place twice
    const listed = [
      ...CATEGORIES.filter((c) => categories.includes(c.id)).flatMap((c) => c.kinds),
      ...categories.filter(isKind).map((id) => id.split("=")[1]),
    ];
    return ["in", ["get", "kind"], ["literal", kinds.filter((k) => !listed.includes(k))]];
  }
  if (view === "ask") return ["in", ["get", "kind"], ["literal", kinds]];
  // A result of a list, or a single place or address of the search ("house"; Overture's places
  // are "other"). Not a town, a street or a park: people look for those to see what is there.
  const single = place?.kind === "house" || place?.id.startsWith("overture:");
  if (view === "place" && place && (listed || (searched && single)))
    return [
      "any",
      ["in", ["get", "kind"], ["literal", listed ? kinds : WELL_KNOWN]],
      // the pin has no name of its own
      ["==", ["get", "name"], place.localName ?? place.name],
    ];
  return undefined;
}

/**
 * Takes most of the map's own POIs away while a list of places is open (a category, a chain)
 * or a place found by searching, so what was asked for stands out.
 */
export function QuietPois() {
  const map = useMap();
  const [layers] = useMapLayers();
  const part = quietPois(useAppState(), layers.transit);
  // a key, not the expression: a new filter makes MapLibre lay out the basemap's tiles again
  const key = part ? JSON.stringify(part) : "";

  // Again after the map's look changed (it sets the style's filter); taken out of the filter
  // there is then, not by putting back one from before (withPart).
  useEffect(() => {
    if (!map || !key) return;
    const set = (part: unknown) => {
      for (const l of POI_LAYERS)
        if (map.getLayer(l))
          map.setFilter(
            l,
            (withPart(map.getFilter(l), "quiet", part) ?? null) as FilterSpecification | null,
          );
    };
    const apply = () => set(JSON.parse(key));
    apply();
    map.on("styledata", apply);
    return () => {
      map.off("styledata", apply);
      set(undefined);
    };
  }, [map, key]);
  return null;
}
