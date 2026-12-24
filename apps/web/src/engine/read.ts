import { rangeUrl } from "../lib/rangeUrl.ts";
import type { ReadRange } from "./host.ts";

/** Loads a byte range. Its URL names it, as for the map's tiles (see `pmtilesProtocol`). */
export const readRange: ReadRange = async (url, offset, length, signal) => {
  const response = await fetch(rangeUrl(url, offset, length), {
    headers: { Range: `bytes=${offset}-${offset + length - 1}` },
    signal,
  });
  // a server that ignores Range sends the whole file with a 200
  if (response.status !== 206) {
    await response.body?.cancel();
    throw new Error(`${url}: status ${response.status} for a range`);
  }
  return new Uint8Array(await response.arrayBuffer());
};
