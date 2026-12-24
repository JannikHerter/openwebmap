/** The app's map takes over from the start map (first.ts), also under a finger. */
import type { Map as MapLibreMap } from "maplibre-gl";
import { firstMap } from "./started.ts";

const FADE_MS = 200;

/**
 * Until `map` has drawn the start map's view it stays invisible above it and follows its camera.
 * Then it fades in. A gesture that is under way ends where it began, on the start map's element,
 * and moves both.
 */
export function takeOver(map: MapLibreMap): void {
  const first = firstMap();
  if (!first) return;
  const container = map.getContainer();
  let following = false;
  let shown = false;

  const isThere = () => {
    const { center, zoom } = first.camera();
    const { lng, lat } = map.getCenter();
    const apart = [lng - center[0], lat - center[1], map.getZoom() - zoom];
    return apart.every((by) => Math.abs(by) < 1e-6);
  };
  const follow = () => {
    // a jump to the same place would still end the downloads for the first view (startup.ts)
    if (isThere()) return;
    const { center, zoom } = first.camera();
    following = true;
    map.jumpTo({ center, zoom });
    following = false;
  };
  const finish = () => {
    if (shown && !first.active()) first.remove();
  };
  const show = () => {
    if (shown) return;
    shown = true;
    map.off("render", look);
    map.off("move", other);
    // under a moving finger the two are a little apart, and every name would be there twice
    if (!first.active()) container.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS });
    container.dataset.shown = "";
    setTimeout(() => {
      first.hide();
      finish();
    }, FADE_MS);
  };
  const look = () => {
    if (map.isStyleLoaded() && map.areTilesLoaded()) show();
  };
  /**
   * The app moves its map itself (a link, "my location"): that is what should be seen. MapLibre
   * tells of a move after a resize too, as when the keyboard opens.
   */
  const other = () => {
    if (!following && !isThere()) show();
  };
  follow();
  first.follow(follow, finish);
  map.on("render", look);
  map.on("move", other);
}

/**
 * The app's search box takes over from the start page's, in the same place: with what is typed,
 * the cursor and the results until it has its own.
 */
export function takeOverSearch(): void {
  const search = firstMap()?.search;
  if (!search) return;
  search.whenQuiet(() => {
    const bar = document.querySelector<HTMLElement>(".search-bar");
    const input = bar?.querySelector("input");
    const { text, focused, selection, pressed } = search.state();
    if (input && focused) {
      input.focus({ preventScroll: true });
      if (text) {
        // as if typed there: React listens to the event, and to the value only through the setter
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          input,
          text,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      input.setSelectionRange(...selection);
    }
    search.removeBar();
    if (pressed !== undefined) bar?.querySelectorAll<HTMLElement>(".icon-button")[pressed]?.click();
    if (!text) return search.remove();
    const done = () => {
      clearTimeout(late);
      observer.disconnect();
      search.remove();
    };
    const observer = new MutationObserver(() => {
      if (document.querySelector(".place-results [role=option]")) done();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const late = setTimeout(done, 3000);
  });
}
