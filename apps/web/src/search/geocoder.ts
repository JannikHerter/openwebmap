import type { DeviceSearch } from "../engine/deviceSearch.ts";
import { readStored } from "../lib/storage.ts";

/** What the files can answer. The rest (chains, places along a route …) the server does for now. */
const HERE = /^\/api\/search(\/(?:api|reverse)\?.*)$/;

/**
 * Off for everyone: the search on the device itself, from static files. It is on in a browser whose
 * localStorage says where they are (docs/engine-search.md#in-the-web-app):
 * `localStorage["owm:searchFiles"] = '"/data/current.json"'`.
 */
const files = () => readStored<string | null>("searchFiles", null);

let device: Promise<DeviceSearch> | undefined;

/** Whether this browser searches by itself. */
export const searchesHere = () => !!files();

function onDevice() {
  const current = files();
  if (!current) return undefined;
  device ??= import("../engine/deviceSearch.ts").then((m) => new m.DeviceSearch(current));
  device.catch(() => {
    device = undefined;
  });
  return device;
}

/** Loads the code and what every search reads, if this browser searches by itself. */
export async function prepareSearch(): Promise<void> {
  // (a question without words: the files' table of contents has to be there to refuse it)
  await onDevice()
    ?.then((d) => d.ask("/api?q=", new AbortController().signal))
    .catch(() => undefined);
}

/** A GET to the geocoder: `/api/search/api?q=…`, `/api/search/reverse?…`. */
export async function geocode(url: string, signal: AbortSignal): Promise<Response> {
  const request = HERE.exec(url)?.[1];
  const here = request && onDevice();
  if (here) {
    try {
      return await (await here).ask(request, signal);
    } catch {
      signal.throwIfAborted();
      // the server knows it too
    }
  }
  return fetch(url, { signal });
}
