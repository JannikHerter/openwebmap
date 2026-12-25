import { servedRegion } from "../lib/servedRegion.ts";
import { readStored, writeStored } from "../lib/storage.ts";
import { LAST_VIEW } from "./openLastView.ts";

/**
 * Keeps where the map is for the next visit: whenever this tab is left or comes back, so the
 * tab somebody used last counts, and moving the map costs nothing. Not while the setting is off
 * (`false`), and never where a shared live location was: that is somebody else's place.
 */
export function keepLastView(map: {
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
}): () => void {
  const keep = () => {
    const { lng, lat } = map.getCenter();
    const [west, south, east, north] = servedRegion().bounds;
    // directions and the globe let the map leave the region, and the next visit may not
    if (lng < west || lng > east || lat < south || lat > north) return;
    if (readStored<unknown>(LAST_VIEW, "") === false || /[?&]live=/.test(location.search)) return;
    writeStored(LAST_VIEW, `${map.getZoom().toFixed(2)}/${lat.toFixed(5)}/${lng.toFixed(5)}`);
  };
  document.addEventListener("visibilitychange", keep);
  // Safari doesn't always tell of the other one when a page is closed
  window.addEventListener("pagehide", keep);
  return () => {
    document.removeEventListener("visibilitychange", keep);
    window.removeEventListener("pagehide", keep);
  };
}
