import { useEffect, useState, useSyncExternalStore } from "react";
import { formatDateTime, formatTime, sameDay } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { readStored, useStored, writeStored } from "../lib/storage.ts";
import type { Place } from "../search/photon.ts";
import type { ParkingSpot } from "../ui/HomePanel.tsx";

/**
 * The parked car: where it is, what the user noted about it and when its parking ends. One car,
 * on this device only (localStorage "parking"). Set by hand here, or by car navigation when it
 * arrives (nav/Navigation.tsx), which replaces all of it: another spot has another ticket. The
 * Android app's core/nav/ParkedCar.kt is the same, with a reminder.
 */
const KEY = "parking";

/** The parked car as a place (not "parking": cards saved under that id before stay plain places). */
export const PARKED_ID = "parked-car";

export const MAX_PARKED_NOTE = 200;

export const readParked = () => readStored<ParkingSpot | null>(KEY, null);
export const useParked = () => useStored<ParkingSpot | null>(KEY, null);

export function parkedPlace(spot: ParkingSpot): Place {
  return {
    id: PARKED_ID,
    name: t("parkedCar"),
    lngLat: spot.lngLat,
    category: "amenity=parking",
  };
}

/** "I parked here": a new spot, without the last one's note and end. Returns its place. */
export function parkHere(lngLat: LngLat): Place {
  const spot: ParkingSpot = { lngLat, at: new Date().toISOString() };
  writeStored(KEY, spot);
  return parkedPlace(spot);
}

/** Changes the spot that is remembered (an empty note or end goes); without one there is nothing to change. */
export function editParked(change: {
  lngLat?: LngLat;
  note?: string;
  until?: string | undefined;
}): void {
  const spot = readParked();
  if (!spot) return;
  const { note, until, ...rest } = { ...spot, ...change };
  const text = note?.slice(0, MAX_PARKED_NOTE);
  writeStored(KEY, {
    ...rest,
    ...(text?.trim() ? { note: text } : {}),
    ...(until ? { until } : {}),
  });
}

/** The time of today, with the day for any other: a car can stand for a week. */
export function parkedTime(iso: string, now = Date.now()): string {
  return sameDay([Date.parse(iso)], [now]) ? formatTime(new Date(iso)) : formatDateTime(iso);
}

/** "Parked at 14:05 · until 16:00", for the home screen. */
export function parkedSummary({ at, until }: ParkingSpot, now: number): string {
  const since = t("parkedSince", { time: parkedTime(at, now) });
  if (!until) return since;
  const ended = Date.parse(until) <= now;
  return `${since} · ${t(ended ? "parkedEnded" : "parkedUntil", { time: parkedTime(until, now) })}`;
}

/** The time, again every half minute: for what is left of the parking time. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** "Move" on the car's card is on: a tap on the map, or dragging the pin, puts the car there. */
let moving = false;
const listeners = new Set<() => void>();

export const isMovingParked = () => moving;
export function setMovingParked(on: boolean): void {
  moving = on;
  for (const listener of listeners) listener();
}
export const useMovingParked = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, isMovingParked);
