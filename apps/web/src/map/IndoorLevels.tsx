import type { ExpressionSpecification, FilterSpecification, Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useMemo, useState } from "react";
import { t } from "../lib/i18n.ts";
import { Icon } from "../ui/Icon.tsx";
import {
  type IndoorFeature,
  levelsOf,
  nearestGround,
  onIndoorLevelRequest,
  otherFloorPois,
} from "./indoor.ts";
import { useMapLayers } from "./layers.ts";
import { useMap } from "./MapView.tsx";
import { INDOOR_DIM_LAYER, INDOOR_HIT_LAYER, INDOOR_LAYERS, OVERLAY_SOURCE } from "./style.ts";

const MIN_ZOOM = 17;
const POI_LAYER = "pois";
/** Marks the POI filter as ours (a constant true): the style's own filter is the one inside. */
const MARK: ExpressionSpecification = ["to-boolean", "owm:indoor-floor"];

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

/** The POI layer's filter from the style, without what we added to it. */
function styleFilter(filter: FilterSpecification | null | undefined) {
  const ours =
    Array.isArray(filter) &&
    filter[0] === "all" &&
    JSON.stringify(filter[filter.length - 1]) === JSON.stringify(MARK);
  return ours ? (filter[1] as FilterSpecification) : (filter ?? undefined);
}

interface InView {
  /** The levels of the indoor features in view. */
  levels: string[];
  /** Named rooms in the loaded tiles, in view or not (for the POIs on other floors). */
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

  // a floor asked for from a place card
  useEffect(() => onIndoorLevelRequest(setLevel), []);

  useEffect(() => {
    if (!map || !layers.indoor) {
      setInView(NOTHING);
      return;
    }
    const update = () => {
      if (map.getZoom() < MIN_ZOOM || !map.getSource(OVERLAY_SOURCE)) return setInView(NOTHING);
      // the tiles stop at z15, about a kilometre across: the floors are those drawn in view
      // (the hit layer has all of them), the rooms all that are loaded
      const drawn = map.getLayer(INDOOR_HIT_LAYER)
        ? map.queryRenderedFeatures({ layers: [INDOOR_HIT_LAYER] })
        : [];
      setInView({
        levels: levelsOf(drawn.map((f) => String(f.properties.level ?? ""))),
        rooms: indoorFeatures(map).filter((f) => f.indoor === "room" && f.name),
      });
    };
    const onData = (e: { sourceId?: string }) => {
      if (e.sourceId === OVERLAY_SOURCE) update();
    };
    update();
    map.on("moveend", update);
    map.on("sourcedata", onData);
    return () => {
      map.off("moveend", update);
      map.off("sourcedata", onData);
    };
  }, [map, layers.indoor]);

  const { levels, rooms } = inView;
  // the level picked if it is in view, else the one nearest the ground
  const shown = levels.includes(level) ? level : nearestGround(levels);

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
        map.setLayoutProperty(INDOOR_DIM_LAYER, "visibility", Number(shown) ? "visible" : "none");
    };
    apply();
    map.on("styledata", apply);
    return () => {
      map.off("styledata", apply);
      if (map.getLayer(INDOOR_DIM_LAYER))
        map.setLayoutProperty(INDOOR_DIM_LAYER, "visibility", "none");
    };
  }, [map, layers.indoor, shown]);

  // a key, not the expression: a new filter makes MapLibre lay out the basemap's tiles again
  const hidden = useMemo(() => {
    if (!layers.indoor || shown === undefined) return "";
    const pois = otherFloorPois(rooms, shown);
    return pois ? JSON.stringify(pois) : "";
  }, [layers.indoor, rooms, shown]);

  useEffect(() => {
    if (!map) return;
    const extra = hidden ? (JSON.parse(hidden) as ExpressionSpecification) : undefined;
    const apply = () => {
      if (!map.getLayer(POI_LAYER)) return;
      const base = styleFilter(map.getFilter(POI_LAYER) ?? undefined);
      const next = extra
        ? (["all", base ?? true, ["!", extra], MARK] as FilterSpecification)
        : base;
      map.setFilter(POI_LAYER, next ?? null);
    };
    apply();
    map.on("styledata", apply);
    return () => {
      map.off("styledata", apply);
    };
  }, [map, hidden]);

  if (!layers.indoor || levels.length < 2 || shown === undefined) return null;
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
