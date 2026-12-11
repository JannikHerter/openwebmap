import type { ExpressionSpecification, FilterSpecification, Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import { Icon } from "../ui/Icon.tsx";
import { mapPadding, useSheetHeight } from "../ui/layout.ts";
import {
  type IndoorFeature,
  levelsOf,
  nearestGround,
  onIndoorLevelRequest,
  otherFloorPois,
  withFloorPois,
} from "./indoor.ts";
import { useMapLayers } from "./layers.ts";
import { useMap } from "./MapView.tsx";
import { INDOOR_DIM_LAYER, INDOOR_HIT_LAYER, INDOOR_LAYERS, OVERLAY_SOURCE } from "./style.ts";

const MIN_ZOOM = 17;
const POI_LAYER = "pois";

/** Features on `level`, including those tagged with a list ("0;1"). */
function onLevel(level: string): ExpressionSpecification {
  return [
    "any",
    ["==", ["get", "level"], level],
    ["in", `;${level};`, ["concat", ";", ["to-string", ["get", "level"]], ";"]],
  ];
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

function indoorFeatures(map: MapLibreMap): IndoorFeature[] {
  return map.querySourceFeatures(OVERLAY_SOURCE, { sourceLayer: "indoor" }).map((f) => ({
    level: String(f.properties.level ?? ""),
    indoor: text(f.properties.indoor),
    name: text(f.properties.name),
    geometry: f.geometry,
  }));
}

/** A room more than about 2 km from the point, by a corner of it (degrees at our latitudes). */
function farFrom(geometry: GeoJSON.Geometry, lng: number, lat: number): boolean {
  const corner =
    geometry.type === "Polygon"
      ? geometry.coordinates[0]?.[0]
      : geometry.type === "MultiPolygon"
        ? geometry.coordinates[0]?.[0]?.[0]
        : undefined;
  if (!corner) return false;
  const [x = lng, y = lat] = corner;
  return Math.abs(x - lng) > 0.03 || Math.abs(y - lat) > 0.02;
}

/** The part of the map not under the sidebar or bottom sheet, in canvas pixels. */
function exposed(map: MapLibreMap): [[number, number], [number, number]] {
  const { clientWidth: width, clientHeight: height } = map.getCanvas();
  const { top = 0, right = 0, bottom = 0, left = 0 } = mapPadding(0);
  if (width - right <= left || height - bottom <= top)
    return [
      [0, 0],
      [width, height],
    ];
  return [
    [left, top],
    [width - right, height - bottom],
  ];
}

interface InView {
  /** The levels of the indoor features in view. */
  levels: string[];
  /**
   * Named rooms of the tiles loaded since a building came into view, in view or not (for
   * the POIs on other floors). Kept while panning: a changed set lays out the basemap's
   * tiles again. Those more than a couple of kilometres away are dropped.
   */
  rooms: IndoorFeature[];
}
const NOTHING: InView = { levels: [], rooms: [] };

/**
 * Floor picker for the indoor layer, shown where indoor data of several floors is in view,
 * zoomed in. Off the ground floor the map underneath is dimmed, and the basemap's POIs of
 * shops mapped as rooms on another floor are hidden (the basemap has no `level`).
 */
export function IndoorLevels() {
  const map = useMap();
  const [layers] = useMapLayers();
  const [inView, setInView] = useState<InView>(NOTHING);
  const [level, setLevel] = useState("0");
  const seen = useRef(new Map<string, IndoorFeature>());
  // the sheet or sidebar changed size: what is in view with it
  const refresh = useRef(() => {});
  useSheetHeight(useCallback(() => refresh.current(), []));

  // a floor asked for from a place card
  useEffect(() => onIndoorLevelRequest(setLevel), []);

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
        ? map.queryRenderedFeatures(exposed(map), { layers: [INDOOR_HIT_LAYER] })
        : [];
      const levels = levelsOf(drawn.map((f) => String(f.properties.level ?? "")));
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
        if (f.indoor !== "room" || !f.name) continue;
        const key = `${f.name}|${f.level}|${JSON.stringify(f.geometry)}`;
        if (seen.current.has(key)) continue;
        seen.current.set(key, f);
        added = true;
      }
      setInView((before) => ({
        levels,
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

  useEffect(() => {
    if (!map || !layers.indoor || shown === undefined) return;
    const apply = () => {
      for (const id of INDOOR_LAYERS) {
        if (!map.getLayer(id)) continue;
        const base: FilterSpecification =
          id === "owm-indoor-fill"
            ? ["all", onLevel(shown), ["==", ["geometry-type"], "Polygon"]]
            : onLevel(shown);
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
  }, [map, layers.indoor, shown, picking]);

  // a key, not the expression: a new filter makes MapLibre lay out the basemap's tiles again
  const hidden = useMemo(() => {
    if (!picking) return "";
    const pois = otherFloorPois(rooms, shown);
    return pois ? JSON.stringify(pois) : "";
  }, [picking, rooms, shown]);

  useEffect(() => {
    if (!map) return;
    const extra = hidden ? (JSON.parse(hidden) as ExpressionSpecification) : undefined;
    const apply = () => {
      if (!map.getLayer(POI_LAYER)) return;
      const next = withFloorPois(map.getFilter(POI_LAYER) ?? undefined, extra);
      map.setFilter(POI_LAYER, (next ?? null) as FilterSpecification | null);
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
          onClick={() => setLevel(l)}
          title={t("indoorLevelN", { n: l })}
        >
          {l}
        </button>
      ))}
    </fieldset>
  );
}
