import type { BurntArea, FiresResponse } from "@openwebmap/shared";
import { licenseUrl } from "@openwebmap/shared/licenses";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatAgo, formatCount, formatDateTimeAt } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, t } from "../lib/i18n.ts";
import { useDark } from "../lib/theme.ts";
import { useZoneAt } from "../lib/zone.ts";
import { gl } from "../map/gl.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { keepPopupInView, popupMaxWidth } from "../map/popupFit.ts";
import { LABELS_START_LAYER } from "../map/style.ts";
import { useAppState } from "../state.tsx";
import { useSettledView } from "../ui/AreaCard.tsx";
import { LayerLegend, type LayerState } from "../ui/LayerLegend.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { hatch } from "../weather/warningsMap.ts";
import {
  burntAt,
  burntGeoJson,
  burntKnown,
  type FiresData,
  firesAt,
  lookAt,
  readFires,
  type Spot,
  spotsAt,
  spotsGeoJson,
} from "./fires.ts";
import { onTapFires } from "./firesTap.ts";
import "./fires.css";

const SPOTS = "owm-fires-spots";
/** Where it is hot all year. */
const USUAL = "owm-fires-usual";
const BURNT = "owm-fires-burnt";
const BURNT_EDGES = "owm-fires-burnt-edges";
/** The server asks EFFIS every half hour. */
const REFRESH_MS = 15 * 60_000;
/** The dots fade with time: drawn again this often. */
const REDRAW_MS = 10 * 60_000;

/** The hatching of burnt land: brown on the light map, sand on the dark one and on photos. */
const BURNT_COLORS = { light: [92, 48, 18], dark: [226, 180, 136] };

const EFFIS = "https://forest-fire.emergency.copernicus.eu/";
/** CC BY 4.0: the source, the licence, and that something was changed. */
const CREDIT = "EFFIS, © European Union (CC BY 4.0)";

function attribution(): string {
  const link = (url: string, text: string) =>
    `<a href="${url}" target="_blank" rel="noopener">${text}</a>`;
  return `${t("fires")}: ${link(EFFIS, "EFFIS")}, © European Union (${link(licenseUrl("CC BY 4.0") ?? "", "CC BY 4.0")}), NASA`;
}

/**
 * A dot's size: from zoom 10 on it covers the kilometre in which the heat may be, so that it
 * never points at a house.
 */
const radius = (small: number, metres = 500) =>
  // (px at the middle of Europe: a metre is 2^zoom / 52,000 px)
  [
    "interpolate",
    ["exponential", 2],
    ["zoom"],
    4,
    small,
    10,
    (metres * 2 ** 10) / 52_000,
    18,
    (metres * 2 ** 18) / 52_000,
  ] as never;
const faint = (near: number, far: number) =>
  ["interpolate", ["linear"], ["zoom"], 10, near, 13, far] as never;

/** Under the labels, over the areas of the other layers. */
function addLayers(map: MapLibreMap, dark: boolean) {
  const theme = dark ? "dark" : "light";
  const pattern = `${BURNT}-${theme}`;
  if (!map.hasImage(pattern))
    map.addImage(pattern, hatch(12, BURNT_COLORS[theme]), { pixelRatio: 2 });
  const edge = `rgb(${BURNT_COLORS[theme].join()})`;
  const grey = dark ? "#d1d5db" : "#4b5563";
  if (map.getSource(SPOTS)) {
    // (layers carried over into the other theme's style keep their paint)
    map.setPaintProperty(BURNT, "fill-pattern", pattern);
    map.setPaintProperty(BURNT_EDGES, "line-color", edge);
    map.setPaintProperty(USUAL, "circle-stroke-color", grey);
    return;
  }
  const empty = { type: "FeatureCollection" as const, features: [] };
  map.addSource(BURNT, { type: "geojson", data: empty });
  map.addSource(SPOTS, { type: "geojson", data: empty, attribution: attribution() });
  const before = map.getLayer(LABELS_START_LAYER) ? LABELS_START_LAYER : undefined;
  const metadata = { "owm:below-labels": true };
  map.addLayer(
    { id: BURNT, type: "fill", source: BURNT, metadata, paint: { "fill-pattern": pattern } },
    before,
  );
  map.addLayer(
    {
      id: BURNT_EDGES,
      type: "line",
      source: BURNT,
      metadata,
      paint: { "line-color": edge, "line-width": 1.5 },
    },
    before,
  );
  // a hollow ring: heat, but probably no fire
  map.addLayer(
    {
      id: USUAL,
      type: "circle",
      source: SPOTS,
      metadata,
      filter: ["==", ["get", "kind"], "usual"],
      paint: {
        "circle-color": "transparent",
        "circle-radius": radius(2),
        "circle-stroke-color": grey,
        "circle-stroke-width": 1.5,
      },
    },
    before,
  );
  const older = ["==", ["get", "kind"], "older"];
  map.addLayer(
    {
      id: SPOTS,
      type: "circle",
      source: SPOTS,
      metadata,
      filter: ["!=", ["get", "kind"], "usual"],
      paint: {
        "circle-color": ["case", older, "#ffb46b", "#f03a0c"] as never,
        "circle-radius": radius(3),
        "circle-opacity": faint(0.9, 0.25),
        "circle-stroke-color": "#6b1200",
        "circle-stroke-width": ["case", older, 0.5, 1.25] as never,
      },
    },
    before,
  );
}

function removeLayers(map: MapLibreMap) {
  for (const id of [SPOTS, USUAL, BURNT_EDGES, BURNT]) if (map.getLayer(id)) map.removeLayer(id);
  for (const id of [SPOTS, BURNT]) if (map.getSource(id)) map.removeSource(id);
}

/** The answer while the layer is on, asked for again every quarter of an hour. */
function useFires(on: boolean) {
  const [data, setData] = useState<FiresData>();
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const controller = useRef<AbortController | undefined>(undefined);
  const asked = useRef(0);
  const load = useCallback(() => {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    asked.current = Date.now();
    setFailed(false);
    fetch("/api/places/v1/fires", { signal: withTimeout(c.signal) })
      .then((r) => {
        if (!r.ok) throw new Error(`fires: HTTP ${r.status}`);
        return r.json() as Promise<FiresResponse>;
      })
      .then((answer) => {
        setData(readFires(answer));
        setNow(Date.now());
      })
      .catch((err: unknown) => {
        if (!c.signal.aborted && (err as Error).name !== "AbortError") setFailed(true);
      });
  }, []);
  useEffect(() => {
    if (!on) return;
    load();
    const tick = () => {
      if (document.hidden) return;
      setNow(Date.now());
      if (Date.now() - asked.current >= REFRESH_MS) load();
    };
    setNow(Date.now());
    const timer = setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      controller.current?.abort();
    };
  }, [on, load]);
  return { data, failed, now, load };
}

interface Tapped {
  /** Counts the taps: two at one spot are two popups. */
  id: number;
  at: LngLat;
  spot?: Spot;
  burnt?: BurntArea;
}

/**
 * Wildfires: heat that satellites saw in the last 24 hours, and land that burnt in the last 30
 * days. The legend says in every state what the map can't tell
 * (docs/data-sources/fires.md#what-it-cant-tell).
 */
export function FiresLayer() {
  const map = useMap();
  const [layers] = useMapLayers();
  const { view: panel } = useAppState();
  // (the road should stay clear)
  const on = layers.fires && panel !== "navigating";
  const dark = useDark() || layers.base === "satellite";
  const { data, failed, now, load } = useFires(on);
  const drawnAt = Math.floor(now / REDRAW_MS) * REDRAW_MS;
  const [tapped, setTapped] = useState<Tapped>();
  const taps = useRef(0);

  // the map's layers (again after a style swap, e.g. light ↔ dark)
  useEffect(() => {
    if (!map || !on) return;
    // (not `drawnAt` itself: it may lie before the newest image)
    const spots = spotsGeoJson(data ? spotsAt(data, drawnAt) : [], drawnAt);
    const burnt = burntGeoJson(data ? burntAt(data, drawnAt) : []);
    const add = () => {
      addLayers(map, dark);
      map.getSource<GeoJSONSource>(SPOTS)?.setData(spots);
      map.getSource<GeoJSONSource>(BURNT)?.setData(burnt);
    };
    add();
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
    };
  }, [map, on, data, drawnAt, dark]);

  useEffect(() => {
    if (map && !on) removeLayers(map);
  }, [map, on]);

  const latest = useRef(data);
  latest.current = data;
  useEffect(() => {
    if (!on) return;
    const stop = onTapFires((at, zoom) => {
      const found = latest.current && firesAt(latest.current, at, zoom, Date.now());
      setTapped(found && { ...found, id: ++taps.current, at: found.spot?.lngLat ?? at });
      return Boolean(found);
    });
    return () => {
      stop();
      setTapped(undefined);
    };
  }, [on]);

  const view = useSettledView(map, on);
  if (!on) return null;
  const look = data && view && lookAt(data, view, now);
  const state: LayerState | undefined = !data
    ? failed
      ? "failed"
      : "loading"
    : look === "unknown"
      ? { say: t("firesUnknown") }
      : look === "none"
        ? { say: t("firesNone") }
        : look === "old"
          ? { old: new Date(data.checked).toISOString() }
          : look;
  return (
    <>
      {/* (a tap's popup says it all itself, and needs the room) */}
      {tapped ? null : (
        <LayerLegend
          // (never folded away while its data is old or unknown)
          id={look === "unknown" || look === "old" ? undefined : "fires"}
          icon="fire"
          title={t("fires")}
          state={state}
          onRetry={load}
          className="fires-legend"
          // (in every state: without a dot most of all)
          note={
            <>
              <p>{t("firesNote")}</p>
              <p>
                <strong>{t("firesHelp")}</strong>
              </p>
              <p className="muted">
                {data?.newest
                  ? `${t("firesLatest", { ago: formatAgo(new Date(data.newest).toISOString(), now) })} `
                  : null}
                {data && !burntKnown(data, now) ? `${t("firesBurntUnknown")} ` : null}
                <LicensedText text={CREDIT} />
              </p>
            </>
          }
        >
          <ul className="fires-key">
            <li className="fires-new">{t("firesNew")}</li>
            <li className="fires-older">{t("firesOlder")}</li>
            <li className="fires-usual">{t("firesUsual")}</li>
            <li className={`fires-burnt${dark ? " dark" : ""}`}>{t("firesBurnt")}</li>
          </ul>
        </LayerLegend>
      )}
      {map && tapped ? (
        <FirePopup
          key={tapped.id}
          map={map}
          tapped={tapped}
          now={now}
          onClose={() => setTapped((is) => (is?.id === tapped.id ? undefined : is))}
        />
      ) : null}
    </>
  );
}

/** "Aug 19": a day EFFIS names in UTC. */
const dayOf = (day: string) =>
  new Date(day).toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" });

function FirePopup({
  map,
  tapped: { at, spot, burnt },
  now,
  onClose,
}: {
  map: MapLibreMap;
  tapped: Tapped;
  now: number;
  onClose: () => void;
}) {
  const root = useMemo(() => document.createElement("div"), []);
  const zone = useZoneAt()(at);
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once for each tap (its key)
  useEffect(() => {
    const popup = new gl.Popup({ closeButton: true, maxWidth: popupMaxWidth(300) });
    keepPopupInView(popup, map);
    popup.setLngLat(at).setDOMContent(root).addTo(map);
    popup.on("close", onClose);
    return () => {
      popup.off("close", onClose);
      popup.remove();
    };
  }, []);
  return createPortal(
    <section className="fires-popup" aria-label={t("fires")}>
      {spot ? (
        <>
          <strong>{t("firesSeen")}</strong>
          <p>
            {formatDateTimeAt(spot.at, zone)} · {formatAgo(new Date(spot.at).toISOString(), now)}
            {spot.satellite ? ` · ${spot.satellite}` : ""}
          </p>
          <p>{t(spot.usual ? "firesUsualHere" : "firesSeenNote")}</p>
        </>
      ) : null}
      {burnt ? (
        <>
          <strong>{t("firesBurntArea", { ha: formatCount(burnt.hectares) })}</strong>
          <p>
            {t("firesBurntDays", {
              days:
                burnt.from === burnt.to
                  ? dayOf(burnt.from)
                  : `${dayOf(burnt.from)} – ${dayOf(burnt.to)}`,
              mapped: dayOf(burnt.mapped),
            })}
          </p>
        </>
      ) : null}
      <p>
        <strong>{t("firesHelp")}</strong>
      </p>
      <p className="muted">
        <LicensedText text={CREDIT} />
      </p>
    </section>,
    root,
  );
}
