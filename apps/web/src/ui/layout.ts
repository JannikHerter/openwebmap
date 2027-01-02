import type { Map as MapLibreMap, PaddingOptions } from "maplibre-gl";
import {
  createContext,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { direction } from "../lib/i18n.ts";

/** The map buttons on phones: gap above the attribution (styles.css) and the height of all / all
 * but zoom. */
const CONTROLS_BOTTOM_GAP = 12;
/** The collapsed attribution on phones: its (i) button with its margin (styles.css uses it as
 * the fallback of `--attrib-h`). */
const ATTRIBUTION_COLLAPSED_PX = 34;
const CONTROLS_FULL_PX = 6 * 54;
const CONTROLS_TIGHT_PX = 4 * 54;
/** n map buttons on phones: 42 px each, 6 px apart (styles.css .map-button, .map-controls). */
const buttonsPx = (n: number) => n * 42 + (n - 1) * 6;

/** The directions sheet's usual max-height on phones (styles.css, .directions-panel). */
const SHEET_USUAL = 0.55;
/** The destination pin extends 40 px above its coordinate. Leave a small gap too. */
const PIN_TOP = 48;
const START_SIZE = 18; // .marker.start

/** Use the CSS viewport width: innerWidth rounds fractional pixels at the sheet breakpoint. */
export const desktopQuery = () => window.matchMedia("(min-width: 768px)");
export const isMobile = () => !desktopQuery().matches;

/** Landscape phones with the turn beside the map and the trip bar opposite it. */
export const sideBySideNavigation = () =>
  matchMedia("(max-height: 480px) and (orientation: landscape) and (min-width: 541px)").matches;

function onDesktopChange(changed: () => void) {
  const query = desktopQuery();
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}
/** `isMobile`, for what is rendered: also after the window was resized. */
export const useIsMobile = () => useSyncExternalStore(onDesktopChange, isMobile);

/** MapLibre's attribution control (bottom right, its other controls there are hidden). */
const attributionControl = () => document.querySelector<HTMLElement>(".maplibregl-ctrl-attrib");

/** Room the attribution takes above the bottom edge of its corner (its margin included). */
function attributionHeight(): number {
  const el = attributionControl();
  const corner = el?.parentElement?.getBoundingClientRect();
  if (!el || !corner || corner.height === 0) return ATTRIBUTION_COLLAPSED_PX;
  return Math.max(
    ATTRIBUTION_COLLAPSED_PX,
    Math.round(corner.bottom - el.getBoundingClientRect().top),
  );
}

/** Opens or closes the panel (on phones the bottom sheet), for what is shown over the map. */
export const SheetExpanded = createContext<(expanded: boolean) => void>(() => {});

function panelRect(): DOMRect | undefined {
  const el = document.querySelector<HTMLElement>(".panel");
  if (!el) return undefined;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect : undefined;
}

/** Whether the panel covers this point of the map (which fills the window). */
export function underPanel({ x, y }: { x: number; y: number }): boolean {
  const rect = panelRect();
  return !!rect && x > rect.left && x < rect.right && y > rect.top && y < rect.bottom;
}

/**
 * Map padding that keeps content clear of the UI that covers the map: the sidebar on
 * desktop, the bottom sheet (and the search bar above it) on mobile. Measured from the DOM,
 * so it is right whatever size the sheet currently has.
 * For fitBounds and cameraForBounds: `fitPadding`.
 */
export function mapPadding(extra = 40, trip = false): Required<PaddingOptions> {
  const rect = panelRect();
  const vh = window.innerHeight;
  // The draggable start marker needs its radius and a gap above the scale.
  const scale = trip
    ? document.querySelector(".maplibregl-ctrl-scale")?.getBoundingClientRect()
    : undefined;
  const aboveScale = scale?.height ? vh - scale.top + 12 : 0;
  // category chips next to the search bar (home and place views)
  const chips = document.querySelector(".search-chips .chips")?.getBoundingClientRect();
  const chipsBottom = chips && chips.height > 0 ? chips.bottom : 0;
  if (!isMobile()) {
    return {
      top: Math.max(extra, chipsBottom + 12),
      bottom: Math.max(extra, aboveScale),
      // the side panel is on the inline start: the right in Arabic, the map buttons left
      ...(direction === "rtl"
        ? { left: extra + 50, right: (rect ? window.innerWidth - rect.left : 0) + extra }
        : { right: extra + 50, left: (rect ? rect.right : 0) + extra }),
    };
  }
  let top = Math.max(80, chipsBottom + 16);
  if (!rect) return { top, bottom: extra, left: 24, right: 24 };
  // an opened Options/Trip tools card makes the directions sheet tall for a while: the map
  // keeps the view it has above the sheet's usual height (max-height in styles.css), it
  // doesn't zoom out to fit the route into the strip that is left
  const card = document.querySelector(
    ".directions-panel .route-extras > .route-extra:not([hidden])",
  );
  const sheetTop = card ? Math.max(rect.top, vh * (1 - SHEET_USUAL)) : rect.top;
  // home view: the panel is the search bar (and chips) at the top, also when a shared list
  // under it makes it reach below the middle
  const home = document.querySelector(".panel")?.classList.contains("home-panel") ?? false;
  const atTop = rect.top < vh / 3 && (rect.bottom < vh / 2 || home);
  if (atTop) return { top: Math.max(top, rect.bottom + 16), bottom: extra, left: 24, right: 24 };
  // The scale and satellite credit sit on the sheet. Keep their clearance relative to
  // the usual sheet height even while the user has opened a taller card.
  let gap = Math.max(16, aboveScale - (vh - rect.top));
  const credit = trip ? document.querySelector(".imagery-credit")?.getBoundingClientRect() : null;
  if (credit?.height) {
    // Move the trip up before zooming out. In a short landscape window leave at least
    // the start dot's height to fit into: MapLibre refuses a fit with no room left.
    const height = Math.max(START_SIZE, sheetTop - top - gap);
    const minTop = Math.max(PIN_TOP + safeAreaTop(), chipsBottom + 16);
    gap = Math.max(gap, Math.min(rect.top - credit.top + 12, sheetTop - minTop - START_SIZE));
    top = Math.max(minTop, sheetTop - gap - height);
  }
  // The key buttons and the pin above its coordinate share the usual 80 px. Allow
  // for a notch up front so switching on a layer leaves the trip in place. If the
  // imagery credit needs that space, claim it only for actual keys, open or folded.
  if (trip && (!credit?.height || document.querySelector(".layer-stack [aria-expanded]"))) {
    const rowBottom = Math.max(4, safeAreaTop()) + 36; // .legend-folded in mapLegends.css
    top = Math.max(top, Math.min(rowBottom + 40, sheetTop - gap - START_SIZE));
  }
  if (trip && measureBottom)
    top = Math.max(top, Math.min(measureBottom + PIN_TOP, sheetTop - gap - START_SIZE));
  // 12 px inset, 42 px button and the pin's 15 px half-width plus a gap.
  const side = trip ? 72 : 60;
  return {
    top,
    bottom: Math.max(extra, vh - sheetTop + gap),
    ...(direction === "rtl" ? { left: side, right: 24 } : { left: 24, right: side }),
  };
}

/**
 * `mapPadding` as options for fitBounds and cameraForBounds. A flight leaves its padding on the
 * map, and they'd add this one to it: twice a phone's sheet doesn't fit the screen, and the map
 * then doesn't move at all. So it replaces the one on the map, if there is one (not always: with
 * `absolutePadding` MapLibre 6.19 fits a globe to the whole canvas, under the panels too).
 */
export function fitPadding(map: MapLibreMap, extra?: number) {
  return {
    padding: mapPadding(extra),
    absolutePadding: Object.values(map.getPadding()).some(Boolean),
  };
}

/** All of these places in view, clear of the panel. */
export function fitPlaces(
  map: MapLibreMap,
  places: ReadonlyArray<{ lngLat: [number, number] }>,
  duration = 800,
) {
  const lons = places.map((p) => p.lngLat[0]);
  const lats = places.map((p) => p.lngLat[1]);
  map.fitBounds(
    [
      [Math.min(...lons), Math.min(...lats)],
      [Math.max(...lons), Math.max(...lats)],
    ],
    // (also a single place: clear of the panel, like a wider list)
    { ...fitPadding(map, 60), maxZoom: Math.max(map.getZoom(), 15), duration },
  );
}

/**
 * Fits the map to something, and once more when the map gets taller, unless it was moved
 * elsewhere since. On phones the keyboard makes the page shorter (`interactive-widget` in
 * index.html): what is chosen while typing is fitted into the strip above it, far too small, and
 * only then the keyboard closes. (Trips do the same in `useTripRefit`.)
 */
export function fitWhenTaller(map: MapLibreMap, fit: () => void) {
  fit();
  // the map's own size: it follows the window's a moment later
  const { clientWidth: width, clientHeight: height } = map.getCanvas();
  const stop = () => {
    map.off("movestart", onMoveStart);
    map.off("resize", onResize);
  };
  // (a new size fires this too, without a move; `keepsFit`: Markers.tsx)
  const onMoveStart = (e: { type: string; keepsFit?: boolean }) => {
    if (map.isMoving() && !e.keepsFit) stop();
  };
  const onResize = () => {
    const now = map.getCanvas();
    // turned, or another window
    if (now.clientWidth !== width) return stop();
    if (now.clientHeight <= height) return;
    stop();
    // the keyboard may close in several steps
    fitWhenTaller(map, fit);
  };
  map.on("movestart", onMoveStart);
  map.on("resize", onResize);
}

/** Show a street or transit trip clear of the directions panel. A place's flyTo
 * leaves its own padding behind, which fitBounds would add to the new panel's.
 * Clear it only when fitting so the place can finish zooming while the start is empty. */
export function fitTrip(
  map: MapLibreMap,
  bounds: [number, number, number, number],
  { margin, ...options }: { duration: number; margin?: number; maxZoom?: number },
) {
  const padding = mapPadding(margin, true);
  padding.top = Math.max(padding.top, PIN_TOP);
  if (Object.values(map.getPadding()).some(Boolean))
    map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
  map.fitBounds(bounds, { ...options, padding }, { tripPadding: padding });
}

/** The status bar's height on a phone with a notch (the page uses viewport-fit=cover). */
let safeProbe: HTMLElement | undefined;
function safeAreaTop(): number {
  if (!safeProbe) {
    safeProbe = document.createElement("div");
    safeProbe.style.cssText =
      "position:fixed;visibility:hidden;pointer-events:none;height:env(safe-area-inset-top)";
    document.body.append(safeProbe);
  }
  return safeProbe.getBoundingClientRect().height;
}

// The four map overlays share the same sheet and attribution. Measure them once per
// change and retire the observers when their last subscriber leaves.
const sheetListeners = new Set<() => void>();
const tripListeners = new Set<(edge: "top" | "bottom") => void>();
let stopObserving: (() => void) | undefined;

// The toolbar can wrap or move below a legend without resizing the sheet.
let measureBottom = 0;
export function setMeasureBottom(bottom: number) {
  if (measureBottom === bottom) return;
  measureBottom = bottom;
  for (const listener of sheetListeners) listener();
}

/** A button may need the top margin even after the satellite note has gone. */
export function legendMounted(button: HTMLButtonElement | null) {
  if (button) for (const listener of tripListeners) listener("top");
}

/** The satellite note appears after a lookup and may wrap differently after a move. */
export function observeImageryCredit(el: HTMLDivElement | null) {
  if (!el) return;
  const resize = new ResizeObserver(() => {
    for (const listener of tripListeners) listener("bottom");
  });
  resize.observe(el);
  return () => resize.disconnect();
}

/**
 * Publishes the height of the mobile bottom sheet as the CSS variable `--sheet-h` and that of
 * the map attribution on top of it as `--attrib-h` (so the map controls can sit above both:
 * the opened attribution is several lines long), and calls `onChange` when the sheet changes
 * size.
 */
export function useSheetHeight(onChange: () => void): void {
  useEffect(() => {
    const listener = () => onChange();
    sheetListeners.add(listener);
    if (!stopObserving) stopObserving = observeSheet();
    else if (document.querySelector(".panel")) onChange();
    return () => {
      sheetListeners.delete(listener);
      if (sheetListeners.size === 0) {
        stopObserving?.();
        stopObserving = undefined;
      }
    };
  }, [onChange]);
}

/** When the sheet is down for a street photo or a sign, keep the map there on resize.
 * A sign also needs this beside a wide sidebar, where the sheet never folds. */
export const sheetDownForPhotoOrSign = () =>
  document.querySelector(".app:has(.panel.collapsed) :is(.sign-facts, .street-marker)") !== null ||
  (!isMobile() && !!document.querySelector(".sign-facts"));

/**
 * Fits the map to the trip again when the sidebar / bottom sheet changes size (the route list
 * appears, the sheet is collapsed), but not under a card opened over the trip. Nor after it, when
 * the user had zoomed in on a part of the trip to tap there: closing the card leaves them there,
 * until there is another trip (other `bounds`).
 */
export function useTripRefit(
  map: MapLibreMap | null,
  view: string,
  bounds: RefObject<[number, number, number, number] | undefined>,
  fit: (duration: number) => void,
) {
  const viewRef = useRef(view);
  viewRef.current = view;
  const zoomedIn = useRef<typeof bounds.current>(undefined);
  useEffect(() => {
    const b = bounds.current;
    if (!map || !b || view !== "place") return;
    const seen = map.getBounds();
    zoomedIn.current = seen.contains([b[0], b[1]]) && seen.contains([b[2], b[3]]) ? undefined : b;
  }, [map, view, bounds]);
  // A phone's sheet makes room for the measuring tool. Keep the stretch the user
  // zoomed or panned to before or during a measurement, including through Done.
  const movedFromFit = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sheet = useRef<{ height: number; retry: number; padding?: Required<PaddingOptions> }>({
    height: 0,
    retry: 0,
  });
  const onSheetChange = useCallback(() => {
    if (viewRef.current === "directions" && isMobile()) {
      // Showing or clearing the tile retry after a pan shouldn't take the user back to the trip.
      const retry =
        document.querySelector(".directions-panel .map-failed")?.getBoundingClientRect().height ??
        0;
      const height = panelRect()?.height ?? 0;
      const last = sheet.current;
      sheet.current = { height, retry, padding: last.padding };
      // The row may hit the sheet's height limit. Allow for fractional layout pixels too.
      if (
        last.padding === undefined &&
        last.retry !== retry &&
        Math.abs(height - last.height) < Math.abs(retry - last.retry) + 1
      )
        return;
    }
    clearTimeout(timer.current);
    if (movedFromFit.current && measureBottom) zoomedIn.current = bounds.current;
    timer.current = setTimeout(() => {
      if (sheetDownForPhotoOrSign()) return;
      const kept = zoomedIn.current && zoomedIn.current === bounds.current;
      if (viewRef.current === "directions" && !kept) fit(300);
    }, 150);
  }, [fit, bounds]);
  useSheetHeight(onSheetChange);

  // Only check the edge that changed. A shorter note frees space at the top, but
  // refitting for that alone could change publishers again. A pan cancels either check.
  useLayoutEffect(() => {
    if (!map || view !== "directions") return;
    sheet.current = { height: 0, retry: 0 };
    const moved = (e: { type: string; tripPadding?: Required<PaddingOptions> }) => {
      const last = e.tripPadding;
      sheet.current.padding = last;
      // Resizing the map or clearing its padding also fires movestart, without a move.
      if (last === undefined && !map.isMoving()) return;
      movedFromFit.current = last === undefined;
      if (movedFromFit.current && measureBottom) zoomedIn.current = bounds.current;
    };
    const onOverlay = (edge: "top" | "bottom") => {
      const last = sheet.current.padding;
      if (!last || !bounds.current || !isMobile() || sheetDownForPhotoOrSign()) return;
      if (mapPadding(undefined, true)[edge] > last[edge]) fit(300);
    };
    map.on("movestart", moved);
    tripListeners.add(onOverlay);
    return () => {
      map.off("movestart", moved);
      tripListeners.delete(onOverlay);
    };
  }, [map, view, bounds, fit]);
}

function observeSheet() {
  const root = document.documentElement;
  let observed: HTMLElement | null = null;
  let observedAttribution: HTMLElement | null = null;
  let observedImagery: HTMLElement | null = null;
  // the attribution doesn't change the map padding: no onChange (it refits routes) for it
  const update = (notify = true) => {
    const rect = panelRect();
    const vh = window.innerHeight;
    // a bottom sheet: low on the screen, or any height while it ends at the bottom (an
    // opened card makes the directions sheet tall). Not the search bar at the top
    const home = document.querySelector(".panel")?.classList.contains("home-panel");
    const bottomSheet = rect && (rect.top > vh / 3 || (!home && rect.bottom >= vh - 1));
    const mobile = isMobile();
    const sheet = mobile && rect && bottomSheet ? vh - rect.top : 0;
    root.style.setProperty("--sheet-h", `${Math.round(sheet)}px`);
    // Let long credits use the full width under the sidebar if four lines fit there.
    // Never resize the panel to fit the credits: that would refit a route on every toggle.
    if (!mobile) {
      const below = Math.floor(vh - (rect?.bottom ?? 0));
      root.classList.toggle("credits-beside-panel", below < 4 * 16 + 20);
      root.style.setProperty("--below-panel", `${below}px`);
    }
    if (observedImagery) {
      // The scale on desktop and the legends on phones share room with the imagery note.
      root.style.setProperty("--imagery-h", `${observedImagery.offsetHeight}px`);
      // Let the map be dragged through the credit unless the list itself needs scrolling.
      observedImagery.classList.toggle(
        "scrollable",
        observedImagery.scrollHeight > observedImagery.clientHeight,
      );
    }
    const attribution = attributionHeight();
    root.style.setProperty("--attrib-h", `${attribution}px`);
    // Room for the map buttons between the search bar (and chips) and the sheet. On a short
    // phone they'd run off the top or under the search bar: fewer buttons then (pinch zooms,
    // two fingers tilt).
    const top = Math.max(
      safeAreaTop(),
      // the home view's cards under the search bar (a running share, shortcuts)
      home && rect ? rect.bottom : 0,
      document.querySelector(".search-bar")?.getBoundingClientRect().bottom ?? 0,
      document.querySelector(".search-chips")?.getBoundingClientRect().bottom ?? 0,
    );
    // The floor picker and the legends beside it share this space with the map buttons.
    root.style.setProperty("--map-top", `${Math.ceil(top)}px`);
    const room = vh - sheet - attribution - CONTROLS_BOTTOM_GAP - top - 8;
    root.classList.toggle("controls-tight", mobile && room < CONTROLS_FULL_PX);
    root.classList.toggle("controls-min", mobile && room < CONTROLS_TIGHT_PX);
    // then Layers and Locate (live traffic is in the layers sheet too); with less room none:
    // they'd sit under the sheet
    root.classList.toggle("controls-two", mobile && room < buttonsPx(3));
    root.classList.toggle("controls-none", mobile && room < buttonsPx(2));
    // the compass (rotated map) is one button more: then the traffic shortcut makes way
    const shown =
      room < buttonsPx(2)
        ? 0
        : room < buttonsPx(3)
          ? 2
          : room < CONTROLS_TIGHT_PX
            ? 3
            : room < CONTROLS_FULL_PX
              ? 4
              : 6;
    root.classList.toggle("controls-crowded", mobile && shown > 2 && room < buttonsPx(shown + 1));
    if (notify) for (const listener of sheetListeners) listener();
  };
  const resize = new ResizeObserver(() => update());
  const resizeAttribution = new ResizeObserver(() => update(false));
  // the panel element is replaced when the view changes (and the attribution appears once
  // the map is created), so re-attach on DOM changes
  const attach = () => {
    const el = document.querySelector<HTMLElement>(".panel");
    const attribution = attributionControl();
    const imagery = document.querySelector<HTMLElement>(".imagery-credit");
    if (attribution !== observedAttribution || imagery !== observedImagery) {
      resizeAttribution.disconnect();
      observedAttribution = attribution;
      observedImagery = imagery;
      if (attribution) resizeAttribution.observe(attribution);
      if (imagery) resizeAttribution.observe(imagery);
      else root.style.removeProperty("--imagery-h");
    }
    if (el === observed) return;
    if (observed) resize.unobserve(observed);
    observed = el;
    if (el) resize.observe(el);
    update();
  };
  const mutations = new MutationObserver(attach);
  mutations.observe(document.body, { childList: true, subtree: true });
  const onResize = () => update();
  window.addEventListener("resize", onResize);
  attach();
  return () => {
    mutations.disconnect();
    resize.disconnect();
    resizeAttribution.disconnect();
    window.removeEventListener("resize", onResize);
  };
}

/**
 * Scrolls an element just into view (nothing moves if it already is): smoothly, unless the
 * user asked for less motion.
 */
export function reveal(el: Element | null | undefined) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  el?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
}
