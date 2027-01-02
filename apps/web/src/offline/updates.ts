import { withTimeout } from "../lib/http.ts";
import { readStored, writeStored } from "../lib/storage.ts";
import { type Connection, connection, currentDownload, runDownload } from "./downloads.ts";
import {
  AREA_ASSET_BYTES,
  AVERAGE_TILE_BYTES,
  archives,
  areasKey,
  cacheName,
  markComplete,
  newCacheId,
  type OfflineArea,
  rangeKey,
  readAreas,
  saveArea,
  tooLarge,
} from "./offline.ts";

export const updatesKey = "offline-updates";
const nextCheck = "offline-next-check";
export const pending = "offline-replacing";
const hour = 60 * 60 * 1000;
export const updatesLock = "owm-map-updates";

export function supportsUpdates() {
  return (
    "caches" in window &&
    "serviceWorker" in navigator &&
    !!navigator.locks &&
    !!navigator.storage?.estimate
  );
}

export function updateNetwork(
  network: Pick<Connection, "type" | "saveData" | "metered"> | undefined = connection(),
) {
  if (network?.metered || network?.saveData) return false;
  if (!network?.type || network.type === "unknown") return "unknown";
  return network.type === "wifi" || network.type === "ethernet" ? "fixed" : false;
}

function allowed() {
  const consent = readStored<unknown>(updatesKey, false);
  const network = updateNetwork();
  return (
    document.visibilityState === "visible" &&
    navigator.onLine &&
    (consent === "fixed" || consent === "unknown") &&
    (network === "fixed" || (network === "unknown" && consent === "unknown"))
  );
}

// A closed tab may have left either generation behind. Only remove caches named by
// this refresh and no longer in the saved list. The Web Lock excludes another refresh.
async function cleanUp() {
  const ids = readStored<string[]>(pending, []);
  if (!ids.length) return;
  const live = new Set(readAreas().map((a) => a.cacheId ?? a.id));
  await Promise.all(ids.filter((id) => !live.has(id)).map((id) => caches.delete(cacheName(id))));
  writeStored(pending, []);
}

/** Also when there is nothing to update any more. If another tab is updating, this waits for it.
 * Only online: without a connection a map may still be reading the older generation. */
export async function removeLeftovers() {
  if (!navigator.onLine || !readStored<string[]>(pending, []).length) return;
  await navigator.locks.request(updatesLock, cleanUp).catch(() => {});
}

async function changed(area: OfflineArea, versions: Map<string, string>) {
  for (const [url, etag] of versions) {
    const header = await caches.match(rangeKey(url, "bytes=0-16383"), {
      cacheName: cacheName(area.cacheId ?? area.id),
    });
    if (header?.headers.get("etag") !== etag) return true;
  }
  return false;
}

/** Offline reads prefer one archive version across all areas (sw.js, savedTiles.ts). Stage the
 * changed set together so a failed update doesn't leave neighbouring areas on different ones. */
export async function refresh(signal: AbortSignal) {
  await cleanUp();
  const areas = readAreas();
  const manual = currentDownload();
  if (
    !areas.length ||
    !allowed() ||
    signal.aborted ||
    (manual && !manual.failed) ||
    Date.now() < readStored(nextCheck, 0)
  )
    return;
  // If the browser closes this tab mid-download, another tab can retry after an hour.
  // A deliberate Cancel uses a separate signal and keeps the normal daily schedule.
  writeStored(nextCheck, Date.now() + hour);
  try {
    await refreshAreas(areas, signal);
  } finally {
    if (!signal.aborted) writeStored(nextCheck, Date.now() + 24 * hour);
  }
}

async function refreshAreas(areas: OfflineArea[], signal: AbortSignal) {
  const versions = new Map<string, string>();
  for (const url of archives) {
    const response = await fetch(url, {
      method: "HEAD",
      cache: "no-store",
      signal: withTimeout(signal),
    });
    const tag = response.headers.get("etag");
    if (!response.ok || !tag || tag.startsWith("W/")) return;
    versions.set(url, tag);
  }
  const stale: OfflineArea[] = [];
  for (const area of areas) if (await changed(area, versions)) stale.push(area);
  if (!stale.length || stale.some(tooLarge)) return;
  const { quota, usage } = await navigator.storage.estimate();
  const bytes = stale.reduce(
    (n, a) => n + AREA_ASSET_BYTES + Math.max(a.bytes, a.tiles * AVERAGE_TILE_BYTES),
    0,
  );
  if (quota === undefined || usage === undefined || !(quota - usage >= bytes + 200 * 1024 ** 2))
    return;

  const updates = stale.map((area) => ({ area, id: newCacheId() }));
  const journal = updates.flatMap(({ area, id }) => [id, area.cacheId ?? area.id]);
  writeStored(pending, journal);
  if (readStored<string[]>(pending, [])[0] !== journal[0]) return;
  try {
    await runDownload(async ({ signal: cancel }, progress) => {
      const running = AbortSignal.any([signal, cancel]);
      const replacements = new Map<string, OfflineArea>();
      for (const { area, id } of updates) {
        if (!allowed() || running.aborted) return;
        if (!readAreas().some((a) => a.id === area.id)) continue; // deleted meanwhile
        progress(0, area.tiles);
        const saved = await saveArea(area.name, area.bbox, area, progress, running, {
          id,
          versions,
        });
        replacements.set(area.id, saved);
      }
      if (!allowed() || running.aborted) return;
      // The service worker ignores a replacement without this mark. Marked one by one, it could
      // settle on the new version while offline and lose it when a later area fails.
      await Promise.all([...replacements.values()].map(({ id }) => markComplete(id)));
      // Re-read after the last await: preserve renames, additions and deletions.
      writeStored(
        areasKey,
        readAreas().map((area) => {
          const next = replacements.get(area.id);
          return next
            ? { ...area, cacheId: next.id, bytes: next.bytes, savedAt: next.savedAt }
            : area;
        }),
      );
    });
  } finally {
    await cleanUp();
  }
}

/** Browsers may freeze a hidden tab. Check on opening, returning or reconnecting. */
export function watchUpdates() {
  const network = connection();
  let active: AbortController | undefined;
  const check = () => {
    if (!allowed() || !readAreas().length) {
      active?.abort();
      active = undefined;
      return;
    }
    if (active) return;
    const stop = new AbortController();
    active = stop;
    void navigator.locks
      .request(updatesLock, { signal: stop.signal }, async () => {
        if (stop.signal.aborted) return;
        await refresh(stop.signal);
      })
      .catch(() => {})
      .finally(() => {
        if (active === stop) active = undefined;
      });
  };
  const timer = setInterval(check, hour);
  document.addEventListener("visibilitychange", check);
  window.addEventListener("online", check);
  window.addEventListener("offline", check);
  network?.addEventListener("change", check);
  check();
  return () => {
    active?.abort();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("online", check);
    window.removeEventListener("offline", check);
    network?.removeEventListener("change", check);
  };
}
