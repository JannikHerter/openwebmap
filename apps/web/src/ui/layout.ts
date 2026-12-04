import type { PaddingOptions } from "maplibre-gl";
import { useEffect } from "react";

/** The map buttons on phones: gap below them (styles.css) and the height of all / all but zoom. */
const CONTROLS_BOTTOM_GAP = 46;
const CONTROLS_FULL_PX = 6 * 54;
const CONTROLS_TIGHT_PX = 4 * 54;
/** n map buttons on phones: 42 px each, 6 px apart (styles.css .map-button, .map-controls). */
const buttonsPx = (n: number) => n * 42 + (n - 1) * 6;

/** The directions sheet's usual max-height on phones (styles.css, .directions-panel). */
const SHEET_USUAL = 0.55;

/** Same breakpoint as the CSS (sidebar ≥ 768 px, bottom sheet below). */
export const isMobile = () => window.innerWidth < 768;

function panelRect(): DOMRect | undefined {
  const el = document.querySelector<HTMLElement>(".panel");
  if (!el) return undefined;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect : undefined;
}

/**
 * Map padding that keeps content clear of the UI that covers the map: the sidebar on
 * desktop, the bottom sheet (and the search bar above it) on mobile. Measured from the DOM,
 * so it is right whatever size the sheet currently has.
 */
export function mapPadding(extra = 40): PaddingOptions {
  const rect = panelRect();
  const vh = window.innerHeight;
  // category chips next to the search bar (home and place views)
  const chips = document.querySelector(".search-chips .chips")?.getBoundingClientRect();
  const chipsBottom = chips && chips.height > 0 ? chips.bottom : 0;
  if (!isMobile()) {
    return {
      top: Math.max(extra, chipsBottom + 12),
      bottom: extra,
      right: extra + 50,
      left: (rect ? rect.right : 0) + extra,
    };
  }
  const top = Math.max(80, chipsBottom + 16);
  if (!rect) return { top, bottom: extra, left: 24, right: 24 };
  // an opened Options/Trip tools card makes the directions sheet tall for a while: the map
  // keeps the view it has above the sheet's usual height (max-height in styles.css), it
  // doesn't zoom out to fit the route into the strip that is left
  const card = document.querySelector(
    ".directions-panel .route-extras > .route-extra:not([hidden])",
  );
  const sheetTop = card ? Math.max(rect.top, vh * (1 - SHEET_USUAL)) : rect.top;
  // home view: the panel is the search bar (and chips) at the top
  const atTop = rect.top < vh / 3 && rect.bottom < vh / 2;
  if (atTop) return { top: Math.max(top, rect.bottom + 16), bottom: extra, left: 24, right: 24 };
  return { top, bottom: Math.max(extra, vh - sheetTop + 16), left: 24, right: 60 };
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

/**
 * Publishes the height of the mobile bottom sheet as the CSS variable `--sheet-h` (so the map
 * controls can sit above it) and calls `onChange` when the sheet changes size.
 */
export function useSheetHeight(onChange?: () => void): void {
  useEffect(() => {
    const root = document.documentElement;
    let observed: HTMLElement | null = null;
    const update = () => {
      const rect = panelRect();
      const vh = window.innerHeight;
      // a bottom sheet: low on the screen, or any height while it ends at the bottom (an
      // opened card makes the directions sheet tall). Not the search bar at the top
      const home = document.querySelector(".panel")?.classList.contains("home-panel");
      const bottomSheet = rect && (rect.top > vh / 3 || (!home && rect.bottom >= vh - 1));
      const sheet = isMobile() && rect && bottomSheet ? vh - rect.top : 0;
      root.style.setProperty("--sheet-h", `${Math.round(sheet)}px`);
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
      const room = vh - sheet - CONTROLS_BOTTOM_GAP - top - 8;
      const mobile = isMobile();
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
      onChange?.();
    };
    const resize = new ResizeObserver(update);
    // the panel element is replaced when the view changes, so re-attach on DOM changes
    const attach = () => {
      const el = document.querySelector<HTMLElement>(".panel");
      if (el === observed) return;
      if (observed) resize.unobserve(observed);
      observed = el;
      if (el) resize.observe(el);
      update();
    };
    const mutations = new MutationObserver(attach);
    mutations.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", update);
    attach();
    return () => {
      mutations.disconnect();
      resize.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [onChange]);
}

/**
 * Scrolls an element just into view (nothing moves if it already is): smoothly, unless the
 * user asked for less motion.
 */
export function reveal(el: Element | null | undefined) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  el?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
}
