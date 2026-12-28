import { type RefObject, useEffect, useState } from "react";
import type { DeviceDriving } from "../engine/driving.ts";
import type { LngLat } from "../lib/geo.ts";
import { readStored } from "../lib/storage.ts";

/**
 * Off for everyone: driving times in lists, worked out on the device from static files. They are on in
 * a browser whose localStorage has their manifest's URL (docs/engine-routing.md#in-the-web-app):
 * `localStorage["owm:routeFiles"] = '"/tiles/manifest.json"'`.
 */
const files = () => readStored<string | null>("routeFiles", null);

/** As many as one question may have (`MOST` in engine/crates/owm-route/src/ask.rs). */
const AT_ONCE = 100;

let device: Promise<DeviceDriving> | undefined;

function onDevice(manifest: string) {
  device ??= import("../engine/driving.ts").then((m) => new m.DeviceDriving(manifest));
  device.catch(() => {
    device = undefined;
  });
  return device;
}

type Times = ReadonlyMap<string, number | null>;
const NONE: Times = new Map();

/**
 * Seconds by car from a place to others, by id: they come later, or never. Null: no road leads
 * there. What is known stays while places come and go. `tap`: they may move the rows, so they wait
 * until the one being pressed has its click.
 */
export function useDrivingTimes(
  from: LngLat | undefined,
  places: readonly { id: string; lngLat: LngLat }[],
  tap: RefObject<Promise<void> | undefined>,
): Times {
  const [known, setKnown] = useState<{ from?: LngLat; times: Times }>({ times: NONE });
  const times = known.from === from ? known.times : NONE;
  useEffect(() => {
    const manifest = files();
    if (!manifest || !from) return;
    const asked = places.filter((p) => !times.has(p.id)).slice(0, AT_ONCE);
    if (!asked.length) return;
    const controller = new AbortController();
    onDevice(manifest)
      .then((d) =>
        d.times(
          from,
          asked.map((p) => p.lngLat),
          controller.signal,
        ),
      )
      .then(async (found) => {
        if (tap.current) await tap.current;
        if (controller.signal.aborted) return;
        const all = new Map(times);
        asked.forEach((p, i) => {
          all.set(p.id, found[i] ?? null);
        });
        setKnown({ from, times: all });
      })
      .catch(() => {}); // the list is complete without them
    return () => controller.abort();
  }, [from, places, times, tap]);
  return times;
}

/** The quickest to get to first, those without a time last, in their order. */
export function byDrivingTime<T extends { id: string }>(places: readonly T[], times: Times): T[] {
  const time = (p: T) => times.get(p.id) ?? Number.POSITIVE_INFINITY;
  // (two without a time: their difference isn't a number)
  return places.toSorted((a, b) => (time(a) === time(b) ? 0 : time(a) - time(b)));
}
