/**
 * If a trip is stored that never ended (KeptNavigation.tsx): how this start of the app came about.
 * Every start runs this, so the rest is in the file that loads only when there is a trip.
 */
export function tripWaits() {
  try {
    if (localStorage.getItem("owm:trip")) return { url: location.href, before: history.state };
  } catch {
    // storage blocked: nothing was kept
  }
}
