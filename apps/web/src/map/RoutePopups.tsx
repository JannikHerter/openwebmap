import type { MapLayerMouseEvent } from "maplibre-gl";
import { useEffect } from "react";
import { type MessageKey, t } from "../lib/i18n.ts";
import { gl } from "./gl.ts";
import { useMap } from "./MapView.tsx";

const LAYERS = ["owm-routes-hiking", "owm-routes-cycling"];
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

/** Which waymarked routes run here: a click on a hiking or cycling route lists them. */
export function RoutePopups() {
  const map = useMap();
  useEffect(() => {
    if (!map) return;
    const popup = new gl.Popup({ closeButton: true, maxWidth: "300px" });
    const onClick = (e: MapLayerMouseEvent) => {
      // a traffic report drawn on the route opens its own popup (two would open, the route's
      // last, on top)
      const events = ["owm-events-icon"].filter((l) => map.getLayer(l));
      if (events.length && map.queryRenderedFeatures(e.point, { layers: events }).length) return;
      const seen = new Set<string>();
      const list = document.createElement("ul");
      list.className = "route-popup";
      for (const f of e.features ?? []) {
        const p = f.properties as Record<string, string | undefined>;
        const name = p.name ?? p.ref;
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const li = document.createElement("li");
        const strong = document.createElement("strong");
        strong.textContent = name; // OSM text: never as HTML
        li.append(strong);
        const kind =
          p.route === "bicycle" || p.route === "mtb" ? t("layerCycling") : t("layerHiking");
        const network = p.network ? NETWORK[p.network] : undefined;
        const meta = document.createElement("div");
        meta.className = "muted";
        meta.textContent = [kind, network ? t(network) : undefined].filter(Boolean).join(" · ");
        li.append(meta);
        list.append(li);
        if (seen.size >= 5) break;
      }
      if (!seen.size) return;
      popup.setLngLat(e.lngLat).setDOMContent(list).addTo(map);
    };
    const pointer = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const unpointer = () => {
      map.getCanvas().style.cursor = "";
    };
    for (const id of LAYERS) {
      map.on("click", id, onClick);
      map.on("mouseenter", id, pointer);
      map.on("mouseleave", id, unpointer);
    }
    return () => {
      for (const id of LAYERS) {
        map.off("click", id, onClick);
        map.off("mouseenter", id, pointer);
        map.off("mouseleave", id, unpointer);
      }
      popup.remove();
    };
  }, [map]);
  return null;
}
