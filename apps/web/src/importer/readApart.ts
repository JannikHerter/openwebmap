import type { Imported } from "./readFiles.ts";

/**
 * Reads files in a thread of its own: a long recording takes a second or more, in which the page
 * would stand still. Where there is no such thread, the page reads them.
 */
export async function readApart(files: File[], signal: AbortSignal): Promise<Imported> {
  const named = files.map((blob) => ({ name: blob.name, blob }));
  const read =
    typeof Worker === "undefined"
      ? undefined
      : await inWorker(named, signal).catch(() => undefined);
  signal.throwIfAborted();
  return read ?? (await import("./readFiles.ts")).readFiles(named);
}

function inWorker(files: { name: string; blob: File }[], signal: AbortSignal): Promise<Imported> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./readWorker.ts", import.meta.url), { type: "module" });
    const end = () => {
      worker.terminate();
      signal.removeEventListener("abort", stop);
    };
    const stop = () => {
      end();
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
    worker.onmessage = ({ data }: MessageEvent<Imported>) => {
      end();
      resolve(data);
    };
    worker.onerror = () => {
      end();
      reject(new Error("the worker failed"));
    };
    worker.postMessage(files);
  });
}
