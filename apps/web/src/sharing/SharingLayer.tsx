import type { SharingMap } from "@openwebmap/shared/sharing";
import type { GeoJSONSource, MapLayerMouseEvent, Popup } from "maplibre-gl";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../lib/i18n.ts";
import { gl } from "../map/gl.ts";
import { useMap } from "../map/MapView.tsx";
import { keepPopupInView, popupMaxWidth } from "../map/popupFit.ts";
import { useAppState } from "../state.tsx";
import { useSettledView } from "../ui/AreaCard.tsx";
import { LayerLegend, LegendScale } from "../ui/LayerLegend.tsx";
import { Credit, Reading, sharingUrl, useSharing } from "./Sharing.tsx";
import "./sharing.css";

const SOURCE = "owm-sharing";
const DOTS = "owm-sharing-points";
const ZONES = "owm-sharing-zones";
const COLORS = ["#007d80", "#5544bd"];
const BANS = ["#d0294c", "#dc7b00", "#812a98"];

function features(data?: SharingMap): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: [
      ...(data?.zones ?? []).map(
        ([w, s, e, n, rule]): GeoJSON.Feature => ({
          type: "Feature",
          properties: { color: BANS[rule === "ride" ? 0 : rule === "park" ? 1 : 2] },
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [w, s],
                [e, s],
                [e, n],
                [w, n],
                [w, s],
              ],
            ],
          },
        }),
      ),
      ...(data?.points ?? []).map(
        (p, index): GeoJSON.Feature => ({
          type: "Feature",
          properties: {
            index,
            color: COLORS[p.station === undefined ? 1 : 0],
            size: p.station === undefined ? 6 : 9,
          },
          geometry: { type: "Point", coordinates: [p.lon, p.lat] },
        }),
      ),
    ],
  };
}

export function SharingLayer() {
  const map = useMap();
  const { measure } = useAppState();
  const view = useSettledView(map);
  const [provider, select] = useState("");
  const zoom = view?.zoom ?? 0;
  const radius = zoom >= 17 ? "200" : zoom >= 16 ? "400" : zoom >= 15 ? "800" : "1500";
  const { data, failed, retry } = useSharing(
    view && zoom >= 14
      ? sharingUrl(view.center, new URLSearchParams({ radius, provider }))
      : undefined,
  );
  const chosen = data?.providers.find((p) => p.id === provider);
  // Moving beyond the selected fleet: ask again for all local providers, including idle ones.
  useEffect(() => {
    if (data && provider && !chosen) select("");
  }, [data, provider, chosen]);
  const [popup, setPopup] = useState<{ element: HTMLElement; index: number }>();
  useEffect(() => {
    if (!map) return;
    const add = () => {
      if (!map.getSource(SOURCE)) {
        map.addSource(SOURCE, { type: "geojson", data: features() });
        map.addLayer({
          id: ZONES,
          type: "fill",
          source: SOURCE,
          filter: ["==", "$type", "Polygon"],
          paint: { "fill-color": ["get", "color"], "fill-opacity": 0.38, "fill-antialias": false },
        });
        map.addLayer({
          id: DOTS,
          type: "circle",
          source: SOURCE,
          filter: ["==", "$type", "Point"],
          paint: {
            "circle-color": ["get", "color"],
            "circle-radius": ["get", "size"],
            "circle-stroke-width": 2,
            "circle-stroke-color": "white",
          },
        });
      }
      (map.getSource(SOURCE) as GeoJSONSource).setData(features(data));
    };
    add();
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
    };
  }, [map, data]);
  useEffect(
    () => () => {
      if (map?.getLayer(DOTS)) map.removeLayer(DOTS);
      if (map?.getLayer(ZONES)) map.removeLayer(ZONES);
      if (map?.getSource(SOURCE)) map.removeSource(SOURCE);
    },
    [map],
  );
  useEffect(() => {
    if (!map || !data || measure) return;
    let box: Popup | undefined;
    const tap = (e: MapLayerMouseEvent) => {
      const index = Number(e.features?.[0]?.properties.index);
      const p = data.points[index];
      if (!p) return;
      box?.remove();
      box = new gl.Popup({ maxWidth: popupMaxWidth(280) });
      keepPopupInView(box, map);
      box.on("close", () => setPopup(undefined));
      const element = document.createElement("div");
      box.setLngLat([p.lon, p.lat]).setDOMContent(element).addTo(map);
      setPopup({ index, element });
    };
    map.on("click", DOTS, tap);
    return () => {
      map.off("click", DOTS, tap);
      box?.remove();
    };
  }, [map, data, measure]);
  const point = popup && data?.points[popup.index];
  const source = data?.providers.find((p) => p.id === point?.provider);
  const state =
    zoom < 14
      ? "zoom"
      : failed
        ? "failed"
        : !data
          ? "loading"
          : !data.providers.length
            ? "notHere"
            : undefined;
  return (
    <>
      {popup &&
        point &&
        source &&
        createPortal(<Reading point={point} provider={source} />, popup.element)}
      <LayerLegend id="sharing" icon="bike" title={t("layerSharing")} state={state} onRetry={retry}>
        {data && (
          <div className="sharing-key">
            <LegendScale
              colors={COLORS}
              label={t("layerSharing")}
              steps={[t("sharingStation"), t("sharingFree")]}
            />
            <select
              aria-label={t("sharingRules")}
              value={chosen?.id ?? ""}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">{t("sharingAll")}</option>
              {data.providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {chosen &&
              (data.zones?.length ? (
                <>
                  <LegendScale
                    colors={BANS}
                    label={t("sharingRules")}
                    steps={[t("sharingNoRide"), t("sharingNoPark"), t("sharingBoth")]}
                  />
                  <span>{t("sharingCaution")}</span>
                </>
              ) : (
                <span>
                  {t("sharingRules")} · {t("sharingUnknown")}
                </span>
              ))}
            <small>
              {(chosen ? [chosen] : data.providers).map((p) => (
                <span key={p.id}>
                  <Credit provider={p} />{" "}
                </span>
              ))}
            </small>
          </div>
        )}
      </LayerLegend>
    </>
  );
}
