import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { LngLat } from "../lib/geo.ts";
import { type Failure, failureOf } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { ownLink, parseShared } from "../lib/incoming.ts";
import { isViewingLive } from "../live/LiveShare.tsx";
import { currentView } from "../map/MapView.tsx";
import { focusReturn } from "../map/mapA11y.ts";
import { routePosition } from "../nav/gps.ts";
import { listsOf, splitEmoji, withoutExtraDot } from "../place/lists.ts";
import { kindLabel } from "../place/osmLabels.ts";
import type { SavedPlace } from "../place/saved.ts";
import { useDispatch } from "../state.tsx";
import { AddressText } from "../ui/AddressText.tsx";
import { CATEGORIES, categoryIcon } from "../ui/categories.ts";
import { Icon } from "../ui/Icon.tsx";
import { scheduleSearch, searchDelay, stillMatching } from "./asYouType.ts";
import { parseCoordinates } from "./coords.ts";
import { placeList } from "./floatingList.ts";
import { normalize, parseQuery, type QueryIntent } from "./intent.ts";
import { intentDetails, intentTitle } from "./intentLabels.ts";
import { withOwnMatches } from "./order.ts";
import {
  type BrandMatch,
  firstSettlement,
  hasCachedSearch,
  isSettlement,
  type Place,
  search,
  searchPlaces,
} from "./photon.ts";
import { lastPosition, PIVOT_POSITION_MAX_AGE_MS, searchPivot } from "./pivot.ts";
import { awaitPlaceKinds, usePlaceKinds } from "./placeKinds.ts";
import { findPlusCode, plusCodeSpot } from "./plusCode.ts";
import { withoutNumber } from "./streetNumber.ts";

interface Props {
  value: Place | null;
  /** The page or waypoint this choice belongs to. The field can outlive either. */
  choiceKey: string | number;
  placeholder: string;
  onChange: (place: Place | null) => void;
  /** Typing or choosing a result, even before a place is committed. */
  onEdit?: () => void;
  /** Shown above the results when the input is empty and focused. */
  suggestions?: Place[];
  allowMyLocation?: boolean;
  autoFocus?: boolean;
  /**
   * Focused when it first appears, ready to type, but nobody has asked for the suggestions yet:
   * they open with the first key or click.
   */
  quietFocus?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  onFocusChange?: (focused: boolean) => void;
  ariaLabel?: string;
  /** Extra detail about the chosen place, hidden while editing a new query. */
  description?: string | undefined;
  /**
   * If set, a query naming a category offers the nearby list first: "Apotheke" → "Pharmacies ·
   * Nearby", "pizza in Köln open now" → "Pizza · Restaurants · Open now · Near Köln". `anchor`:
   * the place it named, or the user's position for "near me" (if they allow it).
   */
  onCategory?: (intent: QueryIntent, anchor?: Place) => void;
  /** If set, a query naming a chain ("IKEA") offers "IKEA · All locations" first. */
  onBrand?: (brand: BrandMatch) => void;
  /** Text to search for when the field appears (shared from another app). */
  initialQuery?: string | undefined;
  /** The results list floats over the page, not cut off by a panel that scrolls. */
  floating?: boolean;
  /**
   * If set, the results end with "Can't find it? Add a missing place" (ui/AddPlacePanel.tsx),
   * which hands over what was typed.
   */
  onAddMissing?: (query: string) => void;
}

const BRAND_PREFIX = "brand:";
const INTENT_ID = "intent:nearby";
/** The "Add street number" row under a street: this and the street's id. */
const NUMBER_PREFIX = "number:";
/** The "Show more" row under a long list (hundreds of saved places). */
const MORE_ID = "more";
/** So many options at first, and more with each "Show more". */
const PAGE = 100;

/** What the user calls a saved place: their label for it, and its lists (saved places come in as suggestions). */
const ownWords = (p: Place): string[] => {
  const { ownLabel } = p as SavedPlace;
  return [...(ownLabel ? [ownLabel] : []), ...listsOf(p as SavedPlace)];
};
// Keep the browser's casing for search (in Turkish, I → ı). List identity is device-independent.
const savedNameKey = (name: string) => withoutExtraDot(name.toLocaleLowerCase());
/** A list's name or a label as typed: with or without its emoji. */
const isNamed = (name: string, query: string) =>
  [name, splitEmoji(name).text].some((n) => savedNameKey(n) === query);

/** A nearby search can use an approximate position. A route needs a fresh, usable one. */
export async function myLocationPlace(use: "route" | "nearby" = "route"): Promise<Place> {
  const pos =
    use === "route"
      ? await routePosition()
      : await new Promise<GeolocationPosition>((resolve, reject) =>
          navigator.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: true,
            timeout: 10_000,
            maximumAge: 30_000,
          }),
        );
  return {
    id: "my-location",
    name: t("myLocation"),
    lngLat: [pos.coords.longitude, pos.coords.latitude],
    isMyLocation: true,
  };
}

/** A spot a plus code names; `town`: the place a short code was found from. */
function plusCodePlace(code: string, at: LngLat, town?: Place): Place {
  return {
    id: `pin:${at[0].toFixed(6)},${at[1].toFixed(6)}`,
    name: town ? `${code} ${town.name}` : code,
    address: [t("plusCode"), town?.name].filter(Boolean).join(" · "),
    lngLat: at,
    isPin: true,
  };
}

/** Keep the same request if typing returns to a query before its answer arrives. */
function startSearch(
  words: string,
  brands: boolean,
  where: string | undefined,
  bias: ReturnType<typeof searchBias>,
) {
  const controller = new AbortController();
  const options = { ...bias, signal: controller.signal };
  const answer = Promise.all([
    search(words, { ...options, brands }),
    where
      ? searchPlaces(where, { ...options, limit: 1 })
          .then((found) => found[0])
          .catch(() => undefined)
      : undefined,
  ]);
  return { controller, answer };
}

/** Whether the `location` of "Köln Apotheke" is a town, and the whole no place's name. */
function isTownOf(
  place: Place | undefined,
  { location }: { location: string },
  query: string,
  found: Place[],
): boolean {
  const key = (name = "") =>
    normalize(name)
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
  const same = (a: string[], b: string[]) => a.toSorted().join(" ") === b.toSorted().join(" ");
  const names = (p: Place) => [p.name, p.localName].map((name) => key(name));
  return (
    !!place &&
    isSettlement(place) &&
    names(place).some((name) => same(name, key(location))) &&
    // "Zoo Berlin" is the zoo's name, whichever way round
    !found.some((p) => names(p).some((name) => same(name, key(query))))
  );
}

type Searches = Map<string, ReturnType<typeof startSearch>>;

function cancelAll(searches: Searches) {
  for (const { controller } of searches.values()) controller.abort();
  searches.clear();
}

/** Around the user while on the map, else its middle, even before the style has loaded. */
function searchBias() {
  // The view follows a watched live share: don't tell the search server where that is.
  if (isViewingLive()) return {};
  const view = currentView();
  const near = searchPivot(view.center, view.bounds, lastPosition(), Date.now());
  return { near, zoom: view.zoom };
}

function dedupe(places: Place[]): Place[] {
  const seen = new Set<string>();
  return places.filter((p) => !seen.has(p.id) && seen.add(p.id));
}

export function PlaceInput({
  value,
  choiceKey,
  placeholder,
  onChange,
  onEdit,
  suggestions = [],
  allowMyLocation,
  autoFocus,
  quietFocus = false,
  leading,
  trailing,
  onFocusChange,
  ariaLabel,
  description,
  onCategory,
  onBrand,
  initialQuery,
  floating,
  onAddMissing,
}: Props) {
  const dispatch = useDispatch();
  const [text, setText] = useState(value?.name ?? "");
  const [results, setResults] = useState<Place[]>([]);
  const [brand, setBrand] = useState<BrandMatch | undefined>();
  /** The chain's nearest stores among `results`: they come before the user's own matches. */
  const [stores, setStores] = useState<Place[]>([]);
  /** `brand` as of the last answer, for a choice made before the next render (Enter early). */
  const brandRef = useRef<BrandMatch | undefined>(undefined);
  const [requestStatus, setStatus] = useState<"idle" | "loading" | Failure>("idle");
  const [focused, setFocused] = useState(false);
  /** Still as `quietFocus` left it: the suggestions stay closed. */
  const [quiet, setQuiet] = useState(quietFocus);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [active, setActive] = useState(-1);
  /** How many options "Show more" opened, for the text they are of. */
  const [more, setMore] = useState({ text: "", limit: PAGE });
  // Keep a pending "near me" query visible even after blur restores the field's old value.
  const [location, setLocation] = useState<"waiting" | "error" | { query: string }>();
  const nearbyQuery = typeof location === "object" ? location.query : undefined;
  /** The place an intent's "in Köln" names, and the query it was looked up for. */
  const [located, setLocated] = useState<{ query: string; place: Place } | undefined>();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** The query the shown results are for; Enter on older ones would pick the wrong place. */
  const resultsFor = useRef("");
  const enterPending = useRef(false);
  /** The highlighted row was chosen with the arrow keys since the last key typed. */
  const picked = useRef(false);
  /** Where the cursor goes in a text the field was given ("Hauptstraße |, 10827 Berlin"). */
  const caret = useRef<number | undefined>(undefined);
  // read when the field loses focus: by then a chosen result is the value, not the old one
  const valueRef = useRef(value);
  valueRef.current = value;

  // A pin's address can arrive while the user is already typing its replacement.
  // Update the committed value for blur, but keep the draft and its search results.
  const [previous, setPrevious] = useState(value);
  if (value !== previous) {
    setPrevious(value);
    if (!value?.namedNear || previous?.lngLat !== value.lngLat || text === previous.name)
      setText(value?.name ?? "");
  }

  // the row the arrow keys chose in sight, also "Add a missing place" after many results
  useEffect(() => {
    if (active >= 0)
      document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, listId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: only the first query counts
  useEffect(() => {
    if (!initialQuery) return;
    setText(initialQuery);
    inputRef.current?.focus();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when it first appears
  useEffect(() => {
    if (quietFocus) inputRef.current?.focus({ preventScroll: true });
  }, []);

  function openSuggestions() {
    // Show which suggestion Enter will choose before the user types anything.
    if (quiet && options.length) setActive(0);
    endQuiet();
  }

  function endQuiet() {
    if (!quiet) return;
    setQuiet(false);
    onFocusChange?.(true);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: once the new text is in the field
  useLayoutEffect(() => {
    const at = caret.current;
    if (at === undefined) return;
    caret.current = undefined;
    // (focusing the field selects its text: the cursor after that)
    inputRef.current?.focus();
    inputRef.current?.setSelectionRange(at, at);
  }, [text]);

  const wantsIntent = !!onCategory;
  // "Spielplatz", "apteka": the words of the kinds without a category, while someone searches
  const kinds = usePlaceKinds(focused && wantsIntent)?.words;
  const parsed = useMemo(
    () => parseQuery(text, wantsIntent ? kinds : undefined),
    [text, kinds, wantsIntent],
  );
  const matchesValue = text.trim() === value?.name;
  const searchable = text.trim().length >= 2 && !matchesValue;
  const detail = matchesValue ? description : undefined;

  /** When the last search went out and whether we're batching a burst of keys. */
  const lastSent = useRef<number | undefined>(undefined);
  const batching = useRef(false);
  const sendNow = useRef<(() => void) | undefined>(undefined);
  /** Searches sent and the latest one shown: answers that come in late don't replace newer. */
  const sent = useRef(0);
  const shown = useRef(0);
  const pending = useRef<Searches>(new Map());
  const textRef = useRef(text);
  textRef.current = text;
  useEffect(() => {
    const searches = pending.current;
    return () => {
      clearTimeout(blurTimer.current);
      cancelAll(searches);
    };
  }, []);

  // Search as you type (asYouType.ts), biased to the visible map area (or the user on it).
  // A search is not cancelled by the next key: its results show what fits until newer come.
  // biome-ignore lint/correctness/useExhaustiveDependencies: onBrand only says whether to ask for chains
  useEffect(() => {
    const query = text.trim();
    const plus = findPlusCode(query);
    // a short plus code with a town ("9V5P+X3 Amsterdam"): look for the town, the code is
    // found near it; other plus codes need no search (see `plusOption`)
    const town = plus && !plus.full && plus.near ? plus.near : undefined;
    if (!focused || !searchable || (plus && !town)) {
      cancelAll(pending.current);
      lastSent.current = undefined;
      batching.current = false;
      shown.current = sent.current;
      setResults([]);
      setBrand(undefined);
      brandRef.current = undefined;
      setStores([]);
      resultsFor.current = "";
      setStatus("idle");
      return;
    }
    // "pizza near me" → places named pizza, "Ikea in der Nähe" → Ikea. A query naming a
    // place ("Café am Markt", "pizza in Köln") as typed: it may be a name.
    const guess = town ? undefined : parsed.guess;
    const where = town ? undefined : (parsed.intent?.location ?? guess?.location);
    const words = town ?? (where ? query : parsed.searchText);
    const delay = searchDelay(performance.now(), lastSent.current, batching.current);
    batching.current = delay > 0;
    let cached = false;
    if (delay) {
      const bias = searchBias();
      cached =
        hasCachedSearch(words, { ...bias, brands: !town }) &&
        (!where || !wantsIntent || hasCachedSearch(where, { ...bias, limit: 1 }));
    }
    const scheduled = scheduleSearch(
      async () => {
        // A short plus code's town is a place, not a chain. Recheck the map bias
        // and live sharing at dispatch, including when reusing an in-flight answer.
        const bias = searchBias();
        const locate = wantsIntent ? where : undefined;
        const key = JSON.stringify([words, !town, locate, bias]);
        const searches = pending.current;
        let request = searches.get(key);
        if (!request) {
          if (!cached) lastSent.current = performance.now();
          request = startSearch(words, !town, locate, bias);
          searches.set(key, request);
        }
        const id = ++sent.current;
        setStatus("loading");
        try {
          const [{ places: found, brand, stores: chainStores }, there] = await request.answer;
          // The kind of place comes before the results: they wait for its table, or the list
          // would jump. With the table this effect runs again, for what is typed then.
          if (wantsIntent && !kinds && (await awaitPlaceKinds())) return;
          // a later search's results are on screen already
          if (request.controller.signal.aborted || id < shown.current) return;
          shown.current = id;
          // "Köln Apotheke": Köln is the town and no place has that name
          const place =
            guess && (brand || !isTownOf(there, guess, query, found)) ? undefined : there;
          setLocated(place ? { query, place } : undefined);
          const first = town ? firstSettlement(found) : undefined;
          const spot = plus && first ? plusCodeSpot(plus.code, first.lngLat) : undefined;
          const places = town
            ? plus && first && spot
              ? [plusCodePlace(plus.code, spot, first)]
              : []
            : found;
          setResults(places);
          setBrand(brand);
          brandRef.current = brand;
          setStores(town ? [] : (chainStores ?? []));
          resultsFor.current = query;
          setActive(places.length ? 0 : -1);
          picked.current = false;
          if (id === sent.current) setStatus("idle");
          // Enter was pressed while these were on their way: it meant the first option, the
          // nearby list if it asks for one (known only now when the table of kinds was late), also
          // around the place it names when that was found ("pizza in Köln"), else the chain's
          // "All locations" row when there is one, else the first place
          if (enterPending.current && id === sent.current && query === textRef.current.trim()) {
            enterPending.current = false;
            const row = brand && !town ? brandRow(brand, query) : undefined;
            const first = row ?? places[0];
            const nearby = wantsIntent && parsed.intent && !parsed.intent.location;
            if (place || nearby)
              void chooseRef.current({ id: INTENT_ID, name: "", lngLat: [0, 0] }, place);
            else if (first) void chooseRef.current(first);
          }
        } catch (err) {
          if ((err as Error).name !== "AbortError" && id === sent.current)
            setStatus(failureOf(err));
        } finally {
          if (searches.get(key) === request) searches.delete(key);
        }
      },
      cached ? 0 : delay,
    );
    sendNow.current = scheduled.sendNow;
    return scheduled.cancel;
  }, [text, focused, searchable, wantsIntent, parsed]);

  const empty = text.trim().length === 0;
  const myLocationOption: Place | undefined = allowMyLocation
    ? { id: "my-location", name: t("myLocation"), lngLat: [0, 0], isMyLocation: true }
    : undefined;
  const guessed = located?.query === text.trim() ? parsed.guess : undefined;
  const intent = onCategory && !empty ? (parsed.intent ?? guessed) : undefined;
  const asks = intent?.categories[0];
  const intentIcon = CATEGORIES.find((c) => c.id === asks)?.icon ?? categoryIcon(asks, "search");
  // "in Köln": offered once Köln is found
  const anchorPlace =
    intent?.location && located?.query === text.trim() ? located.place : undefined;
  const intentOption: Place | undefined =
    intent && (!intent.location || anchorPlace)
      ? {
          id: INTENT_ID,
          name: intentTitle(intent),
          address: intentDetails(
            intent,
            anchorPlace ? t("nearbyPlace", { place: anchorPlace.name }) : t("nearby"),
          ),
          lngLat: [0, 0],
        }
      : undefined;
  /**
   * A chain's "All locations" row: all its stores, nearest first. Only where the list can open
   * (`onBrand`), and not when the query asks for a nearby list ("Apotheke", "pizza near me").
   * The table's words don't count: "Casino" is a chain too, and both rows are offered.
   */
  function brandRow(b: BrandMatch, typed: string): Place | undefined {
    if (!onBrand || (onCategory && parseQuery(typed).intent)) return undefined;
    return {
      id: `${BRAND_PREFIX}${b.query}`,
      name: b.name,
      address: t("allLocations"),
      lngLat: [0, 0],
      ...(b.category ? { category: b.category } : {}),
    };
  }
  const brandOption: Place | undefined =
    brand && resultsFor.current === text.trim() ? brandRow(brand, text.trim()) : undefined;
  // typed coordinates: a pin there, first
  const coords = empty ? undefined : parseCoordinates(text);
  const coordsOption: Place | undefined = coords
    ? {
        id: `pin:${coords[0].toFixed(6)},${coords[1].toFixed(6)}`,
        name: `${coords[1].toFixed(5)}, ${coords[0].toFixed(5)}`,
        address: t("coordinates"),
        lngLat: coords,
        isPin: true,
      }
    : undefined;
  // a plus code: a full one, or a short one without a town near where the search looks
  const plus = empty ? undefined : findPlusCode(text);
  const view = plus && (plus.full || !plus.near) ? currentView() : undefined;
  const plusSpot =
    plus && view
      ? plusCodeSpot(plus.code, searchPivot(view.center, view.bounds, lastPosition(), Date.now()))
      : undefined;
  const plusOption = plus && plusSpot ? plusCodePlace(plus.code, plusSpot) : undefined;
  // typed text that matches a saved or recent place puts it first
  const query = text.trim().toLocaleLowerCase();
  const ownQuery = withoutExtraDot(query);
  const fresh = resultsFor.current === text.trim();
  // Between keys a request can be idle while the search for the new text is still queued.
  const status =
    requestStatus === "idle" && searchable && !fresh && !plusOption ? "loading" : requestStatus;
  // the name of one of the user's lists: all of its places (phones show lists only here)
  const listMatches = empty
    ? []
    : suggestions.filter((p) => listsOf(p as SavedPlace).some((l) => isNamed(l, ownQuery)));
  const ownMatches = empty
    ? []
    : listMatches.length
      ? listMatches
      : suggestions
          .filter(
            (p) =>
              p.name.toLocaleLowerCase().includes(query) ||
              ownWords(p).some((w) => savedNameKey(w).includes(ownQuery)),
          )
          .slice(0, 3);
  // An old municipality can still point far outside town. Refresh it in place so
  // its station doesn't move ahead of it, even on Enter before the answer arrives.
  if (!listMatches.length) {
    for (const [i, p] of ownMatches.entries()) {
      if (p.isPin || p.kind !== "city" || p.category !== "boundary=administrative") continue;
      if (fresh) ownMatches[i] = results.find((r) => r.id === p.id) ?? p;
      else if (
        !matchesValue &&
        (status === "idle" || status === "loading") &&
        p.name.toLocaleLowerCase() === query
      ) {
        ownMatches.length = i;
        break;
      }
    }
  }
  // the user's own word for a place comes before the kind it may also be ("Dentist"), as on Android
  const calledThat = ownMatches.filter((p) => ownWords(p).some((w) => isNamed(w, ownQuery)));
  // what is typed now, or of an earlier query what still fits it (asYouType.ts)
  const shownResults = fresh ? results : stillMatching(results, resultsFor.current, text.trim());
  const shownStores = fresh ? stores : stillMatching(stores, resultsFor.current, text.trim());
  const allOptions: Place[] = dedupe(
    empty
      ? [...(myLocationOption ? [myLocationOption] : []), ...suggestions]
      : [
          ...(coordsOption ? [coordsOption] : []),
          ...(plusOption ? [plusOption] : []),
          ...calledThat,
          ...(intentOption ? [intentOption] : []),
          ...(brandOption ? [brandOption] : []),
          // a chain's nearest stores before a store the user went to elsewhere
          ...withOwnMatches(shownResults, shownStores, ownMatches),
        ],
  ).flatMap((p) =>
    !empty && withoutNumber(p, text)
      ? [p, { id: `${NUMBER_PREFIX}${p.id}`, name: t("addStreetNumber"), lngLat: p.lngLat }]
      : [p],
  );
  const limit = more.text === text ? more.limit : PAGE;
  const options =
    allOptions.length > limit
      ? [
          ...allOptions.slice(0, limit),
          {
            id: MORE_ID,
            name: t("showMorePlaces", { n: allOptions.length - limit }),
            lngLat: [0, 0] satisfies LngLat,
          },
        ]
      : allOptions;
  // "Can't find it?": the last option, after the results of a finished search
  const addMissing =
    onAddMissing && status === "idle" && text.trim().length >= 3 && !matchesValue
      ? () => {
          // a kind of place ("Bäckerei", "pizza near me") is no name for it
          onAddMissing(intent ? "" : text.trim());
          inputRef.current?.blur();
        }
      : undefined;
  const lastIndex = addMissing ? options.length : options.length - 1;
  const open = focused && !quiet && (options.length > 0 || searchable);

  // a floating list follows its field: placed before it is painted, again when the panel
  // scrolls, the window or the sheet changes size, or the list gets more results
  const floats = floating && open && options.length > 0;
  useLayoutEffect(() => {
    const field = fieldRef.current;
    const list = listRef.current;
    if (!floats || !field || !list) return;
    const scroller = field.closest(".panel-body");
    const place = () => {
      const box = field.getBoundingClientRect();
      // the field scrolled out of the panel (under its header): its list goes with it
      const view = scroller?.getBoundingClientRect();
      const hidden = view && (box.bottom <= view.top || box.top >= view.bottom);
      list.style.visibility = hidden ? "hidden" : "";
      const at = placeList(box, list.scrollHeight, window.innerHeight);
      list.style.left = `${box.left}px`;
      list.style.width = `${box.width}px`;
      list.style.maxHeight = `${at.maxHeight}px`;
      list.style.top = at.side === "below" ? `${at.top}px` : "auto";
      list.style.bottom = at.side === "above" ? `${at.bottom}px` : "auto";
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(field);
    resized.observe(list);
    const panel = field.closest(".panel");
    if (panel) resized.observe(panel);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      // the same element may stay, in the layout ("No results"): without the placement
      for (const prop of ["left", "width", "max-height", "top", "bottom", "visibility"])
        list.style.removeProperty(prop);
    };
  }, [floats]);

  const chooseRef = useRef<(place: Place, anchor?: Place) => Promise<void>>(async () => {});
  chooseRef.current = choose;

  // Ignore a late location reply after another choice, an
  // edit, a change of page or waypoint, or when the field goes away.
  const choice = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new target invalidates the last choice
  useLayoutEffect(() => {
    setLocation(undefined);
    return () => {
      choice.current++;
    };
  }, [choiceKey, value?.id]);

  function cancelLocation() {
    choice.current++;
    setLocation(undefined);
  }

  /** `anchor`: the place a nearby list is around, when it was found after this render. */
  async function choose(place: Place, anchor = anchorPlace) {
    if (place.id === MORE_ID) {
      setMore({ text, limit: limit + 2 * PAGE });
      return;
    }
    const id = ++choice.current;
    onEdit?.();
    if (place.id.startsWith(NUMBER_PREFIX)) {
      const street = options.find((p) => place.id === `${NUMBER_PREFIX}${p.id}`);
      const next = street && withoutNumber(street, text);
      if (!next) return;
      caret.current = next.caret;
      setText(next.text);
      setActive(-1);
      enterPending.current = false;
      picked.current = false;
      return;
    }
    inputRef.current?.blur();
    setFocused(false);
    setLocation(undefined);
    onFocusChange?.(false);
    const asked = intent ?? (anchor ? parsed.guess : undefined);
    if (place.id === INTENT_ID && onCategory && asked) {
      setText("");
      let around = anchor;
      if (!around && asked.nearMe) {
        const fix = lastPosition();
        if (fix && Date.now() - fix.at < PIVOT_POSITION_MAX_AGE_MS) {
          around = {
            id: "my-location",
            name: t("myLocation"),
            lngLat: fix.lngLat,
            isMyLocation: true,
          };
        } else {
          setLocation({ query: text });
          around = await myLocationPlace("nearby").catch(() => undefined);
          if (id !== choice.current) return;
          setLocation(undefined);
        }
      }
      // Without a fix the list still opens around the map or the selected place.
      onCategory(asked, around);
      return;
    }
    if (place.id.startsWith(BRAND_PREFIX)) {
      const chain = brandRef.current;
      if (onBrand && chain) {
        setText("");
        onBrand(chain);
      }
      return;
    }
    if (place.isMyLocation && place.lngLat[0] === 0) {
      setLocation("waiting");
      const here = await myLocationPlace().catch(() => undefined);
      if (id !== choice.current) return;
      if (here) {
        setLocation(undefined);
        onChange(here);
      } else {
        // Denied or no fix: offer typing instead, unless the user moved on to another field.
        setLocation("error");
        if (document.activeElement === document.body) inputRef.current?.focus();
      }
      return;
    }
    setText(place.name);
    onChange(place);
  }

  return (
    <div className={`place-input${focused ? " focused" : ""}`}>
      <div className="place-input-field" ref={fieldRef}>
        {leading}
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          // a Latin name or a coordinate in its own direction (in Arabic: its start shows)
          dir="auto"
          aria-label={ariaLabel ?? placeholder}
          aria-describedby={detail ? `${listId}-detail` : undefined}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            open && active >= 0 && active <= lastIndex ? `${listId}-${active}` : undefined
          }
          placeholder={placeholder}
          value={nearbyQuery ?? text}
          // biome-ignore lint/a11y/noAutofocus: focusing the search field is the expected behaviour
          autoFocus={autoFocus}
          onClick={openSuggestions}
          onChange={(e) => {
            cancelLocation();
            onEdit?.();
            endQuiet();
            // Handle a pasted link before the typeahead can send it to the geocoder.
            if (/https?:\/\//i.test(e.target.value)) {
              const own = ownLink(e.target.value, "", window.location.origin);
              if (own) {
                // a full load, like opening it (shareTarget.ts)
                window.history.pushState(null, "", own);
                window.location.reload();
                return;
              }
              const shared = parseShared("", e.target.value, "");
              if (shared && "trip" in shared) {
                dispatch({ type: "importDirections", trip: shared.trip });
                return;
              }
              if (shared && "lngLat" in shared) {
                const [lon, lat] = shared.lngLat;
                void choose({
                  id: `pin:${lon},${lat}`,
                  name: shared.name ?? `${lat}, ${lon}`,
                  lngLat: shared.lngLat,
                  isPin: true,
                });
                return;
              }
              setText(shared?.query ?? "");
              return;
            }
            // Pasting or accepting an autofill suggestion enters a whole query at once.
            const edit = e.nativeEvent as InputEvent;
            if (
              !edit.isComposing &&
              (edit.inputType === "insertFromPaste" ||
                edit.inputType === "insertReplacementText" ||
                (edit.data?.length ?? 0) > 1)
            )
              lastSent.current = undefined;
            setText(e.target.value);
            setActive(-1);
            enterPending.current = false;
            picked.current = false;
            if (!e.target.value) onChange(null);
          }}
          onFocus={(e) => {
            // Moving straight back to this field mustn't erase what we type next.
            // A quick GPS denial or the next waypoint can bring focus back before blur ran.
            clearTimeout(blurTimer.current);
            if (nearbyQuery) {
              cancelLocation();
              setText(nearbyQuery);
            }
            setFocused(true);
            if (!quiet) onFocusChange?.(true);
            e.target.select();
          }}
          onBlur={(e) => {
            if (focusReturn.search?.field === e.currentTarget) focusReturn.search = null;
            // delay so clicks on results register
            blurTimer.current = setTimeout(() => {
              setFocused(false);
              // (switching to another tab or window leaves it the page's focused element)
              if (document.activeElement !== inputRef.current) setQuiet(false);
              onFocusChange?.(false);
              setText(valueRef.current?.name ?? "");
            }, 150);
          }}
          onKeyDown={(e) => {
            // These keys belong to the input method while choosing a character.
            if (e.nativeEvent.isComposing) return;
            if (quiet && ["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) {
              // Open the suggestions first: Enter mustn't choose one nobody has seen.
              e.preventDefault();
              openSuggestions();
              return;
            }
            if (e.key === "ArrowDown") {
              e.preventDefault();
              picked.current = true;
              setActive((i) => Math.min(lastIndex, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              picked.current = true;
              setActive((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter" && addMissing && active === options.length) {
              e.preventDefault();
              addMissing();
            } else if (e.key === "Enter") {
              const option = options[Math.max(active, 0)];
              const waiting = !fresh && text.trim().length >= 2;
              // no results for what is typed yet (only an earlier query's): take the first
              // one when they come, unless the user picked one with the arrow keys
              const stale =
                waiting && (!option || (!picked.current && shownResults.includes(option)));
              if (stale) {
                enterPending.current = true;
                sendNow.current?.();
              } else if (option) {
                // Otherwise this Enter can also click Cancel as it takes focus.
                e.preventDefault();
                void choose(option);
              }
            } else if (e.key === "Escape") {
              if (focusReturn.search?.field === e.currentTarget) {
                e.preventDefault();
                const { canvas } = focusReturn.search;
                enterPending.current = false;
                // Hide the list before the map numbers the places it no longer covers.
                flushSync(() => {
                  setFocused(false);
                  setText(value?.name ?? "");
                });
                canvas.focus({ preventScroll: true });
                return;
              }
              // A search input can clear itself after blur, removing an unchanged waypoint.
              if (text === value?.name) e.preventDefault();
              inputRef.current?.blur();
            }
          }}
        />
        {detail ? (
          <span id={`${listId}-detail`} className="leg-duration">
            {detail}
          </span>
        ) : null}
        {trailing}
      </div>
      {nearbyQuery ? (
        <div className="nearby-wait">
          <span role="status" id={`${listId}-waiting`}>
            {t("liveWaiting")}
          </span>
          <button
            type="button"
            className="link-button"
            aria-describedby={`${listId}-waiting`}
            // biome-ignore lint/a11y/noAutofocus: keep keyboard control after dismissing the search keyboard
            autoFocus
            onClick={cancelLocation}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              cancelLocation();
            }}
          >
            {t("cancel")}
          </button>
        </div>
      ) : null}
      {location === "waiting" ? (
        <p className="status" role="status">
          {t("gpsWaiting")}
        </p>
      ) : null}
      {location === "error" ? (
        <p className="status error place-input-error" role="alert">
          {t("locationUnavailable")}
        </p>
      ) : null}
      {open ? (
        <div
          ref={listRef}
          className={`place-results${options.length === 0 ? " inline" : floats ? " floating" : ""}`}
          id={listId}
          role="listbox"
          aria-busy={status === "loading"}
        >
          {options.map((place, i) => (
            <div
              key={place.id}
              id={`${listId}-${i}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              className={
                [
                  i === active && "active",
                  place.id.startsWith(NUMBER_PREFIX) && "result-add-number",
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void choose(place)}
              onKeyDown={() => {}}
            >
              <Icon
                name={
                  place.isMyLocation
                    ? "locate"
                    : place.id === INTENT_ID
                      ? intentIcon
                      : place.id.startsWith(NUMBER_PREFIX) || place.id === MORE_ID
                        ? "plus"
                        : categoryIcon(place.category)
                }
              />
              <div>
                <div className="result-name">{place.name}</div>
                {ownWords(place).length || place.address || kindLabel(place.category) ? (
                  <div className="result-address">
                    {[
                      ...ownWords(place),
                      place.id.startsWith(BRAND_PREFIX) ? undefined : kindLabel(place.category),
                      place.address ? (
                        <AddressText key="address" text={place.address} country={place.country} />
                      ) : undefined,
                    ]
                      .filter(Boolean)
                      .flatMap((part, i) => (i ? [" · ", part] : [part]))}
                  </div>
                ) : null}
              </div>
            </div>
          ))}
          {status === "loading" && options.length === 0 ? (
            <div className="result-status" role="status">
              {t("searching")}
            </div>
          ) : null}
          {status === "idle" && options.length === 0 ? (
            <div className="result-status" role="status">
              {t("noResults")}
            </div>
          ) : null}
          {status === "error" || status === "too-many" ? (
            <div className="result-status error" role="alert">
              {status === "too-many"
                ? t("tooManyRequests")
                : navigator.onLine
                  ? t("searchError")
                  : t("searchOffline")}
            </div>
          ) : null}
          {/* also below results: the one searched for may not be among them */}
          {addMissing ? (
            <div
              id={`${listId}-${options.length}`}
              role="option"
              tabIndex={-1}
              aria-selected={active === options.length}
              className={`result-add-place${active === options.length ? " active" : ""}`}
              // keeps the field focused (its blur would close the list before the click)
              onMouseDown={(e) => e.preventDefault()}
              onClick={addMissing}
              onKeyDown={() => {}}
            >
              <Icon name="plus" size={18} />
              {t("addPlaceMissing")}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
