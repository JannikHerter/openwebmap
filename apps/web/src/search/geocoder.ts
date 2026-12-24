import { readStored } from "../lib/storage.ts";

const SERVER = "/api/search";
/** What the files on this device's side can answer. */
const HERE = /^\/(api|reverse)\?/;

/**
 * Off for everyone: the search on the device itself, from static files. It is on in a browser whose
 * localStorage has their manifest's URL: `localStorage["owm:searchFiles"] = '"/tiles/search.json"'`.
 */
const files = () => readStored<string | null>("searchFiles", null);

let device: Promise<import("../engine/search.ts").DeviceSearch> | undefined;

/** Whether this browser searches by itself. */
export const searchesHere = () => !!files();

function onDevice() {
  const manifest = files();
  if (!manifest) return undefined;
  device ??= import("../engine/search.ts").then((m) => new m.DeviceSearch(manifest));
  device.catch(() => {
    device = undefined;
  });
  return device;
}

/** Loads the code and what every search reads, if this browser searches by itself. */
export async function prepareSearch(): Promise<void> {
  // (a question without words: the files' table of contents has to be there to refuse it)
  await onDevice()
    ?.then((d) => d.ask("/api?q="))
    .catch(() => undefined);
}

/** A GET to the geocoder (`/api?q=…`, `/reverse?…`, `/brand?…`). */
export async function geocode(request: string, signal: AbortSignal): Promise<Response> {
  const here = HERE.test(request) ? onDevice() : undefined;
  if (here) {
    try {
      return await (await here).ask(request, signal);
    } catch {
      signal.throwIfAborted();
      // the server knows it too
    }
  }
  return fetch(SERVER + request, { signal });
}
