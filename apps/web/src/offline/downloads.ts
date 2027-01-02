import { readStored } from "../lib/storage.ts";

export const wifiOnlyKey = "offline-wifi-only";

// Only some browsers report the transport. effectiveType (e.g. "4g") measures speed.
export type Connection = EventTarget & { type?: string; saveData?: boolean; metered?: boolean };
export const connection = () => (navigator as Navigator & { connection?: Connection }).connection;

export function downloadNetwork() {
  if (readStored<boolean>(wifiOnlyKey, true) === false) return "any";
  const info = connection();
  if (!info?.type || info.type === "unknown") return "unknown";
  return info.type === "wifi" && !info.saveData && !info.metered && navigator.onLine
    ? "wifi"
    : "blocked";
}

export function canDownload(network: ReturnType<typeof downloadNetwork>) {
  return network === "any" || network === "wifi";
}

export function subscribeNetwork(listener: (event: Event) => void): () => void {
  const info = connection();
  const events = ["online", "offline", "storage", "owm-storage"];
  for (const event of events) window.addEventListener(event, listener);
  info?.addEventListener("change", listener);
  return () => {
    for (const event of events) window.removeEventListener(event, listener);
    info?.removeEventListener("change", listener);
  };
}

/**
 * The running download, outside React: going back to the map from the settings must not cancel
 * it. An area the user saves (unfinished.ts) or an update of the saved ones (updates.ts).
 */
export interface Download {
  done: number;
  total: number;
  /** Why it isn't running. "save": given up. After the others it goes on (unfinished.ts). */
  failed?: "save" | "network" | "interrupted" | "closed";
}

let current: Download | undefined;
let controller: AbortController | undefined;
const listeners = new Set<() => void>();

function set(next: Download | undefined) {
  current = next;
  for (const listener of listeners) listener();
}

export function subscribeDownload(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function currentDownload(): Download | undefined {
  return current;
}

export function cancelDownload(): void {
  controller?.abort();
}

/** One at a time in this tab: does nothing while another one is running. `work` returns why it
 * stopped, if it did. */
export async function runDownload(
  work: (
    controller: AbortController,
    progress: (done: number, total: number) => void,
  ) => Promise<Download["failed"]>,
) {
  if (controller) return;
  controller = new AbortController();
  let failed: Download["failed"];
  try {
    failed = await work(controller, (done, total) => set({ done, total }));
  } finally {
    controller = undefined;
    set(failed && { done: 0, total: 0, failed });
  }
}
