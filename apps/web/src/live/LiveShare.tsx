import type * as maplibregl from "maplibre-gl";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { formatAgo, formatTime } from "../lib/format.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { gl } from "../map/gl.ts";
import { useMap } from "../map/MapView.tsx";
import { Icon } from "../ui/Icon.tsx";
import { QrDialog } from "../ui/QrDialog.tsx";
import { decryptPosition, importKey, type LivePosition } from "./crypto.ts";
import { currentLive, NoLocationError, startLive, stopLive, subscribeLive } from "./session.ts";

const DURATIONS = [15, 60, 240];
const POLL_MS = 10_000;

export const canShareLive = () => "geolocation" in navigator && "subtle" in crypto;

/** Whether a share could be started now: sharing works here and none is running. */
export function useLiveShareIdle(): boolean {
  const session = useSyncExternalStore(subscribeLive, currentLive);
  return canShareLive() && (!session || session.status === "ended");
}

/**
 * A live-location card opened from a button (route actions, public transport): open while the
 * button says so, and always while a share runs, so it stays (with Start) once it ends.
 */
export function useLiveShareCard() {
  const idle = useLiveShareIdle();
  const available = canShareLive();
  const running = available && !idle;
  const [open, setOpen] = useState(false);
  const id = useId();
  useEffect(() => {
    if (running) setOpen(true);
  }, [running]);
  return {
    available,
    running,
    id,
    shown: open || running,
    /** Opens or closes the card; while a share runs (it can't close) it leads to the card. */
    activate: () => {
      if (running) document.getElementById(id)?.querySelector<HTMLElement>("h3")?.focus();
      else setOpen((o) => !o);
    },
  };
}

/** Live location for public transport: a link that opens the card below it. */
export function LiveShareSection() {
  const card = useLiveShareCard();
  if (!card.available) return null;
  return (
    <div className="live-share-section">
      <button
        type="button"
        className="link-button"
        onClick={card.activate}
        // a running share's card can't close: no toggle then
        {...(card.running ? {} : { "aria-expanded": card.shown })}
        {...(card.shown ? { "aria-controls": card.id } : {})}
      >
        <Icon name="live" size={16} /> {t("liveShare")}
      </button>
      {card.shown ? (
        <div className="route-extra" id={card.id}>
          <LiveShare />
        </div>
      ) : null}
    </div>
  );
}

/**
 * "Share my live location": an end-to-end encrypted link that ends by itself. `onlyActive`:
 * just the running share (the home screen, directions), started from Settings or Directions.
 * `titled`: the card says what it is before a share runs (where nothing around it does).
 */
export function LiveShare({
  onlyActive = false,
  titled = false,
}: {
  onlyActive?: boolean;
  titled?: boolean;
}) {
  const session = useSyncExternalStore(subscribeLive, currentLive);
  const [minutes, setMinutes] = useState(60);
  const [error, setError] = useState<boolean | "location">(false);
  const [qr, setQr] = useState(false);
  const [copied, setCopied] = useState(false);
  const [starting, setStarting] = useState(false);
  /**
   * The button pressed here goes away (Start, Stop): where the focus goes instead. "heading":
   * the running share's heading; "start": the Start button once the share has ended (the
   * "stopping" heading holds it until then).
   */
  const [focusNext, setFocusNext] = useState<"heading" | "start">();
  const heading = useRef<HTMLHeadingElement>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const status = session?.status;

  useEffect(() => {
    if (!focusNext) return;
    const idle = !status || status === "ended";
    const target = idle ? startButton.current : heading.current;
    if (!target) {
      // ended where there is no Start button (onlyActive): nothing to hand the focus to
      if (idle) setFocusNext(undefined);
      return;
    }
    target.focus();
    if (focusNext === "start" ? idle : !idle) setFocusNext(undefined);
  }, [focusNext, status]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!canShareLive()) return null;
  if (onlyActive && (!session || session.status === "ended")) return null;

  if (!session || session.status === "ended") {
    return (
      <div className="live-share">
        {titled ? <h3>{t("liveShare")}</h3> : null}
        <p className="hint">{t("liveShareHint")}</p>
        {session?.status === "ended" ? <p className="muted">{t("liveEnded")}</p> : null}
        <div className="trip-row">
          <select
            aria-label={t("liveDuration")}
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
          >
            {DURATIONS.map((m) => (
              <option key={m} value={m}>
                {m < 60 ? `${m} min` : `${m / 60} h`}
              </option>
            ))}
          </select>
          <button
            ref={startButton}
            type="button"
            className="action"
            disabled={starting}
            onClick={() => {
              setError(false);
              setStarting(true);
              let failed = false;
              startLive(minutes)
                .then(() => setFocusNext("heading"))
                .catch((err: unknown) => {
                  failed = true;
                  setError(err instanceof NoLocationError ? "location" : true);
                })
                .finally(() => {
                  setStarting(false);
                  // the button was disabled while starting, which drops the focus: back to it
                  if (failed) setFocusNext("start");
                });
            }}
          >
            <Icon name="share" size={16} />
            <span>{t("liveStart")}</span>
          </button>
        </div>
        {error ? (
          <p className="status error" role="alert">
            {error === "location" ? t("liveNoLocation") : t("liveFailed")}
          </p>
        ) : null}
      </div>
    );
  }

  if (session.status === "stopping")
    return (
      <section className="place-list live-share active" aria-live="polite">
        <h3 ref={heading} tabIndex={-1}>
          {t("liveStopping")}
        </h3>
        <p className="hint">{t("liveStoppingHint")}</p>
      </section>
    );

  return (
    <section className="place-list live-share active" aria-live="polite" data-url={session.url}>
      <h3 ref={heading} tabIndex={-1}>
        {t("liveSharing", { time: formatTime(new Date(session.expiresAt)) })}
      </h3>
      <p className="hint">
        {session.status === "no-location"
          ? t("liveNoLocation")
          : session.lastSentAt
            ? t("liveLastSent", { ago: formatAgo(new Date(session.lastSentAt).toISOString()) })
            : t("liveWaiting")}
      </p>
      <div className="trip-row">
        <button
          type="button"
          className="action"
          onClick={() => {
            navigator.clipboard
              ?.writeText(session.url)
              .then(() => setCopied(true))
              .catch(() => {});
          }}
        >
          <Icon name="copy" size={16} />
          <span>{copied ? t("linkCopied") : t("copyLink")}</span>
        </button>
        <button type="button" className="action" onClick={() => setQr(true)}>
          <Icon name="phone" size={16} />
          <span>{t("sendToPhone")}</span>
        </button>
        <button
          type="button"
          className="action"
          onClick={() => {
            // the "stopping" heading, then Start once it has ended (if this card has one)
            setFocusNext(onlyActive ? "heading" : "start");
            stopLive();
          }}
        >
          <Icon name="close" size={16} />
          <span>{t("liveStop")}</span>
        </button>
      </div>
      {qr ? (
        <QrDialog url={session.url} note={t("liveQrNote")} onClose={() => setQr(false)} />
      ) : null}
    </section>
  );
}

/** The share this page was opened with (`?live=<id>#k=<key>`), read once at startup. */
const opened = (() => {
  const id = new URLSearchParams(window.location.search).get("live");
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const key = hash.get("k");
  if (!id) return undefined;
  // copied without the part after "#": the position can't be decrypted
  if (!key) return { id, key: "" };
  // keep the key out of what the map writes into the URL later
  hash.delete("k");
  const rest = hash.toString();
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ""}`,
  );
  return { id, key };
})();

/**
 * Whether someone's live location is being watched. Overlays that ask our APIs about the area
 * in view (traffic) stay off meanwhile: the view follows the sharer, so those requests would
 * tell the server roughly where they are, which the encryption is there to hide.
 */
let viewing = false;
const viewingListeners = new Set<() => void>();
function setViewing(on: boolean) {
  if (viewing === on) return;
  viewing = on;
  for (const l of viewingListeners) l();
}
export const isViewingLive = () => viewing;

export function useViewingLive(): boolean {
  return useSyncExternalStore(
    (l) => {
      viewingListeners.add(l);
      return () => viewingListeners.delete(l);
    },
    () => viewing,
  );
}

/** Someone's shared live location on the map, updated every 10 seconds. */
export function LiveViewer() {
  const map = useMap();
  const [position, setPosition] = useState<LivePosition>();
  const [status, setStatus] = useState<"loading" | "live" | "ended" | "invalid">("loading");
  const [closed, setClosed] = useState(false);
  const marker = useRef<maplibregl.Marker | undefined>(undefined);
  const centred = useRef(false);
  /** Where the map was before it went to the shared position: back there on closing. */
  const before = useRef<{ center: [number, number]; zoom: number } | undefined>(undefined);
  const [following, setFollowing] = useState(true);

  useEffect(() => {
    setViewing(Boolean(opened) && !closed);
    return () => setViewing(false);
  }, [closed]);

  // The map keeps its view in the URL ("#map=15/52.37/4.89"); while it follows the sharer
  // that would be their position in this browser's history and in any link copied from here.
  // Off while watching, back on after (MapLibre's own hash; remove() also clears it).
  useEffect(() => {
    if (!map || !opened || closed) return;
    const hash = (map as unknown as { _hash?: { remove(): void; addTo(m: unknown): void } })._hash;
    hash?.remove();
    return () => hash?.addTo(map);
  }, [map, closed]);

  useEffect(() => {
    if (!opened || closed) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const key = await importKey(opened.key);
      if (!key) return setStatus("invalid");
      try {
        const res = await fetch(`/api/places/v1/live/${encodeURIComponent(opened.id)}`, {
          signal: withTimeout(),
        });
        if (res.status === 404) return !cancelled && setStatus("ended");
        if (res.ok) {
          const blob = (await res.json()) as { iv?: string; data?: string };
          if (blob.iv && blob.data) {
            const p = await decryptPosition(key, { iv: blob.iv, data: blob.data });
            if (!p) return !cancelled && setStatus("invalid");
            if (!cancelled) {
              setPosition(p);
              setStatus("live");
            }
          }
        }
      } catch {
        // try again with the next poll
      }
      if (!cancelled) timer = setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [closed]);

  useEffect(() => {
    if (!map || !position || closed) return;
    if (!marker.current) {
      const el = document.createElement("div");
      el.className = "live-marker";
      el.setAttribute("aria-label", t("liveLocation"));
      marker.current = new gl.Marker({ element: el })
        .setLngLat([position.lon, position.lat])
        .addTo(map);
    } else marker.current.setLngLat([position.lon, position.lat]);
    // follow the shared position until the viewer moves the map themselves
    if (!centred.current) {
      centred.current = true;
      const c = map.getCenter();
      before.current = { center: [c.lng, c.lat], zoom: map.getZoom() };
      map.easeTo({ center: [position.lon, position.lat], zoom: Math.max(map.getZoom(), 15) });
    } else if (following) map.easeTo({ center: [position.lon, position.lat], duration: 800 });
  }, [map, position, closed, following]);

  useEffect(() => {
    if (!map || closed) return;
    const stop = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) setFollowing(false);
    };
    map.on("dragstart", stop);
    return () => {
      map.off("dragstart", stop);
    };
  }, [map, closed]);

  useEffect(
    () => () => {
      marker.current?.remove();
    },
    [],
  );

  if (!opened || closed) return null;
  const text =
    status === "ended"
      ? t("liveViewerEnded")
      : status === "invalid"
        ? t("liveViewerInvalid")
        : position
          ? t("liveViewerUpdated", { ago: formatAgo(new Date(position.t).toISOString()) })
          : t("liveViewerWaiting");
  return (
    <div className="live-banner" role="status">
      <span className={`live-dot${status === "live" ? " on" : ""}`} aria-hidden />
      <span>
        <strong>{t("liveLocation")}</strong> · {text}
      </span>
      {!following && position ? (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setFollowing(true);
            map?.easeTo({ center: [position.lon, position.lat] });
          }}
        >
          {t("recenter")}
        </button>
      ) : null}
      <button
        type="button"
        className="icon-button small"
        aria-label={t("close")}
        onClick={() => {
          marker.current?.remove();
          marker.current = undefined;
          // leave the sharer's area before the overlays (traffic) ask about the view again
          if (before.current) map?.jumpTo(before.current);
          setClosed(true);
        }}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
