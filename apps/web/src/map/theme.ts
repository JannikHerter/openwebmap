import type { LayerSpecification } from "maplibre-gl";
import { useEffect, useSyncExternalStore } from "react";
import { fetchPatiently, withTimeout } from "../lib/http.ts";
import type { LayerState } from "../ui/LayerLegend.tsx";
import { POI_LAYER } from "./basemap/pois.ts";
import { useMap } from "./MapView.tsx";
import { LABELS_START_LAYER } from "./style.ts";
import { isPlace } from "./themeTap.ts";

/**
 * A theme: a map layer with an archive of its own (scripts/data/themes.sh) that nobody loads who
 * hasn't switched it on. A server whose data is older than the theme has none.
 */
export interface Theme {
  source: string;
  /** The archive's path on our server. */
  tiles: string;
}

type Answer = "asking" | "here" | "none" | "failed";
const answers = new Map<string, Answer>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const STATES = { asking: "loading", none: "notHere", failed: "failed" } as const;

function ask(tiles: string) {
  const known = answers.get(tiles);
  if (known && known !== "failed") return;
  const set = (answer: Answer) => {
    answers.set(tiles, answer);
    for (const listener of listeners) listener();
  };
  set("asking");
  fetchPatiently(tiles, { method: "HEAD", signal: withTimeout() }).then(
    (res) => set(res.ok ? "here" : res.status === 404 ? "none" : "failed"),
    () => set("failed"),
  );
}

/**
 * Whether this server has the theme's archive: undefined when it has, else what its legend says,
 * and a function that asks again.
 */
export function useThemeState({ tiles }: Theme, on = true): [LayerState | undefined, () => void] {
  const answer = useSyncExternalStore(subscribe, () => answers.get(tiles));
  useEffect(() => {
    if (on) ask(tiles);
  }, [on, tiles]);
  return [answer === "here" ? undefined : STATES[answer ?? "asking"], () => ask(tiles)];
}

const LINES = /^owm-(route|flow|events)/;

/**
 * Has the style layers on the map while `on`, under a route, the waymarked routes and the live
 * traffic, whichever was there first, and under the labels. A layer of places (`owm:place` in its
 * metadata) comes right above the basemap's, so that where both have one, ours is drawn.
 * `layers`: the same array until they change (useMemo).
 */
export function useThemeLayers(
  { source, tiles }: Theme,
  layers: LayerSpecification[],
  on: boolean,
) {
  const map = useMap();
  useEffect(() => {
    if (!map || !on) return;
    const draw = () => {
      if (!map.getSource(source))
        map.addSource(source, {
          type: "vector",
          url: `pmtiles://${window.location.origin}${tiles}`,
          attribution:
            '© <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
        });
      const order = map.getLayersOrder();
      const line = order.find((id) => id === LABELS_START_LAYER || LINES.test(id));
      const place = order[order.indexOf(POI_LAYER) + 1];
      for (const layer of layers)
        if (!map.getLayer(layer.id)) map.addLayer(layer, isPlace(layer) ? place : line);
    };
    draw();
    // (again after a style swap, e.g. light ↔ dark)
    map.on("style.load", draw);
    return () => {
      map.off("style.load", draw);
      for (const { id } of layers) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(source)) map.removeSource(source);
    };
  }, [map, on, source, tiles, layers]);
}
