import { readFiles } from "./readFiles.ts";

/** See readApart.ts. */
self.onmessage = async ({ data }: MessageEvent<Parameters<typeof readFiles>[0]>) =>
  self.postMessage(await readFiles(data));
