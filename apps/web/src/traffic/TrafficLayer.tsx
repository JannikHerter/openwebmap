import type {
  EventsResponse,
  FlowShapesResponse,
  FlowSpeedsResponse,
  SourceId,
  TrafficEvent,
} from "@openwebmap/shared";
import { unpackFlowShapes } from "@openwebmap/shared/polyline";
import type * as maplibregl from "maplibre-gl";
import type { ExpressionSpecification, GeoJSONSource, MapLayerMouseEvent } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { formatAgo, formatDateTimeAt } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { loadZones } from "../lib/zone.ts";
import { gl } from "../map/gl.ts";
import { dotAt } from "../map/MapInteractions.tsx";
import { useMap } from "../map/MapView.tsx";
import { keepPopupInView, popupMaxWidth } from "../map/popupFit.ts";
import { CANOPY_LAYER, LABELS_START_LAYER } from "../map/style.ts";
import { LayerLegend } from "../ui/LayerLegend.tsx";
import { fetchEvent, fetchEvents, fetchFlowShapes, fetchFlowSpeeds, refreshFlow } from "./api.ts";
import { type FlowData, flowChange, joinFlow, needsNewShapes } from "./flow.ts";
import { compactTransfer, packedFlow } from "./flowTransfer.ts";
import { snapToGrid } from "./grid.ts";
import { iconForKind, installTrafficIcons } from "./icons.ts";
import { causeLabel, eventTitle } from "./labels.ts";
import { RecentViews, type TrafficReply, type TrafficView } from "./recentViews.ts";

const FLOW_SOURCE = "owm-flow";
const EVENTS_SOURCE = "owm-events";
const layers = {
  [FLOW_SOURCE]: ["owm-flow-casing", "owm-flow-line"],
  [EVENTS_SOURCE]: ["owm-events-line", "owm-events-icon"],
};
const REFRESH_MS = 60_000;
/** The pause after a failed refresh: doubled with each further one, up to `REFRESH_MS`. */
const RETRY_MS = 5_000;
const DEBOUNCE_MS = 300;
/** Road shapes are kept this long for an unchanged view, then revalidated (new sites). */
const SHAPES_MS = 10 * 60_000;
/** Below this zoom no traffic events are shown (or downloaded). */
const EVENTS_MIN_ZOOM = 9;

/** The report the area's list flew to, to break ties between overlapping icons. */
export const pickedReport = new WeakMap<maplibregl.Map, string>();

export const FLOW_COLORS = {
  free: "#16a34a",
  moderate: "#eab308",
  slow: "#f97316",
  jam: "#dc2626",
  closed: "#7f1d1d",
} as const;

// `satisfies`: a new SourceId without a display name is a type error
const SOURCE_NAMES: Record<string, string> = {
  "attiki-odos": "Attiki Odos",
  "vegvesen-flow": "Statens vegvesen",
  autobahn: "Die Autobahn GmbH des Bundes",
  "ndw-speed": "NDW (Nationaal Dataportaal Wegverkeer)",
  "ndw-traveltime": "NDW (Nationaal Dataportaal Wegverkeer)",
  "ndw-closures": "NDW (Nationaal Dataportaal Wegverkeer)",
  "ndw-bridges": "NDW (Nationaal Dataportaal Wegverkeer)",
  cita: "CITA Luxembourg",
  verkeerscentrum: "Vlaams Verkeerscentrum",
  gipod: "Digitaal Vlaanderen (GIPOD)",
  "bw-roadworks": "Verkehrsministerium Baden-Württemberg (MobiData BW)",
  "bw-incidents": "Landesmeldestelle Baden-Württemberg (MobiData BW)",
  berlin: "Verkehrsinformationszentrale Berlin",
  hamburg: "Polizei Hamburg",
  "hamburg-flow": "Freie und Hansestadt Hamburg (BVM)",
  miv: "Agentschap Wegen en Verkeer (Meten-in-Vlaanderen)",
  "cita-flow": "CITA Luxembourg",
  dgt: "Dirección General de Tráfico (DGT)",
  "bison-fute": "Bison Futé (DIR)",
  "bison-fute-flow": "Bison Futé (DIR)",
  "bordeaux-flow": "Bordeaux Métropole",
  "rennes-flow": "Rennes Métropole",
  "strasbourg-flow": "Ville et Eurométropole de Strasbourg",
  "charente-maritime": "Département de la Charente-Maritime",
  zagreb: "Grad Zagreb",
  digitraffic: "Fintraffic (Digitraffic)",
  "digitraffic-tms": "Fintraffic (Digitraffic)",
  eismoinfo: "Via Lietuva (eismoinfo.lt)",
  "eismoinfo-flow": "Via Lietuva (eismoinfo.lt)",
  vegagerdin: "Vegagerðin",
  a22: "Autostrada del Brennero (A22)",
  "barcelona-flow": "Ajuntament de Barcelona",
  "madrid-flow": "Ayuntamiento de Madrid",
  sct: "Servei Català de Trànsit",
  saxony: "Baustelleninformationssystem Sachsen",
  brandenburg: "Landesbetrieb Straßenwesen Brandenburg",
  bologna: "Comune di Bologna, Settore Mobilità",
  copenhagen: "Københavns Kommune",
  dortmund: "Stadt Dortmund",
  "madrid-works": "Ayuntamiento de Madrid",
  paris: "Ville de Paris",
  pch: "Administration des ponts et chaussées",
  salzburg: "Stadt Salzburg",
  "south-tyrol": "Provincia autonoma di Bolzano / Autonome Provinz Bozen",
  vegvesen: "Statens vegvesen",
  wales: "Traffic Wales © Crown copyright",
  zurich: "Tiefbauamt Kanton Zürich",
  "schleswig-holstein": "LBV.SH",
} satisfies Record<SourceId, string>;

const below = { "owm:below-labels": true, "owm:ground": true };
const FREE: ExpressionSpecification = ["==", ["get", "level"], "free"];
const empty = { type: "FeatureCollection" as const, features: [] };
const FLOW_CASING = "#2b1d14";

/**
 * Width of the flow lines, `outline` px wider on each side for the casing. Free-flowing
 * roads thinner and lighter: in Dutch cities nearly every road is measured, and a sea of
 * green hid the jams.
 */
function flowWidth(outline: number): ExpressionSpecification {
  const w = (free: number, other: number, extra = outline * 2): ExpressionSpecification => [
    "case",
    FREE,
    free + extra,
    other + extra,
  ];
  return [
    "interpolate",
    ["linear"],
    ["zoom"],
    6,
    w(1, 1.5, outline),
    10,
    w(1.5, 2.5),
    14,
    w(2.5, 4),
    18,
    w(5, 8),
  ];
}

// Shapes follow the driving direction, so offsetting to the right puts each direction on
// its own side of the road (right-hand traffic).
const FLOW_OFFSET: ExpressionSpecification = [
  "interpolate",
  ["linear"],
  ["zoom"],
  8,
  0,
  12,
  2,
  16,
  5,
  18,
  8,
];

function addLayers(map: maplibregl.Map) {
  if (map.getSource(FLOW_SOURCE)) return;
  const anchor = map.getTerrain() && map.getLayer(CANOPY_LAYER) ? CANOPY_LAYER : LABELS_START_LAYER;
  const before = map.getLayer(anchor) ? anchor : undefined;
  map.addSource(FLOW_SOURCE, { type: "geojson", data: empty });
  const flow = map.getSource<GeoJSONSource>(FLOW_SOURCE);
  if (flow) compactTransfer(flow);
  map.addSource(EVENTS_SOURCE, { type: "geojson", data: empty });

  // a dark outline keeps the colours apart from the road tints below (ADR 0015)
  map.addLayer(
    {
      id: "owm-flow-casing",
      type: "line",
      source: FLOW_SOURCE,
      metadata: below,
      filter: ["in", ["get", "level"], ["literal", ["free", "moderate", "slow", "jam", "closed"]]],
      layout: {
        "line-cap": "round",
        "line-join": "round",
        "line-sort-key": ["match", ["get", "level"], "free", 0, "moderate", 1, "slow", 2, 3],
      },
      paint: {
        "line-color": FLOW_CASING,
        "line-width": flowWidth(1),
        "line-offset": FLOW_OFFSET,
        "line-opacity": [
          "interpolate",
          ["linear"],
          ["zoom"],
          6,
          ["case", FREE, 0.2, 0.45],
          12,
          ["case", FREE, 0.3, 0.6],
        ],
      },
    },
    before,
  );

  map.addLayer(
    {
      id: "owm-flow-line",
      type: "line",
      source: FLOW_SOURCE,
      metadata: below,
      filter: ["in", ["get", "level"], ["literal", ["free", "moderate", "slow", "jam", "closed"]]],
      layout: {
        "line-cap": "round",
        "line-join": "round",
        "line-sort-key": ["match", ["get", "level"], "free", 0, "moderate", 1, "slow", 2, 3],
      },
      paint: {
        "line-color": [
          "match",
          ["get", "level"],
          "free",
          FLOW_COLORS.free,
          "moderate",
          FLOW_COLORS.moderate,
          "slow",
          FLOW_COLORS.slow,
          "jam",
          FLOW_COLORS.jam,
          FLOW_COLORS.closed,
        ],
        "line-width": flowWidth(0),
        "line-offset": FLOW_OFFSET,
        "line-opacity": [
          "interpolate",
          ["linear"],
          ["zoom"],
          6,
          ["case", FREE, 0.45, 0.75],
          12,
          ["case", FREE, 0.55, 0.9],
        ],
      },
    },
    before,
  );

  map.addLayer(
    {
      id: "owm-events-line",
      type: "line",
      source: EVENTS_SOURCE,
      metadata: below,
      minzoom: EVENTS_MIN_ZOOM,
      filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "butt", "line-join": "round" },
      paint: {
        "line-color": ["case", ["get", "blocking"], FLOW_COLORS.closed, FLOW_COLORS.jam],
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 2, 12, 4, 16, 7],
        "line-dasharray": [1.5, 1],
        "line-offset": ["interpolate", ["linear"], ["zoom"], 8, 0, 12, 2, 16, 5, 18, 8],
      },
    },
    before,
  );

  map.addLayer({
    id: "owm-events-icon",
    type: "symbol",
    source: EVENTS_SOURCE,
    // Like other map apps: no traffic icons when looking at a whole country. Jams and
    // accidents from zoom 9, closures from 11, roadworks only when zoomed into a town.
    minzoom: EVENTS_MIN_ZOOM,
    filter: [
      "case",
      ["!=", ["geometry-type"], "Point"],
      false,
      ["in", ["get", "kind"], ["literal", ["jam", "accident", "slow-traffic"]]],
      true,
      ["==", ["get", "kind"], "roadworks"],
      [">=", ["zoom"], 13],
      [">=", ["zoom"], 11],
    ],
    layout: {
      "icon-image": ["get", "icon"],
      "icon-size": ["interpolate", ["linear"], ["zoom"], 9, 0.7, 12, 0.9, 16, 1.1],
      "icon-allow-overlap": ["step", ["zoom"], false, 13, true],
      "symbol-sort-key": ["get", "priority"],
    },
    paint: {
      "icon-opacity": ["case", ["get", "active"], 1, 0.55],
    },
  });
}

/**
 * One tile per location for both the icon and the dashed line. Every event has an icon
 * (the middle vertex for a line), only active jams, closures and blockages need the line.
 */
function eventFeatures(data: EventsResponse) {
  const lines = data.features
    .filter(
      ({ geometry, properties: p }) =>
        geometry.type === "LineString" &&
        p.active &&
        (p.blocking || p.kind === "jam" || p.kind === "closure"),
    )
    .map(({ geometry, properties: p }) => ({
      type: "Feature" as const,
      geometry,
      properties: { blocking: p.blocking },
    }));
  return {
    type: "FeatureCollection" as const,
    features: [
      ...lines,
      ...data.features.map((f) => {
        const coords =
          f.geometry.type === "Point"
            ? f.geometry.coordinates
            : f.geometry.coordinates[Math.floor(f.geometry.coordinates.length / 2)];
        const p = f.properties;
        return {
          type: "Feature" as const,
          id: p.id,
          geometry: { type: "Point" as const, coordinates: coords ?? [0, 0] },
          properties: {
            ...p,
            icon: iconForKind(p.kind),
            priority: p.blocking
              ? 0
              : p.kind === "jam" || p.kind === "accident"
                ? 1
                : p.kind === "roadworks"
                  ? 3
                  : 2,
            description: JSON.stringify(p.description),
          },
        };
      }),
    ],
  };
}

function showSource(map: maplibregl.Map, source: keyof typeof layers, show: boolean) {
  for (const id of layers[source]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", show ? "visible" : "none");
  }
}

function el(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/**
 * An element holding the feed's own text (German, Dutch, French) isolated in its own
 * direction: in an Arabic popup "gültig:" would otherwise show as ":gültig" and a date jump to
 * the line's end. The line keeps the popup's alignment.
 */
function feedEl(tag: string, className: string | undefined, text: string): HTMLElement {
  const node = el(tag, className);
  node.append(el("bdi", undefined, text));
  return node;
}

/** Builds the popup DOM with textContent only (feed texts are untrusted). */
function eventPopup(
  p: Omit<TrafficEvent, "geometry" | "description"> & { description: string },
  timeZone: string,
) {
  const root = el("div", "traffic-popup");
  root.append(el("strong", undefined, eventTitle(p)));
  if (p.direction) root.append(feedEl("div", "muted", p.direction));
  const facts = el("div", "facts");
  facts.append(
    el("span", `chip ${p.active ? "active" : ""}`, p.active ? t("activeNow") : t("scheduled")),
  );
  if (p.averageSpeedKph)
    facts.append(el("span", "chip", t("avgSpeed", { speed: p.averageSpeedKph })));
  if (p.delayMinutes) facts.append(el("span", "chip", t("delay", { min: p.delayMinutes })));
  if (p.maxSpeedKph) facts.append(el("span", "chip", t("maxSpeed", { speed: p.maxSpeedKph })));
  if (p.cause) facts.append(el("span", "chip", causeLabel(p.cause)));
  if (p.advisory) facts.append(el("span", "chip", t("trafficAdvisory")));
  root.append(facts);
  if (p.blocking) root.append(el("div", "blocking", t("blocksRoute")));
  else if (p.penalized) root.append(el("div", "muted", t("penalizedRoute")));
  else if (p.notPlaced) root.append(el("div", "muted", t("notPlacedRoute")));
  let lines: string[] = [];
  try {
    lines = JSON.parse(p.description) as string[];
  } catch {
    // ignore
  }
  const desc = el("div", "description");
  for (const line of lines.slice(0, 8)) desc.append(feedEl("p", undefined, line));
  root.append(desc);
  if (p.startsAt || p.endsAt) {
    root.append(
      el(
        "div",
        "muted",
        [
          p.startsAt ? formatDateTimeAt(p.startsAt, timeZone) : "",
          p.endsAt ? formatDateTimeAt(p.endsAt, timeZone) : "",
        ].join(" – "),
      ),
    );
  }
  root.append(
    el(
      "div",
      "source",
      `${t("reportedBy", { source: SOURCE_NAMES[p.source] ?? p.source })} · ${t("lastUpdate", { ago: formatAgo(p.updatedAt) })}`,
    ),
  );
  return root;
}

/** Give the × a name in the app's language. */
function labelClose(popup: maplibregl.Popup) {
  popup
    .getElement()
    ?.querySelector(".maplibregl-popup-close-button")
    ?.setAttribute("aria-label", t("close"));
}

function flowPopup(p: Record<string, unknown>) {
  const root = el("div", "traffic-popup");
  root.append(el("strong", undefined, t("flowSpeed", { speed: Number(p.speedKph) })));
  if (p.freeFlowKph)
    root.append(el("div", "muted", t("freeFlowSpeed", { speed: Number(p.freeFlowKph) })));
  root.append(
    el(
      "div",
      "source",
      p.measuredAt
        ? `${t("reportedBy", { source: SOURCE_NAMES[String(p.source)] ?? String(p.source) })} · ${t("lastUpdate", { ago: formatAgo(String(p.measuredAt)) })}`
        : t("reportedBy", { source: SOURCE_NAMES[String(p.source)] ?? String(p.source) }),
    ),
  );
  return root;
}

/** Zoom bands at which the server changes what it returns (road classes, simplification). */
function zoomBand(zoom: number): number {
  return [7, 8, 9, 10, 11, 12, 14].filter((z) => zoom >= z).length;
}

function contains(
  outer: [number, number, number, number],
  inner: [number, number, number, number],
) {
  return (
    outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3]
  );
}

export function TrafficLayer({ visible, driving3d }: { visible: boolean; driving3d: boolean }) {
  const map = useMap();
  const driving = useRef(driving3d);
  driving.current = driving3d;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const populated = useRef(new Set<keyof typeof layers>());
  const refreshRef = useRef<() => void>(() => {});
  const wasVisible = useRef<boolean | undefined>(undefined);
  /** The traffic service didn't answer: say so, an empty map would read as "no jams". */
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!map) return;
    const removeIcons = installTrafficIcons(map);
    addLayers(map);
    const onStyle = () => addLayers(map);
    map.on("style.load", onStyle);

    // Even an empty visible GeoJSON source starts a worker task for each tile during zoom.
    // Keep the layer ids for interaction and style changes, but only draw populated sources.
    const update = (
      ...[id, data, replacement]:
        | [typeof FLOW_SOURCE, FlowData, TrafficView["flow"]?]
        | [typeof EVENTS_SOURCE, GeoJSON.FeatureCollection]
    ) => {
      const hadData = populated.current.has(id);
      // We already know a restored collection has roads. Reading its features would
      // unpack the polylines on the main thread as well as in the worker.
      const hasData = replacement?.populated ?? data.features.length > 0;
      if (!hadData && !hasData) return;
      const source = map.getSource<GeoJSONSource>(id);
      if (!source) return;
      if (id === FLOW_SOURCE && !replacement && hadData && hasData && source.loaded()) {
        // Compare with the roads on this map, never with a pending or failed request.
        const change = flowChange(source.serialize().data as FlowData, data);
        if (change === "same") return;
        if (change !== "replace") {
          void source.updateData(change);
          return;
        }
      }
      void source.setData(data);
      if (hadData === hasData) return;
      if (hasData) populated.current.add(id);
      else populated.current.delete(id);
      showSource(map, id, visibleRef.current && hasData);
    };

    // Keep only the current shapes decoded. A speeds-only refresh then has the same
    // geometry objects, so flowChange can still skip work or send a diff.
    let decoded: { reply: TrafficReply; data: FlowShapesResponse } | undefined;
    const shapesOf = (reply: TrafficReply) => {
      if (decoded?.reply !== reply)
        decoded = { reply, data: unpackFlowShapes(JSON.parse(reply.text)) };
      return decoded.data;
    };
    const drawEvents = (events?: TrafficReply) =>
      update(EVENTS_SOURCE, events ? eventFeatures(JSON.parse(events.text)) : empty);
    const draw = (view: TrafficView) => {
      decoded = undefined;
      const flow = view.flow;
      if (flow?.populated) {
        // The worker has everything it needs. Materialize the main thread copy only
        // when requested (e.g. serialize(), or comparing the next speed refresh).
        let data: FlowData | undefined;
        const lazy: FlowData = {
          type: "FeatureCollection",
          get features() {
            data ??= joinFlow(shapesOf(flow.shapes), JSON.parse(flow.speeds.text));
            return data.features;
          },
        };
        packedFlow.set(lazy, { shapes: flow.shapes.text, speeds: flow.speeds.text });
        update(FLOW_SOURCE, lazy, flow);
      } else update(FLOW_SOURCE, empty);
      drawEvents(view.events);
    };

    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let loaded: TrafficView | undefined;
    const recent = new RecentViews();
    // The map can already show a fresh result while we wait for the user to finish
    // moving. Keep the same request decisions until the debounce actually fires.
    let preview: TrafficView | undefined;
    /** The request on its way: what it asks for. */
    let pending: { bbox: [number, number, number, number]; band: number } | undefined;
    /** The last refresh failed: the view it was for, and the timer that asks again. */
    let failure:
      | { bbox: TrafficView["bbox"]; band: number; retry: ReturnType<typeof setTimeout> }
      | undefined;
    /** Failed refreshes in a row, wherever they were for. */
    let failures = 0;

    const refresh = (mode: "preview" | "move" | "force") => {
      const force = mode === "force";
      if (!visibleRef.current) return; // hidden layer: no traffic requests at all
      if (document.hidden) return; // background tab: catch up when it is shown again
      const b = map.getBounds();
      const zoom = map.getZoom();
      const band = zoomBand(zoom);
      const view: [number, number, number, number] = [
        b.getWest(),
        b.getSouth(),
        b.getEast(),
        b.getNorth(),
      ];
      // The pitched driving camera sees to the horizon. A turn would throw away
      // even an in-flight request. Keep the nearest kilometre in every direction
      // covered by the padded 4 km box below, independent of heading.
      if (driving.current && zoom >= 15 && map.getPitch() > 60) {
        const { lng, lat } = map.getCenter();
        view[0] = lng - 0.015;
        view[1] = lat - 0.009;
        view[2] = lng + 0.015;
        view[3] = lat + 0.009;
      }
      // Skip when the view is still inside what we loaded (e.g. the navigation camera moving
      // every second) and the data is fresh; refetch on leaving it or crossing a zoom band.
      const inLoaded = loaded && loaded.band === band && contains(loaded.bbox, view);
      const now = Date.now();
      // Another view's request can already have replaced just the reports or just the lines.
      // Coming back to the last complete view must supersede that request too.
      if (!force && !pending && inLoaded && loaded && now - loaded.at < REFRESH_MS) {
        if (!preview) return;
        // A second gesture can return to the original coverage before the debounce.
        // Repainting data needs a fresh result even here. Leaving it in place didn't.
        if (!loaded.flow || recent.find(loaded.bbox, loaded.zoom, now) === loaded) {
          draw(loaded);
          preview = undefined;
          return true;
        }
      }
      // The request on its way covers this view too: let it finish. Restarting it on every
      // camera move (navigation moves it every second) never finished one on a slow
      // connection, and asked again each second.
      if (!force && pending && pending.band === band && contains(pending.bbox, view)) return;
      // The service didn't answer for this view: `retry` asks again. With a request for every
      // camera move, each phone in navigation kept hitting a service that was down.
      if (!force && failure && failure.band === band && contains(failure.bbox, view)) return;
      // same view as before: same bbox and zoom, so only the speeds need downloading
      const keep = inLoaded && loaded && now - loaded.shapesAt < SHAPES_MS ? loaded : undefined;
      // Pad the view generously, and load at least ~4 × 4 km: when zoomed in (navigation at
      // zoom 17 shows only a few hundred metres) this keeps refetches to about once a minute
      // even at motorway speed.
      const MIN_W = 0.06; // ° lon ≈ 4 km at 52° N
      const MIN_H = 0.036; // ° lat ≈ 4 km
      const padX = Math.max((view[2] - view[0]) * 0.25, (MIN_W - (view[2] - view[0])) / 2);
      const padY = Math.max((view[3] - view[1]) * 0.25, (MIN_H - (view[3] - view[1])) / 2);
      // on a grid: panning within it asks for the same URL, which the HTTP cache answers
      const bbox =
        keep?.bbox ??
        snapToGrid([view[0] - padX, view[1] - padY, view[2] + padX, view[3] + padY], zoom);
      const atZoom = keep?.zoom ?? zoom;
      if (!force && !pending) {
        const hit = recent.find(bbox, atZoom, now, mode === "preview" ? DEBOUNCE_MS : 0);
        if (hit) {
          if (preview !== hit) draw(hit);
          if (mode === "preview") preview = hit;
          else {
            loaded = hit;
            preview = undefined;
          }
          return true;
        }
      }
      if (mode === "preview") return;
      preview = undefined;
      if (force || pending) recent.clear();
      void request(bbox, band, atZoom, now, keep);
    };

    const request = async (
      bbox: TrafficView["bbox"],
      band: number,
      atZoom: number,
      now: number,
      keep?: TrafficView,
    ) => {
      controller?.abort();
      // this request takes over from the retry, and sets the next one if it fails too
      clearTimeout(failure?.retry);
      failure = undefined;
      controller = new AbortController();
      const { signal } = controller;
      const asked = { bbox, band };
      pending = asked;
      // Traffic is optional: keep the last data of what failed, but tell the user it isn't
      // live. What's drawn is no longer one view's, so it can't be `loaded`.
      const fail = () => {
        loaded = undefined;
        recent.clear();
        // ± 25 %: the phones that lost the service together don't all come back together
        const pause = Math.min(RETRY_MS * 2 ** failures++, REFRESH_MS);
        const retry = setTimeout(() => refresh("force"), pause * (0.75 + Math.random() / 2));
        failure = { ...asked, retry };
        setFailed(true);
      };
      try {
        // Draw each layer as soon as its answer arrives. A closure shouldn't wait for all
        // the road shapes, and a slow reports request shouldn't hold up the traffic colours.
        const showFlow = async () => {
          if (atZoom < 8) {
            // At this scale the lines are hardly visible.
            update(FLOW_SOURCE, empty);
            decoded = undefined;
            return { shapesAt: now };
          }
          const [cachedShapes, cachedSpeeds] = await Promise.all([
            keep?.flow?.shapes ?? fetchFlowShapes(bbox, atZoom, signal),
            fetchFlowSpeeds(bbox, atZoom, signal),
          ]);
          if (signal.aborted) return { shapesAt: now };
          let shapes = cachedShapes;
          let speeds = cachedSpeeds;
          let shapesAt = keep?.shapesAt ?? now;
          // Don't unpack a restored grid just to compare identical speeds. Check
          // the actual source too: another request may have drawn only its roads.
          // An incomplete join (until = 0 below) still needs to retry the shapes.
          if (keep?.flow && shapes.until && keep.flow.speeds.text === speeds.text) {
            const source = map.getSource<GeoJSONSource>(FLOW_SOURCE);
            const current = source?.loaded() && packedFlow.get(source.serialize().data as FlowData);
            if (current && current.shapes === shapes.text && current.speeds === speeds.text)
              return { shapesAt, flow: { ...keep.flow, speeds } };
          }
          let live: FlowSpeedsResponse = JSON.parse(speeds.text);
          if (needsNewShapes(shapesOf(shapes), live)) {
            recent.clear();
            ({ shapes, speeds } = await refreshFlow(bbox, atZoom, speeds, signal));
            live = JSON.parse(speeds.text);
            shapesAt = now;
            // Still sites without a shape after revalidation? Draw what can be joined as usual,
            // but never restore an incomplete result on a later move.
            if (!signal.aborted && needsNewShapes(shapesOf(shapes), live)) shapes.until = 0;
          }
          if (signal.aborted) return { shapesAt };
          const data = joinFlow(shapesOf(shapes), live);
          const flow = { epoch: live.epoch, shapes, speeds, populated: data.features.length > 0 };
          packedFlow.set(data, { shapes: shapes.text, speeds: speeds.text });
          update(FLOW_SOURCE, data, shapes === keep?.flow?.shapes ? undefined : flow);
          return { shapesAt, flow };
        };
        const showEvents = async () => {
          const data =
            atZoom < EVENTS_MIN_ZOOM
              ? undefined
              : await fetchEvents(bbox, signal, atZoom, undefined, true);
          if (!signal.aborted) drawEvents(data);
          return data;
        };
        const [flow, events] = await Promise.allSettled([showFlow(), showEvents()]);
        if (signal.aborted) return; // a newer request replaces this one
        if (flow.status === "rejected" || events.status === "rejected") return fail();
        loaded = {
          bbox,
          band,
          zoom: atZoom,
          at: Date.now(),
          shapesAt: flow.value.shapesAt,
          ...(flow.value.flow ? { flow: flow.value.flow } : {}),
          ...(events.value ? { events: events.value } : {}),
        };
        recent.add(loaded);
        failures = 0;
        setFailed(false);
      } catch {
        if (!signal.aborted) fail();
      } finally {
        if (pending === asked) pending = undefined;
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      // On a reversal, put back a still-fresh view even if it won't last another debounce.
      const restored =
        !pending &&
        (preview || recent.canPreview(loaded, Date.now() + DEBOUNCE_MS)) &&
        refresh("preview");
      timer = setTimeout(() => {
        // A hit can finish before this timer fires. Don't fetch for a point halfway
        // through the next gesture. Its moveend will schedule the new view.
        if (restored && map.isMoving()) return;
        refresh("move");
      }, DEBOUNCE_MS);
    };
    // debounced first load: when a shared link fits the map to a route right after load, we
    // fetch for the fitted view instead of the whole default view
    schedule();
    // (while the service is down `retry` asks instead)
    const interval = setInterval(() => !failures && refresh("force"), REFRESH_MS);
    const onOnline = () => failures && refresh("force");
    window.addEventListener("online", onOnline);
    const onVisible = () => {
      if (document.hidden) return;
      if (!loaded || Date.now() - loaded.at >= REFRESH_MS) refresh("force");
      else if (preview) refresh("move");
    };
    document.addEventListener("visibilitychange", onVisible);
    map.on("moveend", schedule);
    refreshRef.current = () => refresh("force");

    let currentPopup: maplibregl.Popup | undefined;
    const openPopup = (at: maplibregl.LngLatLike, body: HTMLElement) => {
      // MapLibre still runs the old popup's close listener for this click.
      currentPopup?.remove();
      const popup = new gl.Popup({ closeButton: true, maxWidth: popupMaxWidth(320) });
      currentPopup = popup;
      keepPopupInView(popup, map);
      popup.setLngLat(at).setDOMContent(body).addTo(map);
      labelClose(popup);
      return popup;
    };
    // the layer has brief events (no texts): the popup loads the one clicked
    const onEventClick = (e: MapLayerMouseEvent) => {
      const picked = pickedReport.get(map);
      const f = e.features?.find((hit) => hit.properties.id === picked) ?? e.features?.[0];
      const id = f?.properties?.id;
      if (!f || typeof id !== "string") return;
      // the loaded report replaces what's inside `body`, not the popup's content: new content
      // would bring a new × and move focus into the popup, from wherever the user has gone
      // meanwhile ("/" to the search, typing: the blur would reset the field)
      const body = document.createElement("div");
      body.append(el("div", "traffic-popup muted", t("loading")));
      const at = (f.geometry as GeoJSON.Point).coordinates as [number, number];
      const popup = openPopup(at, body);
      const request = new AbortController();
      popup.on("close", () => request.abort());
      Promise.all([fetchEvent(id, request.signal), loadZones([at])])
        .then(([full, zoneAt]) => {
          if (request.signal.aborted) return;
          const p = full.properties;
          body.replaceChildren(
            eventPopup({ ...p, description: JSON.stringify(p.description ?? []) }, zoneAt(at)),
          );
          // taller now: MapLibre picks the side again (above or below the icon), or the report
          // would grow past the map's top edge
          popup.setLngLat(popup.getLngLat());
        })
        .catch((err: unknown) => {
          if ((err as Error).name === "AbortError" || request.signal.aborted) return;
          body.replaceChildren(el("div", "traffic-popup muted", t("trafficEventGone")));
          popup.setLngLat(popup.getLngLat());
        });
    };
    const onFlowClick = (e: MapLayerMouseEvent) => {
      const f = e.features?.[0];
      if (!f || dotAt(map, e.point)) return;
      openPopup(e.lngLat, flowPopup(f.properties));
    };
    map.on("click", "owm-events-icon", onEventClick);
    map.on("click", "owm-flow-line", onFlowClick);

    return () => {
      controller?.abort();
      clearTimeout(failure?.retry);
      window.removeEventListener("online", onOnline);
      clearTimeout(timer);
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      map.off("moveend", schedule);
      map.off("style.load", onStyle);
      map.off("click", "owm-events-icon", onEventClick);
      map.off("click", "owm-flow-line", onFlowClick);
      currentPopup?.remove();
      removeIcons();
    };
  }, [map]);

  useEffect(() => {
    if (!map) return;
    // switched on: fetch now (the first load at start is the debounced one, not this)
    if (visible && wasVisible.current === false) refreshRef.current();
    wasVisible.current = visible;
    const apply = () => {
      showSource(map, FLOW_SOURCE, visible && populated.current.has(FLOW_SOURCE));
      showSource(map, EVENTS_SOURCE, visible && populated.current.has(EVENTS_SOURCE));
    };
    apply();
    map.on("style.load", apply);
    return () => {
      map.off("style.load", apply);
    };
  }, [map, visible]);

  if (!visible || !failed) return null;
  return (
    <LayerLegend
      icon="traffic"
      title={t("layerTraffic")}
      state="failed"
      onRetry={() => refreshRef.current()}
      className="traffic-alert"
      alert
    />
  );
}
