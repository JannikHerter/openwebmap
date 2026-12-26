import type { ImagerySourcesResponse } from "@openwebmap/shared";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { IMAGERY_YEARS, useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { IMAGERY_FROM, IMAGERY_SOURCES } from "../map/style.ts";
import { useSky } from "../sky/table.ts";
import { useTraffic } from "../traffic/shown.ts";
import { Icon } from "./Icon.tsx";
import { LicensedText } from "./LicensedText.tsx";

/**
 * Layer picker: base map (map / aerial photos) and overlays. Opened from the "Map layers"
 * button in the map controls; a popover on desktop, a bottom sheet on mobile.
 */
export function LayersPanel({
  onClose,
  tilted,
  onToggle3d,
}: {
  onClose: () => void;
  tilted: boolean;
  onToggle3d: () => void;
}) {
  const [layers, setLayers] = useMapLayers();
  const traffic = useTraffic();
  // only a server with the tiles offers it
  const sky = typeof useSky(true) === "object";
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // on document, so it runs before (and stops) the place card's Escape on window
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (ref.current?.contains(target) || target?.closest(".layers-button")) return;
      onClose();
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, [onClose]);

  // keyboard users land in the picker, and back on its button when it closes (a layout
  // effect: its clean-up runs while the focus is still inside). On a phone the button is
  // hidden while the sheet is open: focus it once the closing render has shown it again
  useLayoutEffect(() => {
    const panel = ref.current;
    const opener = panel?.closest(".map-controls")?.querySelector<HTMLElement>(".layers-button");
    panel?.querySelector<HTMLElement>("button[aria-pressed]")?.focus({ preventScroll: true });
    return () => {
      if (!opener || !panel?.contains(document.activeElement)) return;
      // only if the focus was lost with the sheet (not when the effect merely runs again)
      queueMicrotask(() => {
        const active = document.activeElement;
        if (!active || active === document.body) opener.focus();
      });
    };
  }, []);

  const satellite = layers.base === "satellite";
  const toggles = [
    {
      id: "terrain",
      icon: "mountain",
      label: t("layerTerrain"),
      on: layers.terrain,
      toggle: () => setLayers({ terrain: !layers.terrain }),
    },
    {
      id: "radar",
      icon: "rain",
      label: t("layerRadar"),
      on: layers.radar,
      toggle: () => setLayers({ radar: !layers.radar }),
    },
    {
      id: "air",
      icon: "air",
      label: t("airQuality"),
      on: layers.air,
      toggle: () => setLayers({ air: !layers.air }),
    },
    ...(sky || layers.sky
      ? [
          {
            id: "sky",
            icon: "sun" as const,
            label: t("layerSky"),
            on: layers.sky,
            toggle: () => setLayers({ sky: !layers.sky }),
          },
        ]
      : []),
    {
      id: "warnings",
      icon: "warning",
      label: t("wxWarnings"),
      on: layers.warnings,
      toggle: () => setLayers({ warnings: !layers.warnings }),
    },
    {
      id: "contours",
      icon: "contours",
      label: t("layerContours"),
      on: layers.contours,
      toggle: () => setLayers({ contours: !layers.contours }),
    },
    {
      id: "traffic",
      icon: "traffic",
      label: t("layerTraffic"),
      on: traffic.on,
      toggle: () => traffic.show(!traffic.on),
    },
    { id: "3d", icon: "cube", label: t("layer3d"), on: tilted, toggle: onToggle3d },
    {
      id: "transit",
      icon: "transit",
      label: t("layerTransit"),
      on: layers.transit,
      toggle: () => setLayers({ transit: !layers.transit }),
    },
    {
      id: "hiking",
      icon: "hiking",
      label: t("layerHiking"),
      on: layers.hiking,
      toggle: () => setLayers({ hiking: !layers.hiking }),
    },
    {
      id: "cycling",
      icon: "bike",
      label: t("layerCycling"),
      on: layers.cycling,
      toggle: () => setLayers({ cycling: !layers.cycling }),
    },
    {
      id: "street-photos",
      icon: "camera",
      label: t("layerStreetPhotos"),
      on: layers.streetPhotos,
      toggle: () => setLayers({ streetPhotos: !layers.streetPhotos }),
    },
    {
      id: "indoor",
      icon: "indoor",
      label: t("layerIndoor"),
      on: layers.indoor,
      toggle: () => setLayers({ indoor: !layers.indoor }),
    },
    {
      id: "globe",
      icon: "globe",
      label: t("layerGlobe"),
      on: layers.globe,
      toggle: () => setLayers({ globe: !layers.globe }),
    },
  ];

  return (
    <div ref={ref} className="layers-panel" role="dialog" aria-label={t("layers")}>
      <div className="layers-head">
        <h2>{t("layers")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("close")}
          title={t("close")}
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      <h3 className="layers-title">{t("layersBase")}</h3>
      <div className="layers-base">
        {(["map", "satellite"] as const).map((base) => (
          <button
            key={base}
            type="button"
            className={`layer-tile layer-${base}`}
            aria-pressed={layers.base === base}
            onClick={() => setLayers({ base })}
          >
            <span className="layer-thumb">
              <LayerSample aerial={base === "satellite"} />
              <Icon name={base} size={18} />
            </span>
            {base === "map" ? t("layerMap") : t("layerSatellite")}
          </button>
        ))}
      </div>
      {satellite ? <p className="layers-note">{t("imageryNote")}</p> : null}
      {satellite ? (
        <label className="select-row layers-year">
          {t("imageryYear")}
          <select
            value={layers.imageryYear}
            onChange={(e) => setLayers({ imageryYear: Number(e.target.value) })}
          >
            <option value={0}>{t("imageryCurrent")}</option>
            {IMAGERY_YEARS.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <h3 className="layers-title">{t("layersOverlays")}</h3>
      <div className="layers-overlays">
        {toggles.map((o) => (
          <button
            key={o.id}
            type="button"
            className="layer-toggle"
            aria-pressed={o.on}
            onClick={o.toggle}
          >
            <span className="layer-thumb">
              <Icon name={o.icon} size={20} />
            </span>
            <span className="layer-label">{o.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** A schematic preview, even offline or outside the imagery coverage. */
function LayerSample({ aerial }: { aerial: boolean }) {
  return (
    <svg
      className="layer-sample"
      viewBox="0 0 160 60"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <path fill={aerial ? "#767856" : "#e4e6df"} d="M0 0h160v60H0z" />
      <path fill={aerial ? "#53643d" : "#c2e6bf"} d="M0 0h55L34 34 0 25zM112 60l16-40 32-8v48z" />
      <path fill={aerial ? "#9a865e" : "#f4e9d8"} d="M72 2l12 29 44-12-7-19zM0 31l33 9-7 20H0z" />
      <g fill="none">
        <path
          stroke={aerial ? "#344f54" : "#84cce9"}
          strokeWidth="13"
          d="M-5 52Q33 74 62 28T115 8T165 19"
        />
        <path
          stroke={aerial ? "#c0b79a" : "#fff"}
          strokeWidth="3"
          d="M15 66 40-5M55-4 30 65M-4 26l50 13M-4 8l55 15M96 62l37-66M82 34l80 20M120 45l12-22 32 6"
        />
        <path
          stroke={aerial ? "#e5d7b8" : "#e4b85e"}
          strokeWidth="6"
          d="M-5 15Q30 46 79 30T165 40"
        />
        <path
          stroke={aerial ? "#a99f89" : "#ffeaac"}
          strokeWidth="4"
          d="M-5 15Q30 46 79 30T165 40"
        />
      </g>
    </svg>
  );
}

/** How often the credit line asks again after a failed request, before the next move. */
const CREDIT_RETRIES = 5;

/**
 * "Imagery: …" credit line for the aerial photos in view (several publishers ask for a
 * visible source note). The list comes from the places service, which knows the coverage.
 */
export function ImageryCredit() {
  const map = useMap();
  const [layers] = useMapLayers();
  // a note ("zoom in", "none here"), or the attribution lines of the publishers in view; null: the
  // service doesn't say whose photos they are
  const [text, setText] = useState<string | string[] | null>();
  const satellite = layers.base === "satellite";
  const globe = layers.globe;
  // Also while someone's live location is watched (ADR 0009): the aerial tiles of the view come
  // from the places service as well, at a finer grid than this rounded box, so asking for their
  // publishers tells it nothing new, and the licences want them named.

  useEffect(() => {
    if (!map || !satellite) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    // failed requests in a row for this view (a dropped connection, a busy service)
    let failures = 0;
    const update = (delay = 300) => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const zoom = map.getZoom();
        controller?.abort();
        // no aerial tiles this far out: nothing to credit, and no area to name to the service
        if (zoom < IMAGERY_FROM) {
          setText(t("imageryZoomIn"));
          return;
        }
        const b = map.getBounds();
        const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
          .map((v) => v.toFixed(2))
          .join(",");
        controller = new AbortController();
        try {
          // pitched or on the globe, the map mixes tile zooms (places' sourcesInView); MapLibre's
          // globe is flat from zoom 12 on
          const tilted = map.getPitch() > 0 || (globe && zoom < 12);
          const res = await fetch(
            `/api/places/v1/imagery/sources?bbox=${bbox}&zoom=${Math.floor(zoom)}${tilted ? "&tilted=1" : ""}`,
            { signal: withTimeout(controller.signal) },
          );
          if (!res.ok) throw new Error(String(res.status));
          const body = (await res.json()) as ImagerySourcesResponse;
          if (zoom < body.minZoom) setText(t("imageryZoomIn"));
          // not every state publishes its aerial photos openly (docs/data-sources/imagery.md)
          else if (!body.sources.length) setText(t("imageryNoneHere"));
          else setText(body.sources.map((s) => s.attribution));
          failures = 0;
        } catch (err) {
          if ((err as Error).name === "AbortError") return;
          setText(null);
          // the publishers' licences ask for the credit: don't wait for the next move to try
          // again (2, 4, … 32 s)
          if (failures < CREDIT_RETRIES) update(2_000 * 2 ** failures++);
        }
      }, delay);
    };
    const moved = () => {
      failures = 0;
      update();
    };
    moved();
    map.on("moveend", moved);
    return () => {
      clearTimeout(timer);
      controller?.abort();
      map.off("moveend", moved);
    };
  }, [map, satellite, globe]);

  if (!satellite || text === undefined) return null;
  // a general line until a request works. No live region: it comes and goes with the connection
  if (text === null)
    return (
      <div className="imagery-credit">
        <LicensedText text={t("imageryCreditUnknown")} href={IMAGERY_SOURCES} />
      </div>
    );
  if (typeof text === "string") return <div className="imagery-credit">{text}</div>;
  // the licence names in the publishers' lines link to the licences (CC BY, dl-de ask for it)
  return (
    <div className="imagery-credit">
      {t("imageryCredit")}:{" "}
      {text.map((attribution, i) => (
        <Fragment key={attribution}>
          {i > 0 ? " · " : null}
          <LicensedText text={attribution} />
        </Fragment>
      ))}
    </div>
  );
}
