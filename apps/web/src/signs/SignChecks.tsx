import {
  type SignAnswer,
  type SignCheck,
  type StreetPicture,
  type StreetPictureResponse,
  signId,
} from "@openwebmap/shared";
import type { MapLayerMouseEvent } from "maplibre-gl";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { download } from "../lib/exchange.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, type MessageKey, t, tn } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { useMap } from "../map/MapView.tsx";
import { updateOverlay } from "../map/overlay.ts";
import { useAppState } from "../state.tsx";
import { StreetViewer } from "../street/StreetPhotosLayer.tsx";
import { compassPoint } from "../street/walk.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { isMobile, mapPadding, SheetExpanded } from "../ui/layout.ts";
import {
  ANSWERS_KEY,
  type Answers,
  loadSignChecks,
  nearestOpen,
  signCrop,
  signFeatures,
  signState,
} from "./signs.ts";
import "./signChecks.css";

const SOURCE = "owm-signs";
/** Open questions, checked signs (with their number from this zoom on), a finger's target. */
const LAYERS = ["owm-signs-open", "owm-signs-right", "owm-signs-limit", "owm-signs-hit"] as const;
/** Dots that open something too and are smaller than the finger's target here: they win. */
const OTHER_DOTS = ["owm-events-icon", "owm-nearby-dots", "owm-along-dots", "owm-air-stations"];
const NUMBER_ZOOM = 12;
const SIGN_ZOOM = 17;

const COMPASS: MessageKey[] = ["dirN", "dirNE", "dirE", "dirSE", "dirS", "dirSW", "dirW", "dirNW"];

/**
 * "Speed limits to check": the roads where a sign and the map disagree, one question each. The
 * answers stay on this device; a person can save them and pass them on. Signs somebody has
 * confirmed are drawn as what they are.
 */
export function SignChecks() {
  const map = useMap();
  const { measure, picking, view } = useAppState();
  const setSheet = useContext(SheetExpanded);
  const atHome = useRef(true);
  atHome.current = view === "home";
  const selecting = useRef(false);
  selecting.current = Boolean(measure) || picking !== undefined || view === "addPlace";
  const [signs, setSigns] = useState<SignCheck[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [answers, setAnswers] = useStored<Answers>(ANSWERS_KEY, {});
  const [current, setCurrent] = useState<SignCheck>();
  /** Answered or skipped since the layer was opened, newest last, with the answer before: for "Undo". */
  const [done, setDone] = useState<Array<{ sign: SignCheck; before?: SignAnswer }>>([]);
  const [photos, setPhotos] = useState(false);
  /** The start card, put away: the dots stay. */
  const [away, setAway] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    loadSignChecks(controller.signal).then(setSigns, () => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [attempt]);

  const features = useMemo(
    () => signFeatures(signs ?? [], answers, current),
    [signs, answers, current],
  );
  const latest = useRef(features);
  latest.current = features;

  useEffect(() => {
    if (!map) return;
    const add = () => {
      if (map.getSource(SOURCE)) return;
      map.addSource(SOURCE, {
        type: "geojson",
        data: latest.current,
        attribution: `${t("signsAttribution")} <a href="https://panoramax.fr" target="_blank" rel="noopener">Panoramax</a>, Vlaamse overheid`,
      });
      const right = ["get", "right"] as const;
      map.addLayer({
        id: LAYERS[0],
        type: "circle",
        source: SOURCE,
        filter: ["!", [...right]],
        paint: {
          // not a colour of the live traffic
          "circle-color": "#7c3aed",
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            5,
            2.5,
            12,
            ["case", ["get", "current"], 10, 6],
          ],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 5, 0.5, 12, 2],
        },
      });
      map.addLayer({
        id: LAYERS[1],
        type: "circle",
        source: SOURCE,
        filter: [...right],
        paint: {
          "circle-color": "#ffffff",
          "circle-radius": ["step", ["zoom"], 2.5, NUMBER_ZOOM, 11],
          "circle-stroke-color": "#dc2626",
          "circle-stroke-width": ["step", ["zoom"], 1.5, NUMBER_ZOOM, 3.5],
        },
      });
      map.addLayer({
        id: LAYERS[2],
        type: "symbol",
        source: SOURCE,
        minzoom: NUMBER_ZOOM,
        filter: [...right],
        layout: {
          "text-field": ["get", "limit"],
          "text-font": ["Noto Sans Medium"],
          "text-size": 12,
          "text-allow-overlap": true,
        },
        paint: { "text-color": "#111111" },
      });
      map.addLayer({
        id: LAYERS[3],
        type: "circle",
        source: SOURCE,
        paint: {
          "circle-color": "transparent",
          "circle-radius": matchMedia("(pointer: coarse)").matches ? 16 : 10,
        },
      });
    };
    add();
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
      for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map]);

  useEffect(() => {
    if (map) updateOverlay(map, SOURCE, LAYERS, features);
  }, [map, features]);

  useEffect(() => {
    if (!map || !signs) return;
    const byId = new Map(signs.map((s) => [signId(s), s]));
    const onClick = (e: MapLayerMouseEvent) => {
      if (selecting.current) return;
      const others = OTHER_DOTS.filter((id) => map.getLayer(id));
      if (others.length && map.queryRenderedFeatures(e.point, { layers: others }).length) return;
      const sign = byId.get(e.features?.[0]?.properties.id);
      if (!sign) return;
      setCurrent(sign);
      // the sheet of a place or the directions would lie on the answers
      if (isMobile() && !atHome.current) setSheet(false);
    };
    map.on("click", LAYERS[3], onClick);
    return () => {
      map.off("click", LAYERS[3], onClick);
    };
  }, [map, signs, setSheet]);

  const goOn = (from: SignCheck, given: Answers) => {
    const seen = [...done, { sign: from, before: answers[signId(from)] }];
    setDone(seen);
    setPhotos(false);
    setCurrent(
      nearestOpen(signs ?? [], given, from.lngLat, new Set(seen.map((d) => signId(d.sign)))),
    );
  };
  const answer = (sign: SignCheck, value: SignAnswer) => {
    const given = { ...answers, [signId(sign)]: value };
    setAnswers((prev) => ({ ...prev, [signId(sign)]: value }));
    goOn(sign, given);
  };
  const undo = () => {
    const last = done.at(-1);
    if (!last) return;
    const id = signId(last.sign);
    setAnswers(({ [id]: _, ...rest }) => (last.before ? { ...rest, [id]: last.before } : rest));
    setDone(done.slice(0, -1));
    setPhotos(false);
    setCurrent(last.sign);
  };

  if (measure) return null;
  const given = Object.keys(answers).length;
  const save = given ? (
    <button
      type="button"
      className="link-button"
      onClick={() =>
        download("sign-answers.json", JSON.stringify(answers, null, 1), "application/json")
      }
    >
      {t("signsSave", { n: given })}
    </button>
  ) : null;
  const undoButton = done.length ? (
    <button type="button" className="link-button" onClick={undo}>
      {t("undo")}
    </button>
  ) : null;

  if (current)
    return (
      <SignCard
        key={signId(current)}
        sign={current}
        confirmed={signState(current, answers) === "right"}
        photosOpen={photos}
        onPhotos={setPhotos}
        onAnswer={(value) => answer(current, value)}
        onClose={() => setCurrent(undefined)}
      >
        <button type="button" className="link-button" onClick={() => goOn(current, answers)}>
          {t("signSkip")}
        </button>
        {undoButton}
        {save}
      </SignCard>
    );

  if (away || view !== "home") return null;
  const open = signs?.filter((s) => signState(s, answers) === "open").length ?? 0;
  return (
    <section className="sign-card sign-start" aria-label={t("layerSpeedSigns")}>
      <header>
        <h2>{t("layerSpeedSigns")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("close")}
          onClick={() => setAway(true)}
        >
          <Icon name="close" />
        </button>
      </header>
      <p role="status">
        {failed
          ? t("signsFailed")
          : !signs
            ? t("loading")
            : open
              ? tn("signsIntro", open)
              : t("signsNone")}
      </p>
      <div className="sign-more">
        {failed ? (
          <button type="button" className="action" onClick={() => setAttempt((n) => n + 1)}>
            {t("tryAgain")}
          </button>
        ) : null}
        {open && map ? (
          <button
            type="button"
            className="action primary"
            onClick={() => {
              const { lng, lat } = map.getCenter();
              // signs skipped before come back
              setDone([]);
              setCurrent(nearestOpen(signs ?? [], answers, [lng, lat]));
            }}
          >
            {t("signsStart")}
          </button>
        ) : null}
        {undoButton}
        {save}
      </div>
      {signs ? <p className="muted sign-credit">{t("signsPrivate")}</p> : null}
    </section>
  );
}

function limitOnMap(map: SignCheck["map"]) {
  if (map === null) return <span className="sign-none">{t("signNoLimit")}</span>;
  if (map === "unlimited") return <span className="speed-sign none" title={t("signUnlimited")} />;
  return <span className="speed-sign">{map}</span>;
}

function SignCard({
  sign,
  confirmed,
  photosOpen,
  onPhotos,
  onAnswer,
  onClose,
  children,
}: {
  sign: SignCheck;
  confirmed: boolean;
  photosOpen: boolean;
  onPhotos: (open: boolean) => void;
  onAnswer: (answer: SignAnswer) => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const map = useMap();
  const card = useRef<HTMLElement>(null);

  // to the sign, in the part of the map that the card and the panel leave
  useEffect(() => {
    const rect = card.current?.getBoundingClientRect();
    if (!map || !rect) return;
    const box = map.getContainer().getBoundingClientRect();
    const { top = 0, bottom = 0, left = 0, right = 0 } = mapPadding();
    const own = map.getPadding();
    const middle = (from = 0, to = 0) => (from - to) / 2;
    const above = Math.max(top, rect.bottom - box.top + 24);
    map.flyTo({
      center: sign.lngLat,
      zoom: Math.max(map.getZoom(), SIGN_ZOOM),
      // an offset, not padding: MapLibre would keep the padding when the card is closed
      offset: [
        middle(left, right) - middle(own.left, own.right),
        middle(above, bottom) - middle(own.top, own.bottom),
      ],
      // a far one at once: a flight across the country loads all the tiles on the way
      maxDuration: 1500,
    });
  }, [map, sign]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target as Element | null;
      if (target?.closest("input, textarea, select, [role=dialog], .maplibregl-popup")) return;
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const last = new Date(`${sign.last}T12:00:00`).toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const title = sign.name ?? t("layerSpeedSigns");
  return (
    <>
      <section ref={card} className="sign-card" aria-label={t("layerSpeedSigns")}>
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon-button" aria-label={t("close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div className="sign-facts">
          <SignPhoto sign={sign} />
          <div>
            <dl className="sign-limits">
              <div>
                <dt>{t(sign.zone ? "signZone" : "signOnSign")}</dt>
                <dd>
                  <span className="speed-sign">{sign.sign}</span>
                </dd>
              </div>
              <div>
                <dt>{t("signOnMap")}</dt>
                <dd>{limitOnMap(sign.map)}</dd>
              </div>
            </dl>
            <p className="muted">
              {sign.photos === undefined
                ? t("signRegister", { date: last })
                : tn("signSeen", sign.photos, { date: last })}
              {" · "}
              {t("signHeading", { dir: t(COMPASS[compassPoint(sign.heading)] ?? "dirN") })}
            </p>
            <button type="button" className="link-button" onClick={() => onPhotos(true)}>
              <Icon name="camera" size={16} /> {t("streetPhotos")}
            </button>
          </div>
        </div>
        <p className="sign-question">
          <strong>{t(confirmed ? "signConfirmed" : "signQuestion")}</strong>{" "}
          <span className="muted">{t("signLook")}</span>
        </p>
        <div className="sign-answers">
          <button type="button" className="action primary" onClick={() => onAnswer("right")}>
            {t("signYes")}
          </button>
          <button type="button" className="action" onClick={() => onAnswer("wrong")}>
            {t("signNo")}
          </button>
          <button type="button" className="action" onClick={() => onAnswer("unclear")}>
            {t("signUnclear")}
          </button>
        </div>
        <div className="sign-more">{children}</div>
      </section>
      {photosOpen ? (
        <StreetViewer
          lngLat={sign.lngLat}
          selected={sign.photo}
          name={title}
          onClose={() => onPhotos(false)}
        />
      ) : null}
    </>
  );
}

/** The sign, cut out of its nearest photo. Signs from a register have none. */
function SignPhoto({ sign: { photo } }: { sign: SignCheck }) {
  const [picture, setPicture] = useState<StreetPicture | null>();
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again
  useEffect(() => {
    if (!photo) return;
    const controller = new AbortController();
    setPicture(undefined);
    fetch(`/api/places/v1/street/${photo.collection}/${photo.id}`, {
      signal: withTimeout(controller.signal),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`street picture: HTTP ${res.status}`);
        setPicture(((await res.json()) as StreetPictureResponse).picture);
      })
      .catch(() => {
        if (!controller.signal.aborted) setPicture(null);
      });
    return () => controller.abort();
  }, [photo, attempt]);
  if (!photo) return null;
  const credit = picture ? [picture.author, picture.license].filter(Boolean).join(" · ") : "";
  return (
    <figure className="sign-photo">
      {picture ? (
        <div role="img" aria-label={t("signPhoto")}>
          {signCrop(photo, picture).map((part) => (
            <img
              key={`${part.src} ${part.left}`}
              src={part.src}
              alt=""
              draggable={false}
              onError={() => setPicture(null)}
              style={{
                left: `${part.left * 100}%`,
                top: `${part.top * 100}%`,
                width: `${part.width * 100}%`,
                height: `${part.height * 100}%`,
              }}
            />
          ))}
        </div>
      ) : (
        <div role="status">
          {picture === null ? (
            <>
              {t("signPhotoMissing")}
              <button
                type="button"
                className="link-button"
                onClick={() => setAttempt((n) => n + 1)}
              >
                {t("tryAgain")}
              </button>
            </>
          ) : (
            t("loading")
          )}
        </div>
      )}
      {picture ? (
        <figcaption>
          <LicensedText
            text={`${credit ? `© ${credit} · ` : ""}${picture.source}`}
            href={picture.sourceUrl}
          />
        </figcaption>
      ) : null}
    </figure>
  );
}
