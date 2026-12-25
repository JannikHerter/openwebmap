import { useEffect, useSyncExternalStore } from "react";
import { formatDuration } from "../lib/format.ts";
import { fetchPatiently, withTimeout } from "../lib/http.ts";
import { type MessageKey, t } from "../lib/i18n.ts";
import { useDark } from "../lib/theme.ts";
import { useDrawnState, useWholeZoom } from "../map/layerState.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { LABELS_START_LAYER } from "../map/style.ts";
import { useAppState } from "../state.tsx";
import { LayerLegend } from "../ui/LayerLegend.tsx";
import { LegendKey } from "../ui/LegendKey.tsx";
import { liftLayers, PISTE_LEGEND, PISTE_SOURCE, PISTE_TILES, pisteLayers } from "./style.ts";
import { type Describe, describePistes } from "./tap.ts";

/** Whether this server has the tiles: one whose data is older than this layer has none. */
let tiles: "asking" | "here" | "none" | "failed" | undefined;
const listeners = new Set<() => void>();
const set = (next: typeof tiles) => {
  tiles = next;
  for (const listener of listeners) listener();
};
function askForTiles() {
  if (tiles && tiles !== "failed") return;
  set("asking");
  fetchPatiently(PISTE_TILES, { method: "HEAD", signal: withTimeout() }).then(
    (res) => set(res.ok ? "here" : res.status === 404 ? "none" : "failed"),
    () => set("failed"),
  );
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const STATES = { asking: "loading", here: "loading", none: "notHere", failed: "failed" } as const;

const KINDS: Record<string, MessageKey> = {
  downhill: "pisteDownhill",
  nordic: "pisteNordic",
  sled: "pisteSled",
  hike: "pisteHike",
  offpiste: "pisteOffpiste",
  skitour: "pisteSkitour",
  connection: "pisteConnection",
  park: "pistePark",
  play: "pistePlay",
  cable_car: "liftCableCar",
  gondola: "liftGondola",
  mixed_lift: "liftMixed",
  chair_lift: "liftChair",
  funicular: "liftFunicular",
  drag_lift: "liftDrag",
  magic_carpet: "liftCarpet",
};
const LEVELS = ["pisteNovice", "pisteEasy", "pisteIntermediate", "pisteAdvanced"] as const;
const STYLES: Record<string, MessageKey> = {
  classic: "pisteClassic",
  skating: "pisteSkating",
  both: "pisteBothStyles",
};

/** The popup's text for a piste or lift of the tiles (scripts/data/pistes.ts has the properties). */
export const describe: Describe = (p) => {
  const kind = t(KINDS[String(p.kind)] ?? "pisteDownhill");
  const lift = /lift|car|gondola|funicular/.test(String(p.kind));
  const unsecured = p.kind === "offpiste" || p.kind === "skitour";
  const level = p.novice ? "pisteNovice" : LEVELS[Number(p.level) - 1];
  const graded = p.kind === "downhill" || p.kind === "nordic";
  const facts = [
    kind,
    // (a tour's difficulty is measured otherwise)
    unsecured ? undefined : level ? t(level) : graded ? t("pisteUnknown") : undefined,
    p.ungroomed && t("pisteUngroomed"),
    p.style && t(STYLES[String(p.style)] ?? "pisteClassic"),
    p.lit && t("pisteLit"),
    p.seats && t("liftSeats", { n: Number(p.seats) }),
    p.minutes && formatDuration(Number(p.minutes) * 60),
    p.winter && t("liftWinter"),
  ].filter(Boolean);
  return {
    name: [p.ref, p.name].filter(Boolean).join(" ") || kind,
    kind: facts.slice(p.ref || p.name ? 0 : 1).join(" · "),
    note: t(lift ? "liftNote" : unsecured ? "pisteUnsecured" : "pisteNote"),
  };
};

/**
 * Ski pistes and lifts from our own tiles (docs/data-sources/pistes.md), and on the hiking map the
 * lifts that carry people on foot. Where they are is all it knows, and the card says so: not what
 * is open, groomed or safe.
 */
export function PisteLayer() {
  const map = useMap();
  const [{ pistes, base }] = useMapLayers();
  const { view } = useAppState();
  const theme = useDark();
  const satellite = base === "satellite";
  // over photos the light lines and texts read best
  const dark = theme || satellite;
  const available = useSyncExternalStore(subscribe, () => tiles);
  const here = available === "here";
  useEffect(() => {
    askForTiles();
    describePistes(describe);
  }, []);

  useEffect(() => {
    if (!map || !here) return;
    const layers = [...(pistes ? pisteLayers(dark) : []), ...liftLayers(dark)];
    const draw = () => {
      if (!map.getSource(PISTE_SOURCE))
        map.addSource(PISTE_SOURCE, {
          type: "vector",
          url: `pmtiles://${window.location.origin}${PISTE_TILES}`,
          attribution:
            '© <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
        });
      // under a route and the live traffic, whichever was there first, and under the labels
      const before = map
        .getLayersOrder()
        .find((id) => id === LABELS_START_LAYER || /^owm-(route|flow|events)/.test(id));
      for (const layer of layers) if (!map.getLayer(layer.id)) map.addLayer(layer, before);
    };
    draw();
    // (again after a style swap, e.g. light ↔ dark)
    map.on("style.load", draw);
    return () => {
      map.off("style.load", draw);
      for (const { id } of layers) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(PISTE_SOURCE)) map.removeSource(PISTE_SOURCE);
    };
  }, [map, here, pistes, dark]);

  const [drawn, retry] = useDrawnState(map, PISTE_LEGEND, here && pistes);
  const zoom = useWholeZoom(map);
  if (!pistes || view === "navigating") return null;
  return (
    <LayerLegend
      id="pistes"
      icon="ski"
      title={t("layerPistes")}
      state={here ? drawn : STATES[available ?? "asking"]}
      onRetry={here ? retry : askForTiles}
      className={satellite && !theme ? "on-photos" : ""}
      note={<p className="air-note">{t("pisteNote")}</p>}
    >
      <LegendKey
        items={PISTE_LEGEND.key(satellite ? "satellite" : dark ? "dark" : "light")}
        zoom={zoom}
      />
    </LayerLegend>
  );
}
