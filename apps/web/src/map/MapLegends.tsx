import { type MessageKey, t } from "../lib/i18n.ts";
import { useDark } from "../lib/theme.ts";
import { useAppState } from "../state.tsx";
import { LayerLegend } from "../ui/LayerLegend.tsx";
import { LegendKey } from "../ui/LegendKey.tsx";
import { useIsMobile } from "../ui/layout.ts";
import { useDrawnState, useWholeZoom } from "./layerState.ts";
import { useMapLayers } from "./layers.ts";
import { LEGEND_LAYERS, type LegendLayerId } from "./legend.ts";
import { useMap } from "./MapView.tsx";
import "./mapLegends.css";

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
  const { view, waypoints } = useAppState();
  const trip = useIsMobile() && view === "directions" && waypoints.filter(Boolean).length >= 2;
  if (view === "navigating") return null;
  return IDS.filter((id) => layers[id]).map((id) => <MapLegend key={id} id={id} trip={trip} />);
}

function MapLegend({ id, trip }: { id: LegendLayerId; trip: boolean }) {
  const map = useMap();
  const layer = LEGEND_LAYERS[id];
  const [state, retry] = useDrawnState(map, layer);
  const zoom = useWholeZoom(map);
  const dark = useDark();
  const satellite = useMapLayers()[0].base === "satellite";
  const items = layer.key(satellite ? "satellite" : dark ? "dark" : "light");
  const [icon, title] = NAMES[id];
  if (id === "indoor" && !state) return null;
  // The full keys would cover the route. Start with their buttons on a phone,
  // and return to the user's choice on leaving the trip.
  return (
    <LayerLegend
      key={trip ? "trip" : "map"}
      initiallyFolded={trip}
      id={id}
      icon={icon}
      title={t(title)}
      state={state}
      onRetry={map?.getSource(layer.source) ? retry : undefined}
      // the light lines of the aerial photos need a dark ground here too
      className={satellite && !dark ? "on-photos" : ""}
    >
      <LegendKey items={items} zoom={zoom} />
    </LayerLegend>
  );
}
