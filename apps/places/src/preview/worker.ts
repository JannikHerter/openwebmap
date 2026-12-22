import { parentPort, workerData } from "node:worker_threads";
import { PmTiles } from "@openwebmap/shared/terrain/pmtiles";
import { Font } from "./glyphs.ts";
import { type MapImageOptions, mapPng } from "./map-image.ts";

export interface Draw {
  key: string;
  view: Omit<MapImageOptions, "font">;
}

export type Result = { key: string; png: Uint8Array } | { key: string; error: string };

const port = parentPort;
if (!port) throw new Error("preview renderer needs a worker port");
const { basemap, fontDir } = workerData as { basemap: string; fontDir: string };
const font = new Font(fontDir);

port.on("message", async ({ key, view }: Draw) => {
  // One handle per drawing. A basemap replacement can't mix tiles from two
  // archives, and we don't have to hold on to the old file between requests.
  let source: PmTiles | undefined;
  try {
    source = await PmTiles.open(basemap);
    const png = await mapPng(source, { ...view, font });
    // Send before yielding to the next drawing, which could delay even close().
    port.postMessage({ key, png } satisfies Result);
  } catch (err) {
    port.postMessage({
      key,
      error: err instanceof Error ? err.message : String(err),
    } satisfies Result);
  } finally {
    await source?.close().catch((err) => console.warn("closing preview basemap", err));
  }
});
