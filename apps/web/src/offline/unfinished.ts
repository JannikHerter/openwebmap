import { readStored, writeStored } from "../lib/storage.ts";
import { reverseGeocode } from "../search/photon.ts";
import { canDownload, downloadNetwork, runDownload, subscribeNetwork } from "./downloads.ts";
import {
  type AreaPlan,
  areasKey,
  type Bbox,
  cacheName,
  markComplete,
  newCacheId,
  readAreas,
  saveArea,
  unfinishedKey,
} from "./offline.ts";
import { pending, updateNetwork, updatesLock } from "./updates.ts";

/**
 * The area being saved, until it is complete. It outlives the page: closing it stops the
 * download, and the next visit goes on with what is in the cache. No browser we support does
 * more: Background Fetch is only in Chromium, which is about to drop it, and it can't be told to
 * stay off mobile data (docs/architecture.md, "Offline").
 */
export interface Unfinished extends AreaPlan {
  id: string;
  bbox: Bbox;
  done: number;
  /** Missing until the lookup has answered. */
  name?: string;
}

const readUnfinished = () => readStored<Unfinished | null>(unfinishedKey, null);

const RETRY_MS = 60_000;
/** Held by the tab that is saving. */
const lock = "owm-map-download";

/** Without a tap only where the browser doesn't call the connection mobile or metered. */
const mayGoOn = () =>
  navigator.onLine && canDownload(downloadNetwork()) && updateNetwork() !== false;

export async function startDownload(bbox: Bbox, plan: AreaPlan): Promise<void> {
  if (!readUnfinished()) await run({ ...plan, id: newCacheId(), bbox, done: 0 }, true);
}

/** `tapped`: the user asked for it now, on this connection. */
export async function goOn(tapped = false): Promise<void> {
  const area = readUnfinished();
  if (area) await run(area, tapped);
}

let watching = false;

/** Goes on with an unfinished area: now, and when something that stopped it may be over. */
export function watchUnfinished() {
  if (watching) return;
  watching = true;
  const check = () => void goOn();
  subscribeNetwork(check);
  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", check);
  setInterval(check, RETRY_MS);
  check();
  void removeLost().catch(() => {});
}

/** Chromium writes localStorage to the disk only every few seconds. Killed before that, it knows
 * nothing of a save whose cache is there. (Without the locks it could be another tab's.) */
async function removeLost() {
  const ifAvailable = { ifAvailable: true };
  await navigator.locks?.request(updatesLock, ifAvailable, (free) =>
    navigator.locks.request(lock, ifAvailable, async (alsoFree) => {
      if (!free || !alsoFree) return;
      const names = await caches.keys();
      const known = [
        readUnfinished()?.id,
        ...readStored<string[]>(pending, []),
        ...readAreas().map((area) => area.cacheId ?? area.id),
      ].map((id) => `${id && cacheName(id)}`);
      const lost = names.filter((n) => n.startsWith(cacheName("update-")) && !known.includes(n));
      await Promise.all(lost.map((name) => caches.delete(name)));
    }),
  );
}

export async function discardUnfinished(id = readUnfinished()?.id): Promise<void> {
  if (!id) return;
  if (readUnfinished()?.id === id) writeStored(unfinishedKey, null);
  // another tab may have finished it
  if (!readAreas().some((area) => area.id === id)) await caches.delete(cacheName(id));
}

/** The nearest place's name. */
async function lookUp([west, south, east, north]: Bbox, signal: AbortSignal) {
  const place = await reverseGeocode([(west + east) / 2, (south + north) / 2], signal).catch(
    () => undefined,
  );
  return place?.address || place?.name;
}

const coordinates = ([west, south, east, north]: Bbox) =>
  `${((south + north) / 2).toFixed(3)}, ${((west + east) / 2).toFixed(3)}`;

async function run(area: Unfinished, tapped: boolean): Promise<void> {
  const { id, bbox, tiles } = area;
  const allowed = () => (tapped ? canDownload(downloadNetwork()) : mayGoOn());
  if (!allowed()) return;
  await runDownload(async (controller, progress) => {
    const { signal } = controller;
    const resumed = readUnfinished()?.id === id;
    if (!resumed && !writeStored(unfinishedKey, area)) return "save";
    let { done } = area;
    let noted = Date.now();
    let running = false;
    /** For the next visit and for other tabs. Not if one of them has cancelled. */
    const note = (change: Partial<Unfinished>) => {
      const stored = readUnfinished();
      if (stored?.id === id) writeStored(unfinishedKey, { ...stored, ...change });
      else controller.abort();
    };
    const check = (event?: Event) => {
      const stored = readUnfinished();
      const { key, newValue } = (event ?? {}) as Partial<StorageEvent>;
      // (the event too: a `note` at the same moment can have undone another tab's Cancel)
      if (stored?.id !== id || (key === `owm:${unfinishedKey}` && newValue === "null"))
        controller.abort();
      else if (!allowed()) controller.abort("network");
      else if (!running && stored.done !== done) {
        done = stored.done;
        progress(done, tiles);
      }
    };
    const save = async () => {
      running = true; // until here another tab may have been at it
      check();
      signal.throwIfAborted();
      // Ask the browser not to evict saved maps first, only on a tap: Firefox shows a prompt.
      // Cancel needn't wait for it.
      if (tapped) await Promise.race([navigator.storage?.persist?.().catch(() => false), stopped]);
      signal.throwIfAborted();
      // Look the name up while the map downloads. Only listing the area needs both.
      const name =
        readUnfinished()?.name ??
        lookUp(bbox, signal).then((found) => {
          if (found && !signal.aborted) note({ name: found });
          return found ?? coordinates(bbox);
        });
      const onProgress = (now: number) => {
        done = now;
        progress(done, tiles);
        if (Date.now() - noted < 1000) return;
        noted = Date.now();
        note({ done });
      };
      const saved = await saveArea(name, bbox, area, onProgress, signal, { id, resumed });
      await markComplete(id);
      check();
      signal.throwIfAborted();
      if (!writeStored(areasKey, [saved, ...readAreas().filter((a) => a.id !== id)]))
        throw new DOMException("area not stored", "QuotaExceededError");
      unsubscribe(); // `check` would take the next line for a Cancel
      writeStored(unfinishedKey, null);
    };

    let release = () => {};
    const closed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stopped = new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    // The browser may keep a page that was left, frozen. It mustn't hold the lock meanwhile.
    const onClose = () => {
      controller.abort("closed");
      note({ done });
      release();
    };
    // Keep watching even when the settings panel closes or another tab changes the preference.
    const unsubscribe = subscribeNetwork(check);
    window.addEventListener("pagehide", onClose);
    progress(done, tiles);
    try {
      // One tab at a time. The others wait here and show how far it is.
      await (navigator.locks
        ? navigator.locks.request(lock, { signal }, () => Promise.race([save(), closed]))
        : save());
      signal.throwIfAborted();
      return undefined;
    } catch (error) {
      const reason = signal.aborted ? signal.reason : undefined;
      controller.abort(); // a failed save can still have a lookup in flight
      if (reason === "network" || reason === "closed") {
        note({ done });
        return reason;
      }
      // no room, or no caches at all (a private window)
      const hopeless = /Quota|Security/.test((error as Error).name);
      if (reason || hopeless) {
        await discardUnfinished(id);
        return reason ? undefined : "save";
      }
      note({ done });
      return "interrupted";
    } finally {
      unsubscribe();
      window.removeEventListener("pagehide", onClose);
    }
  });
}
