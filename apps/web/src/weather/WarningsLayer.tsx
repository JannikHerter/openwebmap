import type { WarningGap, WarningsMapResponse, WeatherWarning } from "@openwebmap/shared";
import { licenseUrl } from "@openwebmap/shared/licenses";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatAgo } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, type MessageKey, t } from "../lib/i18n.ts";
import { useCountryAt } from "../lib/region.ts";
import { isDark } from "../lib/theme.ts";
import { useZoneAt } from "../lib/zone.ts";
import { gl } from "../map/gl.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { keepPopupInView, popupMaxWidth } from "../map/popupFit.ts";
import { LABELS_START_LAYER } from "../map/style.ts";
import { countryName } from "../search/photon.ts";
import { useAppState } from "../state.tsx";
import { useSettledView } from "../ui/AreaCard.tsx";
import { LayerLegend, type LayerState, LegendScale } from "../ui/LayerLegend.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import {
  fetchWarningAreas,
  SourceCredits,
  WARNING_SOURCES,
  WarningDetails,
} from "./WeatherWarnings.tsx";
import {
  gapsGeoJson,
  hatch,
  lookAt,
  oldSince,
  readWarnings,
  type Span,
  spansAt,
  WARNING_COLORS,
  type WarningsData,
  warningsAt,
  warningsGeoJson,
} from "./warningsMap.ts";
import { onTapWarnings } from "./warningsTap.ts";
import "./warningsLayer.css";

const SOURCE = "owm-warnings";
const GAPS = "owm-warnings-gaps";
/** The area as published, of the warnings that were tapped. */
const EXACT = "owm-warnings-exact";
const AREAS = "owm-warnings-areas";
const EDGES = "owm-warnings-edges";
/**
 * MeteoAlarm's terms: at most ten minutes from its feeds to the user, five on average. The server
 * asks every four, and its answer may be a minute old.
 */
const REFRESH_MS = 4 * 60_000;

const METEOALARM = "www.meteoalarm.org";
const LEVELS: MessageKey[] = ["wxMapModerate", "wxMapSevere", "wxMapExtreme"];

function attribution(): string {
  const link = (url: string, text: string) =>
    `<a href="${url}" target="_blank" rel="noopener">${text}</a>`;
  const cc = link(licenseUrl("CC BY 4.0") ?? "", "CC BY 4.0");
  return `${t("wxWarnings")}: Deutscher Wetterdienst (${cc}), KNMI (${cc}), GeoSphere Austria (${cc}), MeteoLux (CC0), Fuente: AEMET, FMI (${cc}), ANM (${cc}), ${link(licenseUrl("DHMZ") ?? "", "DHMZ")} (${link(licenseUrl("Otvorena dozvola") ?? "", "Otvorena dozvola")}), ${link(licenseUrl(METEOALARM) ?? "", "EUMETNET – MeteoAlarm")}`;
}

/** Under the other layers over the whole map and the labels, in whatever order they came. */
function addLayers(map: MapLibreMap) {
  if (map.getSource(SOURCE)) return;
  const empty = { type: "FeatureCollection" as const, features: [] };
  map.addSource(GAPS, { type: "geojson", data: empty });
  map.addSource(SOURCE, { type: "geojson", data: empty, attribution: attribution() });
  map.addSource(EXACT, { type: "geojson", data: empty });
  if (!map.hasImage(GAPS)) map.addImage(GAPS, hatch(), { pixelRatio: 2 });
  const before = [
    "owm-radar-around",
    "owm-radar",
    "owm-air-stations",
    "owm-sky-middle",
    LABELS_START_LAYER,
  ].find((id) => map.getLayer(id));
  const metadata = { "owm:below-labels": true };
  const color = [
    "match",
    ["get", "level"],
    ...WARNING_COLORS.slice(1).flatMap((c, i) => [i + 1, c]),
    WARNING_COLORS[0],
  ] as never;
  map.addLayer(
    { id: GAPS, type: "fill", source: GAPS, metadata, paint: { "fill-pattern": GAPS } },
    before,
  );
  map.addLayer(
    {
      id: AREAS,
      type: "fill",
      source: SOURCE,
      metadata,
      paint: { "fill-color": color, "fill-opacity": 0.35 },
    },
    before,
  );
  map.addLayer(
    {
      id: EDGES,
      type: "line",
      source: SOURCE,
      metadata,
      paint: {
        "line-color": color,
        // (the more severe, the wider: not by colour alone)
        "line-width": ["interpolate", ["linear"], ["get", "level"], 0, 1, 2, 3],
      },
    },
    before,
  );
  map.addLayer(
    {
      id: EXACT,
      type: "line",
      source: EXACT,
      metadata,
      paint: { "line-width": 2, "line-dasharray": [2, 1] },
    },
    before,
  );
}

function removeLayers(map: MapLibreMap) {
  for (const id of [EXACT, EDGES, AREAS, GAPS]) if (map.getLayer(id)) map.removeLayer(id);
  for (const id of [EXACT, SOURCE, GAPS]) if (map.getSource(id)) map.removeSource(id);
}

/** The answer while the layer is on, asked for again every few minutes, and when it was read. */
function useWarnings(on: boolean) {
  const [data, setData] = useState<{ read: WarningsData; at: number }>();
  const [failed, setFailed] = useState(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const asked = useRef(0);
  const load = useCallback(() => {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    asked.current = Date.now();
    setFailed(false);
    fetch(`/api/places/v1/warnings/map?sources=${WARNING_SOURCES}&coast=1`, {
      signal: withTimeout(c.signal),
    })
      .then((r) => {
        if (!r.ok) throw new Error(`warnings: HTTP ${r.status}`);
        return r.json() as Promise<WarningsMapResponse>;
      })
      .then((answer) => setData({ read: readWarnings(answer), at: Date.now() }))
      .catch((err: unknown) => {
        if (!c.signal.aborted && (err as Error).name !== "AbortError") setFailed(true);
      });
  }, []);
  // the clock of "now", and of what is out of date
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    load();
    const tick = () => {
      if (document.hidden) return;
      setNow(Date.now());
      if (Date.now() - asked.current >= REFRESH_MS) load();
    };
    setNow(Date.now());
    const timer = setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      controller.current?.abort();
    };
  }, [on, load]);
  return { data, failed, now, load };
}

/** "Now", "Today", "Tomorrow", "Sunday". */
function spanName(index: number, span: Span): string {
  if (index === 0) return t("radarNow");
  const name =
    index < 3
      ? new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(index - 1, "day")
      : new Date(span.from).toLocaleDateString(locale, { weekday: "long" });
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

const GAP_TEXTS: Record<WarningGap["why"], MessageKey> = {
  none: "wxGapNone",
  areas: "wxGapAreas",
  old: "wxGapOld",
  coast: "wxGapCoast",
};

/** "Spain, Finland, Poland, Latvia +2" */
function namesOf(gaps: WarningGap[]): string {
  const names = [...new Set(gaps.map((g) => countryName(g.country) ?? g.country))];
  return names.slice(0, 4).join(", ") + (names.length > 4 ? ` +${names.length - 4}` : "");
}

/** What a tap found: the warnings there, or why none can be shown. */
interface Tapped {
  /** Counts the taps: two at one spot are two popups. */
  id: number;
  at: LngLat;
  warnings: WeatherWarning[];
  gap: WarningGap | undefined;
  /** The place's card tells it all: only the exact areas are drawn. */
  pinId: string | undefined;
  /** The texts couldn't be loaded. */
  failed?: boolean;
}

/**
 * Weather warnings as areas in the colour of their severity, for now or one of the next days.
 * Countries whose warnings we can't show are hatched, and named in the legend, which also says
 * where some for the coast or the sea are missing: an empty map must not look like "no warning" (docs/data-sources/weather.md#on-the-map).
 */
export function WarningsLayer() {
  const map = useMap();
  const [layers] = useMapLayers();
  // (a route has its own warnings, and the road should stay clear)
  const { view: panel, place, resolvedFrom } = useAppState();
  const on = layers.warnings && panel !== "navigating";
  const { data, failed, now, load } = useWarnings(on);
  const [picked, setPicked] = useState(0);
  const spans = spansAt(now);
  const span = spans[picked] as Span;
  const [tapped, setTapped] = useState<Tapped>();
  const taps = useRef(0);

  // the map's layers (again after a style swap, e.g. light ↔ dark)
  useEffect(() => {
    if (!map || !on) return;
    const areas = warningsGeoJson(data?.read);
    const gaps = gapsGeoJson(data?.read);
    const add = () => {
      addLayers(map);
      map.getSource<GeoJSONSource>(SOURCE)?.setData(areas);
      map.getSource<GeoJSONSource>(GAPS)?.setData(gaps);
    };
    add();
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
    };
  }, [map, on, data]);

  // the chosen time
  const { from, to } = span;
  // biome-ignore lint/correctness/useExhaustiveDependencies: new data can bring new layers
  useEffect(() => {
    if (!map || !on) return;
    const filter = () => {
      for (const id of [AREAS, EDGES])
        if (map.getLayer(id))
          map.setFilter(id, ["all", ["<", ["get", "from"], to], [">", ["get", "to"], from]]);
    };
    filter();
    map.on("style.load", filter);
    return () => {
      map.off("style.load", filter);
    };
  }, [map, on, data, from, to]);

  useEffect(() => {
    if (map && !on) removeLayers(map);
  }, [map, on]);

  // a tap that nothing else takes: the warnings there
  const latest = useRef({ data, span });
  latest.current = { data, span };
  useEffect(() => {
    if (!on) return;
    const stop = onTapWarnings((at, pinId) => {
      const { data, span } = latest.current;
      if (!data) return;
      const found = warningsAt(data.read, at, span);
      setTapped(
        found.warnings.length || (found.gap && !pinId)
          ? // (their texts follow)
            {
              id: ++taps.current,
              at,
              gap: found.gap,
              pinId,
              warnings: found.warnings.map((w) => ({ ...w, headline: "" })),
            }
          : undefined,
      );
    });
    return () => {
      stop();
      setTapped(undefined);
    };
  }, [on]);

  // A pin can turn into its house after the address lookup. It is still the same card.
  if (
    tapped?.pinId &&
    (panel !== "place" || (place?.id !== tapped.pinId && resolvedFrom !== tapped.pinId))
  )
    setTapped(undefined);

  const view = useSettledView(map, on);
  const countryAt = useCountryAt(on);
  if (!on) return null;
  const known = Boolean(view && countryAt?.(view.center));
  const seen = data && view ? lookAt(data.read, view, span, known) : undefined;
  const since = data && oldSince(data.read.checked, data.at, now);
  const state: LayerState | undefined = !data
    ? failed
      ? "failed"
      : "loading"
    : since
      ? { old: new Date(since).toISOString() }
      : seen?.state;
  return (
    <>
      {/* (a tap's popup says it all itself, and needs the room) */}
      {tapped && !tapped.pinId ? null : (
        <LayerLegend
          id="warnings"
          icon="warning"
          title={t("wxWarnings")}
          state={state}
          onRetry={load}
          className="warnings-legend"
          // (in every state: it has the times to choose from)
          note={
            state === "failed" ? undefined : (
              <>
                <fieldset className="warnings-times">
                  <legend className="visually-hidden">{t("wxMapTime")}</legend>
                  {spans.map((s, i) => (
                    <button
                      // biome-ignore lint/suspicious/noArrayIndexKey: always the same four
                      key={i}
                      type="button"
                      aria-pressed={i === picked}
                      onClick={() => {
                        if (i !== picked) setTapped(undefined);
                        setPicked(i);
                      }}
                    >
                      {spanName(i, s)}
                    </button>
                  ))}
                </fieldset>
                <LegendScale
                  label={t("wxMapLevels")}
                  colors={[...WARNING_COLORS, "var(--hatch)"]}
                  steps={[...LEVELS, "wxMapNone" as const].map((key) => t(key))}
                />
                {seen?.gaps.length ? (
                  <p className="air-note">{t("wxMapGaps", { countries: namesOf(seen.gaps) })}</p>
                ) : null}
                {seen?.coast.length ? (
                  <p className="air-note">{t("wxMapCoast", { countries: namesOf(seen.coast) })}</p>
                ) : null}
                <p className="air-note">{t("wxMapNote")}</p>
                <details className="warnings-sources">
                  <summary>{t("wxMapSources")}</summary>
                  <SourceCredits
                    sources={[
                      ...(Object.keys(data?.read.checked ?? {}) as WeatherWarning["source"][]),
                      // A stale feed can still have warnings on the map.
                      ...(data?.read.warnings.map((w) => w.warning.source) ?? []),
                    ]}
                    note={(source) => {
                      const at = data?.read.checked[source];
                      return at ? ` · ${t("wxMapChecked", { ago: formatAgo(at, now) })}` : "";
                    }}
                  />
                </details>
              </>
            )
          }
        />
      )}
      {map && tapped ? (
        <WarningsPopup key={tapped.id} map={map} tapped={tapped} onChange={setTapped} />
      ) : null}
    </>
  );
}

/** The warnings at a tap, with their texts, and their areas as published drawn on the map. */
function WarningsPopup({
  map,
  tapped,
  onChange,
}: {
  map: MapLibreMap;
  tapped: Tapped;
  onChange: (change: (now: Tapped | undefined) => Tapped | undefined) => void;
}) {
  const root = useMemo(() => document.createElement("div"), []);
  const zone = useZoneAt()(tapped.at);
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once for each tap (its key)
  useEffect(() => {
    const popup = new gl.Popup({ closeButton: true, maxWidth: popupMaxWidth(320) });
    if (!tapped.pinId) {
      keepPopupInView(popup, map);
      popup.setLngLat(tapped.at).setDOMContent(root).addTo(map);
    }
    // (a tap elsewhere closes it when the next one is there already)
    const change = (next: Partial<Tapped> | undefined) =>
      onChange((now) => (now?.id === tapped.id ? next && { ...now, ...next } : now));
    const closed = () => change(undefined);
    popup.on("close", closed);
    const draw = (areas: LngLat[][][][]) => {
      if (!map.getLayer(EXACT)) return;
      map.setPaintProperty(EXACT, "line-color", isDark() ? "#f9fafb" : "#1f2937");
      map.getSource<GeoJSONSource>(EXACT)?.setData({
        type: "FeatureCollection",
        features: areas.map((coordinates) => ({
          type: "Feature",
          geometry: { type: "MultiPolygon", coordinates },
          properties: {},
        })),
      });
    };
    const controller = new AbortController();
    if (tapped.warnings.length)
      fetchWarningAreas(
        tapped.warnings.map((w) => w.id),
        controller.signal,
      )
        .then(({ warnings, areas }) => {
          if (controller.signal.aborted) return;
          // (none: they ended a moment ago)
          if (warnings.length) change({ warnings });
          draw(areas);
        })
        .catch(() => !controller.signal.aborted && change({ failed: true }));
    return () => {
      controller.abort();
      popup.off("close", closed);
      popup.remove();
      draw([]);
    };
  }, []);

  const { warnings, gap, failed } = tapped;
  return createPortal(
    <section className="warnings-popup" aria-label={t("wxWarnings")}>
      {warnings.map((w) => (
        <WarningDetails key={w.id} warning={w} timeZone={zone} />
      ))}
      {failed ? <p className="muted">{t("wxMapTextsFailed")}</p> : null}
      {gap ? (
        <p>
          {t(GAP_TEXTS[gap.why], { country: countryName(gap.country) ?? gap.country })}{" "}
          {gap.why === "coast" ? null : t("wxGapNote")}
          {gap.why === "none" ? null : <LicensedText text={` ${METEOALARM}`} />}
        </p>
      ) : null}
    </section>,
    root,
  );
}
