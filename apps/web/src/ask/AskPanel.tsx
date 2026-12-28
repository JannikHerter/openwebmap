import {
  ASK_QUESTION_MAX,
  type AskAnswer,
  type AskAnswerRequest,
  type AskCheck,
  type AskCurrency,
  type AskLook,
  type AskParseResponse,
  type AskPlace,
  type AskPrice,
  type AskQuery,
  type AskWhere,
} from "@openwebmap/shared/ask";
import type { GeoJSONSource, MapLayerMouseEvent } from "maplibre-gl";
import {
  lazy,
  type ReactNode,
  Suspense,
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
import type { SavedPlace } from "../place/saved.ts";
import { PlaceInput } from "../search/PlaceInput.tsx";
import { type Place, searchPlaces } from "../search/photon.ts";
import type { Bounds } from "../search/pivot.ts";
import { type Asked, type AskedAt, type AskedBefore, useAppState, useDispatch } from "../state.tsx";
import { categoryIcon } from "../ui/categories.ts";
import { Icon } from "../ui/Icon.tsx";
import { fitPadding } from "../ui/layout.ts";
import { fetchAnswer, keptAnswer, parseQuestion } from "./api.ts";
import { useModelConsent } from "./consent.ts";
import { isPast } from "./dayOut.ts";
import { kindName, useKindNames } from "./kindNames.ts";
import { useAskStatus } from "./status.ts";
import {
  byTransit,
  locateAll,
  type Missing,
  ownDay,
  START,
  travelMode,
  withinReach,
} from "./where.ts";
import {
  type Chip,
  checkDetails,
  checkLabel,
  chipsOf,
  type FormatDistance,
  isClaim,
  kindsLabel,
  likelyReason,
  omit,
  pageUrl,
  placeOf,
  shortfall,
  sourceLabel,
  verdictOf,
} from "./wording.ts";
import "./ask.css";

const DayOut = lazy(() => import("./DayOut.tsx").then((m) => ({ default: m.DayOut })));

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
  outing: "askOuting",
  new: "askNew",
};

/** How far the list was scrolled, by question: Back from a place's card returns there. */
const scrolled = new Map<number, number>();

/** "Ask the map": a question, how it was understood, and the places that answer it. */
export function AskPanel() {
  const { ask } = useAppState();
  // each question starts afresh, with its own lookups
  return ask ? <Question key={ask.id} asked={ask} /> : null;
}

const whereOf = ({ where, stops }: AskQuery) =>
  JSON.stringify([where, ...stops.map((stop) => stop.where)]);

/** ... and when: another day the trains reach something else. */
const whenOf = ({ where, stops }: AskQuery) =>
  [where, ...stops.map((stop) => stop.where)].some(byTransit)
    ? JSON.stringify(stops.map(({ time }) => time ?? null))
    : "";
const isThere = (a: AskQuery, b: AskQuery) => whereOf(a) === whereOf(b) && whenOf(a) === whenOf(b);

const lookAt = ({ around, radiusM, route, reach }: AskedAt): AskLook => ({
  around,
  ...(radiusM ? { radiusM } : {}),
  ...(route ? { route } : {}),
  ...(reach ? { reach } : {}),
});

/** What the next question may compare with: the first place of the last stop, "something closer". */
function bestOf(answer: AskAnswer | undefined): Omit<AskedBefore, "at"> | undefined {
  const last = answer?.stops.at(-1);
  const place = last?.fits[0] ?? last?.further?.[0] ?? last?.closest[0];
  if (!place) return undefined;
  const { wish, detail } = place.checks.find((c) => c.wish.type === "price") ?? {};
  return {
    id: place.id,
    name: placeOf(place).name,
    distanceM: place.distanceM,
    ...(wish?.type === "price" && detail?.price !== undefined
      ? { price: { ...omitOptional(wish.price), max: detail.price } }
      : {}),
  };
}

/** "Cheaper", and cheaper still: what was compared with before doesn't come back. */
const pastOf = ({ id, past = [] }: AskedBefore) => [...new Set([id, ...past])].slice(0, 19);

const omitOptional = ({ optional: _, ...price }: AskPrice): AskPrice => price;

/** Cheaper than what costs nothing, or a cent, is nothing. */
const LEAST = 0.01;
/** Whether "cheaper" or "closer" has something to hold against: `near`, the distance's place. */
function comparable({ than, stops }: AskQuery, before: AskedBefore | undefined, near: boolean) {
  if (than !== "cheaper") return !than || (!!before && near);
  const [was, own] = [before?.price, stops.at(-1)?.price];
  return (was?.max ?? 0) > LEAST && (!own || (own.of === was?.of && inSameMoney(own, was)));
}
const inSameMoney = (a: AskPrice, b: AskPrice) =>
  a.among && b.currency
    ? a.among.includes(b.currency)
    : !a.currency || !b.currency || a.currency === b.currency;

/** "Cheaper" than the place before: that is a price like any other, "under €10" holds too. */
function compared(query: AskQuery, before: AskedBefore | undefined): AskQuery {
  const price = query.than === "cheaper" ? before?.price : undefined;
  if (!price) return query;
  const last = query.stops.length - 1;
  return {
    ...query,
    stops: query.stops.map((stop, i) => {
      if (i !== last) return stop;
      const own = stop.price && !stop.price.optional ? stop.price.max : Infinity;
      return {
        ...stop,
        price: { ...price, max: Math.min(own, Math.max(LEAST, price.max - LEAST)) },
      };
    }),
  };
}

/** What the service made of the question. A query without anything to look for is none. */
function understood(asked: Asked, answer: AskParseResponse): Asked {
  const query = answer.query?.stops.length ? withinReach(answer.query) : undefined;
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
  const same = asked.query && isThere(asked.query, query);
  return { ...asked, query, ...(at && same ? { at } : {}) };
}

function Question({ asked }: { asked: Asked }) {
  const { id, question, previous, before, agreed, query, model, picked, moved, at } = asked;
  const { options } = useAppState();
  const dispatch = useDispatch();
  const area = useAskStatus(true)?.area ?? WORLD;
  useKindNames();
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
  const whereKey = where && query && `${whereOf(query)} ${whenOf(query)}`;
  // "closer" than a place was means from where that was measured
  const near =
    query?.than && previous && !moved && whereOf(previous) === whereOf(query)
      ? before?.at
      : undefined;
  const same =
    near && previous && query && isThere(previous, query) && !isPast(near.leave, Date.now());
  // yesterday's question about "tomorrow" is about another day now
  const stale = !!at && isPast(at.leave, Date.now());
  // biome-ignore lint/correctness/useExhaustiveDependencies: `whereKey` stands for all places of the query, and `same` comes with it; a changed route option or area asks nothing again
  useEffect(() => {
    setMissing(undefined);
    if (!query || !where || (at && !stale)) return;
    if (same) {
      update((asked) => ({ ...asked, at: near }));
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    // (closer on another day: the trains are others, where one starts isn't)
    const start = where.kind === "reach" && !where.from ? near?.places[0] : undefined;
    const known = {
      picked: { ...(start ? { [START]: start } : {}), ...picked },
      saved: readStored<SavedPlace[]>("saved", []),
    };
    locateAll(query, area, options, known, signal)
      .then((found) => {
        if (signal.aborted) return;
        if ("need" in found) setMissing(found);
        else update((asked) => ({ ...asked, at: found }));
      })
      .catch(() => !signal.aborted && setFailed(true));
    return () => controller.abort();
  }, [whereKey, picked, at, stale, update, attempt]);

  // 3. The places
  const unsure = !!query && (query.notUnderstood.length > 0 || !comparable(query, before, !!near));
  const request = useMemo<AskAnswerRequest | undefined>(
    () =>
      query && at && !stale && !undecided
        ? {
            // where it is was found out here, "my mother" is nobody else's business
            query: {
              ...query,
              where: { kind: "map" },
              // (words nobody understood are the user's own)
              notUnderstood: [],
              together: undefined,
              stops: compared(query, before).stops.map(({ where: _where, ...stop }, i) => {
                const day = ownDay(query, i) ? undefined : (at.stops?.[i]?.day ?? at.day);
                return {
                  ...stop,
                  // a day out says when it is open that day, asked or not
                  ...(day && stop.time?.at !== "now"
                    ? { time: { ...(stop.time ?? { optional: true }), day } }
                    : {}),
                };
              }),
            },
            ...(unsure ? { unsure: true } : {}),
            ...lookAt(at),
            ...(at.stops
              ? {
                  looks: query.stops.map((_, i) => {
                    const own = at.stops?.[i];
                    return own ? lookAt(own) : null;
                  }),
                }
              : {}),
            ...(query.than === "closer" && before && near ? { nearerThanM: before.distanceM } : {}),
            // (its other dish for a euro less isn't "something cheaper")
            ...(query.than && before
              ? { except: [...new Set([before.id, ...(before.past ?? [])])] }
              : {}),
          }
        : undefined,
    [query, at, stale, before, near, unsure, undecided],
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
  const best = useMemo(() => bestOf(answer), [answer]);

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
        onClick={() => {
          const { back: _back, ...rest } = query;
          update((asked) => withQuery(asked, { ...rest, where: { kind: "map" } }));
        }}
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
          {model === "new" ? (
            <div className="ask-actions">
              <button
                type="button"
                className="action"
                onClick={() => dispatch({ type: "ask", question })}
              >
                {t("askAsNew")}
              </button>
            </div>
          ) : null}
          {searchInstead}
        </div>
      ) : null}
      {query && !undecided ? (
        <Understood
          asked={asked}
          query={query}
          compares={comparable(query, before, !!near)}
          currency={answer?.currency}
          onChange={(next) => {
            // (the pressed chip goes away: the focus mustn't go with it)
            heading.current?.focus({ preventScroll: true });
            update((asked) => withQuery(asked, next));
          }}
          onPick={(words, place) => {
            heading.current?.focus({ preventScroll: true });
            update(({ at: _at, ...asked }) => ({
              ...asked,
              picked: { ...asked.picked, [words]: place },
              moved: true,
            }));
          }}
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
        {answer?.outside ? t("askOutside") : null}
        {answer && !answer.outside && query ? (
          // the lists below show it; who listens hears that they are there
          <span className="visually-hidden">
            {answer.stops
              .map(({ fits }, i) => {
                const found = t("askFound", { n: fits.length });
                return answer.stops.length > 1 ? `${stopTitle(query, i)}: ${found}` : found;
              })
              .join(". ")}
          </span>
        ) : null}
      </p>
      {answer && !answer.outside && query ? (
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
              ...(best && at
                ? {
                    before: {
                      ...best,
                      at,
                      ...(query.than && before ? { past: pastOf(before) } : {}),
                    },
                  }
                : {}),
            })
          }
        />
      ) : null}
    </section>
  );
}

/** What goes along of the question before: the service takes the names out (`outline` in apps/ask). */
function outline(query: AskQuery, distance: FormatDistance): string {
  const unnamed = query.stops.map(({ name: _, where: _w, not, ...stop }) => ({
    ...stop,
    ...(not ? { not: omit(not, "names") } : {}),
  }));
  const { where } = query;
  const { stops, whole } = chipsOf(
    {
      ...query,
      stops: unnamed,
      where: where.kind === "reach" ? omit(where, "from") : { kind: "map" },
    },
    distance,
  );
  const labels = [...stops.flat(), ...whole].map(({ label }) => label);
  return [...labels, query.together].filter(Boolean).join(" · ");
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
  asked: { by, at, before },
  query,
  compares,
  currency,
  missing,
  onChange,
  onPick,
}: {
  asked: Asked;
  query: AskQuery;
  /** false: "cheaper", but nobody knows what the place before costs. */
  compares: boolean;
  currency: AskCurrency | undefined;
  missing: Missing | undefined;
  onChange: (query: AskQuery) => void;
  onPick: (words: string, place: Place) => void;
}) {
  const { formatDistance } = useDistances();
  const { stops, whole } = chipsOf(query, formatDistance, { currency, than: before?.name });
  /** The words the user wants to mean another place. */
  const [changing, setChanging] = useState<string>();
  /** The user's words for places, and what they were taken for. */
  const names = new Map<string, Place | undefined>();
  const name = (where: AskWhere, [first, second]: Place[] = []) => {
    if (where.kind === "place") names.set(where.text, first);
    if ("from" in where && where.from) names.set(where.from, first);
    if (where.kind === "route") names.set(where.to, second);
  };
  name(query.where, at?.places);
  for (const [i, { where }] of query.stops.entries())
    if (where) name(where, at?.stops?.[i]?.places);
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
      {compares ? null : (
        <p className="ask-unanswered">
          <Icon name="info" size={16} />
          <span>{t(query.than === "cheaper" ? "askNoPrice" : "askNoDistance")}</span>
        </p>
      )}
      {by === "model" ? <p className="hint">{t("askByModel")}</p> : null}
      {[...names].map(([words, place]) =>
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
          wanted={picking === changing}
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
  wanted,
  onPick,
}: {
  words: string;
  among: SavedPlace[];
  /** The user asked for it: its button is gone, and the focus goes on here. */
  wanted: boolean;
  onPick: (place: Place) => void;
}) {
  const [saved] = useState(() => readStored<SavedPlace[]>("saved", []));
  const title = words === START ? t("askWhichStart") : t("askWhichPlace", { words });
  return (
    <div className="ask-pick">
      <p dir="auto" role={wanted ? undefined : "alert"}>
        {title}
      </p>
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
        quietFocus={wanted}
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
    for (const { fits, further = [], closest } of answer?.stops ?? []) {
      for (const place of [...fits, ...further]) pins.set(place.id, { place, fits: true });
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

const stopTitle = (query: AskQuery, i: number) =>
  `${i + 1}. ${kindsLabel(query.stops[i]?.find ?? [])}`;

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
  const { at, taken } = asked;
  const { where } = query;
  const several = answer.stops.length > 1;
  const trip = several || where.kind === "route" || where.kind === "reach";
  const chosen = answer.stops.map(({ fits, further = [], closest }, i) => {
    const all = [...fits, ...further, ...closest];
    return all.find((p) => p.id === taken?.[i]) ?? all[0];
  });
  const ownDays = query.stops.some((_, i) => (ownDay(query, i) ?? at?.day) !== at?.day);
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
      {answer.stops.map(({ fits, further, closest, looked }, i) => {
        const rows = (places: AskPlace[], missed: boolean) => (
          <ul className="place-list">
            {places.map((place) => (
              <Result
                key={place.id}
                place={place}
                currency={answer.currency}
                missed={missed}
                onTheWay={(query.stops[i]?.where ?? query.where).kind === "route"}
                onOpen={onOpen}
                onHover={onHover}
                choose={
                  trip ? (
                    <label className="ask-choose">
                      <input
                        type="radio"
                        aria-label={`${t("askTake")}: ${placeOf(place).name}`}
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
        const title = stopTitle(query, i);
        const Group = several ? "h4" : "h3";
        const byTrain = where.kind === "reach" && where.mode === "transit";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a stop is known by its place in the row
          <section key={i} className="ask-stop" aria-label={several ? title : t("askTheMap")}>
            {several ? <h3>{title}</h3> : null}
            <div {...(trip ? { role: "radiogroup", "aria-label": title } : {})}>
              {fits.length ? (
                <>
                  <Group className="ask-group">{t(byTrain ? "askFitsReach" : "askFits")}</Group>
                  {byTrain ? <p className="muted small">{t("askReachNote")}</p> : null}
                  {rows(fits, false)}
                </>
              ) : (
                <p>{t(closest.length ? "askNoneFits" : "askNothing")}</p>
              )}
              {further?.length ? (
                <>
                  <Group className="ask-group">{t("askFurther")}</Group>
                  {rows(further, false)}
                </>
              ) : null}
              {closest.length ? (
                <>
                  <Group className="ask-group">{t("askClosest")}</Group>
                  {rows(closest, true)}
                </>
              ) : null}
            </div>
            <p className="muted small">{t("askLookedAt", { n: looked })}</p>
          </section>
        );
      })}
      {at?.leave && at.places[0] && chosen.some(Boolean) && !ownDays ? (
        <Suspense fallback={null}>
          <DayOut
            from={at.places[0].lngLat}
            stops={chosen.flatMap((p) => p ?? [])}
            leave={at.leave}
            back={query.back}
            withinMin={where.kind === "reach" ? where.withinMin : undefined}
          />
        </Suspense>
      ) : null}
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
  currency,
  missed,
  onTheWay,
  choose,
  onOpen,
  onHover,
}: {
  place: AskPlace;
  currency: AskCurrency | undefined;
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
  const kind = kindName(place.kind);
  const short = missed ? shortfall(place, formatDistance, currency) : undefined;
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
          <Check key={i} check={check} currency={currency} />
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
function Check({ check, currency }: { check: AskCheck; currency: AskCurrency | undefined }) {
  const { formatDistance } = useDistances();
  const { evidence } = check;
  const verdict = verdictOf(check);
  const claim = isClaim(check);
  const url = pageUrl(evidence?.url);
  const [open, close] = t(claim ? "askWebsiteSays" : "askQuote").split("{quote}");
  const details = checkDetails(check, formatDistance, currency).map((detail) => (
    <span key={detail}>
      {" · "}
      <bdi>{detail}</bdi>
    </span>
  ));
  return (
    <li className={`ask-check ${verdict}`}>
      <Icon name={VERDICT_ICON[verdict]} size={16} />
      <span>
        <span className="ask-verdict">{checkLabel(check, formatDistance, currency)}</span>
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
