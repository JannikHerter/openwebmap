import { CYCLEWAY_LEGEND, CYCLEWAYS } from "../cycling/style.ts";
import { type MessageKey, t } from "../lib/i18n.ts";
import { useDark } from "../lib/theme.ts";
import { LIFT_LEGEND } from "../ski/style.ts";
import { useAppState } from "../state.tsx";
import { LayerLegend } from "../ui/LayerLegend.tsx";
import { LegendKey } from "../ui/LegendKey.tsx";
import { useDrawnState, useWholeZoom } from "./layerState.ts";
import { useMapLayers } from "./layers.ts";
import { LEGEND_LAYERS, type LegendLayerId } from "./legend.ts";
import { useMap } from "./MapView.tsx";
import { useThemeState } from "./theme.ts";

/** Name and icon as in the layer picker (ui/LayersPanel.tsx). */
const NAMES: Record<LegendLayerId, [icon: string, title: MessageKey]> = {
  transit: ["transit", "layerTransit"],
  hiking: ["hiking", "layerHiking"],
  cycling: ["bike", "layerCycling"],
  contours: ["contours", "layerContours"],
  indoor: ["indoor", "layerIndoor"],
};
const IDS = Object.keys(NAMES) as LegendLayerId[];

/** The legends of the layers that are part of the map's style (map/style.ts). */
export function MapLegends() {
  const [layers] = useMapLayers();
  const { view } = useAppState();
  if (view === "navigating") return null;
  return IDS.filter((id) => layers[id]).map((id) => <MapLegend key={id} id={id} />);
}

function MapLegend({ id }: { id: LegendLayerId }) {
  const map = useMap();
  const layer = LEGEND_LAYERS[id];
  const [routes, retry] = useDrawnState(map, layer);
  const zoom = useWholeZoom(map);
  const dark = useDark();
  const [{ base, pistes }] = useMapLayers();
  const satellite = base === "satellite";
  const look = satellite ? "satellite" : dark ? "dark" : "light";
  // the hiking map has the lifts too, where there are any (ski/PisteLayer.tsx); with the pistes on,
  // their legend says it
  const [lift] = useDrawnState(map, LIFT_LEGEND, id === "hiking");
  const lifts = !pistes && lift === undefined;
  // the cycling map has tracks and lanes too (cycling/CyclewayLayer.tsx), where the server has them
  const cycling = id === "cycling";
  const [missing, askAgain] = useThemeState(CYCLEWAYS, cycling);
  const [ways, retryWays] = useDrawnState(map, CYCLEWAY_LEGEND, cycling && !missing);
  const tracks = cycling && !missing && zoom >= CYCLEWAY_LEGEND.from;
  // (without them it is the routes' card: their failure must not look like "no track here")
  const failed = cycling && (missing ?? ways) === "failed";
  const state = failed ? "failed" : tracks && routes === "empty" ? ways : routes;
  const items = [
    ...layer.key(look),
    ...(lifts ? LIFT_LEGEND.key(look) : []),
    ...(cycling && !missing ? CYCLEWAY_LEGEND.key(look) : []),
  ];
  const again = () => {
    retry();
    if (cycling) (missing ? askAgain : retryWays)();
  };
  const [icon, title] = NAMES[id];
  if (id === "indoor" && !state) return null;
  return (
    <LayerLegend
      id={id}
      icon={icon}
      title={t(title)}
      state={state}
      onRetry={map?.getSource(layer.source) ? again : undefined}
      // the light lines of the aerial photos need a dark ground here too
      className={satellite && !dark ? "on-photos" : ""}
    >
      <LegendKey items={items} zoom={zoom} />
      {tracks ? <p className="air-note">{t("cycleNote")}</p> : null}
    </LayerLegend>
  );
}
