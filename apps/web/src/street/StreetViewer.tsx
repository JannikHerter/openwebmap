import type { StreetPicture, StreetPictureRef, StreetPictureResponse } from "@openwebmap/shared";
import type * as maplibregl from "maplibre-gl";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDistances } from "../lib/DistanceSettings.tsx";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, type MessageKey, t } from "../lib/i18n.ts";
import { lazyNamed } from "../lib/lazy.ts";
import { gl } from "../map/gl.ts";
import { useMap } from "../map/MapView.tsx";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { mapPadding, SheetExpanded } from "../ui/layout.ts";
import { mayFetchAhead, PictureAhead } from "./ahead.ts";
import type { Rest, View } from "./SphereView.tsx";
import {
  angleBetween,
  compassPoint,
  initialYaw,
  otherDates,
  type Way,
  walkTargets,
  wayToward,
} from "./walk.ts";
import "./streetViewer.css";

/** WebGL viewer, loaded with the first 360° picture. */
const SphereView = lazyNamed(() => import("./SphereView.tsx"), "default");

type Status = "loading" | "preview" | "ready" | "none" | "error";

const COMPASS: MessageKey[] = ["dirN", "dirNE", "dirE", "dirSE", "dirS", "dirSW", "dirW", "dirNW"];
const START_FOV = 75;

const pictureUrl = (ref: StreetPictureRef) => `/api/places/v1/street/${ref.collection}/${ref.id}`;

async function loadPicture(url: string, signal: AbortSignal): Promise<StreetPicture | null> {
  const res = await fetch(url, { signal: withTimeout(signal) });
  if (!res.ok) throw new Error(`street picture: HTTP ${res.status}`);
  return ((await res.json()) as StreetPictureResponse).picture;
}

/**
 * The search near the map's centre already has the licensed photo. Of a coverage tile's dot
 * only the id is known: a photo we may not show leaves the ones near it.
 */
async function loadSelected(
  selected: StreetPicture | StreetPictureRef,
  nearby: string,
  signal: AbortSignal,
): Promise<StreetPicture | null> {
  if ("url" in selected) return selected;
  return (await loadPicture(pictureUrl(selected), signal)) ?? (await loadPicture(nearby, signal));
}

/** A 360° picture without WebGL: shown flat, drag sideways to look around. */
function FlatPanorama({
  picture,
  alt,
  onError,
  onShown,
}: {
  picture: StreetPicture;
  alt: string;
  onError: () => void;
  onShown: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let startX: number | undefined;
    let startScroll = 0;
    const down = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return; // touch scrolls natively
      startX = e.clientX;
      startScroll = el.scrollLeft;
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (startX !== undefined) el.scrollLeft = startScroll - (e.clientX - startX);
    };
    const up = () => {
      startX = undefined;
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  }, []);
  return (
    <div ref={ref} className="street-pano">
      <img
        src={picture.url}
        alt={alt}
        draggable={false}
        onError={onError}
        onLoad={() => {
          const el = ref.current;
          if (el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
          onShown();
        }}
      />
    </div>
  );
}

/**
 * Where the picture was taken, on the map, with a cone the way one looks; the map follows
 * when a step leaves the part of it the viewer doesn't cover.
 */
function useStreetMarker(
  at: LngLat | undefined,
  heading: number | undefined,
  panel: HTMLElement | null,
) {
  const map = useMap();
  const marker = useRef<maplibregl.Marker | null>(null);
  useEffect(() => {
    if (!at) {
      marker.current?.remove();
      marker.current = null;
    }
    if (!map || !at) return;
    if (!marker.current) {
      const el = document.createElement("div");
      el.className = "street-marker";
      for (const part of ["street-cone", "street-dot"]) {
        const span = document.createElement("span");
        span.className = part;
        el.append(span);
      }
      marker.current = new gl.Marker({ element: el, rotationAlignment: "map" })
        .setLngLat(at)
        .addTo(map);
    }
    marker.current.setLngLat(at);
    const follow = (duration: number) => {
      // the part of the map neither the viewer nor the side panel covers
      const rect = panel?.getBoundingClientRect();
      const box = map.getContainer().getBoundingClientRect();
      const padding = mapPadding(40);
      if (rect && rect.width > 0) {
        // the viewer leaves most of the map below it (docked at the top) or above it
        if (box.bottom - rect.bottom >= rect.top - box.top)
          padding.top = Math.max(padding.top, rect.bottom - box.top + 32);
        else padding.bottom = Math.max(padding.bottom, box.bottom - rect.top + 32);
      }
      const p = map.project(at);
      const inside =
        p.x > padding.left &&
        p.y > padding.top &&
        p.x < box.width - padding.right &&
        p.y < box.height - padding.bottom;
      if (inside) return;
      // an offset from the map's own (padded) centre, not padding: MapLibre would keep the
      // padding after the viewer closes
      const own = map.getPadding();
      const middle = (from = 0, size: number, to = 0) => (from + size - to) / 2;
      const offset: [number, number] = [
        middle(padding.left, box.width, padding.right) - middle(own.left, box.width, own.right),
        middle(padding.top, box.height, padding.bottom) - middle(own.top, box.height, own.bottom),
      ];
      map.easeTo({ center: at, offset, duration });
    };
    follow(400);
    // MapLibre projects into the new canvas only on its own resize. A drag or zoom
    // leaves the user in charge of the map until the next picture.
    const resize = () => follow(0);
    const moved = (event: maplibregl.MapMovementEvent) => {
      if (event.originalEvent) map.off("resize", resize);
    };
    map.on("resize", resize);
    map.on("movestart", moved);
    return () => {
      map.off("resize", resize);
      map.off("movestart", moved);
    };
  }, [map, at, panel]);
  // after the marker is made for a picture, also when the heading stays undefined
  useEffect(() => {
    if (!at) return;
    const el = marker.current?.getElement();
    if (el) el.classList.toggle("no-heading", heading === undefined);
    marker.current?.setRotation(heading ?? 0);
  }, [heading, at]);
  useEffect(
    () => () => {
      marker.current?.remove();
      marker.current = null;
    },
    [],
  );
}

/** Arrows on the ground to walk to the pictures around, turned with the view. */
function WalkRing({
  ways,
  yaw,
  disabled,
  onWalk,
}: {
  ways: Way[];
  yaw: number;
  disabled: boolean;
  onWalk: (way: Way) => void;
}) {
  const { formatShortDistance } = useDistances();
  if (!ways.length) return null;
  return (
    <div className="street-ring">
      {ways.map((w) => (
        <button
          key={w.link.id}
          type="button"
          className="street-arrow"
          style={{ transform: `rotate(${w.bearing - yaw}deg) translateY(-54px)` }}
          aria-label={t("streetWalk", {
            dir: t(COMPASS[compassPoint(w.bearing)] as MessageKey),
            distance: formatShortDistance(Math.max(1, Math.round(w.distance))),
          })}
          disabled={disabled}
          onClick={() => onWalk(w)}
        >
          <Icon name="arrow-up" size={22} />
        </button>
      ))}
    </div>
  );
}

/**
 * Street-level photos near a place (Panoramax, Commons, through our places service): 360° pictures
 * on a sphere to look around in and walk through, others flat with their sequence's
 * neighbours. Docked over part of the map, which shows where one stands and looks.
 */
export function StreetViewer({
  lngLat,
  selected,
  name,
  onClose,
}: {
  lngLat: LngLat;
  /** The photo of the dot one clicked, else the best one near `lngLat` is shown. */
  selected?: StreetPicture | StreetPictureRef;
  name: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | undefined>(undefined);
  const [picture, setPicture] = useState<StreetPicture>();
  const [status, setStatus] = useState<Status>("loading");
  const [view, setView] = useState<View>({ yaw: 0, pitch: 0, fov: START_FOV });
  /** The direction of the last step, and where one looked then. */
  const [walking, setWalking] = useState<{ bearing: number; yaw: number }>();
  const [noWebGl, setNoWebGl] = useState(false);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const [ahead] = useState(() => new PictureAhead(loadPicture));
  /** How far the picture on screen is (SphereView's `onRest`; a flat one: loaded). */
  const [rest, setRest] = useState<Rest>();
  /** When the picture's data came, and how long it took from there to show. */
  const shown = useRef({ asked: 0, id: "", tookMs: 0 });
  const [hidden, setHidden] = useState(document.hidden);

  const onRest = (next: Rest) => {
    const s = shown.current;
    if (s.id !== next.id)
      shown.current = { ...s, id: next.id, tookMs: performance.now() - s.asked };
    // (while one turns, the same answer comes with every pixel)
    setRest((last) =>
      last?.id === next.id &&
      last.still === next.still &&
      last.sharp === next.sharp &&
      last.refused === next.refused &&
      (!next.still || last.yaw === next.yaw)
        ? last
        : next,
    );
  };

  /** `aim`: where to look in the new picture (a new place), else keep looking the same way. */
  const load = useCallback(
    (url: string, aim?: LngLat, selected?: StreetPicture | StreetPictureRef) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setStatus("loading");
      const { signal } = controller;
      const early = ahead.take(url, signal)?.catch(() => loadPicture(url, signal));
      // Only a Panoramax panorama from the dot search can gain side streets, dates and
      // sharp tiles. Ask while the viewer loads, without holding up the licensed preview.
      const more =
        selected && "url" in selected && selected.panorama && selected.source === "Panoramax"
          ? loadPicture(pictureUrl(selected), withTimeout(signal, 3000)).catch(() => null)
          : undefined;
      (selected ? loadSelected(selected, url, signal) : (early ?? loadPicture(url, signal)))
        .then(async (found) => {
          // Keep the loading note until the viewer can request the photo on its first render
          if (found?.panorama && !controller.signal.aborted) await SphereView.preload();
          if (controller.signal.aborted) return;
          if (found) {
            shown.current.asked = performance.now();
            setPicture(found);
            // what it was when one stood there before doesn't count
            setRest((last) => (last?.id === found.id ? last : undefined));
            if (aim) setView({ yaw: initialYaw(found, aim), pitch: 0, fov: START_FOV });
          }
          if (found && more) {
            setStatus("preview");
            const details = await more;
            if (signal.aborted) return;
            if (details) {
              // Keep the preview, its credit and the direction one has turned to.
              const heading = details.azimuth;
              if (found.azimuth === undefined && heading !== undefined)
                setView((v) => ({ ...v, yaw: (v.yaw + heading) % 360 }));
              setPicture({ ...details, ...found });
            }
            // A failed preview stays failed. Only now may we fetch the next picture ahead.
            setStatus((s) => (s === "preview" ? "ready" : s));
            return;
          }
          // a step the server turns down keeps the picture one is in
          setStatus(found ? "ready" : aim ? "none" : "error");
        })
        .catch((err: Error) => {
          if (!controller.signal.aborted && err.name !== "AbortError") setStatus("error");
        });
    },
    [ahead],
  );

  useEffect(() => {
    const el = dialog.current;
    // not modal: the map stays usable, and shows where the picture is
    if (el && !el.open) el.show();
    setPanel(el);
    // most pictures are 360°: their viewer's code (2 kB) comes while the first is looked up
    void SphereView.preload();
    load(
      `/api/places/v1/street?lat=${lngLat[1].toFixed(6)}&lon=${lngLat[0].toFixed(6)}`,
      lngLat,
      selected,
    );
    return () => request.current?.abort();
  }, [lngLat, selected, load]);

  // Collapse the phone sheet even when opening on desktop: the window can turn
  // narrow with the viewer still open. The desktop sidebar stays visible.
  // Was it down before (for a question about a sign), it stays there.
  const setSheet = useContext(SheetExpanded);
  useEffect(() => {
    if (document.querySelector(".panel.collapsed")) return;
    setSheet(false);
    return () => setSheet(true);
  }, [setSheet]);

  // Clear the selection now. The browser can deliver the close event after the next tap.
  const close = useCallback(() => {
    dialog.current?.close();
    onClose();
  }, [onClose]);

  // a dialog that isn't modal gets no Escape from the browser
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog:modal"))
        return;
      e.preventDefault(); // the turn preview behind the viewer handles Escape on window
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);

  // The flat viewer uses aria-disabled so a step doesn't blur the button and lose arrow keys.
  const step = (ref: StreetPictureRef | undefined) => {
    if (ref && status !== "loading") load(pictureUrl(ref));
  };
  /** `bearing`: the direction one walks in, kept until one turns. */
  const walk = (way: Way, bearing: number) => {
    setWalking({ bearing, yaw: view.yaw });
    step(way.link);
  };

  const sphere = Boolean(picture?.panorama && !noWebGl);
  const ways = useMemo(() => (picture && sphere ? walkTargets(picture) : []), [picture, sphere]);
  const dates = useMemo(() => (picture ? otherDates(picture) : []), [picture]);
  useStreetMarker(
    status === "none" ? undefined : picture?.lngLat,
    // without the camera's heading (Commons) there is no north in the picture either
    sphere && picture?.azimuth !== undefined ? view.yaw : picture?.azimuth,
    panel,
  );

  // the picture one would walk to next, fetched while one looks at this one
  useEffect(() => {
    const onChange = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onChange);
    return () => {
      document.removeEventListener("visibilitychange", onChange);
      ahead.close();
    };
  }, [ahead]);
  // on the way one took last, or the way one looks after a turn (zooming rounds the yaw)
  const turned = !walking || angleBetween(walking.yaw, view.yaw) > 1;
  const onward = turned ? view.yaw : walking.bearing;
  const next = sphere ? wayToward(ways, onward)?.link : picture?.next;
  const nextUrl = next && pictureUrl(next);
  useEffect(() => {
    const standing = picture && rest?.id === picture.id && status === "ready" && !hidden;
    ahead.update(
      standing && mayFetchAhead(shown.current.tookMs)
        ? {
            from: picture.id,
            url: nextUrl,
            // not yet told that the view turned: it rested at another bearing
            still: rest.still && rest.yaw === view.yaw,
            sharp: rest.sharp,
            refused: rest.refused,
          }
        : undefined,
    );
  }, [ahead, picture, rest, status, hidden, nextUrl, view.yaw]);

  /** In the sphere: ← → turn, ↑ ↓ walk ahead and back, + − zoom. */
  const sphereKey = (e: React.KeyboardEvent) => {
    const turn = { ArrowLeft: -15, ArrowRight: 15 }[e.key];
    const zoom = { "+": 0.8, "=": 0.8, "-": 1.25 }[e.key];
    if (turn) setView((v) => ({ ...v, yaw: (v.yaw + turn + 360) % 360 }));
    else if (zoom) setView((v) => ({ ...v, fov: Math.max(25, Math.min(100, v.fov * zoom)) }));
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const bearing = view.yaw + (e.key === "ArrowUp" ? 0 : 180);
      const way = wayToward(ways, bearing);
      if (way && status !== "loading") walk(way, bearing);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onFlat = () =>
    picture && onRest({ id: picture.id, still: true, yaw: view.yaw, sharp: true, refused: false });

  const alt = `${t("streetView")}: ${name}`;
  const credit = picture ? [picture.author, picture.license].filter(Boolean).join(" · ") : "";
  const monthYear = (iso: string) =>
    new Date(iso).toLocaleDateString(locale, { month: "short", year: "numeric" });

  // on top of the page, not in the place card: a phone's collapsed sheet hides the card
  return createPortal(
    <dialog
      ref={dialog}
      className="street-dialog"
      aria-label={t("streetPhotos")}
      onKeyDown={(e) => {
        if (sphere || e.target instanceof HTMLSelectElement) return;
        if (e.key === "ArrowLeft") step(picture?.prev);
        if (e.key === "ArrowRight") step(picture?.next);
      }}
    >
      <header className="street-header">
        <h2>{t("streetPhotos")}</h2>
        <button type="button" className="icon-button" aria-label={t("close")} onClick={close}>
          <Icon name="close" />
        </button>
      </header>

      <div className="street-stage" aria-busy={status === "loading"}>
        {picture && status !== "none" ? (
          sphere ? (
            <SphereView
              picture={picture}
              waitingForTiles={
                status === "preview" && (!picture.tiles || picture.azimuth === undefined)
              }
              view={view}
              onView={setView}
              label={alt}
              onUnsupported={() => setNoWebGl(true)}
              onError={() => setStatus("error")}
              onKey={sphereKey}
              onRest={onRest}
            />
          ) : picture.panorama ? (
            <FlatPanorama
              key={picture.id}
              picture={picture}
              alt={alt}
              onError={() => setStatus("error")}
              onShown={onFlat}
            />
          ) : (
            <img
              key={picture.id}
              src={picture.url}
              alt={alt}
              onError={() => setStatus("error")}
              onLoad={onFlat}
            />
          )
        ) : null}
        {status === "loading" && !picture ? (
          <p className="street-note">{t("streetLoading")}</p>
        ) : null}
        {status === "none" ? (
          <p className="street-note">
            {t("streetNone")}{" "}
            <a
              href="https://docs.panoramax.fr/how-to-contribute/share-pictures/"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("streetAdd")}
            </a>
          </p>
        ) : null}
        {status === "error" ? <p className="street-note">{t("streetError")}</p> : null}
        {picture && status !== "none" && sphere ? (
          <WalkRing
            ways={ways}
            yaw={view.yaw}
            disabled={status === "loading"}
            onWalk={(way) => walk(way, way.bearing)}
          />
        ) : null}
        {picture && status !== "none" && !sphere ? (
          <>
            <button
              type="button"
              className="photo-nav prev"
              aria-label={t("previousPhoto")}
              aria-disabled={!picture.prev || status === "loading"}
              tabIndex={picture.prev ? 0 : -1}
              onClick={() => step(picture.prev)}
            >
              <Icon name="chevron-left" />
            </button>
            <button
              type="button"
              className="photo-nav next"
              aria-label={t("nextPhoto")}
              aria-disabled={!picture.next || status === "loading"}
              tabIndex={picture.next ? 0 : -1}
              onClick={() => step(picture.next)}
            >
              <Icon name="chevron-right" />
            </button>
          </>
        ) : null}
      </div>

      {picture && status !== "none" ? (
        <footer className="street-footer">
          <span className="street-when">
            {dates.length > 1 ? (
              <select
                aria-label={t("streetDate")}
                value={picture.id}
                aria-disabled={status === "loading"}
                onChange={(e) => step(dates.find((d) => d.id === e.target.value))}
              >
                {/* Disabling the select itself drops keyboard focus on every date change. */}
                {dates.map((d) => (
                  <option key={d.id} value={d.id} disabled={status === "loading"}>
                    {d.takenAt ? monthYear(d.takenAt) : "?"}
                  </option>
                ))}
              </select>
            ) : picture.takenAt ? (
              monthYear(picture.takenAt)
            ) : null}
            {picture.panorama
              ? ` · ${t(sphere && ways.length ? "streetSphereHint" : "streetPanoHint")}`
              : ""}
          </span>
          <span>
            <LicensedText
              text={`${credit ? `© ${credit} · ` : ""}${picture.source}`}
              href={picture.sourceUrl}
            />
          </span>
        </footer>
      ) : null}
    </dialog>,
    document.body,
  );
}
