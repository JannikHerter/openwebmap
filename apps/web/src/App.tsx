import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { RefreshRoute, RefreshRouteProvider } from "./directions/RefreshRoute.tsx";
import { RouteController } from "./directions/RouteController.tsx";
import { RouteLayer } from "./directions/RouteLayer.tsx";
import { loadPlan } from "./engine/core.ts";
import { takeOverSearch } from "./first/handover.ts";
import { firstMap } from "./first/started.ts";
import { distanceM, type LngLat } from "./lib/geo.ts";
import { t } from "./lib/i18n.ts";
import { incomingFromSearch, parseNavigationUri } from "./lib/incoming.ts";
import { lazyNamed } from "./lib/lazy.ts";
import { readStored, useStored } from "./lib/storage.ts";
import {
  type HistorySnapshot,
  pageKey,
  SHARING_PAGE,
  snapshotOf,
  stateFromUrl,
  urlFromState,
} from "./lib/url.ts";
import { LiveViewer, useViewingLive } from "./live/LiveShare.tsx";
import { onIndoorLevelRequest } from "./map/indoorPlan.ts";
import { useMapLayers } from "./map/layers.ts";
import { MapInteractions } from "./map/MapInteractions.tsx";
import { MapKeyboard } from "./map/MapKeyboard.tsx";
import { currentView, MapFailure, MapView, useMap } from "./map/MapView.tsx";
import { Markers } from "./map/Markers.tsx";
import { focusReturn } from "./map/mapA11y.ts";
import { QuietPois } from "./map/QuietPois.tsx";
import { RoutePopups } from "./map/RoutePopups.tsx";
import { useOfflineNotice } from "./offline/OfflineNotice.tsx";
import { PARKED_ID, useParked } from "./parking/parked.ts";
import { groupByList } from "./place/lists.ts";
import { kindLabel } from "./place/osmLabels.ts";
import { PlaceOutline } from "./place/PlaceOutline.tsx";
import { SavedLayer } from "./place/SavedLayer.tsx";
import { SavedNotice } from "./place/SavedNotice.tsx";
import { SharedListMarkers } from "./place/SharedList.tsx";
import { placeOnly, withResolved } from "./place/saved.ts";
import { changeSaved, readSaved, useSaved } from "./place/savedStore.ts";
import { PlaceInput } from "./search/PlaceInput.tsx";
import { lookupPlace, type Place } from "./search/photon.ts";
import {
  type AppState,
  initialState,
  labelPending,
  tripShown,
  useAppState,
  useDispatch,
} from "./state.tsx";
import { StreetPhotosLayer, StreetViewer } from "./street/StreetPhotosLayer.tsx";
import { useTraffic } from "./traffic/shown.ts";
import { TrafficLayer } from "./traffic/TrafficLayer.tsx";
import { readFollowed } from "./transit/followed.ts";
import { usesSharing } from "./transit/preferences.ts";
import { TransitLayer } from "./transit/TransitLayer.tsx";
import { CategoryChips } from "./ui/CategoryChips.tsx";
import { categoryIcon } from "./ui/categories.ts";
import { DirectionsImport } from "./ui/DirectionsImport.tsx";
import { ErrorBoundary } from "./ui/ErrorBoundary.tsx";
import { HomePanel } from "./ui/HomePanel.tsx";
import { Icon } from "./ui/Icon.tsx";
import { InLayerStack, LayerStack } from "./ui/LayerLegend.tsx";
import { ImageryCredit } from "./ui/LayersPanel.tsx";
import { isMobile, SheetExpanded, useIsMobile } from "./ui/layout.ts";
import { MapControls } from "./ui/MapControls.tsx";
import { nearbyTitle } from "./ui/nearbyTitle.ts";
import { useSheetSwipe } from "./ui/sheetSwipe.ts";
import { TransferImport } from "./ui/TransferImport.tsx";
import { asTripCard, TRIP_CARD, useClosePlace, usePanelView, useTripCard } from "./ui/tripCard.ts";
import { preloadWeatherLayers, WeatherLayers } from "./weather/WeatherLayers.tsx";

// Views a visit may never open load on first use (their own files; the service worker keeps
// them for offline use). The home panel, search and map stay in the main bundle.
const DirectionsPanel = lazyNamed(() => {
  // its rules for trips, so that they are there before the first route is
  loadPlan().catch(() => {});
  return import("./directions/DirectionsPanel.tsx");
}, "DirectionsPanel");
const PlaceCard = lazyNamed(() => import("./place/PlaceCard.tsx"), "PlaceCard");
const TripCard = lazyNamed(() => import("./place/TripCard.tsx"), "TripCard");
const ParkedCard = lazyNamed(() => import("./parking/ParkedCard.tsx"), "ParkedCard");
const CategoryPanel = lazyNamed(() => import("./ui/CategoryPanel.tsx"), "CategoryPanel");
const ReachPanel = lazyNamed(() => import("./reach/ReachPanel.tsx"), "ReachPanel");
const HikesPanel = lazyNamed(() => import("./outing/HikesPanel.tsx"), "HikesPanel");
const TrafficPanel = lazyNamed(() => import("./traffic/TrafficPanel.tsx"), "TrafficPanel");
const SettingsPanel = lazyNamed(() => import("./ui/SettingsPanel.tsx"), "SettingsPanel");
const SavedPanel = lazyNamed(() => import("./place/SavedPanel.tsx"), "SavedPanel");
const MeasureTool = lazyNamed(() => import("./measure/MeasureTool.tsx"), "MeasureTool");
const ReportDialog = lazyNamed(() => import("./ui/ReportDialog.tsx"), "ReportDialog");
const AddPlacePanel = lazyNamed(() => import("./ui/AddPlacePanel.tsx"), "AddPlacePanel");
const SignChecks = lazyNamed(() => import("./signs/SignChecks.tsx"), "SignChecks");
const IndoorLevels = lazyNamed(() => import("./map/IndoorLevels.tsx"), "IndoorLevels");
const MapLegends = lazyNamed(() => import("./map/MapLegends.tsx"), "MapLegends");
const ParkedMarker = lazyNamed(() => import("./parking/ParkedMarker.tsx"), "ParkedMarker");
const SkyLayer = lazyNamed(() => import("./sky/SkyLayer.tsx"), "SkyLayer");
const Navigation = lazyNamed(() => import("./nav/Navigation.tsx"), "Navigation");

/**
 * Fetches the views most visits open soon: a category's places, whose chips are on the first
 * screen, once MapLibre is there; a place's card, street photos, directions and the weather layers
 * once the map has drawn and the browser is idle. If someone reaches for a chip or starts searching sooner,
 * SearchChips and SearchBar get a head start.
 */
function PreloadViews() {
  const map = useMap();
  useEffect(() => {
    if (!map) return;
    void CategoryPanel.preload();
    let idleId: number | undefined;
    const preload = () => {
      const whenIdle = window.requestIdleCallback ?? ((run: () => void) => setTimeout(run, 200));
      idleId = whenIdle(() => {
        void PlaceCard.preload();
        void StreetViewer.preload();
        void DirectionsPanel.preload();
        // switched on during navigation after a deploy, their old file would be gone: a reload ends it
        preloadWeatherLayers();
      });
    };
    map.once("idle", preload);
    return () => {
      map.off("idle", preload);
      if (idleId !== undefined) (window.cancelIdleCallback ?? clearTimeout)(idleId);
    };
  }, [map]);
  return null;
}

/** `pageKey`, with one page for the small card beside the directions. */
const pageOf = (state: AppState) => (asTripCard(state) ? TRIP_CARD : pageKey(state));

/**
 * Keeps URL and browser history in sync with the app state: a new history entry per
 * "page" (place, directions, category, …) so the back button works inside the app, the URL
 * stays shareable, and back/forward restore the exact view from history.state.
 */
function UrlSync() {
  const state = useAppState();
  const dispatch = useDispatch();
  const lastPage = useRef<string | undefined>(undefined);
  const lastPlace = useRef<LngLat | undefined>(undefined);
  /** The number of the entry shown, one more for each page: whether a popstate went forward. */
  const nth = useRef((window.history.state as { nth?: number } | null)?.nth ?? 0);
  const stateRef = useRef(state);
  stateRef.current = state;
  // beside a small card the page is still the trip's, for the address and the title
  const small = useTripCard();
  const shownView = small ? "directions" : state.view;
  const pending = labelPending(state);
  /** The newest entry is a copy of the page under a tapped town's name (below). */
  const onCopy = useRef(false);
  /** The map's `#map=` when that copy was given up: its popstate is still to come. */
  const leftCopy = useRef<string | undefined>(undefined);

  // a title per page, so history entries and tabs say what they are
  const title =
    shownView === "place" && state.place
      ? state.place.name
      : shownView === "directions" || shownView === "navigating"
        ? state.waypoints
            .flatMap((w) => (w ? [w.name] : []))
            .filter((_, i, all) => i === 0 || i === all.length - 1)
            .join(" → ") || t("directions")
        : state.view === "category"
          ? state.brand
            ? state.brand.name
            : state.anchor
              ? nearbyTitle(state.anchor)
              : t("nearby")
          : "";
  // The card's Back button needs its history entry as soon as the card is visible.
  useLayoutEffect(() => {
    // Only the ranked result (or the final fallback) belongs in history. Until then the page
    // under the name gets a second entry: Back leaves that one and stays on the page.
    if (pending) {
      if (!onCopy.current) window.history.pushState(window.history.state, "");
      onCopy.current = true;
      return;
    }
    const small = asTripCard(state);
    const url = urlFromState(small ? { ...state, view: "directions" } : state);
    const page = pageOf(state);
    const replacesCopy = onCopy.current;
    onCopy.current = false;
    if (replacesCopy && lastPage.current === page) {
      // Dismissed in the app: history is as before the tap again.
      leftCopy.current = window.location.hash;
      window.history.back();
      return;
    }
    // A map POI opens at once under a provisional id and is replaced by its search entry
    // (OSM id, address, hours) a moment later: the same place, so the same history entry. A
    // pin on a building becomes its house likewise (another pin nearby is a page of its own).
    const sameSpot =
      (lastPage.current?.startsWith("place:poi:") ||
        (lastPage.current?.startsWith("place:pin:") && !state.place?.isPin)) &&
      page.startsWith("place:") &&
      state.place !== undefined &&
      lastPlace.current !== undefined &&
      distanceM(lastPlace.current, state.place.lngLat) < 60;
    const resolved = lastPage.current === `place:${state.resolvedFrom}`;
    const newPage = lastPage.current !== undefined && lastPage.current !== page;
    // The list with shared vehicles is gone (another question, a refresh): its page is the trip's.
    const leftSharing = lastPage.current === SHARING_PAGE && page === "directions";
    const pushes = newPage && !sameSpot && !resolved && !replacesCopy && !leftSharing;
    // the page the entry before this one shows, for a card that goes back to it (ui/tripCard.ts)
    const under =
      pushes || replacesCopy
        ? lastPage.current
        : lastPage.current && (window.history.state as { under?: string } | null)?.under;
    if (pushes) nth.current++;
    const entry = { owm: snapshotOf(state), nth: nth.current, ...(under ? { under } : {}) };
    if (pushes) {
      window.history.pushState(entry, "", url);
    } else {
      window.history.replaceState(entry, "", url);
    }
    lastPage.current = page;
    lastPlace.current = state.place?.lngLat;
  }, [state, pending]);
  // after the history entry is made, so the title goes to the new entry, not the old one
  useEffect(() => {
    if (!pending) document.title = title ? `${title} – OpenWebMap` : "OpenWebMap";
  }, [title, pending]);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const now = stateRef.current;
      if (leftCopy.current !== undefined) {
        // The app shows this page already. Keep the map where it was moved to meanwhile.
        // (a small card's page is the same for the place found for the name)
        const entry = asTripCard(now) ? { ...e.state, owm: snapshotOf(now) } : e.state;
        window.history.replaceState(entry, "", leftCopy.current || window.location.href);
        leftCopy.current = undefined;
        return;
      }
      onCopy.current = false;
      const entry = e.state as { owm?: HistorySnapshot; nth?: number; under?: string } | null;
      const forward = (entry?.nth ?? 0) > nth.current;
      nth.current = entry?.nth ?? 0;
      let restored = entry?.owm ?? snapshotOf(stateFromUrl(window.location.search));
      // Form numbers start over on reload. Replace a stale entry with the map so Back
      // can continue past it without reopening an old note as an unsent form.
      if (restored.view === "addPlace" && restored.addPlaceForm?.page !== performance.timeOrigin)
        restored = { ...restored, view: "home" };
      const following = restored.following ? readFollowed() : undefined;
      const before = { ...initialState, ...restored, following } as AppState;
      // Between the directions and a small card beside them, only the card comes or goes: the
      // trip may have been changed in the panel since that entry was made. (Direct rentals
      // opened after the card go too: that entry is the one under them. Likewise the list with
      // shared vehicles, and a followed trip that has ended.)
      if (
        asTripCard(before) &&
        before.place &&
        (now.view === "directions" || asTripCard(now)) &&
        (!now.rentals || entry?.under === "directions:rentals") &&
        (now.atSharing === undefined || before.atSharing !== undefined) &&
        (!now.following || (following && entry?.under === "directions:following"))
      ) {
        lastPage.current = TRIP_CARD;
        dispatch({ type: "showPlace", place: before.place, tapped: true });
        return;
      }
      if (before.view === "directions" && asTripCard(now)) {
        // (forward to the list with shared vehicles, if the trip still has it; not back to it:
        // it may have been left beside the card)
        const from =
          forward && now.sharing && now.itineraries.some(usesSharing)
            ? before.atSharing
            : undefined;
        lastPage.current =
          from === undefined ? pageKey({ ...now, view: "directions" }) : SHARING_PAGE;
        dispatch({ type: "closePlace" });
        if (from !== undefined) dispatch({ type: "showSharing", from });
        return;
      }
      // Likewise among the pages over one trip (a whole card, a list around it): the trip as it
      // is now comes along. Not forward to other directions, asked for from the page left now. On
      // a phone the trip can't be changed beside a card: there the entry's own is the newer one.
      const { overTrip, waypoints, mode, options, transitTime } = snapshotOf(now);
      const sameTrip =
        overTrip &&
        (restored.overTrip ||
          (restored.view === "directions" && entry?.under !== lastPage.current));
      const startRequest = sameTrip ? now.startRequest : undefined;
      if (sameTrip && !isMobile())
        restored = { ...restored, waypoints, mode, options, transitTime };
      // On a phone only the shortcut's GPS fix can have arrived behind the card.
      else if (startRequest && waypoints[0] && !restored.waypoints[0])
        restored = { ...restored, waypoints: [waypoints[0], ...restored.waypoints.slice(1)] };
      lastPage.current = pageOf(before);
      dispatch({
        type: "restore",
        snapshot: restored,
        startRequest: restored.overTrip || !restored.waypoints[0] ? startRequest : undefined,
        following,
      });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [dispatch]);
  return null;
}

type TerminalPicker = React.RefObject<HTMLDialogElement | null>;

/** `opening`: the site has just been opened, on the home page. */
function SearchBar({
  opening,
  terminalPicker,
}: {
  opening: boolean;
  terminalPicker: TerminalPicker;
}) {
  const state = useAppState();
  const { view, place, anchor, areaFrom, searched } = state;
  const dispatch = useDispatch();
  const [recent, setRecent] = useStored<Place[]>("recent", []);
  const [saved] = useSaved();
  // all saved places, by list: on phones this is the way to reach them
  const suggestions = useMemo(
    () => [
      // (each once: a place can be on several lists)
      ...new Set(groupByList(saved).flatMap((g) => g.places)),
      ...recent.filter((r) => !saved.some((s) => s.id === r.id)).slice(0, 4),
    ],
    [saved, recent],
  );
  const pending = view === "place" ? state.pendingLabel : undefined;
  const value = view === "place" && place && !place.isPin ? place : (pending ?? null);
  // words shared from another app (or ?q=): searched for once, when the app opens
  const [initialQuery] = useState(() => {
    const incoming = incomingFromSearch(window.location.search);
    return incoming && "query" in incoming ? incoming.query : undefined;
  });

  const closePlace = useClosePlace();

  function goBack() {
    if (view === "place") return closePlace();
    // (only opened from inside the app: from the home screen, or a list from all the lists)
    if (view === "saved") return window.history.back();
    // A list around a place returns to that place. "Near me" has no place card.
    if (view === "category" && anchor && !anchor.isMyLocation)
      return dispatch({ type: "showPlace", place: anchor, searched });
    if (view === "category" && areaFrom) return dispatch({ type: "backFromArea" });
    if (view === "reach" && place) return dispatch({ type: "showPlace", place, searched });
    if (view === "addPlace") return dispatch({ type: "closeAddPlace" });
    dispatch({ type: "home" });
  }

  return (
    <div
      className="search-bar"
      onPaste={(event) => {
        const link = parseNavigationUri(event.clipboardData.getData("text/plain"));
        if (!link) return;
        event.preventDefault();
        dispatch({ type: "openNavigation", link });
      }}
    >
      <PlaceInput
        value={value}
        // Toggling a category changes the selection within the same history entry.
        choiceKey={`${pageKey(state)}:${state.categories.join(",")}`}
        initialQuery={initialQuery}
        // Ready to type at once. Not on touch screens: that would open the keyboard. And not
        // behind the dialog of a shared directions link: a browser wouldn't move the focus out
        // of it anyway, but the tests' DOM does. Nor away from what is being typed in the start
        // page's box: that comes here by itself (first/handover.ts).
        quietFocus={
          opening &&
          !firstMap()?.search.state().focused &&
          !initialQuery &&
          !state.tripImport &&
          window.matchMedia("(pointer: fine)").matches
        }
        onFocusChange={(focused) => {
          if (!focused) return;
          void PlaceCard.preload();
          void CategoryPanel.preload();
        }}
        placeholder={t("searchPlaceholder")}
        suggestions={suggestions}
        leading={
          view === "home" ? (
            <button
              type="button"
              className="icon-button"
              aria-label={t("settings")}
              title={t("settings")}
              onPointerEnter={SettingsPanel.preload}
              onFocus={SettingsPanel.preload}
              onClick={() => dispatch({ type: "showSettings" })}
            >
              <Icon name="settings" />
            </button>
          ) : (
            <button
              type="button"
              className="icon-button"
              aria-label={t("back")}
              title={t("back")}
              onClick={goBack}
            >
              <Icon name="back" />
            </button>
          )
        }
        trailing={
          <>
            {view === "home" ? (
              <button
                type="button"
                className="icon-button"
                aria-label={t("savedPlaces")}
                title={t("savedPlaces")}
                onPointerEnter={SavedPanel.preload}
                onFocus={SavedPanel.preload}
                onClick={() => dispatch({ type: "showSaved" })}
              >
                <Icon name="star" />
              </button>
            ) : null}
            <button
              type="button"
              className="icon-button accent"
              disabled={!!pending}
              aria-label={t("directions")}
              title={t("directions")}
              onPointerEnter={DirectionsPanel.preload}
              onFocus={DirectionsPanel.preload}
              onClick={() => {
                if (terminalPicker.current) terminalPicker.current.showModal();
                else
                  dispatch({
                    type: "openDirections",
                    ...(view === "place" && place ? { to: place } : {}),
                  });
              }}
            >
              <Icon name="directions" />
            </button>
          </>
        }
        onChange={(p) => {
          if (!p) return;
          if (readStored("remember-recent", true)) {
            setRecent((prev) => [placeOnly(p), ...prev.filter((r) => r.id !== p.id)].slice(0, 20));
          }
          dispatch({ type: "showPlace", place: p, searched: true });
        }}
        // around the place the query named ("in Köln") or the user ("near me"), else the
        // selected place if one is open, else the map centre
        onCategory={(intent, anchor) => {
          const [category, ...also] = intent.categories;
          if (!category) return;
          const around = anchor ?? (view === "place" ? place : undefined);
          const { filters, notes, cuisine, nearest } = intent;
          dispatch({
            type: "showCategory",
            category,
            also,
            ...(around ? { anchor: around } : {}),
            ...(filters.length || notes.length || cuisine || nearest
              ? {
                  intent: {
                    filters,
                    notes,
                    ...(cuisine ? { cuisine } : {}),
                    ...(nearest ? { nearest } : {}),
                  },
                }
              : {}),
          });
        }}
        onBrand={(brand) =>
          dispatch({
            type: "showBrand",
            brand,
            ...(view === "place" && place ? { anchor: place } : {}),
          })
        }
        // the pin starts where the map looks: the user puts it on the place before sending
        onAddMissing={(name) =>
          dispatch({ type: "openAddPlace", lngLat: currentView().center, name, placed: false })
        }
      />
    </div>
  );
}

/**
 * Category chips next to the search bar (right of it on desktop, below it on mobile), so
 * they never sit inside a card or collide with the search results. On a place they search
 * around that place.
 */
function SearchChips() {
  const { view, place } = useAppState();
  const dispatch = useDispatch();
  if (view === "place" && place) {
    return (
      <div className="search-chips">
        <CategoryChips
          label={nearbyTitle(place)}
          onReach={CategoryPanel.preload}
          onSelect={(category) => dispatch({ type: "showCategory", category, anchor: place })}
        />
      </div>
    );
  }
  if (view !== "home") return null;
  return (
    <div className="search-chips">
      <CategoryChips
        onReach={CategoryPanel.preload}
        onSelect={(category) => dispatch({ type: "showCategory", category })}
        extra={
          <>
            <button
              type="button"
              className="chip-button"
              onClick={() => dispatch({ type: "showTraffic" })}
            >
              <Icon name="traffic" size={16} /> {t("traffic")}
            </button>
            <button
              type="button"
              className="chip-button"
              onClick={() => dispatch({ type: "showHikes" })}
            >
              <Icon name="mountain" size={16} /> {t("hikesAction")}
            </button>
          </>
        }
      />
    </div>
  );
}

/** The label can be read and dismissed immediately. Actions need the resolved place. */
function LabelCard({ label }: { label: Place }) {
  useEffect(() => {
    void PlaceCard.preload();
  }, []);
  const kind = kindLabel(label.category);
  return (
    <article className="place-card" aria-label={label.name} aria-busy="true">
      <header className="place-header">
        <div className="place-icon">
          <Icon name={categoryIcon(label.category)} size={22} />
        </div>
        <div>
          <h2 tabIndex={-1}>{label.name}</h2>
          <p className="muted">
            {kind ? `${kind} · ` : ""}
            {t("loading")}
          </p>
        </div>
      </header>
    </article>
  );
}

/** On a shared link or reload, look up the details while the card's code downloads. */
function PlaceView({ place, terminalPicker }: { place: Place; terminalPicker: TerminalPicker }) {
  const dispatch = useDispatch();
  const [lookupFailed, setLookupFailed] = useState(false);
  useEffect(() => {
    setLookupFailed(false);
    if (place.tags || !place.osm || place.isPin) return;
    const controller = new AbortController();
    lookupPlace(place, controller.signal)
      .then((full) => {
        if (full)
          dispatch({
            type: "enrichPlace",
            // In the recipient's language the result's title may already be the local name.
            place: {
              ...full,
              id: place.id,
              lngLat: place.lngLat,
              name: place.name,
              localName: full.localName ?? full.name,
            },
          });
        // not found: no tags to wait for (PlaceMedia)
        else dispatch({ type: "lookedUp", id: place.id });
      })
      .catch((err: unknown) => {
        if ((err as Error).name === "AbortError") return;
        setLookupFailed(true);
        dispatch({ type: "lookedUp", id: place.id });
      });
    return () => controller.abort();
  }, [place, dispatch]);

  // Imported from another app's file, which has no more than a name and a position: the place of
  // the index that it is, with its opening hours, takes the bookmark over.
  useEffect(() => {
    if (!place.id.startsWith("pin:") || place.isPin || place.osm) return;
    if (!readSaved().some((p) => p.id === place.id)) return;
    const controller = new AbortController();
    void import("./importer/locate.ts")
      .then(({ indexed }) => indexed(place, controller.signal))
      .then((found) => {
        if (!found || controller.signal.aborted) return;
        changeSaved((saved) => withResolved(saved, place.id, found));
        dispatch({ type: "showPlace", place: found, resolves: place.id });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [place, dispatch]);

  return <PlaceCard place={place} lookupFailed={lookupFailed} terminalPicker={terminalPicker} />;
}

/**
 * `expanded`: the panel (on phones the bottom sheet) is open. App holds it: a street photo
 * viewer over the map closes it, wherever it was opened.
 */
function Panel({
  expanded,
  setExpanded,
  sheetRef,
  notice,
}: {
  sheetRef: React.Ref<HTMLElement>;
  expanded: boolean;
  setExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  notice: React.ReactNode;
}) {
  const { place, pendingLabel, rentals, atSharing, following } = useAppState();
  const view = usePanelView();
  const small = useTripCard();
  const dispatch = useDispatch();
  /** The directions body is scrolled: a line under the header shows where its content goes. */
  const [scrolled, setScrolled] = useState(false);
  // Both Directions buttons for an open airport use the card's terminal list.
  const terminalPicker = useRef<HTMLDialogElement>(null);
  const sheetSwipe = useSheetSwipe(expanded, setExpanded);
  // The search bar also appears later, e.g. when directions close.
  const opened = useRef(false);
  useEffect(() => {
    opened.current = true;
  }, []);

  // (a small card beside the directions leaves them as they are)
  const shownPlace = small ? undefined : place;
  const shownLabel = small ? undefined : pendingLabel;
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-expand the sheet when the content changes
  useEffect(() => {
    setExpanded(true);
    // a new panel body starts at the top
    setScrolled(false);
  }, [view, shownPlace, shownLabel]);
  useEffect(() => {
    if (view === "directions") void TripCard.preload();
  }, [view]);

  if (view === "navigating") return null;

  if (view === "directions") {
    return (
      <>
        <main ref={sheetRef} className={`panel directions-panel${expanded ? "" : " collapsed"}`}>
          {notice}
          <header className={`panel-header${scrolled ? " scrolled" : ""}`}>
            <button
              type="button"
              className="icon-button"
              aria-label={t("back")}
              onClick={() => {
                const { under } = (window.history.state ?? {}) as { under?: string };
                // (from the list with shared vehicles to the trip, whatever was opened meanwhile)
                const trip = under === "directions" || under === TRIP_CARD;
                const sharing = atSharing !== undefined;
                if (rentals || following || (sharing && trip)) window.history.back();
                else dispatch({ type: sharing ? "leaveSharing" : "home" });
              }}
            >
              <Icon name="back" />
            </button>
            <h1>{t(following ? "followTitle" : rentals ? "directRentals" : "directions")}</h1>
            {following ? null : <RefreshRoute />}
            <button
              type="button"
              className="sheet-toggle"
              aria-label={t("options")}
              {...sheetSwipe}
            />
          </header>
          <MapFailure inSheet />
          <div className="panel-body" onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}>
            <ErrorBoundary inline>
              <DirectionsPanel />
            </ErrorBoundary>
          </div>
        </main>
        {small ? (
          <ErrorBoundary>
            <InLayerStack alert>
              <TripCard />
            </InLayerStack>
          </ErrorBoundary>
        ) : null}
      </>
    );
  }

  const body =
    view === "place" && pendingLabel ? (
      <LabelCard label={pendingLabel} />
    ) : view === "place" && place?.id === PARKED_ID ? (
      <ParkedCard place={place} />
    ) : view === "place" && place ? (
      <PlaceView place={place} terminalPicker={terminalPicker} />
    ) : view === "reach" ? (
      <ReachPanel />
    ) : view === "hikes" ? (
      <HikesPanel />
    ) : view === "category" ? (
      <CategoryPanel />
    ) : view === "traffic" ? (
      <TrafficPanel />
    ) : view === "settings" ? (
      <SettingsPanel />
    ) : view === "saved" ? (
      <SavedPanel />
    ) : view === "addPlace" ? (
      <AddPlacePanel />
    ) : (
      <HomePanel />
    );

  return (
    <main className={`panel${view === "home" ? " home-panel" : ""}${expanded ? "" : " collapsed"}`}>
      <SearchBar opening={!opened.current && view === "home"} terminalPicker={terminalPicker} />
      {view === "home" ? <MapFailure /> : null}
      <SearchChips />
      <button
        type="button"
        className="sheet-handle"
        aria-label={expanded ? t("collapsePanel") : t("expandPanel")}
        aria-expanded={expanded}
        {...sheetSwipe}
      />
      <div className="panel-body">
        {/* a new key per view: after a failed view the next one gets a fresh boundary */}
        <ErrorBoundary inline key={view}>
          {body}
        </ErrorBoundary>
      </div>
    </main>
  );
}

/** The legends of the style's own layers: their code comes with the first one that is on. */
function StyleLegends() {
  const [{ transit, hiking, cycling, contours, indoor }] = useMapLayers();
  return transit || hiking || cycling || contours || indoor ? <MapLegends /> : null;
}

/** Load on first use. Stay mounted to restore the map's POI filters when switched off. */
function IndoorMap() {
  const [{ indoor }] = useMapLayers();
  // A place card can request a floor before the picker has loaded.
  const [level, setLevel] = useState("0");
  useEffect(() => onIndoorLevelRequest(setLevel), []);
  const [used, setUsed] = useState(indoor);
  if (indoor && !used) setUsed(true);
  return used ? <IndoorLevels level={level} /> : null;
}

/** The parked car on the map: its code and style are loaded when there is one. */
function ParkedOnMap() {
  const [spot] = useParked();
  return spot ? (
    <ErrorBoundary>
      <ParkedMarker />
    </ErrorBoundary>
  ) : null;
}

/** Sun and shade on the streets: its code is loaded when it is first switched on. */
function StreetSky() {
  const [{ sky }] = useMapLayers();
  const [used, setUsed] = useState(sky);
  if (sky && !used) setUsed(true);
  return used ? (
    <ErrorBoundary>
      <SkyLayer />
    </ErrorBoundary>
  ) : null;
}

export function App() {
  const state = useAppState();
  const { view, measure, report, tripImport } = state;
  const onTrip = tripShown(state);
  const panelView = usePanelView();
  // before the first frame with both search boxes
  useLayoutEffect(takeOverSearch, []);
  /** The 3D driving view is on: streets at their real width, with markings (`Navigation` says). */
  const [driving3d, setDriving3d] = useState(false);
  const traffic = useTraffic();
  const watchingLive = useViewingLive();
  // Options can raise the sheet into the live banner. Move just the banner there,
  // leaving the viewer mounted and the measuring tool's own layout alone.
  const [liveSheet, setLiveSheet] = useState<HTMLElement | null>(null);
  const mobile = useIsMobile();
  const [{ speedSigns }] = useMapLayers();
  const [expanded, setExpanded] = useState(true);
  const noticeInSheet = mobile && view === "directions";
  const notice = useOfflineNotice();
  // A card or list closed (Escape, ×): focus would fall to the page; back to the search box,
  // where the journey started. Not on touch screens: that would open the keyboard.
  const previousView = useRef(view);
  useEffect(() => {
    const was = previousView.current;
    previousView.current = view;
    if (was === "home" || view !== "home") return;
    if (document.activeElement && document.activeElement !== document.body) return;
    // opened from the map by keyboard: back to the map, where the user was
    if (focusReturn.toMap) {
      focusReturn.toMap = false;
      document.querySelector<HTMLElement>(".maplibregl-canvas")?.focus({ preventScroll: true });
      return;
    }
    if (!window.matchMedia("(pointer: fine)").matches) return;
    document.querySelector<HTMLInputElement>(".search-bar input")?.focus({ preventScroll: true });
  }, [view]);
  return (
    <div className={`app view-${view}`}>
      {/* keyboard users reach the search without tabbing through every map control */}
      <button
        type="button"
        className="skip-link"
        // the search box, or in views without one (directions) the panel's first field
        onClick={() =>
          document
            .querySelector<HTMLInputElement>(".search-bar input, .panel input, .panel select")
            ?.focus()
        }
      >
        {t("skipToSearch")}
      </button>
      {/* directions has its panel title as the page heading; elsewhere panels start at h2 */}
      {panelView !== "directions" ? <h1 className="visually-hidden">OpenWebMap</h1> : null}
      <MapView directions={onTrip} driving3d={driving3d}>
        {view !== "home" ? <MapFailure /> : null}
        <SheetExpanded.Provider value={setExpanded}>
          <TrafficLayer visible={traffic.drawn} driving3d={driving3d} />
          <RouteLayer driving3d={driving3d} />
          <TransitLayer />
          <PlaceOutline />
          <SavedLayer />
          <SharedListMarkers />
          <ParkedOnMap />
          <Markers />
          <QuietPois />
          <MapInteractions />
          <MapKeyboard />
          {view !== "navigating" ? <MapControls onReachLayers={preloadWeatherLayers} /> : null}
          <ErrorBoundary>
            {measure ? <MeasureTool /> : null}
            {report ? <ReportDialog /> : null}
            {view === "navigating" ? <Navigation onDriving3d={setDriving3d} /> : null}
          </ErrorBoundary>
          <ImageryCredit />
          {noticeInSheet ? null : notice}
          <WeatherLayers />
          <StreetSky />
          <ErrorBoundary>
            <StreetPhotosLayer browsing={!watchingLive && view !== "navigating"} />
          </ErrorBoundary>
          <ErrorBoundary>
            {speedSigns && !watchingLive && view !== "navigating" ? <SignChecks /> : null}
          </ErrorBoundary>
          <ErrorBoundary>
            <IndoorMap />
          </ErrorBoundary>
          <ErrorBoundary>
            <StyleLegends />
          </ErrorBoundary>
          <LayerStack />
          <RoutePopups />
          <LiveViewer sheet={liveSheet} />
          <TransferImport />
          <SavedNotice />
          {tripImport ? <DirectionsImport trip={tripImport} /> : null}
          {/* Start the requested trip before the panel asks for times for the other modes. */}
          <RouteController />
          {/* inside MapView so panels can use the map (search bias, nearby categories) */}
          <RefreshRouteProvider>
            <Panel
              expanded={expanded}
              setExpanded={setExpanded}
              sheetRef={mobile && watchingLive && !measure ? setLiveSheet : null}
              notice={noticeInSheet ? notice : null}
            />
          </RefreshRouteProvider>
          <UrlSync />
          <PreloadViews />
        </SheetExpanded.Provider>
      </MapView>
    </div>
  );
}
