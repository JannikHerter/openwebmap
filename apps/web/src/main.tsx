import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { loadPlan } from "./engine/core.ts";
import { DistanceSettings } from "./lib/DistanceSettings.tsx";
import { direction, language, languageReady } from "./lib/i18n.ts";
import { loadAllViews } from "./lib/lazy.ts";
import { takeShare } from "./lib/shareTarget.ts";
import { isDark } from "./lib/theme.ts";
import { stateFromUrl } from "./lib/url.ts";
import { loadGl } from "./map/gl.ts";
import { prepareInitialView } from "./map/MapView.tsx";
import { type AppState, AppStateProvider, reducer, restoredTrack } from "./state.tsx";
import { withFollowed } from "./transit/followed.ts";

/** A GPX track this tab followed before a reload (used only if the trip still matches it). */
function withTrack(state: AppState): AppState {
  const track = restoredTrack();
  return track ? { ...state, track } : state;
}

import "./styles.css";

document.documentElement.lang = language;
document.documentElement.dir = direction;
document.documentElement.dataset.theme = isDark() ? "dark" : "light";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");

// the app shell and saved map areas (public/sw.js); not in dev, where it would cache Vite's files
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
}

declare global {
  interface Window {
    __owmMap?: import("maplibre-gl").Map;
    __owmLoadAll?: (views: boolean) => Promise<unknown>;
  }
}

// The dev build loads the views and MapLibre later as hundreds of single modules: seconds on
// a fresh page. The e2e tests wait for all of it after a page load (e2e/fixtures.ts), so that
// no assertion depends on how fast the machine serves them. In their bundle, a few files, they
// wait for the views once per test process.
if (import.meta.env.DEV) {
  window.__owmLoadAll = (views) => Promise.all([views && loadAllViews(), loadGl()]);
}

// a share from another app becomes the address read below (or the page reloads with it)
const share = takeShare();

if (!share?.own) {
  // Start the map index alongside the dictionary. Fetching it during evaluation of the
  // large app module makes Chromium parse that module again before showing search.
  prepareInitialView();
  // Wait for the dictionary before the first render. Until then `t` answers in English.
  void languageReady.then(() => {
    const state = withFollowed(withTrack(stateFromUrl(window.location.search)));
    const initial = share?.navigation
      ? reducer(state, { type: "openNavigation", link: share.navigation })
      : share?.trip
        ? reducer(state, { type: "importDirections", trip: share.trip })
        : state;
    // a link to directions asks for its route at once: what the route needs then, a bit sooner
    if (initial.view === "directions") loadPlan().catch(() => {});
    createRoot(root).render(
      <StrictMode>
        <AppStateProvider initial={initial}>
          <DistanceSettings>
            <App />
          </DistanceSettings>
        </AppStateProvider>
      </StrictMode>,
    );
  });
}
