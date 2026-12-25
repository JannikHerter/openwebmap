import type { FirstMap } from "./first.ts";

/** The start map, as long as it is there. Not in a worker. */
export const firstMap = (): FirstMap | undefined =>
  typeof window === "undefined" ? undefined : window.__owmFirst;
