import type { ImagerySourcesResponse } from "@openwebmap/shared";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { IMAGERY_YEARS, useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import {
  GROUND_FROM,
  GROUND_LAYER,
  IMAGERY_FROM,
  IMAGERY_SOURCES,
  imageryPublishers,
} from "../map/style.ts";
import { hasSignChecks } from "../signs/available.ts";
import { useSky } from "../sky/table.ts";
import { useTraffic } from "../traffic/shown.ts";
import { Icon } from "./Icon.tsx";
import { LicensedText } from "./LicensedText.tsx";
import { observeImageryCredit } from "./layout.ts";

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

  const [signs, setSigns] = useState(layers.speedSigns);
  useEffect(() => {
    let open = true;
    void hasSignChecks().then((has) => {
      if (open && has) setSigns(true);
    });
    return () => {
      open = false;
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
    // (one at a time: each colours the whole map)
    ...(["temperature", "wind"] as const).map((field) => ({
      id: field,
      icon: field === "wind" ? ("wind" as const) : ("thermometer" as const),
      label: t(field === "wind" ? "layerWind" : "layerTemperature"),
      on: layers[field],
      toggle: () => setLayers({ temperature: false, wind: false, [field]: !layers[field] }),
    })),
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
    ...(signs
      ? [
          {
            id: "speed-signs",
            icon: "speed-sign",
            label: t("layerSpeedSigns"),
            on: layers.speedSigns,
            toggle: () => setLayers({ speedSigns: !layers.speedSigns }),
          },
        ]
      : []),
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
              <Icon name={base} size={22} />
            </span>
            {base === "map" ? t("layerMap") : t("layerSatellite")}
          </button>
        ))}
      </div>
      {satellite ? <p className="layers-note">{t("imageryZoomLevels")}</p> : null}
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
  const [ground, setGround] = useState(false);
  useEffect(() => {
    if (!map) return;
    const active = () => setGround(map.getZoom() >= GROUND_FROM && !!map.getLayer(GROUND_LAYER));
    active();
    map.on("styledata", active);
    map.on("zoomend", active);
    return () => {
      map.off("styledata", active);
      map.off("zoomend", active);
    };
  }, [map]);
  // Also while someone's live location is watched (ADR 0009): the aerial tiles of the view come
  // from the places service as well, at a finer grid than this rounded box, so asking for their
  // publishers tells it nothing new, and the licences want them named.

  useEffect(() => {
    if (!map || (!satellite && !ground)) return;
    setText(undefined);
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
        controller = new AbortController();
        try {
          // pitched or on the globe, the map mixes tile zooms (places' sourcesInView); MapLibre's
          // globe is flat from zoom 12 on
          const tilted = map.getPitch() > 0 || (globe && zoom < 12);
          const res = await fetch(imageryPublishers(map, !satellite, tilted), {
            signal: withTimeout(controller.signal),
          });
          if (!res.ok) throw new Error(String(res.status));
          const body = (await res.json()) as ImagerySourcesResponse;
          if (zoom < body.minZoom) setText(t("imageryZoomIn"));
          // not every state publishes its aerial photos openly (docs/data-sources/imagery.md)
          else if (!body.sources.length) setText(satellite ? t("imageryNoneHere") : undefined);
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
  }, [map, satellite, globe, ground]);

  if ((!satellite && !ground) || text === undefined) return null;
  return (
    <div className="imagery-credit" ref={observeImageryCredit}>
      {imageryNote(text)}
    </div>
  );
}

function imageryNote(text: string | string[] | null) {
  // a general line until a request works. No live region: it comes and goes with the connection
  if (text === null)
    return <LicensedText text={t("imageryCreditUnknown")} href={IMAGERY_SOURCES} />;
  if (typeof text === "string") return text;
  // the licence names in the publishers' lines link to the licences (CC BY, dl-de ask for it)
  return (
    <>
      {t("imageryCredit")}:{" "}
      {text.map((attribution, i) => (
        <Fragment key={attribution}>
          {i > 0 ? " · " : null}
          <LicensedText text={attribution} />
        </Fragment>
      ))}
    </>
  );
}
