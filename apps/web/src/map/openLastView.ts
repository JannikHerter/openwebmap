/** Where the map was on the last visit, "zoom/lat/lon", or `false`: not to be remembered. */
export const LAST_VIEW = "last-view";

/**
 * Puts the remembered view into an address that doesn't say what to show. From there on it is like
 * a reload, for the start map too: this is also part of the page's own script (src/first), so
 * without imports. A link to a view, a place, a route or a shared location stays as it is.
 */
export function openLastView(): void {
  if (location.hash || /[?&](place|reach|dir|geo|live|share_\w+)=/.test(location.search)) return;
  try {
    const view: unknown = JSON.parse(localStorage.getItem(`owm:${LAST_VIEW}`) ?? "null");
    if (view) history.replaceState(history.state, "", `#map=${view}`);
  } catch {
    // storage blocked: the default view
  }
}
