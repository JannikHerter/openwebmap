import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { language } from "./lib/i18n.ts";
import { stateFromUrl } from "./lib/url.ts";
import { type AppState, AppStateProvider, restoredTrack } from "./state.tsx";

/** A GPX track this tab followed before a reload (used only if the trip still matches it). */
function withTrack(state: AppState): AppState {
  const track = restoredTrack();
  return track ? { ...state, track } : state;
}

import "./styles.css";

document.documentElement.lang = language;
document.documentElement.dataset.theme = window.matchMedia?.("(prefers-color-scheme: dark)").matches
  ? "dark"
  : "light";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");

// the app shell and saved map areas (public/sw.js); not in dev, where it would cache Vite's files
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
}

createRoot(root).render(
  <StrictMode>
    <AppStateProvider initial={withTrack(stateFromUrl(window.location.search))}>
      <App />
    </AppStateProvider>
  </StrictMode>,
);
