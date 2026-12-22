import { readStored } from "../lib/storage.ts";
import { type AreaPlan, type Bbox, saveArea } from "./offline.ts";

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

export function subscribeNetwork(listener: () => void): () => void {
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
 * The running area download, outside React: going back to the map from the settings must
 * not cancel it.
 */
export interface Download {
  done: number;
  total: number;
  failed?: "network" | "save";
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

export async function startDownload(
  name: string | ((signal: AbortSignal) => Promise<string>),
  bbox: Bbox,
  plan: AreaPlan,
): Promise<void> {
  if (controller || !canDownload(downloadNetwork())) return;
  controller = new AbortController();
  const { signal } = controller;
  // Keep watching even when the settings panel closes or another tab changes the preference.
  const unsubscribe = subscribeNetwork(() => {
    if (!canDownload(downloadNetwork())) controller?.abort("network");
  });
  window.addEventListener("pagehide", cancelDownload);
  set({ done: 0, total: plan.tiles });
  try {
    // Look the name up while the map downloads. Only publishing the area needs both.
    const label = typeof name === "string" ? name : name(signal);
    // Ask the browser not to evict saved maps first. Cancel needn't wait for its prompt.
    const stopped = new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    await Promise.race([navigator.storage?.persist?.().catch(() => false), stopped]);
    signal.throwIfAborted();
    await saveArea(label, bbox, plan, (done, total) => set({ done, total }), signal);
    set(undefined);
  } catch {
    const failed = signal.reason === "network" ? "network" : signal.aborted ? undefined : "save";
    controller.abort(); // a failed save can still have a lookup in flight
    set(failed ? { done: 0, total: 0, failed } : undefined);
  } finally {
    unsubscribe();
    window.removeEventListener("pagehide", cancelDownload);
    controller = undefined;
  }
}

export function cancelDownload(): void {
  controller?.abort();
}

/** Share progress and Cancel with manual saves. Never ask for persistent storage
 * without a gesture, or interrupt a save the user already started. */
export async function runUpdate(
  work: (signal: AbortSignal, progress: (done: number, total: number) => void) => Promise<void>,
) {
  if (controller) return;
  controller = new AbortController();
  try {
    await work(controller.signal, (done, total) => set({ done, total }));
  } finally {
    if (!current?.failed) set(undefined);
    controller = undefined;
  }
}
