import type { StreetPicture, StreetPictureRef, StreetPictureResponse } from "@openwebmap/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, t } from "../lib/i18n.ts";
import { Icon } from "../ui/Icon.tsx";

type Status = "loading" | "ready" | "none" | "error";

async function loadPicture(url: string, signal: AbortSignal): Promise<StreetPicture | null> {
  const res = await fetch(url, { signal: withTimeout(signal) });
  if (!res.ok) throw new Error(`street picture: HTTP ${res.status}`);
  return ((await res.json()) as StreetPictureResponse).picture;
}

/** A 360° picture is shown flat: drag sideways to look around, starting at the camera heading. */
function Panorama({ picture, alt }: { picture: StreetPicture; alt: string }) {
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
        onLoad={() => {
          const el = ref.current;
          if (el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
        }}
      />
    </div>
  );
}

/** Street-level photos near a place (Panoramax, through our places service). */
export function StreetViewer({
  lngLat,
  name,
  onClose,
}: {
  lngLat: LngLat;
  name: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | undefined>(undefined);
  const [picture, setPicture] = useState<StreetPicture>();
  const [status, setStatus] = useState<Status>("loading");

  const load = useCallback((url: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setStatus("loading");
    loadPicture(url, controller.signal)
      .then((found) => {
        if (found) setPicture(found);
        setStatus(found ? "ready" : "none");
      })
      .catch((err: Error) => {
        if (err.name !== "AbortError") setStatus("error");
      });
  }, []);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    load(`/api/places/v1/street?lat=${lngLat[1].toFixed(6)}&lon=${lngLat[0].toFixed(6)}`);
    return () => request.current?.abort();
  }, [lngLat, load]);

  const step = (ref: StreetPictureRef | undefined) => {
    if (ref) load(`/api/places/v1/street/${ref.collection}/${ref.id}`);
  };

  const alt = `${t("streetView")}: ${name}`;
  const credit = picture ? [picture.author, picture.license].filter(Boolean).join(" · ") : "";

  return (
    <dialog
      ref={dialog}
      className="street-dialog"
      aria-label={t("streetPhotos")}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) dialog.current?.close();
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") step(picture?.prev);
        if (e.key === "ArrowRight") step(picture?.next);
      }}
    >
      <header className="street-header">
        <h2>{t("streetPhotos")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("close")}
          onClick={() => dialog.current?.close()}
        >
          <Icon name="close" />
        </button>
      </header>

      <div className="street-stage" aria-busy={status === "loading"}>
        {picture && status !== "none" ? (
          picture.panorama ? (
            <Panorama key={picture.id} picture={picture} alt={alt} />
          ) : (
            <img key={picture.id} src={picture.url} alt={alt} />
          )
        ) : null}
        {status === "loading" && !picture ? (
          <p className="street-note">{t("streetLoading")}</p>
        ) : null}
        {status === "none" ? <p className="street-note">{t("streetNone")}</p> : null}
        {status === "error" ? <p className="street-note">{t("streetError")}</p> : null}
        {picture && status !== "none" ? (
          <>
            <button
              type="button"
              className="photo-nav prev"
              aria-label={t("previousPhoto")}
              disabled={!picture.prev || status === "loading"}
              onClick={() => step(picture.prev)}
            >
              <Icon name="chevron-left" />
            </button>
            <button
              type="button"
              className="photo-nav next"
              aria-label={t("nextPhoto")}
              disabled={!picture.next || status === "loading"}
              onClick={() => step(picture.next)}
            >
              <Icon name="chevron-right" />
            </button>
          </>
        ) : null}
      </div>

      {picture && status !== "none" ? (
        <footer className="street-footer">
          <span>
            {picture.takenAt
              ? new Date(picture.takenAt).toLocaleDateString(locale, {
                  month: "short",
                  year: "numeric",
                })
              : null}
            {picture.panorama ? ` · ${t("streetPanoHint")}` : ""}
          </span>
          <a href={picture.sourceUrl} target="_blank" rel="noopener noreferrer">
            {credit ? `© ${credit} · ` : ""}Panoramax
          </a>
        </footer>
      ) : null}
    </dialog>
  );
}
