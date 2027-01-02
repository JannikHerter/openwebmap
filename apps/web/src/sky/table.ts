import { useEffect, useSyncExternalStore } from "react";
import { withTimeout } from "../lib/http.ts";
import type { SkyTable } from "./sky.ts";

const SKY_PATH = "/tiles/sky.json";

/**
 * The kinds of sky, if the server has them: "none" from a server without (the gateway answers
 * 204), "failed" when it could not be asked. Only asked for when someone opens the map layers, has
 * this one on, looks at a place or at a way on foot or by bike, and at most once while it works out.
 */
export type Sky = SkyTable | "none" | "failed" | undefined;

let sky: Sky;
let asking = false;
const listeners = new Set<() => void>();

function set(next: Sky) {
  sky = next;
  for (const listener of listeners) listener();
}

export function askForSky() {
  if (asking || (sky && sky !== "failed")) return;
  asking = true;
  if (sky) set(undefined);
  fetch(SKY_PATH, { signal: withTimeout() })
    .then(async (res) => {
      if (res.status === 204 || res.status === 404) return "none";
      if (!res.ok) throw new Error(`sky: HTTP ${res.status}`);
      // (the map layers' menu needs this file from the start, what reads the table only now)
      const [json, { parseSky }] = await Promise.all([res.json(), import("./sky.ts")]);
      return parseSky(json) ?? "none";
    })
    .catch(() => "failed" as const)
    .then((next) => {
      asking = false;
      set(next as Sky);
    });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The table once it is here. `wanted`: ask for it now. */
export function useSky(wanted: boolean): Sky {
  useEffect(() => {
    if (wanted) askForSky();
  }, [wanted]);
  return useSyncExternalStore(subscribe, () => sky);
}
