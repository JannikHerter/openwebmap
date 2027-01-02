import type {
  ChargeLocation,
  ChargingResponse,
  Facility,
  FuelKind,
  FuelMaxPrices,
  FuelResponse,
  FuelSource,
  FuelStation,
  ParkingResponse,
  PlaceMediaResponse,
} from "@openwebmap/shared";
import { REGION_TIME_ZONE } from "@openwebmap/shared/week";
import type {
  GeoJSONSource,
  LngLatBounds,
  MapLayerMouseEvent,
  Map as MapLibreMap,
} from "maplibre-gl";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { chargingSourcesLine } from "../charging/ChargingInfo.tsx";
import {
  availability,
  feedSourceOf,
  fetchCharging,
  freshStatus,
  listLocationFor,
  namesOperator,
  nearestLocation,
  placeFromLocation,
} from "../charging/charging.ts";
import { type ChargerFilter, hasChargerData, matchesCharger } from "../charging/filters.ts";
import { chosenElectric, useVehicles } from "../directions/vehicles.ts";
import { loadCore } from "../engine/core.ts";
import { MTSK_SOURCE } from "../fuel/FuelInfo.tsx";
import {
  assignStations,
  canSortByPrice,
  FUEL_KINDS,
  FUEL_LABELS,
  fetchFuel,
  formatFuelPrice,
  fuelLabel,
  isFeedStation,
  MAX_SOURCES,
  maxPricesAt,
  placeFromStation,
  reportedAt,
  sortByPrice,
} from "../fuel/fuel.ts";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { HOUR } from "../lib/format.ts";
import { bboxOf, distanceM, type LngLat } from "../lib/geo.ts";
import { type Failure, failureOf, withTimeout } from "../lib/http.ts";
import { language, locale, type MessageKey, t, tn } from "../lib/i18n.ts";
import { namesInBothScripts } from "../lib/latin.ts";
import { lazyNamed } from "../lib/lazy.ts";
import { useStored } from "../lib/storage.ts";
import type { HistorySnapshot } from "../lib/url.ts";
import { useZoneAt } from "../lib/zone.ts";
import { isViewingLive } from "../live/LiveShare.tsx";
import { trafficReportAt } from "../map/MapInteractions.tsx";
import { useMap } from "../map/MapView.tsx";
import {
  assignSites,
  fetchParking,
  freeLabel,
  matchesParkingSite,
  parkingCredit,
} from "../parking/parking.ts";
import { onHoursChange } from "../place/currentHours.ts";
import { byDrivingTime, useDrivingTimes } from "../place/drivingTimes.ts";
import { facilityLine, fetchFacilities, withFacilities } from "../place/facilities.ts";
import { keepFeedForCard, listFeed, nearbyBox } from "../place/nearbyFeed.ts";
import { OpenLine } from "../place/OpenLine.tsx";
import { evaluateOpenStates, type OpenState, placesWithHours } from "../place/openingHours.ts";
import { cuisineLabel, kindLabel } from "../place/osmLabels.ts";
import { hotelStarsLabel, ratingBadge, useReviewSummaries } from "../place/ratings.ts";
import {
  CUISINES,
  type CuisineId,
  extraParams,
  type FilterId,
  matchesIntent,
} from "../search/intent.ts";
import { categoryName, FILTER_LABEL, NOTE_TEXT } from "../search/intentLabels.ts";
import { brandStores, namedNearby, nearbyStep, type Place, tidyName } from "../search/photon.ts";
import { lastPosition, searchPivot } from "../search/pivot.ts";
import { type PlaceKinds, usePlaceKinds } from "../search/placeKinds.ts";
import { type ListedId, type NearbyList, useAppState, useDispatch } from "../state.tsx";
import { CategoryChips, ScrollRow } from "./CategoryChips.tsx";
import { CATEGORIES, categoryIcon, isKind, type ListDef } from "./categories.ts";
import { Icon } from "./Icon.tsx";
import { LicensedText } from "./LicensedText.tsx";
import { fitPadding, fitWhenTaller, isMobile, mapPadding } from "./layout.ts";
import {
  type Attr,
  byRelevance,
  creditable,
  type FilterGroup,
  type FilterKey,
  type FilterOption,
  filterOptions,
  hasMediaTags,
  matchesFilters,
  mediaQuery,
  photoCredit,
  widenUntil,
} from "./nearbyRank.ts";
import { nearbyTitle } from "./nearbyTitle.ts";
import { refreshList } from "./refreshList.ts";

const SOURCE = "owm-nearby";
const RADIUS_KM = 1;
/**
 * Wider and wider until the list has ENOUGH places (20 km: the next town or two); with "open
 * now", ENOUGH open ones.
 */
const RADIUS_STEPS_KM = [RADIUS_KM, 3, 8, 20];
const ENOUGH = 20;
/** Places per ordinary lookup. A wider radius returns the same nearest places once full. */
const LIMIT = 50;

/** A new, nearer station mustn't take the place of the row or pin being pressed. Let the
 * browser deliver the click (or cancel for a scroll) before sorting again and fitting. */
function usePendingTap() {
  const tap = useRef<Promise<void> | undefined>(undefined);
  useEffect(() => {
    let release: (() => void) | undefined;
    let pointer: number | undefined;
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0 || !(e.target instanceof Element)) return;
      if (!e.target.closest(".category, .maplibregl-canvas, .map-controls")) return;
      pointer = e.pointerId;
      tap.current ??= new Promise((resolve) => {
        release = resolve;
      });
    };
    const finish = () => {
      pointer = undefined;
      tap.current = undefined;
      release?.();
      release = undefined;
    };
    const end = (e: PointerEvent) => {
      if (pointer !== e.pointerId) return;
      pointer = undefined;
      requestAnimationFrame(() => {
        if (pointer === undefined) finish();
      });
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("blur", finish);
    return () => {
      finish();
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      window.removeEventListener("blur", finish);
    };
  }, []);
  return tap;
}
type PendingTap = ReturnType<typeof usePendingTap>;

const NearbyHoursDialog = lazyNamed(() => import("./NearbyHoursDialog.tsx"), "NearbyHoursDialog");
const NO_STATES = new Map<string, OpenState>();
/** The hours couldn't be read: what reads them didn't load. */
const FAILED_STATES = new Map<string, OpenState>();
const openTime = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "short",
    hour: HOUR,
    minute: "2-digit",
  }).format(at);

/** Open or closed at `at` (else now), for the places with opening hours. Rejects if what reads them did not load. */
function openStatesOf(
  places: Place[],
  at?: number,
  onPending?: () => void,
): Promise<Map<string, OpenState>> {
  return evaluateOpenStates(
    placesWithHours(places),
    at === undefined ? undefined : new Date(at),
    onPending,
  );
}

/** `def`: the category it was found by (a chain's store: the category of its kind, if any). */
type Nearby = Place & {
  distance: number;
  def: ListDef | undefined;
  /** Station feeds give the town as part of a formatted address. */
  feedAddress?: string;
  addressSource?: ChargeLocation["source"];
  /** Credit a station or its address even when its price expires. */
  fuelSource?: string;
  /** Credit a garage added by the feed even when its live count expires. */
  parkingSource?: string;
};
type AreaFeeds = [ChargingResponse?, ParkingResponse?, FuelResponse?, Facility[]?];

/** The definitions of the kinds among `ids`; `table` null: made from their OSM tag alone. */
const kindDefs = (ids: ListedId[], table: PlaceKinds | null): ListDef[] =>
  ids.filter(isKind).map((id) => {
    const kind = table?.kinds.get(id);
    return {
      id,
      icon: categoryIcon(id),
      kinds: [id.split("=")[1] as string],
      osmTags: kind?.osmTags ?? [id.replace("=", ":")],
      searchOnly: true,
      ...(kind?.ranked ? { ranked: true } : {}),
    };
  });

/** A chain's stores listed at most ("IKEA · All locations"), nearest first. */
const BRAND_LIMIT = 30;

/** The category a place of this OSM tag belongs to ("amenity=charging_station" → charging). */
const defOf = (category: string | undefined) =>
  CATEGORIES.find((c) => c.osmTags.includes((category ?? "").replace("=", ":")));

/** "Ulmer Straße 1, 89079 Ulm" of "Ulmer Straße 1, 89079 Ulm, Germany": the country goes. */
export function shortAddress(address: string | undefined): string | undefined {
  const parts = address?.split(", ") ?? [];
  return parts.length > 1 ? parts.slice(0, -1).join(", ") : address;
}

function ensureLayers(map: MapLibreMap) {
  if (map.getSource(SOURCE)) return;
  map.addSource(SOURCE, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    promoteId: "id",
  });
  map.addLayer({
    id: "owm-nearby-dots",
    type: "circle",
    source: SOURCE,
    paint: {
      "circle-radius": ["case", ["boolean", ["feature-state", "hover"], false], 10, 7],
      "circle-color": ["case", ["get", "open"], "#ea580c", "#9a6b4f"],
      "circle-stroke-color": "#fff",
      "circle-stroke-width": 2,
    },
  });
  map.addLayer({
    id: "owm-nearby-labels",
    type: "symbol",
    source: SOURCE,
    layout: {
      "text-field": ["get", "name"],
      "text-font": ["Noto Sans Medium"],
      "text-size": 12,
      "text-offset": [0, 1.1],
      "text-anchor": "top",
      "text-max-width": 9,
      "text-optional": true,
    },
    paint: {
      "text-color": "#9a3412",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
    },
  });
}

function removeLayers(map: MapLibreMap) {
  for (const id of ["owm-nearby-labels", "owm-nearby-dots"])
    if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(SOURCE)) map.removeSource(SOURCE);
}

/** Match again for a new search (new row objects) or when a filter changes the set of
 * stations. The same stations keep their matches until the new ones are in; other stations
 * never show the previous ones. */
function useListAnswer<T>(stations: Nearby[], empty: T) {
  const first = stations[0];
  const ids = stations.map((p) => p.id).join("|");
  const [answer, setAnswer] = useState<{ ids: string; value: T }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `first` stands for the new search
  const publish = useCallback(
    (value?: T) => setAnswer(value === undefined ? undefined : { ids, value }),
    [first, ids],
  );
  // not another list's matches when the stations before come back
  useEffect(() => setAnswer((last) => (last?.ids === ids ? last : undefined)), [ids]);
  return [answer?.ids === ids ? answer.value : empty, publish] as const;
}

/** Live free spaces for the car parks in the list. */
function useParkingAvailability(places: Nearby[], tap: PendingTap) {
  const parks = places.filter((p) => p.def?.id === "parking");
  type ParkingBadge = { free: number; credit: string; standardSpacesFor?: string };
  const [byId, setById] = useListAnswer(parks, new Map<string, ParkingBadge>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: setById changes with the car parks
  useEffect(() => {
    if (!parks.length) return;
    const box = stationBounds(parks);
    return refreshList(async (signal) => {
      const res = await listFeed(parks, fetchParking, box, signal);
      if (tap.current) await tap.current;
      if (signal.aborted) return;
      // Like Android, drop a "free now" count when the lookup fails.
      const map = new Map<string, ParkingBadge>();
      for (const [id, site] of assignSites(parks, res?.sites ?? [])) {
        const label = freeLabel(site);
        if (label)
          map.set(id, {
            free: label.free,
            credit: parkingCredit(site),
            standardSpacesFor: site.standardSpacesFor,
          });
      }
      setById(map.size ? map : undefined);
    });
  }, [setById, tap]);
  return byId;
}

/** Cover matches up to 200 m away for chargers and parking, 150 m for fuel, even at the list's edges. */
function stationBounds(stations: Place[]): [number, number, number, number] {
  const [w, s, e, n] = bboxOf(stations.map((p) => p.lngLat));
  const dLat = 0.002; // about 222 m
  const dLon = dLat / Math.cos((Math.max(Math.abs(s), Math.abs(n)) * Math.PI) / 180);
  return [w - dLon, s - dLat, e + dLon, n + dLat];
}

/**
 * Live "2 of 4 free" for the charging stations in the list (NL, LU, DE, CH feeds), asked again
 * every two minutes while the list is shown: the service drops counts that got old.
 */
function useChargingAvailability(
  places: Nearby[],
  tap: PendingTap,
  filters: ReadonlySet<ChargerFilter>,
) {
  const chargers = places.filter((p) => p.def?.id === "charging");
  const [byId, setById] = useListAnswer(chargers, new Map<string, ChargeLocation>());
  const okAt = useRef(0); // when the counts shown came in
  // biome-ignore lint/correctness/useExhaustiveDependencies: setById changes with the stations
  useEffect(() => {
    if (!chargers.length) return;
    const bounds = stationBounds(chargers);
    const controller = new AbortController();
    let loadedAt = 0;
    const load = () => {
      loadedAt = Date.now();
      return fetchCharging(bounds, controller.signal)
        .then(async (res) => {
          if (tap.current) await tap.current;
          if (controller.signal.aborted) return;
          okAt.current = Date.now();
          const map = new Map<string, ChargeLocation>();
          const locationFor = listLocationFor(res.locations);
          for (const p of chargers) {
            const loc = locationFor(p);
            // a status not reported for a day isn't shown as live (the card says how old it is)
            if (loc && freshStatus(loc)) map.set(p.id, loc);
          }
          setById(map);
        })
        .catch(() => {
          // offline: counts older than the service would keep go (it drops them after 15 min)
          if (!controller.signal.aborted && Date.now() - okAt.current > CHARGING_LIST_MAX_AGE_MS)
            setById();
        });
    };
    void load();
    const timer = setInterval(() => !document.hidden && load(), CHARGING_LIST_REFRESH_MS);
    // back in a tab hidden for a while: ask at once, not up to two minutes later
    const onVisible = () => {
      if (!document.hidden && Date.now() - loadedAt > CHARGING_LIST_REFRESH_MS) void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      controller.abort();
    };
  }, [setById, tap]);
  // The same stations can stay visible when the driver switches plugs.
  return useMemo(() => {
    const counts = new Map<
      string,
      { free: number; total: number; source: ChargeLocation["source"] }
    >();
    for (const [id, loc] of byId) {
      const a = availability(loc, filters);
      if (a) counts.set(id, { ...a, source: loc.source });
    }
    return counts;
  }, [byId, filters]);
}

/** How often the list's charging counts are asked again (the card: every minute). */
const CHARGING_LIST_REFRESH_MS = 120_000;
/** Without an answer for this long the list's counts go (the service's own limit). */
const CHARGING_LIST_MAX_AGE_MS = 15 * 60_000;

/** A row's picture and line from the places service (Wikidata, Commons). */
interface RowMedia {
  thumb?: string;
  /** Attribution of the picture ("© author · licence · Wikimedia Commons"). */
  credit?: string;
  /** The picture's page at its source (author, licence, the full file). */
  sourceUrl?: string;
  summary?: string;
}

/** Shared by all lists of the session: a filter or another category doesn't ask again. */
const rowMediaCache = new Map<string, Promise<RowMedia | undefined>>();
/** Rows that get a picture: the first few of the list (a list of 50 is no 50 requests). */
const MAX_ROW_MEDIA = 8;

function rowMedia(tags: Record<string, string>): Promise<RowMedia | undefined> {
  const params = new URLSearchParams({ lang: language, brief: "1", ...mediaQuery(tags) });
  const key = params.toString();
  const cached = rowMediaCache.get(key);
  if (cached) return cached;
  const loading = fetch(`/api/places/v1/media?${key}`, { signal: withTimeout() })
    .then((r) => {
      // a busy or failing server: asked again next time (an empty answer is kept)
      if (!r.ok) throw new Error(`media ${r.status}`);
      return r.json() as Promise<PlaceMediaResponse>;
    })
    .then((m): RowMedia => {
      // a source that didn't answer: shown, but asked again next time
      if (m.incomplete) rowMediaCache.delete(key);
      const photo = m.photos.find((p) => p.kind === "photo" && p.thumbUrl && creditable(p));
      return {
        ...(photo?.thumbUrl ? { thumb: photo.thumbUrl, credit: photoCredit(photo) } : {}),
        ...(photo?.sourceUrl?.startsWith("https://") ? { sourceUrl: photo.sourceUrl } : {}),
        ...(m.summary ? { summary: m.summary } : {}),
      };
    })
    .catch(() => {
      rowMediaCache.delete(key); // asked again next time
      return undefined;
    });
  rowMediaCache.set(key, loading);
  if (rowMediaCache.size > 300) rowMediaCache.delete(rowMediaCache.keys().next().value as string);
  return loading;
}

/**
 * Under a list with thumbnails: where they are from, and each one's author and licence a tap
 * away (with a link to its page), independent of the place card's own lookup.
 */
function PhotoCredits({ places, media }: { places: Place[]; media: Map<string, RowMedia> }) {
  const credited = places.flatMap((p) => {
    const m = media.get(p.id);
    return m?.thumb && m.credit
      ? [{ id: p.id, name: p.name, credit: m.credit, url: m.sourceUrl }]
      : [];
  });
  if (!credited.length) return null;
  return (
    <details className="muted small nearby-photo-credit">
      <summary>{t("nearbyPhotoCredit")}</summary>
      <ul>
        {credited.map((c) => (
          <li key={c.id}>
            {c.name}: <LicensedText text={c.credit} {...(c.url ? { href: c.url } : {})} />
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Pictures and one-liners for the first rows that have a Wikidata item, article or photo. */
function useRowMedia(places: Place[]): Map<string, RowMedia> {
  const [byId, setById] = useState<Map<string, RowMedia>>(new Map());
  const wanted = places.filter((p) => hasMediaTags(p.tags)).slice(0, MAX_ROW_MEDIA);
  const key = wanted.map((p) => p.id).join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the rows
  useEffect(() => {
    let cancelled = false;
    for (const p of wanted) {
      rowMedia(p.tags ?? {}).then((m) => {
        if (cancelled || !m || (!m.thumb && !m.summary)) return;
        setById((prev) => (prev.get(p.id) === m ? prev : new Map(prev).set(p.id, m)));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [key]);
  // only the rows asked for now (after a filter came and went, not the 8 of before as well)
  return useMemo(() => {
    const ids = new Set(key.split("|"));
    return new Map([...byId].filter(([id]) => ids.has(id)));
  }, [byId, key]);
}

const ATTR_LABEL: Record<Attr, MessageKey> = {
  vegetarian: "filterVegetarian",
  vegan: "filterVegan",
  glutenFree: "filterGlutenFree",
  outdoor: "filterOutdoor",
  wheelchair: "filterWheelchair",
  takeaway: "filterTakeaway",
  free: "filterFree",
};

function filterLabel(group: FilterGroup, value: string): string | undefined {
  if (group === "attr") return t(ATTR_LABEL[value as Attr]);
  if (group === "kind") return kindLabel(`x=${value}`);
  return cuisineLabel(value);
}

/** Refresh the listed stations' prices and the caps of BE and LU without repeating the search. */
function useFuelPrices(places: Nearby[], tap: PendingTap) {
  const stations = places.filter((p) => p.def?.id === "fuel");
  const [state, setState] = useListAnswer(stations, {
    byId: new Map<string, FuelStation>(),
    max: [] as FuelMaxPrices[],
    sources: {} as Record<string, FuelSource>,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: setState changes with the stations
  useEffect(() => {
    if (!stations.length) return;
    const bounds = stationBounds(stations);
    // Feed stations added to the list carry their own id: theirs, and not an OSM one's.
    const listed = new Set(stations.map((p) => p.id));
    const osm = stations.filter((p) => !isFeedStation(p.id));
    return refreshList(async (signal) => {
      const res = await listFeed(stations, fetchFuel, bounds, signal);
      if (tap.current) await tap.current;
      if (signal.aborted) return;
      if (!res) return setState(); // don't rank stations by prices we couldn't refresh
      const byId = assignStations(
        osm,
        res.stations.filter((s) => !listed.has(s.id)),
      );
      for (const s of res.stations) if (listed.has(s.id)) byId.set(s.id, s);
      setState({ byId, max: res.max, sources: res.sources ?? {} });
    });
  }, [setState, tap]);
  return state;
}

const CHARGER_FILTERS: Array<{ id: ChargerFilter; label: string }> = [
  { id: "type2", label: "Type 2" },
  { id: "ccs", label: "CCS" },
  { id: "chademo", label: "CHAdeMO" },
  { id: "fast", label: "chargerFast" },
];

/** Below this zoom the map centre is no place to search around. */
const AREA_MIN_ZOOM = 11;

/** The user's position if they already allowed it (no prompt), else undefined. */
async function knownPosition(): Promise<LngLat | undefined> {
  try {
    const permission = await navigator.permissions?.query({ name: "geolocation" });
    if (permission?.state !== "granted") return undefined;
    return await new Promise((resolve) =>
      navigator.geolocation.getCurrentPosition(
        (p) => resolve([p.coords.longitude, p.coords.latitude]),
        () => resolve(undefined),
        { maximumAge: 600_000, timeout: 5_000 },
      ),
    );
  } catch {
    return undefined;
  }
}

// Back closes the panel but leaves its fit on the map. The canvas centre can be well
// away from the search point and the fit can zoom out below AREA_MIN_ZOOM. Keep the
// point until the next camera move, including a pan on Home.
type SearchArea = { center: LngLat; bounds: LngLatBounds };
const fittedAreas = new WeakMap<MapLibreMap, SearchArea>();

function rememberFit(map: MapLibreMap, area: SearchArea) {
  fittedAreas.set(map, area);
  map.once("movestart", () => {
    fittedAreas.delete(map);
    // Opening the keyboard resizes the map. Like a jump, that sends movestart
    // and moveend while stationary, but with a resize in between.
    if (map.isMoving()) return;
    const restore = () => rememberFit(map, area);
    map.on("resize", restore);
    map.once("moveend", () => map.off("resize", restore));
  });
}

/**
 * Moves the map so the nearest results are in the part not covered by the panel or the
 * bottom sheet (on phones they'd often sit behind it). Leaves the map alone if they already are.
 */
function showNearest(
  map: MapLibreMap,
  center: LngLat,
  list: Array<{ lngLat: LngLat }>,
  source: "category" | "brand",
) {
  const nearest = list.slice(0, 10).map((p) => p.lngLat);
  if (!nearest.length) return;
  // mirrored around the centre, so the search centre stays in the middle
  const pts = nearest.flatMap(([lon, lat]): LngLat[] => [
    [lon, lat],
    [2 * center[0] - lon, 2 * center[1] - lat],
  ]);
  const { top = 0, bottom = 0, left = 0, right = 0 } = mapPadding(24);
  const { width, height } = map.getCanvas().getBoundingClientRect();
  const inView = pts.every((p) => {
    const { x, y } = map.project(p);
    return x >= left && x <= width - right && y >= top && y <= height - bottom;
  });
  if (inView) return;
  const box = bboxOf(pts);
  // A wider fit can bring a previously offscreen GPS fix into view.
  const bounds = fittedAreas.get(map)?.bounds ?? map.getBounds();
  fitWhenTaller(map, () => {
    map.fitBounds(box, { ...fitPadding(map), maxZoom: 16, duration: 600 });
    // A chain can be looked up even from the country overview.
    if (source === "category") rememberFit(map, { center, bounds });
  });
}

/**
 * "Restaurants and cafés nearby": places of the selected categories around the selected
 * place (or the map centre), with opening status and cuisine, nearest first. Several
 * categories can be active at once; "open now" filters the list. Or a chain's stores
 * ("IKEA · All locations" in the search), nearest first (none when even the nearest is over
 * 150 km away: the geocoder's `NEAR_KM`).
 */
export function CategoryPanel() {
  const { formatDistance } = useDistances();
  const map = useMap();
  const dispatch = useDispatch();
  const {
    categories,
    anchor,
    areaCenter,
    categoryOpens,
    brand,
    nearbyIntent,
    nearbyList: saved,
    measure,
    options: routeOptions,
  } = useAppState();
  // a list of a kind of place that only the search knows: also after a reload or Back
  const asksKinds = categories.some(isKind);
  const table = usePlaceKinds(asksKinds);
  const kinds = asksKinds ? table : null;
  const defs = useMemo<ListDef[]>(
    () =>
      kinds === undefined
        ? []
        : [...CATEGORIES.filter((c) => categories.includes(c.id)), ...kindDefs(categories, kinds)],
    [categories, kinds],
  );
  const section = useRef<HTMLElement>(null);
  const tap = usePendingTap();
  const resumeCenter = saved?.center;
  const [center, setCenter] = useState<LngLat | undefined>(resumeCenter ?? anchor?.lngLat);
  const [results, setResults] = useState<Nearby[]>([]);
  const lastComplete = useRef<Nearby[]>([]);
  const lastFeeds = useRef<AreaFeeds>([]);
  const [status, setStatus] = useState<
    "loading" | "adding" | "ready" | Failure | "zoom-in" | "no-location"
  >("loading");
  // A new search can reuse this panel. Drop the old centre before the lookup effects run,
  // even when finding the new centre has to wait for the viewer's location.
  const [opened, setOpened] = useState(categoryOpens);
  if (opened !== categoryOpens) {
    setOpened(categoryOpens);
    setCenter(undefined);
    setResults([]);
    setStatus("loading");
  }
  const [hours, setHours] = useState(saved?.openOnly ?? !!nearbyIntent?.filters.includes("open"));
  const openOnly = hours !== false;
  const at = typeof hours === "number" ? hours : undefined;
  const zoneAt = useZoneAt();
  const areaZone = center ? zoneAt(center) : REGION_TIME_ZONE;
  // Never show yesterday's matches as "open now" while the next lookup is in flight.
  const [evaluated, setEvaluated] = useState<{
    at: number | undefined;
    states: Map<string, OpenState>;
    /** Still waiting for what reads them. */
    pending?: boolean;
  }>();
  const openStates =
    evaluated && evaluated.at === at && !evaluated.pending ? evaluated.states : NO_STATES;
  const [editingHours, setEditingHours] = useState(false);
  // what a search asked for ("vegan pizza with a terrace"): chips that can be switched off
  // (asked of the geocoder, unlike the chips made from the results' tags below)
  const [askCuisine, setAskCuisine] = useState<CuisineId | undefined>(
    saved ? saved.askCuisine : nearbyIntent?.cuisine,
  );
  const [askFilters, setAskFilters] = useState<FilterId[]>(
    saved?.askFilters ?? nearbyIntent?.filters.filter((f) => f !== "open") ?? [],
  );
  const wanted = useMemo(
    () => ({ filters: askFilters, ...(askCuisine ? { cuisine: askCuisine } : {}) }),
    [askFilters, askCuisine],
  );
  const [moved, setMoved] = useState(false);
  const hovered = useRef<string | undefined>(undefined);
  const [chargerFilters, setChargerFilters] = useState<ReadonlySet<ChargerFilter>>(
    saved?.chargerFilters ?? new Set(),
  );
  const ownCar = chosenElectric(useVehicles()[0], routeOptions);
  const forOwnCar =
    ownCar?.plugs.length === chargerFilters.size &&
    ownCar.plugs.every((plug) => chargerFilters.has(plug));
  const [fuelKind, setFuelKind] = useStored<FuelKind>("fuelKind", "e10");
  const [cheapestFirst, setCheapestFirst] = useState(saved?.cheapestFirst ?? false);
  const [quickestFirst, setQuickestFirst] = useState(saved?.quickestFirst ?? false);
  const [filters, setFilters] = useState<ReadonlySet<FilterKey>>(saved?.filters ?? new Set());
  const [nearestFirst, setNearestFirst] = useState(saved?.nearestFirst ?? !!nearbyIntent?.nearest);
  // notable first only where people choose (restaurants, sights), not for a cash machine
  const ranked = defs.length > 0 && defs.every((d) => d.ranked);

  // The collapsed mobile sheet reports scrollTop 0 when a pin is tapped on the map.
  const lastScroll = useRef(saved?.scrollTop ?? 0);
  useEffect(() => {
    const body = section.current?.closest(".panel-body");
    if (!body) return;
    const remember = () => {
      if (!isMobile() || !body.closest(".collapsed")) lastScroll.current = body.scrollTop;
    };
    body.addEventListener("scroll", remember);
    return () => body.removeEventListener("scroll", remember);
  }, []);

  // Save the list as it is now, including edits made since returning from a card.
  // Both a result and “Search this area” can put another page in front of this one.
  const rememberList = useCallback(
    (scrollRow?: NearbyList["scrollRow"]) => {
      if (!center) return;
      const body = section.current?.closest(".panel-body");
      const nearby: NearbyList = {
        center,
        openOnly: hours,
        askCuisine,
        askFilters,
        chargerFilters,
        filters,
        nearestFirst,
        cheapestFirst,
        quickestFirst,
        scrollTop:
          body && (!isMobile() || !body.closest(".collapsed"))
            ? body.scrollTop
            : lastScroll.current,
        scrollRow,
      };
      const previous = (window.history.state as { owm?: HistorySnapshot } | null)?.owm;
      if (previous?.view === "category")
        window.history.replaceState({ owm: { ...previous, nearbyList: nearby } }, "");
      return nearby;
    },
    [
      center,
      hours,
      askCuisine,
      askFilters,
      chargerFilters,
      filters,
      nearestFirst,
      cheapestFirst,
      quickestFirst,
    ],
  );
  const openResult = useCallback(
    (place: Place, button?: HTMLElement) => {
      keepFeedForCard(place);
      const body = button?.closest(".panel-body");
      const row =
        button && body
          ? {
              id: place.id,
              offset: button.getBoundingClientRect().top - body.getBoundingClientRect().top,
            }
          : undefined;
      dispatch({ type: "showPlace", place, fromNearby: rememberList(row) });
    },
    [dispatch, rememberList],
  );

  const scroll = useRef(saved);
  const returnRow = useRef<HTMLLIElement>(null);
  // A chain's stores arrive before their hours. Until then the filter hides even the tapped row.
  const waitingForHours = openOnly && results.length > 0 && openStates === NO_STATES;
  useLayoutEffect(() => {
    const panel = section.current;
    const body = panel?.closest(".panel-body");
    if (!panel || !body || !scroll.current) return;
    const { scrollTop, scrollRow } = scroll.current;
    if (status === "ready" && !waitingForHours && (!scrollRow || !returnRow.current)) {
      // A pin, or a place no longer listed.
      body.scrollTo(0, scrollTop);
      scroll.current = undefined;
      return;
    }
    // Both new rows and live counts change the height above the tapped place on Back.
    // Keep it in view through those changes, only until the user takes over.
    const align = () => {
      const row = returnRow.current;
      if (row && scrollRow) {
        body.scrollTop +=
          row.getBoundingClientRect().top - body.getBoundingClientRect().top - scrollRow.offset;
      }
    };
    const size = new ResizeObserver(align);
    size.observe(panel);
    align();
    const input = new AbortController();
    const stop = () => {
      size.disconnect();
      input.abort();
    };
    const moved = () => {
      scroll.current = undefined;
      stop();
    };
    for (const event of ["pointerdown", "wheel", "keydown"])
      window.addEventListener(event, moved, { capture: true, passive: true, signal: input.signal });
    return stop;
  }, [status, waitingForHours]);

  // "Search this area" can replace a pending location without restarting this effect.
  const locationRequest = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: choose a centre on every fresh search
  useEffect(() => {
    const request = locationRequest.current;
    const fitted = map && !brand ? fittedAreas.get(map) : undefined;
    setMoved(false);
    if (resumeCenter) {
      // The card moved the map. Resume this search around its original centre.
      setCenter(resumeCenter);
    } else if (!anchor && areaCenter) {
      // "Search this area" from a place's list (also back or forward to it): that middle
      setCenter(areaCenter);
    } else if (anchor) {
      setCenter(anchor.lngLat);
      map?.easeTo({
        center: anchor.lngLat,
        zoom: Math.max(map.getZoom(), 15.5),
        padding: mapPadding(40),
        duration: 600,
      });
    } else if (map && isViewingLive()) {
      // the view follows a watched live share: its middle is where the sharer is, which the
      // search server mustn't learn (ADR 0009). Around the user, however old their position
      // (as the typed search does), else no list: they can pick a place or search an area.
      // (not the middle of the list before, a place's or an area's, while that's being found)
      setCenter(undefined);
      const own = lastPosition()?.lngLat;
      (own ? Promise.resolve(own) : knownPosition()).then((pos) => {
        if (request !== locationRequest.current) return;
        if (pos) return setCenter(pos);
        setResults([]);
        setStatus("no-location");
      });
    } else if (map && (brand || fitted || map.getZoom() >= AREA_MIN_ZOOM)) {
      // around the user while they are on the map, else around the map's middle (a chain's
      // stores at any zoom: where its suggestions were looked up)
      const bounds = fitted?.bounds ?? map.getBounds();
      const pivot = searchPivot(
        fitted?.center ?? map.getCenter().toArray(),
        [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()],
        lastPosition(),
        Date.now(),
      );
      setCenter(pivot);
      // a chain's stores are fitted into view once they're in
      if (map.getZoom() < 14 && !brand) {
        if (fitted) {
          map.easeTo({ center: pivot, zoom: 15, padding: mapPadding(), duration: 500 });
          rememberFit(map, { center: pivot, bounds });
        } else map.easeTo({ zoom: 15, duration: 500 });
      }
    } else if (map) {
      // the whole country in view: its centre is nowhere in particular (a Sauerland forest)
      knownPosition().then((pos) => {
        if (request !== locationRequest.current) return;
        if (!pos) return setStatus("zoom-in");
        setCenter(pos);
        map.easeTo({ center: pos, zoom: 15, padding: mapPadding(40), duration: 600 });
      });
    }
    return () => {
      locationRequest.current++;
    };
  }, [map, anchor, areaCenter, brand, resumeCenter, categoryOpens]);

  /** Moves of the user's so far: one during a lookup keeps the map where they put it. */
  const gestures = useRef(0);
  /** "Search this area" was pressed: the user chose the view, its results don't move it. */
  const areaSearch = useRef(false);
  /** The middle the rows are of: another one clears them while it loads (Android does too). */
  const rowsCenter = useRef<LngLat | undefined>(undefined);
  // offer "search this area" after panning away (from a place's card too: Google does)
  useEffect(() => {
    if (!map) return;
    const onStart = (e: { originalEvent?: unknown }) => {
      // Not the app's own moves (the blue dot or a live share being followed) or a resize.
      if (e.originalEvent) gestures.current += 1;
    };
    const onMove = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return; // our own moves (fitting the results) don't count
      const c = map.getCenter();
      if (!center) return setMoved(map.getZoom() >= AREA_MIN_ZOOM);
      setMoved(distanceM(center, [c.lng, c.lat]) > RADIUS_KM * 400);
    };
    map.on("movestart", onStart);
    map.on("moveend", onMove);
    return () => {
      map.off("movestart", onStart);
      map.off("moveend", onMove);
    };
  }, [map, center]);

  // Back between lists restores a snapshot without remounting. Searching a new area
  // drops that snapshot but keeps the same categories, filters and sort.
  const previous = useRef({ defs, brand, categoryOpens, nearbyIntent, resumeCenter });
  useEffect(() => {
    const last = previous.current;
    previous.current = { defs, brand, categoryOpens, nearbyIntent, resumeCenter };
    if (last.defs !== defs) setFilters(saved?.filters ?? new Set());
    const returned = saved && last.resumeCenter !== resumeCenter;
    if (last.categoryOpens !== categoryOpens || last.nearbyIntent !== nearbyIntent || returned) {
      setNearestFirst(saved?.nearestFirst ?? !!nearbyIntent?.nearest);
      setQuickestFirst(saved?.quickestFirst ?? false);
      if (saved) setCheapestFirst(saved.cheapestFirst);
      else if (nearbyIntent?.nearest) setCheapestFirst(false);
    } else if (last.brand !== brand) setQuickestFirst(false);
    if (last.nearbyIntent !== nearbyIntent || returned) {
      setHours(saved?.openOnly ?? !!nearbyIntent?.filters.includes("open"));
    }
    if (last.nearbyIntent !== nearbyIntent) {
      setAskCuisine(saved ? saved.askCuisine : nearbyIntent?.cuisine);
      setAskFilters(saved?.askFilters ?? nearbyIntent?.filters.filter((f) => f !== "open") ?? []);
    }
  }, [defs, brand, categoryOpens, nearbyIntent, saved, resumeCenter]);

  // a chain's stores, nearest first (one lookup: the geocoder reads all of them)
  useEffect(() => {
    if (!center || !brand) return;
    const controller = new AbortController();
    const gesturesBefore = gestures.current;
    const fit = !areaSearch.current;
    areaSearch.current = false;
    // not the last list's rows under this chain's name while it loads
    setResults([]);
    setStatus("loading");
    brandStores(brand.query, center, { limit: BRAND_LIMIT, signal: controller.signal })
      .then((stores) => {
        const list: Nearby[] = stores.map((p) => ({
          ...p,
          def: defOf(p.category),
          distance: distanceM(center, p.lngLat),
        }));
        if (controller.signal.aborted) return;
        setResults(list);
        setStatus("ready");
        if (map && fit && gestures.current === gesturesBefore)
          showNearest(map, center, list, "brand");
      })
      .catch((err: unknown) => {
        if ((err as Error).name !== "AbortError") setStatus(failureOf(err));
      });
    return () => controller.abort();
  }, [center, brand, map]);

  // A chain's list has no radius to widen, so changing hours needs no new request.
  useEffect(() => {
    if (!brand || !results.length) return;
    let cancelled = false;
    void openStatesOf(results, at)
      .catch(() => FAILED_STATES)
      .then((states) => {
        if (!cancelled) setEvaluated({ at, states });
      });
    return () => {
      cancelled = true;
    };
  }, [brand, results, at]);

  // what reads the opening hours: on its way with the search, not after it
  useEffect(() => void loadCore().catch(() => {}), []);

  // load places for the selected categories
  useEffect(() => {
    if (!center || brand) return;
    if (!defs.length) {
      lastFeeds.current = [];
      setResults([]);
      setStatus(kinds === undefined ? "loading" : "ready");
      return;
    }
    const controller = new AbortController();
    const gesturesBefore = gestures.current;
    const fit = !areaSearch.current;
    areaSearch.current = false;
    // not the old area's rows and pins to tap while this one loads (or under its error); for
    // another category at the same middle they stay until the new list is there
    if (rowsCenter.current !== center) {
      rowsCenter.current = center;
      lastComplete.current = [];
      lastFeeds.current = [];
      setResults([]);
    }
    setStatus("loading");
    const tagToDef = new Map<string, ListDef>();
    for (const d of defs) for (const tag of d.osmTags) tagToDef.set(tag, d);
    // In a city 1 km has plenty; in a small town it has two supermarkets: go wider until
    // the list has enough to choose from (each step is one fast lookup). With "open now" the
    // open ones count: on a Sunday the 20 nearest supermarkets can all be closed.
    // The geocoder filters by cuisine and tags (osm_extra); checked here too, for a server or
    // offline index that doesn't know the parameter.
    const extra = extraParams(wanted);
    const passes = (p: Place) => !extra.length || matchesIntent(p, wanted);
    const tags = [...tagToDef.keys()];
    const lookup = (radiusKm: number, kinds: string[], limit: number, steps: number[] = []) =>
      nearbyStep(center, kinds, {
        radiusKm,
        limit,
        signal: controller.signal,
        extra,
        widen: { steps, minimum: ENOUGH },
      });
    const byTag = widenUntil(
      RADIUS_STEPS_KM,
      async (radiusKm, steps) => {
        const { answer, km, full } = await lookup(radiusKm, tags, LIMIT, steps);
        const found = answer.filter(passes);
        if (!openOnly) return { answer: { found, count: found.length }, km };
        const states = await openStatesOf(found, at);
        const matches = found.filter((p) => states.get(p.id)?.state === "open");
        if (!full) return { answer: { found, count: matches.length }, km };
        // Widening returns the same nearest 50. At the same radius ask once for up to
        // 100, keeping the first answer if this fails or an older server repeats it.
        if (matches.length < 3) {
          const ids = new Set(found.map((p) => p.id));
          const add = async (kinds: string[], limit: number) => {
            controller.signal.throwIfAborted();
            const more = await lookup(km ?? radiusKm, kinds, limit).catch(() => undefined);
            for (const p of more?.answer ?? []) {
              if (ids.has(p.id) || !passes(p)) continue;
              ids.add(p.id);
              found.push(p);
            }
          };
          // Also keep the separate search for less common kinds, e.g. overnight
          // takeaways even when the nearest 100 are all restaurants.
          const counts = new Map<string, number>();
          for (const p of found) {
            const tag = p.category?.replace("=", ":");
            if (tag) counts.set(tag, (counts.get(tag) ?? 0) + 1);
          }
          const common = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
          await add(tags, 2 * LIMIT);
          if (tags.length > 1 && common && tags.includes(common))
            await add(
              tags.filter((t) => t !== common),
              LIMIT,
            );
        }
        return { answer: { found, count: ENOUGH }, km };
      },
      ({ count }) => count,
      ENOUGH,
    );
    // "Pizzeria Roma" can be tagged "italian" or have no cuisine. Each name search ("pizza",
    // "pizzeria") needs only the centre and tags. Apply the final radius when both are ready.
    const names = wanted.cuisine ? CUISINES[wanted.cuisine].names : [];
    const byName = Promise.all(
      names.map((word) =>
        namedNearby(center, word, tags, controller.signal).catch((err: unknown) => {
          if ((err as Error).name === "AbortError") throw err;
          return [] as Place[];
        }),
      ),
    );
    Promise.all([byTag, byName])
      .then(async ([{ answer: result, km: radiusKm }, more]) => {
        if (controller.signal.aborted) return;
        const answer = result.found;
        const ids = new Set(answer.map((p) => p.id));
        const near = more.flat().filter((p) => {
          if (ids.has(p.id) || !passes(p) || distanceM(center, p.lngLat) > radiusKm * 1000)
            return false;
          ids.add(p.id);
          return true;
        });
        const geocoded: Nearby[] = [];
        for (const p of [...answer, ...near]) {
          const def = tagToDef.get((p.category ?? "").replace("=", ":"));
          if (def) geocoded.push({ ...p, def, distance: distanceM(center, p.lngLat) });
        }
        const chargingDef = defs.find((d) => d.id === "charging");
        const parkingDef = defs.find((d) => d.id === "parking");
        const fuelDef = defs.find((d) => d.id === "fuel");
        const knownFor = (def: ListDef, rows = geocoded) => rows.filter((p) => p.def === def);
        const facilities = tags.some(
          (tag) => tag === "amenity:toilets" || tag === "amenity:drinking_water",
        );
        const withFeeds = ([chargers, parks, fuel, registers]: AreaFeeds) => {
          // Keep the original order for matching ties and don't mutate a row already on screen.
          const list =
            facilities && registers
              ? withFacilities(geocoded, registers, center, radiusKm, (p, distance) => {
                  const def = tagToDef.get(p.category?.replace("=", ":") ?? "");
                  return def && !extra.length ? { ...p, def, distance } : undefined;
                })
              : [...geocoded];
          if (chargingDef && chargers) {
            const known = knownFor(chargingDef);
            // Match against the whole area, before filters narrow the live counts' lookup.
            for (const [i, p] of list.entries()) {
              if (p.def !== chargingDef || p.addr?.city) continue;
              const loc = nearestLocation(chargers.locations, p.lngLat, 40, p.name);
              if (loc?.address)
                list[i] = { ...p, feedAddress: loc.address, addressSource: loc.source };
            }
            for (const loc of chargers.locations) {
              const at: LngLat = [loc.lngLat[0], loc.lngLat[1]];
              const distance = distanceM(center, at);
              if (distance > radiusKm * 1000) continue;
              // the same site as an OSM one: close, or a bit further with the operator's name
              if (
                known.some((p) => {
                  const d = distanceM(p.lngLat, at);
                  return d < 40 || (d < 200 && namesOperator(p.name, loc));
                })
              )
                continue;
              list.push({ ...placeFromLocation(loc, t("charging")), def: chargingDef, distance });
            }
          }
          if (parkingDef && parks) {
            // car parks with live counts that the search index doesn't have
            const known = knownFor(parkingDef);
            for (const site of parks.sites) {
              const at: LngLat = [site.lngLat[0], site.lngLat[1]];
              const distance = distanceM(center, at);
              if (distance > radiusKm * 1000) continue;
              // the same car park as an OSM one: close by, or a bit further under its name
              // ("Schwabentor" and the feed's "Schwabentor (P16)")
              if (
                known.some((p) => {
                  const d = distanceM(p.lngLat, at);
                  return matchesParkingSite(p.name, site, d);
                })
              )
                continue;
              list.push({
                id: site.id,
                name: tidyName(site.name),
                lngLat: at,
                category: "amenity=parking",
                parkingSource: parkingCredit(site),
                def: parkingDef,
                distance,
              });
            }
          }
          if (fuelDef && fuel) {
            // stations with prices that the search index doesn't have
            const known = knownFor(fuelDef);
            const stations = assignStations(known, fuel.stations);
            const credit = (s: FuelStation) => fuel.sources?.[s.source]?.name ?? MTSK_SOURCE;
            for (const [i, p] of list.entries()) {
              const station = stations.get(p.id);
              if (!p.addr?.city && station?.address)
                list[i] = { ...p, feedAddress: station.address, fuelSource: credit(station) };
            }
            const matched = new Set([...stations.values()].map((s) => s.id));
            for (const station of fuel.stations) {
              const distance = distanceM(center, station.lngLat);
              if (matched.has(station.id) || distance > radiusKm * 1000) continue;
              list.push({
                ...placeFromStation(station),
                def: fuelDef,
                distance,
                fuelSource: credit(station),
              });
            }
          }
          // live-feed places carry no OSM tags: they can't show they pass a filter
          const shown = extra.length ? list.filter(passes) : list;
          return shown.sort((a, b) => a.distance - b.distance);
        };

        // Keep stations and addresses already on screen at this centre. Match them
        // again since the geocoder can now include a previously feed-only station.
        const adding = chargingDef || parkingDef || fuelDef || facilities;
        for (const p of lastComplete.current) ids.add(p.id);
        const preview = adding ? withFeeds(lastFeeds.current).filter((p) => ids.has(p.id)) : [];
        // Ask once at the confirmed radius. A complete answer also covers the narrower
        // availability lookup. A full 500-location charging answer may have left some out.
        const box = nearbyBox(center, radiusKm);
        const loading = adding
          ? Promise.all([
              chargingDef &&
                listFeed(knownFor(chargingDef, preview), fetchCharging, box, controller.signal),
              parkingDef &&
                listFeed(knownFor(parkingDef, preview), fetchParking, box, controller.signal),
              fuelDef && listFeed(knownFor(fuelDef, preview), fetchFuel, box, controller.signal),
              facilities
                ? fetchFacilities(center, radiusKm, controller.signal).catch(() => [])
                : undefined,
            ])
          : undefined;
        // Only the geocoder's places carry opening hours. With "open now", never publish
        // them without their states. Otherwise the list needn't wait for the hours parser.
        const asked = openStatesOf(
          geocoded,
          at,
          openOnly || adding
            ? undefined
            : () => setEvaluated({ at, states: NO_STATES, pending: true }),
        );
        // (a list of open places needs them, any other is shown without)
        const evaluating = openOnly ? asked : asked.catch(() => new Map<string, OpenState>());
        const statesFirst = openOnly ? await evaluating : undefined;
        if (loading && tap.current) await tap.current;
        if (controller.signal.aborted) return;
        if (statesFirst) setEvaluated({ at, states: statesFirst });
        else {
          void evaluating.then(async (states) => {
            if (loading && tap.current) await tap.current;
            if (!controller.signal.aborted) setEvaluated({ at, states });
          });
        }
        if (loading) {
          setResults(preview);
          setStatus("adding");
        }
        const feeds: AreaFeeds = loading ? await loading : [];
        if (loading && tap.current) await tap.current;
        if (controller.signal.aborted) return;
        lastFeeds.current = feeds;
        const shown = withFeeds(feeds);
        setResults(shown);
        setStatus("ready");
        // (not after the user moved the map meanwhile, or chose it to search: their view stays;
        // with "open now" the open ones, perhaps a few km further than the closed ones)
        if (map && fit && gestures.current === gesturesBefore)
          showNearest(
            map,
            center,
            statesFirst
              ? shown.filter(
                  (p) =>
                    p.facility?.report?.working !== false &&
                    statesFirst.get(p.id)?.state === "open",
                )
              : shown,
            "category",
          );
      })
      .catch((err: unknown) => {
        if ((err as Error).name !== "AbortError" && !controller.signal.aborted)
          setStatus(failureOf(err));
        controller.abort(); // a failed radius lookup can leave name searches in flight
      });
    return () => controller.abort();
  }, [center, defs, kinds, map, brand, wanted, openOnly, at, tap]);

  // Time passing changes the current rows and pins, never the chosen hour or search radius.
  useEffect(() => {
    if (at !== undefined || !openStates.size || !evaluated) return;
    let cancelled = false;
    const stop = onHoursChange(
      results.map((p) => [p.lngLat, openStates.get(p.id)]),
      async () => {
        const states = await openStatesOf(results.filter((p) => openStates.has(p.id)));
        if (tap.current) await tap.current;
        if (!cancelled) setEvaluated((last) => (last === evaluated ? { ...last, states } : last));
      },
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [at, evaluated, openStates, results, tap]);

  const visible = useMemo(() => {
    const shown = results.filter(
      (p) =>
        (!openOnly ||
          (p.facility?.report?.working !== false && openStates.get(p.id)?.state === "open")) &&
        (p.def?.id !== "charging" || matchesCharger(p.tags, chargerFilters)) &&
        matchesFilters(p, filters),
    );
    return ranked && !nearestFirst ? byRelevance(shown) : shown;
  }, [results, openOnly, openStates, chargerFilters, filters, ranked, nearestFirst]);
  // offered for what the open-now and plug filters leave, so a chip never empties the list
  const options: FilterOption[] = useMemo(() => {
    // not a second chip for what the search asked ("Vegan" twice), its own one on or off
    const asked = new Set([
      ...(nearbyIntent?.filters ?? []).map((f) => `attr:${f}`),
      ...(nearbyIntent?.cuisine ? [`cuisine:${nearbyIntent.cuisine}`] : []),
    ]);
    return filterOptions(
      results.filter(
        (p) =>
          (!openOnly ||
            (p.facility?.report?.working !== false && openStates.get(p.id)?.state === "open")) &&
          (p.def?.id !== "charging" || matchesCharger(p.tags, chargerFilters)),
      ),
      filters,
      (group, value) => !!filterLabel(group, value),
    ).filter((o) => !asked.has(o.key) || filters.has(o.key));
  }, [results, openOnly, openStates, chargerFilters, filters, nearbyIntent]);
  // Only a final list starts lookups. Keep the last answers for rows still on screen
  // while adding a category. Moving to a new area clears results (and these answers).
  const pending = status === "loading" || status === "adding";
  const complete = pending && results.length ? lastComplete.current : visible;
  useLayoutEffect(() => {
    lastComplete.current = complete;
  }, [complete]);
  const media = useRowMedia(complete);
  const charging = useChargingAvailability(complete, tap, chargerFilters);
  const parking = useParkingAvailability(complete, tap);
  // open reviews, where there are any (few places have them: shown, not sorted by)
  const ratings = useReviewSummaries(complete);
  const fuel = useFuelPrices(complete, tap);
  // the fuels the list has a price for (a station's own, or the country's cap)
  const fuelKinds = FUEL_KINDS.filter((k) =>
    visible.some(
      (p) =>
        p.def?.id === "fuel" &&
        (fuel.byId.get(p.id)?.prices[k] !== undefined ||
          maxPricesAt(p, fuel.max)?.prices[k] !== undefined),
    ),
  );
  const kind = fuelKinds.includes(fuelKind) ? fuelKind : fuelKinds[0];
  const driving = useDrivingTimes(center, complete, tap);
  const drives = visible.some((p) => driving.get(p.id) != null);
  const byDrive = drives && quickestFirst;
  const shown = byDrive
    ? byDrivingTime(visible, driving)
    : cheapestFirst && kind
      ? sortByPrice(visible, fuel.byId, kind)
      : visible;
  // the pumps' names of the country the list is in; in general if it is in more than one
  const priceSources = new Set(visible.map((p) => fuel.byId.get(p.id)?.source).filter(Boolean));
  const [priceSource] = priceSources.size === 1 ? priceSources : [];
  const listSource = priceSource ? fuel.sources[priceSource] : undefined;
  // the publishers of the rows shown (not of rows a filter hides; Android: the same): their live
  // counts, and the feeds' own stations also without a live count
  const parkingSources = new Set(
    visible.map((p) => parking.get(p.id)?.credit ?? p.parkingSource).filter(Boolean),
  );
  const chargingSources = visible.flatMap((p) =>
    [charging.get(p.id)?.source, feedSourceOf(p.id), p.addressSource].filter(
      (s) => s !== undefined,
    ),
  );
  // … and of the prices: the open feeds', MTS-K (§ 7 MTSKraftV), Statbel, STATEC
  const fuelSources = new Set<string>();
  for (const p of shown) {
    if (p.def?.id !== "fuel") continue;
    const station = fuel.byId.get(p.id);
    const priced = kind && station?.prices[kind] !== undefined;
    if (station && (priced || p.fuelSource))
      fuelSources.add(fuel.sources[station.source]?.name ?? MTSK_SOURCE);
    else if (p.fuelSource) fuelSources.add(p.fuelSource);
    if (kind && !priced) {
      const max = maxPricesAt(p, fuel.max);
      if (max?.prices[kind] !== undefined) fuelSources.add(MAX_SOURCES[max.source].name);
    }
  }

  // result pins with names on the map; click opens the place
  const measuring = useRef(measure);
  measuring.current = measure;
  useEffect(() => {
    if (!map) return;
    ensureLayers(map);
    const onStyle = () => ensureLayers(map);
    const onClick = (e: MapLayerMouseEvent) => {
      if (measuring.current) return; // MapInteractions adds a point here
      if (trafficReportAt(map, e.point)) return; // the report on it opens instead
      const id = e.features?.[0]?.properties?.id;
      const place = visible.find((p) => p.id === id);
      if (place) openResult(place);
    };
    map.on("style.load", onStyle);
    map.on("click", "owm-nearby-dots", onClick);
    (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: visible.map((p) => ({
        type: "Feature",
        properties: {
          id: p.id,
          name: p.name,
          open: p.facility?.report?.working !== false && openStates.get(p.id)?.state !== "closed",
        },
        geometry: { type: "Point", coordinates: p.lngLat },
      })),
    });
    // The pointer can reach the list before the map loads, or stay put as results change.
    const id = hovered.current;
    if (id) {
      const hover = visible.some((p) => p.id === id);
      map.setFeatureState({ source: SOURCE, id }, { hover });
      if (!hover) hovered.current = undefined;
    }
    return () => {
      map.off("style.load", onStyle);
      map.off("click", "owm-nearby-dots", onClick);
    };
  }, [map, visible, openStates, openResult]);

  // Only MapLibre draws the highlight. Moving across the list shouldn't rerender every row.
  function setHovered(id: string | undefined) {
    const previous = hovered.current;
    hovered.current = id;
    if (previous === id || !map?.getSource(SOURCE)) return;
    if (previous) map.setFeatureState({ source: SOURCE, id: previous }, { hover: false });
    if (id) map.setFeatureState({ source: SOURCE, id }, { hover: true });
  }

  useEffect(
    () => () => {
      if (map) removeLayers(map);
    },
    [map],
  );

  const title = brand ? brand.name : anchor ? nearbyTitle(anchor) : t("nearby");
  const looking = categories.length > 0 || !!brand;
  // (a search that failed leaves the last rows, and nobody fills in their hours any more)
  const linesPending = evaluated?.pending && status !== "error" && status !== "too-many";

  return (
    <section ref={section} className="category">
      <div className="category-title">
        <h2>{title}</h2>
        {!brand && categories.length ? (
          <strong>{categories.map(categoryName).join(" · ")}</strong>
        ) : null}
      </div>
      {brand && (anchor || !byDrive) ? (
        <p className="muted">{anchor ? nearbyTitle(anchor) : t("brandNearest")}</p>
      ) : null}
      <CategoryChips
        selected={categories}
        onSelect={(category) => dispatch({ type: "toggleCategory", category })}
        leading={
          <>
            <button
              type="button"
              className={`chip-button${hours === true ? " active" : ""}`}
              aria-pressed={hours === true}
              onClick={() => setHours(hours !== true)}
            >
              <Icon name="clock" size={16} /> {t("openNow")}
            </button>
            <button
              type="button"
              className={`chip-button${at !== undefined ? " active" : ""}`}
              aria-pressed={at !== undefined}
              aria-haspopup="dialog"
              onClick={() => setEditingHours(true)}
            >
              <Icon name="calendar" size={16} />
              {at === undefined ? t("openAt") : t("openAtTime", { time: openTime(at, areaZone) })}
            </button>
            {nearbyIntent?.cuisine ? (
              <button
                type="button"
                className={`chip-button${askCuisine ? " active" : ""}`}
                aria-pressed={!!askCuisine}
                onClick={() => setAskCuisine((c) => (c ? undefined : nearbyIntent.cuisine))}
              >
                {cuisineLabel(nearbyIntent.cuisine)}
              </button>
            ) : null}
            {nearbyIntent?.filters
              .filter((f) => f !== "open")
              .map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`chip-button${askFilters.includes(f) ? " active" : ""}`}
                  aria-pressed={askFilters.includes(f)}
                  onClick={() =>
                    setAskFilters((prev) =>
                      prev.includes(f) ? prev.filter((x) => x !== f) : [...prev, f],
                    )
                  }
                >
                  {t(FILTER_LABEL[f])}
                </button>
              ))}
          </>
        }
      />
      {editingHours ? (
        <NearbyHoursDialog
          timeZone={areaZone}
          value={hours}
          onChange={(value) => {
            setHours(value);
            setEditingHours(false);
          }}
          onClose={() => setEditingHours(false)}
        />
      ) : null}
      {categories.includes("charging") ? (
        <fieldset className="charger-filters">
          <legend>{t("chargerFilters")}</legend>
          {ownCar ? (
            <button
              type="button"
              className={`chip-button${forOwnCar ? " active" : ""}`}
              aria-pressed={forOwnCar}
              onClick={() => setChargerFilters(new Set(forOwnCar ? [] : ownCar.plugs))}
            >
              {t("chargerFits", { name: ownCar.name })}
            </button>
          ) : null}
          {CHARGER_FILTERS.filter(
            ({ id }) =>
              chargerFilters.has(id) ||
              results.some((p) => p.def?.id === "charging" && hasChargerData(p.tags, id)),
          ).map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`chip-button${chargerFilters.has(id) ? " active" : ""}`}
              aria-pressed={chargerFilters.has(id)}
              onClick={() =>
                setChargerFilters((prev) => {
                  const next = new Set(prev);
                  if (!next.delete(id)) next.add(id);
                  return next;
                })
              }
            >
              {label === "chargerFast" ? t("chargerFast") : label}
            </button>
          ))}
        </fieldset>
      ) : null}
      {ranked || drives || options.length ? (
        <fieldset className="nearby-filters">
          <legend className="visually-hidden">{t("nearbyFilters")}</legend>
          <ScrollRow className="filter-chips">
            {ranked ? (
              <button
                type="button"
                className={`chip-button${nearestFirst ? " active" : ""}`}
                aria-pressed={nearestFirst}
                title={nearestFirst ? undefined : t("nearbyRankedHint")}
                onClick={() => {
                  setNearestFirst((v) => !v);
                  setQuickestFirst(false);
                }}
              >
                {t("sortNearest")}
              </button>
            ) : null}
            {drives ? (
              <button
                type="button"
                className={`chip-button${quickestFirst ? " active" : ""}`}
                aria-pressed={quickestFirst}
                onClick={() => {
                  setQuickestFirst((v) => !v);
                  setNearestFirst(false);
                  setCheapestFirst(false);
                }}
              >
                {t("sortDriving")}
              </button>
            ) : null}
            {options.map((o) => (
              <button
                key={o.key}
                type="button"
                className={`chip-button${filters.has(o.key) ? " active" : ""}`}
                aria-pressed={filters.has(o.key)}
                onClick={() =>
                  setFilters((prev) => {
                    const next = new Set(prev);
                    if (!next.delete(o.key)) next.add(o.key);
                    return next;
                  })
                }
              >
                {filterLabel(o.group, o.value)}
              </button>
            ))}
          </ScrollRow>
        </fieldset>
      ) : null}
      {categories.includes("fuel") && kind ? (
        <fieldset className="charger-filters fuel-kinds">
          <legend>{t("fuelKind")}</legend>
          {fuelKinds.map((k) => (
            <button
              key={k}
              type="button"
              className={`chip-button${k === kind ? " active" : ""}`}
              aria-pressed={k === kind}
              onClick={() => setFuelKind(k)}
            >
              {fuelLabel(k, undefined, listSource)}
            </button>
          ))}
          {canSortByPrice(visible, fuel.byId, kind) ? (
            <button
              type="button"
              className={`chip-button${cheapestFirst ? " active" : ""}`}
              aria-pressed={cheapestFirst}
              onClick={() => {
                setCheapestFirst((v) => !v);
                setQuickestFirst(false);
              }}
            >
              {t("fuelCheapestFirst")}
            </button>
          ) : null}
        </fieldset>
      ) : null}
      {moved ? (
        <button
          type="button"
          className="action search-area"
          onClick={() => {
            if (!map) return;
            const c = map.getCenter();
            setMoved(false);
            locationRequest.current++;
            areaSearch.current = true;
            if (anchor || areaCenter) {
              // the list is about the area now, not the place (a page of its own: Back returns)
              rememberList();
              dispatch({ type: "dropCategoryAnchor", center: [c.lng, c.lat] });
            } else setCenter([c.lng, c.lat]);
          }}
        >
          <Icon name="search" size={16} /> {t("searchThisArea")}
        </button>
      ) : null}
      {nearbyIntent?.notes.map((n) => (
        <p key={n} className="muted intent-note">
          {t(NOTE_TEXT[n])}
        </p>
      ))}
      {!looking ? <p className="muted">{t("chooseCategory")}</p> : null}
      {status === "zoom-in" && !moved ? <p className="muted">{t("nearbyZoomIn")}</p> : null}
      {status === "no-location" && !moved ? (
        <p className="muted">{t("locationUnavailable")}</p>
      ) : null}
      {(status === "loading" && looking) || (status === "adding" && !visible.length) ? (
        <p className="muted">{t("searching")}</p>
      ) : null}
      {status === "error" ||
      (status === "ready" && openOnly && results.length > 0 && openStates === FAILED_STATES) ? (
        <p className="status error">{t("searchError")}</p>
      ) : null}
      {status === "too-many" ? <p className="status error">{t("tooManyRequests")}</p> : null}
      {status === "ready" &&
      looking &&
      visible.length === 0 &&
      (!openOnly ||
        !results.length ||
        (openStates !== NO_STATES && openStates !== FAILED_STATES)) ? (
        <p className="muted">{t(openOnly ? "noKnownOpen" : "noneInView")}</p>
      ) : null}
      <ul className="place-list" aria-busy={status === "adding"}>
        {shown.map((p) => {
          const station = fuel.byId.get(p.id);
          const own = kind ? station?.prices[kind] : undefined;
          const source = station && fuel.sources[station.source];
          const cap =
            kind && own === undefined && p.def?.id === "fuel"
              ? maxPricesAt(p, fuel.max)?.prices[kind]
              : undefined;
          const location =
            p.addr?.city ??
            p.feedAddress ??
            (feedSourceOf(p.id) || isFeedStation(p.id) ? p.address : undefined);
          const details = [
            // a chain's stores are all of one kind: where each one is tells them apart
            brand
              ? shortAddress(p.address)
              : p.facility?.kind === "drinking_water"
                ? t("facilityWater")
                : kindLabel(p.category),
            cuisineLabel(p.tags?.cuisine),
            hotelStarsLabel(p.category, p.tags?.stars),
            !brand && location !== p.name && location,
          ]
            .filter(Boolean)
            .join(" · ");
          const detail = namesInBothScripts(details, [], p.country);
          const extra = media.get(p.id);
          // "Castle" over "Castle · 7 km" says nothing
          const summary =
            extra?.summary && extra.summary.toLowerCase() !== kindLabel(p.category)?.toLowerCase()
              ? extra.summary
              : undefined;
          const spaces = parking.get(p.id);
          const reviews = ratings.get(p.id);
          const rating = reviews ? ratingBadge(reviews) : undefined;
          const drive = driving.get(p.id);
          return (
            <li
              key={p.id}
              ref={p.id === saved?.scrollRow?.id ? returnRow : undefined}
              onMouseEnter={() => setHovered(p.id)}
              onMouseLeave={() => setHovered(undefined)}
            >
              <button
                type="button"
                className="list-item"
                onClick={(e) => openResult(p, e.currentTarget)}
              >
                {/* its own kind's icon: a drugstore among the pharmacies isn't one */}
                <Icon name={categoryIcon(p.category, p.def?.icon)} />
                <span className="list-item-text">
                  <span className="result-name">{p.name}</span>
                  {summary ? <span className="result-summary">{summary}</span> : null}
                  <span className="result-address">
                    {rating ? (
                      <span className="result-rating" role="img" aria-label={rating.label}>
                        {rating.text} ·{" "}
                      </span>
                    ) : null}
                    {detail ? `${detail} · ` : ""}
                    {formatDistance(p.distance)}
                    {drive != null ? (
                      <>
                        {" · "}
                        <span style={{ whiteSpace: "nowrap" }}>
                          {t("legCarMin", { min: Math.max(1, Math.round(drive / 60)) })}
                        </span>
                      </>
                    ) : null}
                  </span>
                  {p.facility ? (
                    <span className="result-address">{facilityLine(p.facility)}</span>
                  ) : null}
                  {p.facility?.report?.working === false ? null : linesPending &&
                    p.tags?.opening_hours &&
                    !openStates.has(p.id) ? (
                    <span className="pending-hours" aria-hidden="true" />
                  ) : at === undefined ? (
                    <OpenLine state={openStates.get(p.id)} />
                  ) : null}
                  {spaces ? (
                    <span className={`charging-badge ${spaces.free > 0 ? "free" : "busy"}`}>
                      {spaces.free > 0 ? tn("parkingFree", spaces.free) : t("parkingFull")}
                      {spaces.standardSpacesFor
                        ? ` · ${t("parkingRiders", { network: spaces.standardSpacesFor })}`
                        : ""}
                    </span>
                  ) : null}
                  {own !== undefined && kind ? (
                    <span className="charging-badge fuel-price">
                      {fuelLabel(kind, station, source)} {formatFuelPrice(own, station?.currency)}
                      {station && source ? (
                        <span className="muted"> {reportedAt(station, kind, source)}</span>
                      ) : null}
                    </span>
                  ) : null}
                  {cap !== undefined && kind ? (
                    <span className="charging-badge fuel-price fuel-max">
                      {FUEL_LABELS[kind]} {t("fuelMaxBadge", { price: formatFuelPrice(cap) })}
                    </span>
                  ) : null}
                  {charging.get(p.id) ? (
                    <span
                      className={`charging-badge ${(charging.get(p.id)?.free ?? 0) > 0 ? "free" : "busy"}`}
                    >
                      {(charging.get(p.id)?.free ?? 0) > 0
                        ? t("chargingFree", {
                            n: charging.get(p.id)?.free ?? 0,
                            total: charging.get(p.id)?.total ?? 0,
                          })
                        : t("chargingBusy", { total: charging.get(p.id)?.total ?? 0 })}
                    </span>
                  ) : null}
                </span>
                {extra?.thumb ? (
                  <img
                    className="result-thumb"
                    src={extra.thumb}
                    alt=""
                    title={extra.credit}
                    loading="lazy"
                    onError={(e) => {
                      e.currentTarget.hidden = true;
                    }}
                    width={56}
                    height={56}
                  />
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
      {[...new Set(visible.flatMap((p) => (p.facility ? [p.facility.credit] : [])))].map(
        (credit) => (
          <p className="muted small" key={credit}>
            <LicensedText text={credit} />
          </p>
        ),
      )}
      {parkingSources.size ? (
        <p className="muted small parking-source">
          <LicensedText
            text={`${t(parking.size ? "parkingLive" : "parking")} · ${t("chargingSource")}: ${[...parkingSources].join("; ")}`}
          />
        </p>
      ) : null}
      {chargingSources.length ? (
        // the live counts name their publishers once, as the prices do
        <p className="muted small charging-source">
          <LicensedText text={`${t("chargingLive")} · ${chargingSourcesLine(chargingSources)}`} />
        </p>
      ) : null}
      {fuelSources.size ? (
        // every price in the list names its source; the card adds the station's master data
        <p className="muted small fuel-source">
          <LicensedText
            text={`${t(kind ? "fuelPrices" : "fuel")} · ${t("chargingSource")}: ${[...fuelSources].join(", ")}`}
          />
        </p>
      ) : null}
      <PhotoCredits places={visible} media={media} />
    </section>
  );
}
