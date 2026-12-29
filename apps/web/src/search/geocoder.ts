import type { DeviceSearch } from "../engine/deviceSearch.ts";
import { abortable, withTimeout } from "../lib/http.ts";
import { readStored } from "../lib/storage.ts";

/** What the files can answer. The rest (chains, places along a route …) the server does for now. */
const HERE = /^\/api\/search(\/(?:api|reverse)\?.*)$/;

/**
 * Off for everyone: the search on the device itself, from static files. It is on in a browser whose
 * localStorage says where they are (docs/engine-search.md#in-the-web-app):
 * `localStorage["owm:searchFiles"] = '"/data/current.json"'`. Another address counts after a reload.
 */
const files = () => readStored<string | null>("searchFiles", null);

/**
 * Then the server is asked: of the 15 s that a search may take (REQUEST_TIMEOUT_MS) it needs some too.
 * What the device was loading goes on, for the next search.
 */
const PATIENCE_MS = 8_000;
/** After a failure the server answers alone for this long: else each letter would wait again. */
const REST_MS = 60_000;

let device: Promise<DeviceSearch> | undefined;
let restsUntil = 0;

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

/**
 * A GET to the geocoder: `/api/search/api?q=…`, `/api/search/reverse?…`. `late`: from then on the device
 * doesn't compute for it any more. What the server was asked goes on.
 */
export async function geocode(
  url: string,
  signal: AbortSignal,
  late?: AbortSignal,
): Promise<Response> {
  const request = HERE.exec(url)?.[1];
  const here = request && Date.now() >= restsUntil && onDevice();
  if (here) {
    try {
      const wanted = late ? AbortSignal.any([signal, late]) : signal;
      const patience = withTimeout(wanted, PATIENCE_MS);
      const answer = await (await abortable(here, patience)).ask(request, patience);
      if (answer.ok) return answer;
      // (what its files don't have, a rare tag: the server may have it)
    } catch {
      signal.throwIfAborted();
      late?.throwIfAborted();
      restsUntil = Date.now() + REST_MS;
    }
  }
  return fetch(url, { signal });
}
