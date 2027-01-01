import type * as maplibregl from "maplibre-gl";
import type { ExpressionSpecification } from "maplibre-gl";
import { useEffect, useMemo, useState } from "react";
import { formatDateTimeAt } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useDark } from "../lib/theme.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useDrawnState } from "../map/layerState.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { LABELS_START_LAYER } from "../map/style.ts";
import { useAppState } from "../state.tsx";
import { useTraffic } from "../traffic/shown.ts";
import { LayerLegend, type LayerState } from "../ui/LayerLegend.tsx";
import { LegendKey } from "../ui/LegendKey.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { creditIn, inLeaf, SKY_ZOOM } from "./sky.ts";
import { type Hidden, hiddenAt } from "./sun.ts";
import "./skyLayer.css";
import { askForSky, useSky } from "./table.ts";

const SOURCE = "owm-sky";
const MIDDLE = "owm-sky-middle";
const SIDES = "owm-sky-sides";
/** What says whether any street in view has a line. */
const LINES = { source: SOURCE, layers: [MIDDLE, SIDES], from: SKY_ZOOM };
const STEP_MS = 15 * 60_000;
const STEPS = 48 * 4;

/** Checked for colour blindness against both maps; the legend names each one next to its colour. */
const COLORS = {
  light: { sun: "#e08a00", tree: "#3f8f5f", shade: "#4a5fc1" },
  dark: { sun: "#c98a00", tree: "#1f7a4a", shade: "#7386ea" },
};
const LEGEND = [
  ["sun", "skySun"],
  ["tree", "skyTree"],
  ["shade", "skyShade"],
] as const;

/** Each stretch's colour, from its kinds of sky: solid things (`c`), and with trees (`t`). */
function colorOf(hidden: Hidden, dark: boolean): ExpressionSpecification {
  const colors = COLORS[dark ? "dark" : "light"];
  const hides = (kind: string, table: boolean[]) => ["at", ["get", kind], ["literal", table]];
  return [
    "case",
    hides("c", hidden.solid),
    colors.shade,
    hides("t", hidden.trees),
    colors.tree,
    colors.sun,
  ] as never;
}

function addLayers(map: maplibregl.Map, tiles: string) {
  if (map.getSource(SOURCE)) return;
  map.addSource(SOURCE, {
    type: "vector",
    url: `pmtiles://${window.location.origin}${tiles}`,
    attribution: `© <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>`,
  });
  // under a route and the live traffic, whichever was there first, and under the labels
  const before = map
    .getLayersOrder()
    .find((id) => id === LABELS_START_LAYER || /^owm-(route|flow|events)/.test(id));
  const common = {
    type: "line" as const,
    source: SOURCE,
    "source-layer": "sky",
    metadata: { "owm:below-labels": true },
  };
  // one line per street, and from zoom 16 one for each pavement (`s`, where the street has two)
  map.addLayer(
    {
      ...common,
      id: MIDDLE,
      minzoom: SKY_ZOOM,
      filter: [
        "step",
        ["zoom"],
        ["!", ["has", "s"]],
        16,
        ["!", ["any", ["has", "s"], ["has", "m"]]],
      ],
      paint: { "line-width": ["interpolate", ["linear"], ["zoom"], 14, 1.6, 16, 3.5, 19, 7] },
    },
    before,
  );
  map.addLayer(
    {
      ...common,
      id: SIDES,
      minzoom: 16,
      filter: ["has", "s"],
      paint: {
        "line-width": ["interpolate", ["linear"], ["zoom"], 16, 2.5, 19, 7],
        // 5.5 m to the side, at 50° north
        "line-offset": [
          "interpolate",
          ["exponential", 2],
          ["zoom"],
          16,
          ["*", ["get", "s"], 7],
          20,
          ["*", ["get", "s"], 112],
        ],
      },
    },
    before,
  );
}

/**
 * Which stretches of street are in the sun, now and in the next 48 hours, each pavement for
 * itself. Worked out here from the tiles, so the server sees
 * which map tiles are loaded, as for the map itself, but not for which time.
 *
 * It is the sun of a sky without clouds, and says so. A street without a line has no data: it is
 * never drawn as if it were sunny or shady.
 */
export function SkyLayer() {
  const map = useMap();
  const [layers] = useMapLayers();
  // (not while navigating: the turn and the warnings need the room of the card)
  const { view: page } = useAppState();
  const on = layers.sky && page !== "navigating";
  const sky = useSky(on);
  const table = typeof sky === "object" ? sky : undefined;
  const dark = useDark() || layers.base === "satellite";
  const [now, setNow] = useState(() => Math.floor(Date.now() / STEP_MS) * STEP_MS);
  const [step, setStep] = useState(0);
  const [view, setView] = useState<{
    center: LngLat;
    zoom: number;
    /** Whose heights are in view: nobody's is empty, undefined is not known yet. */
    credit: string | undefined;
  }>();
  const zoneAt = useZoneAt();
  const { hiddenBySky } = useTraffic();
  const time = now + step * STEP_MS;

  // the slider starts now, also in a tab left open
  useEffect(() => {
    if (!on) return;
    const update = () => setNow(Math.floor(Date.now() / STEP_MS) * STEP_MS);
    update();
    const timer = setInterval(update, 60_000);
    return () => clearInterval(timer);
  }, [on]);

  useEffect(() => {
    if (!map || !on) return;
    const update = () => {
      const { lng, lat } = map.getCenter();
      // to a tenth of a degree: the sun is the same there, and the colours stay as they are
      setView((was) => {
        const center: LngLat = [Math.round(lng * 10) / 10, Math.round(lat * 10) / 10];
        const zoom = map.getZoom();
        // (the whole view: tilted, it reaches much further than the centre says)
        const box = map.getBounds();
        const credit =
          table && creditIn(table, [box.getWest(), box.getSouth(), box.getEast(), box.getNorth()]);
        const same = was && was.center.join() === center.join() && was.credit === credit;
        if (same && was.zoom >= SKY_ZOOM === zoom >= SKY_ZOOM) return was;
        return { center, zoom, credit };
      });
    };
    update();
    map.on("moveend", update);
    return () => {
      map.off("moveend", update);
    };
  }, [map, on, table]);

  const center = view?.center;
  const hidden = useMemo(
    () => (table && center ? hiddenAt(table, time, center) : undefined),
    [table, time, center],
  );

  // the lines (again after a style swap, e.g. light ↔ dark)
  useEffect(() => {
    if (!map || !on || !table) return;
    const draw = () => {
      addLayers(map, table.tiles);
      for (const id of [MIDDLE, SIDES]) {
        // after sunset there is neither sun nor shade
        map.setLayoutProperty(id, "visibility", hidden ? "visible" : "none");
        if (hidden) map.setPaintProperty(id, "line-color", colorOf(hidden, dark));
      }
    };
    draw();
    map.on("style.load", draw);
    return () => {
      map.off("style.load", draw);
    };
  }, [map, on, table, hidden, dark]);

  // whether any street here has a line: the bounds are a rectangle, with places the data leaves out
  const [lines, retry] = useDrawnState(map, LINES, Boolean(on && table && hidden));

  useEffect(() => {
    if (!map || on) return;
    for (const id of [MIDDLE, SIDES]) if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(SOURCE)) map.removeSource(SOURCE);
  }, [map, on]);

  if (!on) return null;
  const credit = view?.credit;
  // further out no street is drawn, and half of Germany would be a long list
  const credited = credit && view.zoom >= SKY_ZOOM;
  const state: LayerState | undefined =
    sky === "failed"
      ? "failed"
      : sky === "none" || credit === ""
        ? "notHere"
        : !table || !view
          ? "loading"
          : view.zoom < SKY_ZOOM
            ? "zoom"
            : !hidden
              ? undefined // after sunset, which the card says itself
              : lines === "empty"
                ? "notHere"
                : lines;
  const label = step && center ? formatDateTimeAt(time, zoneAt(center)) : t("radarNow");
  const colors = COLORS[dark ? "dark" : "light"];
  // no `id`: folded it would hide the credit of the heights, and why the live traffic is gone
  return (
    <LayerLegend
      icon="sun"
      title={t("layerSky")}
      state={state}
      onRetry={table ? retry : askForSky}
      note={
        table && (hiddenBySky || credited) ? (
          <p className="air-note">
            {hiddenBySky ? `${t("skyTraffic")} ` : null}
            {credited ? (
              <>
                {t("skyNote")} <LicensedText text={credit} />
              </>
            ) : null}
          </p>
        ) : null
      }
    >
      {table && view ? (
        <>
          <div className="sky-time">
            <input
              type="range"
              min={0}
              max={STEPS}
              value={step}
              aria-label={t("skyTime")}
              aria-valuetext={label}
              onChange={(event) => setStep(Number(event.target.value))}
            />
            <span className="radar-time">{label}</span>
          </div>
          {hidden ? (
            <LegendKey
              items={LEGEND.map(([kind, name]) => ({
                label: name === "skyTree" && inLeaf(time) ? "skyTreeLeaf" : name,
                swatch: { line: [colors[kind]], width: 5 },
              }))}
            />
          ) : (
            <p className="air-note" role="status">
              {t("skyNight")}
            </p>
          )}
        </>
      ) : null}
    </LayerLegend>
  );
}
