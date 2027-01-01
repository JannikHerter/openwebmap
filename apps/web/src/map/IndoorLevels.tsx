import type { ExpressionSpecification, FilterSpecification, Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { useSheetHeight } from "../ui/layout.ts";
import { EXTRA_POI_LAYER, POI_LAYERS } from "./basemap/pois.ts";
import {
  directoryPois,
  farFrom,
  freeBoxes,
  type IndoorFeature,
  levelsOf,
  nearestGround,
  onLevel,
  otherFloorPois,
  withFloorPois,
} from "./indoor.ts";
import { requestIndoorLevel } from "./indoorPlan.ts";
import { useMapLayers } from "./layers.ts";
import { useMap } from "./MapView.tsx";
import { INDOOR_DIM_LAYER, INDOOR_HIT_LAYER, INDOOR_LAYERS, OVERLAY_SOURCE } from "./style.ts";

const MIN_ZOOM = 17;

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

function indoorFeatures(map: MapLibreMap): IndoorFeature[] {
  return map.querySourceFeatures(OVERLAY_SOURCE, { sourceLayer: "indoor" }).map((f) => ({
    level: String(f.properties.level ?? ""),
    indoor: text(f.properties.indoor),
    name: text(f.properties.name),
    geometry: f.geometry,
  }));
}

/** The UI over the map, in page pixels like the map's canvas. */
function covers(): DOMRect[] {
  // the search bar and chips are fixed at the top of a phone outside the panel's box (the
  // chips themselves: on a desktop their row spans the map, mostly empty)
  const all = document.querySelectorAll(".panel, .search-bar, .search-chips .chips");
  return [...all].map((el) => el.getBoundingClientRect());
}

interface InView {
  /** The levels of the indoor features in view. */
  levels: string[];
  /** Tags from all loaded tiles so rooms are drawn as soon as they pan into view. */
  values: string[];
  /**
   * Named rooms of the tiles loaded since a building came into view, in view or not (for
   * the POIs on other floors). Kept while panning: a changed set lays out the basemap's
   * tiles again. Those more than a couple of kilometres away are dropped.
   */
  rooms: IndoorFeature[];
}
const NOTHING: InView = { levels: [], values: [], rooms: [] };

/**
 * Floor picker for the indoor layer, shown where indoor data of several floors is in view,
 * zoomed in. Off the ground floor the map underneath is dimmed, and the basemap's POIs of
 * shops on another floor are hidden using the open venue directory and named rooms.
 */
export function IndoorLevels({ level, places }: { level: string; places: Place[] }) {
  const map = useMap();
  const [layers] = useMapLayers();
  const [inView, setInView] = useState<InView>(NOTHING);
  const seen = useRef(new Map<string, IndoorFeature>());
  // the sheet or sidebar changed size: what is in view with it
  const refresh = useRef(() => {});
  useSheetHeight(useCallback(() => refresh.current(), []));

  useEffect(() => {
    seen.current.clear();
    if (!map || !layers.indoor) {
      setInView(NOTHING);
      return;
    }
    const update = () => {
      if (map.getZoom() < MIN_ZOOM || !map.getSource(OVERLAY_SOURCE)) {
        seen.current.clear();
        return setInView(NOTHING);
      }
      // the tiles stop at z15, about a kilometre across: the floors are those drawn in view,
      // not under the panel (the hit layer has all of them), the rooms those loaded while
      // a building is in view
      const drawn = map.getLayer(INDOOR_HIT_LAYER)
        ? freeBoxes(map.getCanvas().clientWidth, map.getCanvas().clientHeight, covers()).flatMap(
            (box) => map.queryRenderedFeatures(box, { layers: [INDOOR_HIT_LAYER] }),
          )
        : [];
      const levels = levelsOf([...new Set(drawn.map((f) => String(f.properties.level ?? "")))]);
      const values = new Set<string>();
      // rooms far away go: the filter would carry every building passed at this zoom
      let added = false;
      const { lng, lat } = map.getCenter();
      for (const [key, f] of seen.current) {
        if (farFrom(f.geometry, lng, lat)) {
          seen.current.delete(key);
          added = true;
        }
      }
      for (const f of indoorFeatures(map)) {
        values.add(f.level);
        if (f.indoor !== "room" || !f.name || farFrom(f.geometry, lng, lat)) continue;
        const key = `${f.name}|${f.level}|${JSON.stringify(f.geometry)}`;
        if (seen.current.has(key)) continue;
        seen.current.set(key, f);
        added = true;
      }
      setInView((before) => ({
        levels,
        values: [...values],
        rooms: added || !before.rooms.length ? [...seen.current.values()] : before.rooms,
      }));
    };
    const onData = (e: { sourceId?: string }) => {
      if (e.sourceId === OVERLAY_SOURCE) update();
    };
    update();
    refresh.current = update;
    // idle: what a move or a tile load drew is only there to query after the next frame
    map.on("moveend", update);
    map.on("sourcedata", onData);
    map.on("idle", update);
    return () => {
      refresh.current = () => {};
      map.off("moveend", update);
      map.off("sourcedata", onData);
      map.off("idle", update);
    };
  }, [map, layers.indoor]);

  const { levels, rooms } = inView;
  // the level picked if it is in view, else the one nearest the ground
  const shown = levels.includes(level) ? level : nearestGround(levels);
  // the picker is up: several floors in view (one alone is drawn, nothing else changes)
  const picking = layers.indoor && levels.length >= 2 && shown !== undefined;

  // A new range can come into view without changing the picked floor. Keep the filter
  // stable on idle when only the order of the features changed.
  const filter = shown === undefined ? "" : JSON.stringify(onLevel(shown, inView.values));
  useEffect(() => {
    if (!map || !layers.indoor || !filter) return;
    const matches = JSON.parse(filter) as ExpressionSpecification;
    const apply = () => {
      for (const id of INDOOR_LAYERS) {
        if (!map.getLayer(id)) continue;
        const base: FilterSpecification =
          id === "owm-indoor-fill"
            ? ["all", matches, ["==", ["geometry-type"], "Polygon"]]
            : matches;
        map.setFilter(id, base);
      }
      // below or above the street, the street map recedes
      if (map.getLayer(INDOOR_DIM_LAYER))
        map.setLayoutProperty(
          INDOOR_DIM_LAYER,
          "visibility",
          picking && Number(shown) ? "visible" : "none",
        );
    };
    apply();
    map.on("styledata", apply);
    return () => {
      map.off("styledata", apply);
      if (map.getLayer(INDOOR_DIM_LAYER))
        map.setLayoutProperty(INDOOR_DIM_LAYER, "visibility", "none");
    };
  }, [map, layers.indoor, shown, picking, filter]);

  // a key, not the expression: a new filter makes MapLibre lay out the basemap's tiles again
  const hidden = useMemo(() => {
    if (!picking) return "";
    const pois = otherFloorPois(rooms, shown);
    return JSON.stringify(
      POI_LAYERS.map((id) => directoryPois(places, shown, id === EXTRA_POI_LAYER, pois)),
    );
  }, [picking, rooms, shown, places]);

  useEffect(() => {
    if (!map) return;
    const filters: (ExpressionSpecification | null)[] = hidden ? JSON.parse(hidden) : [];
    const apply = () => {
      for (const [i, layer] of POI_LAYERS.entries()) {
        if (!map.getLayer(layer)) continue;
        const next = withFloorPois(map.getFilter(layer) ?? undefined, filters[i] ?? undefined);
        map.setFilter(layer, (next ?? null) as FilterSpecification | null);
      }
    };
    apply();
    map.on("styledata", apply);
    return () => {
      map.off("styledata", apply);
    };
  }, [map, hidden]);

  if (!picking) return null;
  return (
    <fieldset className="indoor-levels" aria-label={t("indoorLevel")}>
      <div className="indoor-levels-head" aria-hidden="true">
        <Icon name="indoor" />
        <span>{t("indoorLevel")}</span>
      </div>
      {[...levels].reverse().map((l) => (
        <button
          key={l}
          type="button"
          aria-pressed={l === shown}
          onClick={() => requestIndoorLevel(l)}
          title={t("indoorLevelN", { n: l })}
        >
          {l}
        </button>
      ))}
    </fieldset>
  );
}
