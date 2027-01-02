import type {
  SignAnswer,
  SignAnswered,
  SignBelow,
  SignCheck,
  SignChecks as SignList,
  StreetPicture,
  StreetPictureResponse,
} from "@openwebmap/shared";
import { answersTo } from "@openwebmap/shared/signs";
import type { MapLayerMouseEvent } from "maplibre-gl";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { download } from "../lib/exchange.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, type MessageKey, t, tn } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { updateOverlay } from "../map/overlay.ts";
import { useMovingParked } from "../parking/parked.ts";
import { useAppState } from "../state.tsx";
import { StreetViewer } from "../street/StreetPhotosLayer.tsx";
import { compassPoint } from "../street/walk.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { isMobile, mapPadding, SheetExpanded, useIsMobile } from "../ui/layout.ts";
import { SIGNS_URL } from "./available.ts";
import {
  loadSignChecks,
  nearestOpen,
  roadArrow,
  type SignState,
  signCrop,
  signFeatures,
  signState,
  useAnswers,
} from "./signs.ts";
import "./signChecks.css";

const SOURCE = "owm-signs";
/** Open questions, checked signs (with their number from this zoom on), a finger's target. */
const LAYERS = ["owm-signs-open", "owm-signs-right", "owm-signs-limit", "owm-signs-hit"] as const;
/** Dots that open something too and are smaller than the finger's target here: they win. */
const OTHER_DOTS = ["owm-events-icon", "owm-nearby-dots", "owm-along-dots", "owm-air-stations"];
/** The road the open question is about. */
const ROAD = "owm-sign-road";
const NUMBER_ZOOM = 12;
const SIGN_ZOOM = 17;

const BELOW: Array<[SignBelow, MessageKey]> = [
  ["nothing", "signBelowNothing"],
  ["limits", "signBelowLimits"],
  ["other", "signBelowOther"],
];
const COMPASS: MessageKey[] = ["dirN", "dirNE", "dirE", "dirSE", "dirS", "dirSW", "dirW", "dirNW"];

/**
 * "Speed limits to check": the roads where a sign and the map disagree, one question each. The
 * answers stay on this device; a person can save them and pass them on. Signs that two people
 * have confirmed are drawn as what they are.
 */
export function SignChecks() {
  const map = useMap();
  const { measure, picking, view } = useAppState();
  const setSheet = useContext(SheetExpanded);
  const atHome = useRef(true);
  atHome.current = view === "home";
  const selecting = useRef(false);
  const movingParked = useMovingParked();
  selecting.current =
    Boolean(measure) || picking !== undefined || view === "addPlace" || movingParked;
  const [list, setList] = useState<SignList>();
  const signs = list?.signs;
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { mine, lost, answer: keep } = useAnswers();
  const said = useMemo(() => answersTo(signs ?? [], mine.answers), [signs, mine]);
  const [current, setCurrent] = useState<SignCheck>();
  // A sign tapped beside the sidebar can still be open when it becomes a bottom sheet.
  const mobile = useIsMobile();
  useLayoutEffect(() => {
    if (mobile && current && !atHome.current) setSheet(false);
  }, [mobile, current, setSheet]);
  /** Answered or skipped since the layer was opened, newest last, with the answer before: for "Undo". */
  const [done, setDone] = useState<Array<{ sign: SignCheck; before?: SignAnswered }>>([]);
  const [photos, setPhotos] = useState(false);
  /** The start card, put away: the dots stay. */
  const [away, setAway] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    loadSignChecks(controller.signal).then(setList, () => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [attempt]);

  const features = useMemo(() => signFeatures(signs ?? [], said, current), [signs, said, current]);
  const latest = useRef(features);
  latest.current = features;

  useEffect(() => {
    if (!map) return;
    const add = () => {
      if (map.getSource(SOURCE)) return;
      map.addSource(SOURCE, {
        type: "geojson",
        data: latest.current,
        attribution: `${t("signsAttribution")} <a href="https://panoramax.fr" target="_blank" rel="noopener">Panoramax</a>, Vlaamse overheid (<a href="${SIGNS_URL}" target="_blank">ODbL</a>)`,
      });
      const confirmed: ["==", ["get", string], string] = ["==", ["get", "state"], "confirmed"];
      map.addSource(ROAD, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: ROAD,
        type: "line",
        source: ROAD,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#7c3aed", "line-width": 5, "line-opacity": 0.8 },
      });
      map.addLayer({
        id: LAYERS[0],
        type: "circle",
        source: SOURCE,
        filter: ["!", confirmed],
        paint: {
          // not a colour of the live traffic
          "circle-color": ["case", ["==", ["get", "state"], "said"], "#6b7280", "#7c3aed"],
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
        filter: confirmed,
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
        filter: confirmed,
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
      for (const id of [...LAYERS, ROAD]) if (map.getLayer(id)) map.removeLayer(id);
      for (const id of [SOURCE, ROAD]) if (map.getSource(id)) map.removeSource(id);
    };
  }, [map]);

  useEffect(() => {
    if (map) updateOverlay(map, SOURCE, LAYERS, features);
  }, [map, features]);

  useEffect(() => {
    if (!map) return;
    const none = { type: "FeatureCollection" as const, features: [] };
    const draw = () => updateOverlay(map, ROAD, [ROAD], current ? roadArrow(current) : none);
    draw();
    // (a new style: the source is an empty one again)
    map.on("style.load", draw);
    return () => {
      map.off("style.load", draw);
    };
  }, [map, current]);

  useEffect(() => {
    if (!map || !signs) return;
    const byId = new Map(signs.map((s) => [s.id, s]));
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

  /** The nearest question that is left; `value`: what was just said about `from`. */
  const goOn = (from: SignCheck, value?: SignAnswered) => {
    const seen = [...done, { sign: from, before: said.get(from.id) }];
    setDone(seen);
    setPhotos(false);
    const now = value ? new Map([...said, [from.id, value]]) : said;
    setCurrent(nearestOpen(signs ?? [], now, from.lngLat, new Set(seen.map((d) => d.sign.id))));
  };
  const answer = (sign: SignCheck, value: SignAnswer, how: Pick<SignAnswered, "by" | "below">) => {
    const { id, way, name, sign: kph, lngLat, heading } = sign;
    const on = new Date().toISOString().slice(0, 10);
    const given = { id, way, name, sign: kph, lngLat, heading, answer: value, ...how, on };
    keep(signs ?? [], sign, given);
    goOn(sign, given);
  };
  const undo = () => {
    const last = done.at(-1);
    if (!last) return;
    keep(signs ?? [], last.sign, last.before);
    setDone(done.slice(0, -1));
    setPhotos(false);
    setCurrent(last.sign);
  };

  if (measure) return null;
  const given = mine.answers.length;
  // (with none left too: that file takes back what an older one says)
  const save = mine.person ? (
    <button
      type="button"
      className="link-button"
      onClick={() =>
        download(
          "sign-answers.json",
          JSON.stringify({ ...mine, saved: new Date().toISOString() }, null, 1),
          "application/json",
        )
      }
    >
      {t("signsSave", { n: given })}
    </button>
  ) : null;
  const warning = lost ? <p role="alert">{t("signsNotStored")}</p> : null;
  const undoButton = done.length ? (
    <button type="button" className="link-button" onClick={undo}>
      {t("undo")}
    </button>
  ) : null;

  if (current)
    return (
      <SignCard
        key={current.id}
        sign={current}
        state={signState(current, said.get(current.id)?.answer)}
        photosOpen={photos}
        onPhotos={setPhotos}
        warning={warning}
        onAnswer={(value, how) => answer(current, value, how)}
        onClose={() => setCurrent(undefined)}
      >
        <button type="button" className="link-button" onClick={() => goOn(current)}>
          {t("signSkip")}
        </button>
        {undoButton}
        {save}
      </SignCard>
    );

  if (away || view !== "home") {
    // answers that are nowhere else: what keeps them stays in sight
    return lost ? (
      <section className="sign-card sign-start" aria-label={t("layerSpeedSigns")}>
        {warning}
        <div className="sign-more">{save}</div>
      </section>
    ) : null;
  }
  const open = signs?.filter((s) => signState(s, said.get(s.id)?.answer) === "open").length ?? 0;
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
          : !list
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
              setCurrent(nearestOpen(signs ?? [], said, [lng, lat]));
            }}
          >
            {t("signsStart")}
          </button>
        ) : null}
        {undoButton}
        {save}
      </div>
      {warning}
      {list ? (
        <div className="muted sign-credit">
          <p>{t("signsPrivate")}</p>
          <p>
            <LicensedText text={list.sources.join(" · ")} />
            {" · "}
            <a href={SIGNS_URL} target="_blank" rel="noopener noreferrer">
              {t("signsList")}
            </a>{" "}
            (<LicensedText text={list.license} />)
          </p>
        </div>
      ) : null}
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
  state,
  photosOpen,
  warning,
  onPhotos,
  onAnswer,
  onClose,
  children,
}: {
  sign: SignCheck;
  state: SignState;
  photosOpen: boolean;
  warning: React.ReactNode;
  onPhotos: (open: boolean) => void;
  onAnswer: (answer: SignAnswer, how: Pick<SignAnswered, "by" | "below">) => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const map = useMap();
  const card = useRef<HTMLElement>(null);
  /** Yes and No need something to go by: the photo on the screen, or a person who knows. */
  const [photoSeen, setPhotoSeen] = useState(false);
  const [knows, setKnows] = useState(false);
  const blind = !photoSeen && !knows;
  /** Yes needs a look below the sign too: a panel with hours is easy to miss. */
  const [below, setBelow] = useState<SignBelow>();
  const how = { by: photoSeen ? ("photo" as const) : ("place" as const), ...(below && { below }) };

  // to the sign, in the part of the map that the card and the panel leave
  useEffect(() => {
    const el = card.current;
    if (!map || !el) return;
    const zoom = Math.max(map.getZoom(), SIGN_ZOOM);
    const middle = (from = 0, to = 0) => (from - to) / 2;
    // MapLibre would keep padding when the card is closed.
    const offset = (): [number, number] => {
      const rect = el.getBoundingClientRect();
      const container = map.getContainer();
      const box = container.getBoundingClientRect();
      const credit = container.querySelector(".maplibregl-ctrl-attrib")?.getBoundingClientRect();
      const { top, bottom, left, right } = mapPadding();
      const own = map.getPadding();
      const above = Math.max(top, rect.bottom - box.top + 24);
      const below =
        credit?.height && !isMobile() ? Math.max(bottom, box.bottom - credit.top + 16) : bottom;
      return [
        middle(left, right) - middle(own.left, own.right),
        middle(above, below) - middle(own.top, own.bottom),
      ];
    };
    map.flyTo({
      center: sign.lngLat,
      zoom,
      offset: offset(),
      // a far one at once: a flight across the country loads all the tiles on the way
      maxDuration: 1500,
    });

    // Turning the phone can move both the card and the panel. Keep the sign in view
    // until the user moves the map. A resize itself fires movestart with the map still.
    let frame = 0;
    const resize = () => {
      // The sheet's ResizeObserver can still change the card height in this frame.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        map.easeTo({ center: sign.lngLat, zoom, offset: offset(), duration: 0 }, { toSign: true });
      });
    };
    const moved = (event: { type: string; toSign?: boolean }) => {
      if (map.isMoving() && !event.toSign) stop();
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      map.off("resize", resize);
      map.off("movestart", moved);
    };
    map.on("resize", resize);
    map.on("movestart", moved);
    return stop;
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

  const last = dayText(sign.last);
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
          <SignPhoto sign={sign} onSeen={setPhotoSeen} />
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
            {sign.edited ? (
              <p className="muted">{t("signEdited", { date: dayText(sign.edited) })}</p>
            ) : null}
            <button type="button" className="link-button" onClick={() => onPhotos(true)}>
              <Icon name="camera" size={16} /> {t("streetPhotos")}
            </button>
          </div>
        </div>
        {photoSeen ? null : (
          <label className="sign-knows">
            <input
              type="checkbox"
              checked={knows}
              onChange={(e) => setKnows(e.currentTarget.checked)}
            />
            {t("signKnows")}
          </label>
        )}
        <fieldset className="sign-below" disabled={blind}>
          <legend>{t("signBelow")}</legend>
          {BELOW.map(([value, text]) => (
            <label key={value}>
              <input
                type="radio"
                name="sign-below"
                checked={below === value}
                onChange={() => setBelow(value)}
              />
              {t(text)}
            </label>
          ))}
        </fieldset>
        <p className="sign-question">
          <strong>
            {t(
              state === "confirmed"
                ? "signConfirmed"
                : state === "said"
                  ? "signSaid"
                  : "signQuestion",
            )}
          </strong>{" "}
          <span className="muted">{t(below === "limits" ? "signBelowNo" : "signLook")}</span>
        </p>
        <div className="sign-answers">
          <button
            type="button"
            className="action primary"
            disabled={blind || !below || below === "limits"}
            onClick={() => onAnswer("right", how)}
          >
            {t("signYes")}
          </button>
          <button
            type="button"
            className="action"
            disabled={blind}
            onClick={() => onAnswer("wrong", how)}
          >
            {t("signNo")}
          </button>
          <button type="button" className="action" onClick={() => onAnswer("unclear", how)}>
            {t("signUnclear")}
          </button>
        </div>
        {warning}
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

const dayText = (day: string) =>
  new Date(`${day}T12:00:00`).toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** The sign, cut out of a photo. Signs from a register have none. `onSeen`: whether it is on the screen. */
function SignPhoto({
  sign: { photo },
  onSeen,
}: {
  sign: SignCheck;
  onSeen: (seen: boolean) => void;
}) {
  const loaded = useRef(new Set<string>());
  const [picture, setPicture] = useState<StreetPicture | null>();
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again
  useEffect(() => {
    if (!photo) return;
    const controller = new AbortController();
    setPicture(undefined);
    loaded.current.clear();
    onSeen(false);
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
  }, [photo, attempt, onSeen]);
  if (!photo) return null;
  const parts = picture ? signCrop(photo, picture) : [];
  const credit = picture ? [picture.author, picture.license].filter(Boolean).join(" · ") : "";
  return (
    <figure className="sign-photo">
      {picture ? (
        <div role="img" aria-label={t("signPhoto")}>
          {parts.map((part) => (
            <img
              key={`${part.src} ${part.left}`}
              src={part.src}
              alt=""
              draggable={false}
              onLoad={() => {
                loaded.current.add(`${part.src} ${part.left}`);
                if (loaded.current.size === parts.length) onSeen(true);
              }}
              onError={() => {
                setPicture(null);
                onSeen(false);
              }}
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
          <time dateTime={photo.taken}>{dayText(photo.taken)}</time>{" "}
          <LicensedText
            text={`${credit ? `© ${credit} · ` : ""}${picture.source}`}
            href={picture.sourceUrl}
          />
        </figcaption>
      ) : null}
    </figure>
  );
}
