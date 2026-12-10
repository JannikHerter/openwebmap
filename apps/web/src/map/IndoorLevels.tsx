import type { ExpressionSpecification, FilterSpecification } from "maplibre-gl";
import { useEffect, useState } from "react";
import { t } from "../lib/i18n.ts";
import { levelsOf, onIndoorLevelRequest } from "./indoor.ts";
import { useMapLayers } from "./layers.ts";
import { useMap } from "./MapView.tsx";
import { INDOOR_LAYERS, OVERLAY_SOURCE } from "./style.ts";

const MIN_ZOOM = 17;

/** Features on `level`, including those tagged with a list ("0;1"). */
function onLevel(level: string): ExpressionSpecification {
  return [
    "any",
    ["==", ["get", "level"], level],
    ["in", `;${level};`, ["concat", ";", ["to-string", ["get", "level"]], ";"]],
  ];
}

/** Level picker for the indoor layer: shown where indoor data is in view, zoomed in. */
export function IndoorLevels() {
  const map = useMap();
  const [layers] = useMapLayers();
  const [levels, setLevels] = useState<string[]>([]);
  const [level, setLevel] = useState("0");

  // a floor asked for from a place card
  useEffect(() => onIndoorLevelRequest(setLevel), []);

  useEffect(() => {
    if (!map || !layers.indoor) return;
    const update = () => {
      if (map.getZoom() < MIN_ZOOM || !map.getSource(OVERLAY_SOURCE)) return setLevels([]);
      const values = map
        .querySourceFeatures(OVERLAY_SOURCE, { sourceLayer: "indoor" })
        .map((f) => String(f.properties.level ?? ""));
      setLevels(levelsOf(values));
    };
    update();
    map.on("moveend", update);
    map.on("sourcedata", update);
    return () => {
      map.off("moveend", update);
      map.off("sourcedata", update);
    };
  }, [map, layers.indoor]);

  // the levels that exist here; the ground floor if there is one
  const shown = levels.includes(level) ? level : (levels.find((l) => l === "0") ?? levels[0]);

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
    };
    apply();
    map.on("styledata", apply);
    return () => {
      map.off("styledata", apply);
    };
  }, [map, layers.indoor, shown]);

  if (!layers.indoor || levels.length < 2 || shown === undefined) return null;
  return (
    <fieldset className="indoor-levels" aria-label={t("indoorLevel")}>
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
