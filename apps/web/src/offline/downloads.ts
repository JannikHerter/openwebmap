import { type AreaPlan, type Bbox, saveArea } from "./offline.ts";

/**
 * The running area download, outside React: going back to the map from the settings must
 * not cancel it.
 */
export interface Download {
  done: number;
  total: number;
  failed?: boolean;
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

export async function startDownload(name: string, bbox: Bbox, plan: AreaPlan): Promise<void> {
  if (controller) return;
  controller = new AbortController();
  set({ done: 0, total: plan.tiles });
  try {
    // storage quota: ask the browser not to evict saved maps first
    await navigator.storage?.persist?.().catch(() => false);
    await saveArea(name, bbox, plan, (done, total) => set({ done, total }), controller.signal);
    set(undefined);
  } catch (error) {
    set((error as Error).name === "AbortError" ? undefined : { done: 0, total: 0, failed: true });
  } finally {
    controller = undefined;
  }
}

export function cancelDownload(): void {
  controller?.abort();
}
