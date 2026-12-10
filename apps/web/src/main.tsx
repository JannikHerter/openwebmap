import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { direction, language, loadLanguage } from "./lib/i18n.ts";
import { loadAllViews } from "./lib/lazy.ts";
import { takeShare } from "./lib/shareTarget.ts";
import { isDark } from "./lib/theme.ts";
import { stateFromUrl } from "./lib/url.ts";
import { loadGl } from "./map/gl.ts";
import { type AppState, AppStateProvider, restoredTrack } from "./state.tsx";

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

// The dev build loads the views and MapLibre later as hundreds of single modules: seconds on
// a fresh page. The e2e tests wait for all of it after a page load (e2e/fixtures.ts), so that
// no assertion depends on how fast the machine serves them.
if (import.meta.env.DEV) {
  (window as unknown as { __owmLoadAll?: () => Promise<unknown> }).__owmLoadAll = () =>
    Promise.all([loadAllViews(), loadGl()]);
}

// a share from another app becomes the address read below (or the page reloads with it)
const reloading = takeShare();

// the UI language's dictionary (its own small file, English is in the bundle) before the first
// render: `t` answers in English until then
if (!reloading)
  void loadLanguage().then(() =>
    createRoot(root).render(
      <StrictMode>
        <AppStateProvider initial={withTrack(stateFromUrl(window.location.search))}>
          <App />
        </AppStateProvider>
      </StrictMode>,
    ),
  );
