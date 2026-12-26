import {
  ASK_QUESTION_MAX,
  type AskAnswer,
  type AskAnswerRequest,
  type AskCheck,
  type AskParseResponse,
  type AskPlace,
  type AskQuery,
} from "@openwebmap/shared/ask";
import type { GeoJSONSource, MapLayerMouseEvent } from "maplibre-gl";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { bboxOf, type LngLat } from "../lib/geo.ts";
import { type MessageKey, t } from "../lib/i18n.ts";
import { readStored } from "../lib/storage.ts";
import { trafficReportAt } from "../map/MapInteractions.tsx";
import { useMap } from "../map/MapView.tsx";
import { addPins, PIN_DOTS, PINS, removePins } from "../map/nearbyPins.ts";
import { kindLabel } from "../place/osmLabels.ts";
import type { SavedPlace } from "../place/saved.ts";
import { PlaceInput } from "../search/PlaceInput.tsx";
import { type Place, searchPlaces } from "../search/photon.ts";
import type { Bounds } from "../search/pivot.ts";
import { type Asked, useAppState, useDispatch } from "../state.tsx";
import { categoryIcon } from "../ui/categories.ts";
import { Icon } from "../ui/Icon.tsx";
import { fitPadding } from "../ui/layout.ts";
import { fetchAnswer, keptAnswer, parseQuestion } from "./api.ts";
import { useModelConsent } from "./consent.ts";
import { useAskStatus } from "./status.ts";
import { locate, type Missing, START, travelMode } from "./where.ts";
import {
  type Chip,
  checkDetails,
  checkLabel,
  chipsOf,
  type FormatDistance,
  isClaim,
  kindsLabel,
  likelyReason,
  pageUrl,
  placeOf,
  shortfall,
  sourceLabel,
  verdictOf,
} from "./wording.ts";
import "./ask.css";

const WORLD: Bounds = [-180, -90, 180, 90];
/** Stops a trip can have (the app's directions). */
const MAX_WAYPOINTS = 6;

/** Why there is no more than what our rules understood. */
const REFUSED: Record<Exclude<NonNullable<Asked["model"]>, "consent" | "declined">, MessageKey> = {
  off: "askOff",
  budget: "askBudget",
  visitor: "askVisitor",
  failed: "askFailed",
  unrelated: "askUnrelated",
};

/** How far the list was scrolled, by question: Back from a place's card returns there. */
const scrolled = new Map<number, number>();

/** "Ask the map": a question, how it was understood, and the places that answer it. */
export function AskPanel() {
  const { ask } = useAppState();
  // each question starts afresh, with its own lookups
  return ask ? <Question key={ask.id} asked={ask} /> : null;
}

/** What the service made of the question. A query without anything to look for is none. */
function understood(asked: Asked, answer: AskParseResponse): Asked {
  const query = answer.query?.stops.length ? answer.query : undefined;
  const model = "model" in answer ? answer.model : query ? undefined : "unrelated";
  return {
    ...asked,
    by: answer.by,
    ...(query ? { query } : {}),
    ...(model ? { model } : {}),
  };
}

/** The question with another query. Where to look stays, unless that is what changed. */
function withQuery({ at, taken: _taken, ...asked }: Asked, query: AskQuery): Asked {
  const same = JSON.stringify(asked.query?.where) === JSON.stringify(query.where);
  return { ...asked, query, ...(at && same ? { at } : {}) };
}

function Question({ asked }: { asked: Asked }) {
  const { id, question, previous, agreed, query, model, picked, at } = asked;
  const { options } = useAppState();
  const dispatch = useDispatch();
  const area = useAskStatus(true)?.area ?? WORLD;
  const [consent, setConsent] = useModelConsent();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [missing, setMissing] = useState<Missing>();
  const section = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const update = useCallback(
    (changes: (asked: Asked) => Asked) => dispatch({ type: "updateAsk", id, changes }),
    [dispatch, id],
  );

  // the search box closed: continue here, as on a place's card
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const body = section.current?.closest(".panel-body");
    if (!body) return;
    body.scrollTo(0, scrolled.get(id) ?? 0);
    return () => void scrolled.set(id, body.scrollTop);
  }, [id]);

  // 1. What does the question ask for? Only its words go out, and what the one before asked.
  const unread = !query && !model;
  const mayUseModel = agreed || consent === "always";
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed setting asks nothing again
  useEffect(() => {
    if (!unread) return;
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    parseQuestion(
      {
        question,
        ...(previous ? { previous } : {}),
        ...(mayUseModel ? { model: true } : {}),
      },
      signal,
    )
      .then((answer) => !signal.aborted && update((asked) => understood(asked, answer)))
      .catch(() => !signal.aborted && setFailed(true));
    return () => controller.abort();
  }, [unread, question, previous, update, attempt]);
  const undecided = model === "consent" && consent !== "never";

  // 2. Where? Found out on the device.
  const where = undecided ? undefined : query?.where;
  const whereKey = where && JSON.stringify(where);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `whereKey` stands for `where`; a changed route option or area asks nothing again
  useEffect(() => {
    setMissing(undefined);
    if (!where || at) return;
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    const known = { picked: picked ?? {}, saved: readStored<SavedPlace[]>("saved", []) };
    locate(where, area, options, known, signal)
      .then((found) => {
        if (signal.aborted) return;
        if ("need" in found) setMissing(found);
        else update((asked) => ({ ...asked, at: found }));
      })
      .catch(() => !signal.aborted && setFailed(true));
    return () => controller.abort();
  }, [whereKey, picked, at, update, attempt]);

  // 3. The places
  const request = useMemo<AskAnswerRequest | undefined>(
    () =>
      query && at && !undecided
        ? {
            // where it is was found out here, "my mother" is nobody else's business
            query: { ...query, where: { kind: "map" } },
            around: at.around,
            ...(at.radiusM ? { radiusM: at.radiusM } : {}),
            ...(at.route ? { route: at.route } : {}),
          }
        : undefined,
    [query, at, undecided],
  );
  const [fetched, setFetched] = useState<{ request: AskAnswerRequest; answer: AskAnswer }>();
  const fresh = fetched?.request === request ? fetched?.answer : undefined;
  const [looks, setLooks] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `looks` sees whether it is still kept
  const answer = useMemo(() => fresh ?? (request && keptAnswer(request)), [fresh, request, looks]);
  // back in this tab after a while: "open now" was true then
  useEffect(() => {
    if (!request) return;
    const look = () => {
      if (document.hidden || keptAnswer(request)) return;
      setFetched(undefined);
      setLooks((n) => n + 1);
    };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [request]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks once more
  useEffect(() => {
    if (!request || answer) return;
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    fetchAnswer(request, signal)
      .then((answer) => !signal.aborted && setFetched({ request, answer }))
      .catch(() => !signal.aborted && setFailed(true));
    return () => controller.abort();
  }, [request, answer, attempt]);

  const open = useCallback(
    (found: AskPlace) => {
      const place = placeOf(found);
      const overture = !place.osm;
      dispatch({
        type: "showPlace",
        place,
        fromAsk: true,
        ...(overture ? { lookingUp: true as const } : {}),
      });
      if (!overture) return; // (the card looks up OSM's places itself)
      searchPlaces(place.name, { near: place.lngLat, zoom: 16, limit: 15 })
        .then((all) => all.find((p) => p.id === place.id))
        .catch(() => undefined)
        .then((full) =>
          dispatch(
            full ? { type: "enrichPlace", place: full } : { type: "lookedUp", id: place.id },
          ),
        );
    },
    [dispatch],
  );
  const hover = usePins(answer, !!fresh, open);

  const searchInstead = (
    <button
      type="button"
      className="link-button"
      onClick={() => dispatch({ type: "searchInstead", text: question })}
    >
      <Icon name="search" size={18} /> {t("askSearchInstead")}
    </button>
  );
  const refused = model && model !== "consent" && model !== "declined" ? REFUSED[model] : undefined;
  const never = model === "consent" && consent === "never";
  const useMapArea =
    query && query.where.kind !== "map" ? (
      <button
        type="button"
        className="action"
        onClick={() => update((asked) => withQuery(asked, { ...query, where: { kind: "map" } }))}
      >
        {t("askUseMap")}
      </button>
    ) : null;
  const busy = failed ? undefined : unread ? "askReading" : where && !missing && !answer;

  return (
    <section ref={section} className="ask">
      <h2 ref={heading} tabIndex={-1} dir="auto">
        {question}
      </h2>
      {undecided ? (
        <Consent
          question={question}
          {...(previous ? { previous } : {})}
          onSend={(text, always) => {
            if (always) setConsent("always");
            update(({ query: _q, model: _m, by: _b, at: _a, ...asked }) => ({
              ...asked,
              question: text,
              agreed: true,
            }));
          }}
          onDecline={() =>
            query
              ? update((asked) => ({ ...asked, model: "declined" }))
              : dispatch({ type: "searchInstead", text: question })
          }
        />
      ) : null}
      {refused || never ? (
        <div className="ask-note">
          <p>{t(refused ?? "askNever")}</p>
          {searchInstead}
        </div>
      ) : null}
      {query && !undecided ? (
        <Understood
          asked={asked}
          query={query}
          onChange={(next) => {
            // (the pressed chip goes away: the focus mustn't go with it)
            heading.current?.focus({ preventScroll: true });
            update((asked) => withQuery(asked, next));
          }}
          onPick={(words, place) =>
            update(({ at: _at, ...asked }) => ({
              ...asked,
              picked: { ...asked.picked, [words]: place },
            }))
          }
          missing={missing}
        />
      ) : null}
      {missing?.need === "position" ? (
        <div className="ask-note" role="alert">
          <p>{t("askNoPosition")}</p>
          <div className="ask-actions">
            {useMapArea}
            <button type="button" className="action" onClick={() => setAttempt((n) => n + 1)}>
              {t("tryAgain")}
            </button>
          </div>
        </div>
      ) : null}
      {missing?.need === "route" ? (
        <div className="ask-note" role="alert">
          <p>{t("askNoRoute", { from: missing.from.name, to: missing.to.name })}</p>
          <div className="ask-actions">{useMapArea}</div>
        </div>
      ) : null}
      {failed ? (
        <div className="ask-note" role="alert">
          <p className="status error">{t("askError")}</p>
          <div className="ask-actions">
            <button type="button" className="action" onClick={() => setAttempt((n) => n + 1)}>
              {t("tryAgain")}
            </button>
            {searchInstead}
          </div>
        </div>
      ) : null}
      <p className="muted" role="status">
        {busy ? t(busy === true ? "askLooking" : busy) : null}
      </p>
      {answer && query ? (
        <Answers asked={asked} query={query} answer={answer} onOpen={open} onHover={hover} />
      ) : null}
      {answer?.outside ? <div className="ask-note">{searchInstead}</div> : null}
      {query && !undecided && !unread ? (
        <FollowUp
          onAsk={(next) =>
            dispatch({
              type: "ask",
              question: next,
              previous: query,
              ...(picked ? { picked } : {}),
            })
          }
        />
      ) : null}
    </section>
  );
}

/** What goes along of the question before: the service takes the names out (`outline` in apps/ask). */
function outline(query: AskQuery, distance: FormatDistance): string {
  const unnamed = query.stops.map(({ name: _, ...stop }) => stop);
  const { stops, whole } = chipsOf({ ...query, stops: unnamed, where: { kind: "map" } }, distance);
  return [...stops.flat(), ...whole].map(({ label }) => label).join(" · ");
}

/** Before a question's text goes to Anthropic: what goes, what doesn't, and the text to change. */
function Consent({
  question,
  previous,
  onSend,
  onDecline,
}: {
  question: string;
  previous?: AskQuery;
  onSend: (question: string, always: boolean) => void;
  onDecline: () => void;
}) {
  const [text, setText] = useState(question);
  const title = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  const { formatDistance } = useDistances();
  const words = text.trim();
  return (
    <section className="ask-consent" aria-labelledby={title}>
      <h3 id={title} ref={heading} tabIndex={-1}>
        {t("askConsentTitle")}
      </h3>
      <p>{t("askConsentText")}</p>
      <p>{t("askConsentNames")}</p>
      {previous ? (
        <p>{t("askConsentPrevious", { words: outline(previous, formatDistance) })}</p>
      ) : null}
      <label className="ask-field">
        <span className="hint">{t("askConsentField")}</span>
        <textarea
          rows={3}
          dir="auto"
          maxLength={ASK_QUESTION_MAX}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="ask-actions">
        <button
          type="button"
          className="action primary"
          disabled={!words}
          onClick={() => onSend(words, false)}
        >
          {t("askSend")}
        </button>
        <button
          type="button"
          className="action"
          disabled={!words}
          onClick={() => onSend(words, true)}
        >
          {t("askAlways")}
        </button>
        <button type="button" className="action" onClick={onDecline}>
          {t("askDontSend")}
        </button>
      </div>
      <p className="hint">{t("askConsentHint")}</p>
    </section>
  );
}

/** The question as chips to take away, what nobody can tell, and which places its words mean. */
function Understood({
  asked: { by, at },
  query,
  missing,
  onChange,
  onPick,
}: {
  asked: Asked;
  query: AskQuery;
  missing: Missing | undefined;
  onChange: (query: AskQuery) => void;
  onPick: (words: string, place: Place) => void;
}) {
  const { formatDistance } = useDistances();
  const { stops, whole } = chipsOf(query, formatDistance);
  /** The words the user wants to mean another place. */
  const [changing, setChanging] = useState<string>();
  const { where } = query;
  const names: [words: string, place: Place | undefined][] =
    where.kind === "place"
      ? [[where.text, at?.places[0]]]
      : where.kind === "route"
        ? [
            ...(where.from ? [[where.from, at?.places[0]] as [string, Place | undefined]] : []),
            [where.to, at?.places[1]],
          ]
        : [];
  const picking = changing ?? (missing?.need === "place" ? missing.text : undefined);
  return (
    <div className="ask-understood">
      <h3>{t("askUnderstood")}</h3>
      {stops.map((chips, i) => (
        <Chips
          // biome-ignore lint/suspicious/noArrayIndexKey: a stop is known by its place in the row
          key={i}
          chips={i === stops.length - 1 ? [...chips, ...whole] : chips}
          {...(stops.length > 1 ? { number: i + 1 } : {})}
          onChange={onChange}
        />
      ))}
      {query.notUnderstood.length ? (
        <p className="ask-unanswered">
          <Icon name="info" size={16} />
          <span>{t("askNotUnderstood", { words: query.notUnderstood.join(" · ") })}</span>
        </p>
      ) : null}
      {by === "model" ? <p className="hint">{t("askByModel")}</p> : null}
      {names.map(([words, place]) =>
        place && picking !== words ? (
          <p key={words} className="ask-meant">
            <span dir="auto">
              {t("askMeant", { words, place: place.name })}
              {place.address ? <span className="muted"> · {place.address}</span> : null}
            </span>{" "}
            <button type="button" className="link-button" onClick={() => setChanging(words)}>
              {t("askOtherPlace")}
            </button>
          </p>
        ) : null,
      )}
      {picking !== undefined ? (
        <PickPlace
          key={picking}
          words={picking}
          among={missing?.need === "place" ? missing.among : []}
          onPick={(place) => {
            setChanging(undefined);
            onPick(picking, place);
          }}
        />
      ) : null}
    </div>
  );
}

function Chips({
  chips,
  number,
  onChange,
}: {
  chips: Chip[];
  number?: number;
  onChange: (query: AskQuery) => void;
}) {
  return (
    <ul className="ask-chips">
      {number ? <li className="muted">{number}.</li> : null}
      {chips.map(({ key, label, without }) => (
        <li key={key}>
          {without ? (
            <button
              type="button"
              className="chip-button"
              aria-label={t("removePlace", { name: label })}
              onClick={() => onChange(without)}
            >
              <bdi>{label}</bdi> <Icon name="close" size={14} />
            </button>
          ) : (
            <span className="ask-chip">
              <bdi>{label}</bdi>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** "Which place is “my mother”?": from the saved places, or searched for. */
function PickPlace({
  words,
  among,
  onPick,
}: {
  words: string;
  among: SavedPlace[];
  onPick: (place: Place) => void;
}) {
  const [saved] = useState(() => readStored<SavedPlace[]>("saved", []));
  const title = words === START ? t("askWhichStart") : t("askWhichPlace", { words });
  return (
    <div className="ask-pick">
      <p dir="auto">{title}</p>
      {among.length ? (
        <ul className="place-list">
          {among.map((place) => (
            <li key={place.id}>
              <button type="button" className="list-item" onClick={() => onPick(place)}>
                <Icon name={place.label ?? categoryIcon(place.category)} />
                <span className="list-item-text">
                  <span className="result-name">{place.name}</span>
                  <span className="result-address">
                    {[place.list, place.address].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <PlaceInput
        value={null}
        choiceKey={words}
        ariaLabel={title}
        placeholder={t("searchPlaceholder")}
        suggestions={saved}
        allowMyLocation={words === START}
        floating
        onChange={(place) => {
          if (place) onPick(place);
        }}
      />
    </div>
  );
}

function FollowUp({ onAsk }: { onAsk: (question: string) => void }) {
  const [text, setText] = useState("");
  return (
    <form
      className="ask-follow"
      onSubmit={(e) => {
        e.preventDefault();
        const next = text.trim();
        if (!next) return;
        // the next question is a page of its own: it starts at its heading
        (document.activeElement as HTMLElement | null)?.blur();
        onAsk(next);
      }}
    >
      <input
        type="text"
        dir="auto"
        enterKeyHint="search"
        maxLength={ASK_QUESTION_MAX}
        aria-label={t("askFollowUp")}
        placeholder={t("askFollowUpHint")}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" className="action primary" disabled={!text.trim()}>
        {t("askSubmit")}
      </button>
    </form>
  );
}

/** Pins with names like the nearby list's, the quieter ones for what only comes closest. */
function usePins(
  answer: AskAnswer | undefined,
  fit: boolean,
  onOpen: (place: AskPlace) => void,
): (id: string | undefined) => void {
  const map = useMap();
  const hovered = useRef<string | undefined>(undefined);
  /** Moves of the user's: one while the answer was on its way keeps the map where they put it. */
  const moved = useRef(false);
  useEffect(() => {
    if (!map) return;
    const onStart = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) moved.current = true;
    };
    map.on("movestart", onStart);
    return () => {
      map.off("movestart", onStart);
      removePins(map);
    };
  }, [map]);
  useEffect(() => {
    if (!map) return;
    const pins = new Map<string, { place: AskPlace; fits: boolean }>();
    for (const { fits, closest } of answer?.stops ?? []) {
      for (const place of fits) pins.set(place.id, { place, fits: true });
      for (const place of closest)
        if (!pins.has(place.id)) pins.set(place.id, { place, fits: false });
    }
    const draw = () => {
      addPins(map);
      (map.getSource(PINS) as GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: [...pins.values()].map(({ place, fits }) => ({
          type: "Feature",
          properties: { id: place.id, name: placeOf(place).name, open: fits },
          geometry: { type: "Point", coordinates: [place.lon, place.lat] },
        })),
      });
    };
    const onClick = (e: MapLayerMouseEvent) => {
      if (trafficReportAt(map, e.point)) return; // the report on it opens instead
      const pin = pins.get(String(e.features?.[0]?.properties?.id));
      if (pin) onOpen(pin.place);
    };
    draw();
    map.on("style.load", draw);
    map.on("click", PIN_DOTS, onClick);
    if (fit && pins.size && !moved.current) {
      // what fits, else what comes closest: the list's first ones
      const all = [...pins.values()];
      const fitting = all.filter((pin) => pin.fits);
      const [w, s, e, n] = bboxOf(
        (fitting.length ? fitting : all)
          .slice(0, 10)
          .map(({ place }): LngLat => [place.lon, place.lat]),
      );
      map.fitBounds(
        [
          [w, s],
          [e, n],
        ],
        { ...fitPadding(map), maxZoom: 16, duration: 600 },
      );
    }
    moved.current = false;
    return () => {
      map.off("style.load", draw);
      map.off("click", PIN_DOTS, onClick);
    };
  }, [map, answer, fit, onOpen]);
  return useCallback(
    (id) => {
      const before = hovered.current;
      hovered.current = id;
      if (before === id || !map?.getSource(PINS)) return;
      if (before) map.setFeatureState({ source: PINS, id: before }, { hover: false });
      if (id) map.setFeatureState({ source: PINS, id }, { hover: true });
    },
    [map],
  );
}

/** The places per stop, what fits first. For an outing or a way they can go into a trip. */
function Answers({
  asked,
  query,
  answer,
  onOpen,
  onHover,
}: {
  asked: Asked;
  query: AskQuery;
  answer: AskAnswer;
  onOpen: (place: AskPlace) => void;
  onHover: (id: string | undefined) => void;
}) {
  const dispatch = useDispatch();
  if (answer.outside) return <p>{t("askOutside")}</p>;
  const { at, taken } = asked;
  const { where } = query;
  const several = answer.stops.length > 1;
  const trip = several || where.kind === "route";
  const chosen = answer.stops.map(({ fits, closest }, i) => {
    const all = [...fits, ...closest];
    return all.find((p) => p.id === taken?.[i]) ?? all[0];
  });
  const planTrip = () => {
    const mode = travelMode(where);
    const [from = null, to] = where.kind === "place" ? [] : (at?.places ?? []);
    const stops = chosen.flatMap((p) => (p ? [placeOf(p)] : []));
    dispatch({ type: "openDirections" });
    if (mode) dispatch({ type: "setMode", mode });
    dispatch({
      type: "setWaypoints",
      waypoints: [from, ...stops.slice(0, MAX_WAYPOINTS - (to ? 2 : 1)), ...(to ? [to] : [])],
    });
  };
  return (
    <>
      {answer.stops.map(({ fits, closest, looked }, i) => {
        const rows = (places: AskPlace[], missed: boolean) => (
          <ul className="place-list">
            {places.map((place) => (
              <Result
                key={place.id}
                place={place}
                missed={missed}
                onTheWay={query.where.kind === "route"}
                onOpen={onOpen}
                onHover={onHover}
                choose={
                  trip ? (
                    <label className="ask-choose">
                      <input
                        type="radio"
                        name={`ask-stop-${i}`}
                        checked={chosen[i]?.id === place.id}
                        onChange={() =>
                          dispatch({
                            type: "updateAsk",
                            id: asked.id,
                            changes: (asked) => ({
                              ...asked,
                              taken: { ...asked.taken, [i]: place.id },
                            }),
                          })
                        }
                      />
                      <span>{t("askTake")}</span>
                    </label>
                  ) : null
                }
              />
            ))}
          </ul>
        );
        const title = `${i + 1}. ${kindsLabel(query.stops[i]?.find ?? [])}`;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a stop is known by its place in the row
          <section key={i} className="ask-stop" aria-label={several ? title : t("askTheMap")}>
            {several ? <h3>{title}</h3> : null}
            {fits.length ? (
              <>
                <h4>{t("askFits")}</h4>
                {rows(fits, false)}
              </>
            ) : (
              <p>{t(closest.length ? "askNoneFits" : "askNothing")}</p>
            )}
            {closest.length ? (
              <>
                <h4>{t("askClosest")}</h4>
                {rows(closest, true)}
              </>
            ) : null}
            <p className="muted small">{t("askLookedAt", { n: looked })}</p>
          </section>
        );
      })}
      {trip && chosen.some(Boolean) ? (
        <button type="button" className="action primary ask-trip" onClick={planTrip}>
          <Icon name="directions" size={18} /> {t("askDirections")}
        </button>
      ) : null}
    </>
  );
}

function Result({
  place,
  missed,
  onTheWay,
  choose,
  onOpen,
  onHover,
}: {
  place: AskPlace;
  /** Say which wishes it doesn't meet. */
  missed: boolean;
  /** The distance is one from the way, not from the middle. */
  onTheWay: boolean;
  choose: ReactNode;
  onOpen: (place: AskPlace) => void;
  onHover: (id: string | undefined) => void;
}) {
  const { formatDistance } = useDistances();
  const name = placeOf(place).name;
  const kind = kindLabel(place.kind);
  const short = missed ? shortfall(place, formatDistance) : undefined;
  const distance = formatDistance(place.distanceM);
  return (
    <li
      className="ask-place"
      onMouseEnter={() => onHover(place.id)}
      onMouseLeave={() => onHover(undefined)}
    >
      <button type="button" className="list-item" onClick={() => onOpen(place)}>
        <Icon name={categoryIcon(place.kind)} />
        <span className="list-item-text">
          <span className="result-name" dir="auto">
            {name}
          </span>
          <span className="result-address">
            {[
              kind !== name && kind,
              onTheWay ? t("offRoute", { dist: distance }) : distance,
              place.address,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {place.credit ? <span className="result-address">© {place.credit}</span> : null}
          {short?.missed.length ? (
            <span className="ask-short">{t("askMisses", { wishes: short.missed.join(", ") })}</span>
          ) : null}
          {short?.unsure.length ? (
            <span className="ask-short">
              {t("askNotSure", { wishes: short.unsure.join(", ") })}
            </span>
          ) : null}
          {short?.unknown.length ? (
            <span className="ask-short">
              {t("askNotKnown", { wishes: short.unknown.join(", ") })}
            </span>
          ) : null}
        </span>
      </button>
      {choose}
      <ul className="ask-checks">
        {place.checks.map((check, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the checks of an answer don't move
          <Check key={i} check={check} />
        ))}
      </ul>
    </li>
  );
}

const VERDICT_ICON = {
  yes: "check",
  no: "close",
  likely: "check",
  unsure: "question",
  unknown: "question",
} as const;

/** One wish: yes, no, not sure or not known, in words, and who says so. */
function Check({ check }: { check: AskCheck }) {
  const { formatDistance } = useDistances();
  const { evidence } = check;
  const verdict = verdictOf(check);
  const claim = isClaim(check);
  const url = pageUrl(evidence?.url);
  const [open, close] = t(claim ? "askWebsiteSays" : "askQuote").split("{quote}");
  const details = checkDetails(check, formatDistance).map((detail) => (
    <span key={detail}>
      {" · "}
      <bdi>{detail}</bdi>
    </span>
  ));
  return (
    <li className={`ask-check ${verdict}`}>
      <Icon name={VERDICT_ICON[verdict]} size={16} />
      <span>
        <span className="ask-verdict">{checkLabel(check, formatDistance)}</span>
        {verdict === "unsure" ? null : details}
        {verdict === "likely" ? <span className="ask-evidence">{likelyReason(check)}</span> : null}
        {evidence ? (
          <span className="ask-evidence">
            {evidence.quote ? (
              <>
                {open}
                <bdi>{evidence.quote}</bdi>
                {close}{" "}
              </>
            ) : null}
            {url ? (
              <a href={url} target="_blank" rel="noopener noreferrer nofollow">
                {sourceLabel(evidence)}
              </a>
            ) : (
              sourceLabel(evidence)
            )}
            {/* what this one source says, not the answer */}
            {verdict === "unsure" ? details : null}
          </span>
        ) : null}
        {claim ? <span className="ask-first">{t("askBeforeOrder")}</span> : null}
      </span>
    </li>
  );
}
