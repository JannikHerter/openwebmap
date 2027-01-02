import { REGION_TIME_ZONE } from "@openwebmap/shared/week";
import { zoneOfSquare } from "@openwebmap/shared/zone";
import { useSyncExternalStore } from "react";
import type { LngLat } from "./geo.ts";

/*
 * The time zone of a point. Nearly everywhere a small grid knows it. Near a border where the
 * clocks change, the borders themselves are loaded first (54 kB, once).
 */

let exact: ((p: LngLat) => string) | undefined;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

function loadBorders(): Promise<void> {
  loading ??= import("@openwebmap/shared/zone-at").then(
    (m) => {
      exact = m.zoneAt;
      for (const listener of listeners) listener();
    },
    // offline: the grid's zone until another try finds a line
    () => {
      loading = undefined;
    },
  );
  return loading;
}

const known = (p: LngLat) => !!exact || zoneOfSquare(p)?.sure !== false;

/** The zone as far as it is known now. Views take it from `useZoneAt`, to hear when more is. */
export function zoneAt(p: LngLat): string {
  return exact?.(p) ?? zoneOfSquare(p)?.zone ?? REGION_TIME_ZONE;
}

/** `zoneAt`, once it is certain for all of these points: mostly at once, without a promise. */
export function loadZones(points: LngLat[]): typeof zoneAt | Promise<typeof zoneAt> {
  return points.every(known) ? zoneAt : loadBorders().then(() => zoneAt);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** `zoneAt` for a view: draws again when the borders it needs have arrived. */
export function useZoneAt(): (p: LngLat) => string {
  useSyncExternalStore(subscribe, () => exact);
  return zoneAtLoading;
}

function zoneAtLoading(p: LngLat): string {
  if (!known(p)) void loadBorders();
  return zoneAt(p);
}
