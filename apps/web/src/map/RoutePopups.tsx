import type { MapLayerMouseEvent } from "maplibre-gl";
import { useEffect, useRef } from "react";
import { type MessageKey, t } from "../lib/i18n.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { usePanelView } from "../ui/tripCard.ts";
import { gl } from "./gl.ts";
import { hutAt, lineYields, trafficReportAt } from "./MapInteractions.tsx";
import { useMap } from "./MapView.tsx";
import { keepPopupInView, popupMaxWidth } from "./popupFit.ts";
import { THEME_CLICK_LAYERS, themeAt } from "./themeTap.ts";
import { lineName, TRANSIT_CLICK_LAYERS } from "./transitLayer.ts";

const LAYERS = [
  "owm-routes-hiking",
  "owm-routes-cycling",
  ...TRANSIT_CLICK_LAYERS,
  ...THEME_CLICK_LAYERS,
];

/** Public transport lines (transitLayer.ts): `m` for urban lines, else the group `g`. */
const PT_MODE: Record<string, MessageKey> = {
  rail: "ptRail",
  suburban: "ptSuburban",
  subway: "ptSubway",
  light_rail: "ptLightRail",
  tram: "ptTram",
  monorail: "ptMonorail",
  bus: "ptBus",
  ferry: "ptFerry",
};
const NETWORK: Record<string, MessageKey> = {
  iwn: "networkInternational",
  icn: "networkInternational",
  nwn: "networkNational",
  ncn: "networkNational",
  rwn: "networkRegional",
  rcn: "networkRegional",
  lwn: "networkLocal",
  lcn: "networkLocal",
};

/**
 * Which waymarked routes, public transport lines, pistes, lifts or cycle tracks run here: a click on a hiking
 * or cycling route, or on a line of the public transport layer or a theme, lists them.
 */
export function RoutePopups() {
  const map = useMap();
  const { measure } = useAppState();
  const view = usePanelView();
  const dispatch = useDispatch();
  const stateRef = useRef({ view, measure, dispatch });
  stateRef.current = { view, measure, dispatch };
  useEffect(() => {
    if (!map) return;
    const popup = new gl.Popup({ closeButton: true, maxWidth: popupMaxWidth(300) });
    keepPopupInView(popup, map);
    const onClick = (e: MapLayerMouseEvent) => {
      if (trafficReportAt(map, e.point) || hutAt(map, e.point)) return;
      // a click there measures, or nothing happens while navigating (MapInteractions)
      const { view: currentView, measure: measuring } = stateRef.current;
      if (measuring || currentView === "navigating") return;
      const linesYield = lineYields(map, e.point, currentView);
      const seen = new Set<string>();
      const notes = new Set<string>();
      const list = document.createElement("ul");
      list.className = "route-popup";
      // (a slope's area says nothing more than its line)
      const area = (f: { layer: { id: string } }) => f.layer.id === "owm-pistes-areas";
      const lines = (e.features ?? []).filter((f) => !area(f));
      const slopes = lines.some((f) => f.layer.id.startsWith("owm-pistes-"));
      for (const f of slopes ? lines : (e.features ?? [])) {
        const p = f.properties as Record<string, string | undefined>;
        const line = THEME_CLICK_LAYERS.includes(f.layer.id) ? themeAt(f) : undefined;
        if ((p.g || line) && linesYield) continue;
        const transit = p.g ? PT_MODE[p.m ?? p.g] : undefined;
        // a line: its ref and name ("S11", "S11: Düsseldorf – Bergisch Gladbach"), or the refs
        // of the trains or buses on the stretch
        const name = transit
          ? (p.refs ?? lineName(p.ref, p.name) ?? t(transit))
          : (line?.name ?? p.name ?? p.ref);
        if (!name) continue;
        // (a tram "1" and the buses "1" there are two entries)
        const key = transit ? `${transit}|${name}` : line ? `${name}|${line.kind}` : name;
        if (seen.has(key)) continue;
        seen.add(key);
        const li = document.createElement("li");
        const strong = document.createElement("strong");
        // OSM text: never as HTML; in its own direction ("[<1] Wanderweg 1" in an Arabic popup)
        const bdi = document.createElement("bdi");
        bdi.textContent = name;
        strong.append(bdi);
        li.append(strong);
        const kind = line
          ? line.kind
          : transit
            ? t(transit)
            : p.route === "bicycle" || p.route === "mtb"
              ? t("layerCycling")
              : t("layerHiking");
        const network = p.network ? NETWORK[p.network] : undefined;
        const meta = document.createElement("div");
        meta.className = "muted";
        // (a line without ref or name is named by its mode already)
        meta.textContent = [kind === name ? undefined : kind, network ? t(network) : undefined]
          .filter(Boolean)
          .join(" · ");
        li.append(meta);
        if (line?.note) notes.add(line.note);
        // a waymarked hiking route: its Stages between two stops (outing/HikesPanel.tsx)
        if (!transit && (p.route === "hiking" || p.route === "foot") && p.id) {
          const stages = document.createElement("button");
          stages.type = "button";
          stages.className = "link-button";
          stages.textContent = t("hikesRouteAction");
          const route = { id: `r${p.id}`, name };
          const at: [number, number] = [e.lngLat.lng, e.lngLat.lat];
          stages.addEventListener("click", () => {
            popup.remove();
            stateRef.current.dispatch({ type: "showHikes", route, at });
          });
          li.append(stages);
        }
        list.append(li);
        if (seen.size >= 5) break;
      }
      if (!seen.size) return;
      for (const text of notes) {
        const note = document.createElement("li");
        note.className = "muted";
        note.textContent = text;
        list.append(note);
      }
      popup.setLngLat(e.lngLat).setDOMContent(list).addTo(map);
    };
    // one listener for all layers: a click on overlapping lines lists them in one popup
    map.on("click", LAYERS, onClick);
    return () => {
      map.off("click", LAYERS, onClick);
      popup.remove();
    };
  }, [map]);
  return null;
}
