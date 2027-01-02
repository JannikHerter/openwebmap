import { useEffect, useMemo, useState } from "react";
import { type Core, loadedPlan, loadPlan } from "../engine/core.ts";
import { Writer } from "../engine/wire.ts";
import { lineLength } from "../lib/geo.ts";
import { type CountryAt, useCountryAt } from "../lib/region.ts";
import type { TransitItinerary, TransitStop } from "./motis.ts";

/**
 * What a connection costs, as far as open data lets us say. engine/crates/owm-core/src/fares.rs has the
 * rules, the prices and the reasons for them (docs/data-sources/transit.md, "Fares").
 */
export type Fare =
  | { kind: "free" }
  | { kind: "deutschlandticket" }
  /** Euro cents, rounded to 10 cents. */
  | { kind: "estimate"; cents: number }
  /** A transport association's single ticket that covers the trip ("Berlin AB"), at its
   * published full fare; the Deutschlandticket covers it too. */
  | { kind: "single"; cents: number; ticket: string };

/** All of a trip with this fare on local transport in Germany, as far as known. */
export const deutschlandticketCovers = (fare: Fare | undefined) =>
  fare?.kind === "deutschlandticket" || fare?.kind === "single";

/** `countryAt`: without the borders, only the stops whose id says the country count. */
export function itineraryFare(
  core: Core,
  it: TransitItinerary,
  countryAt?: CountryAt,
): Fare | undefined {
  // a shared bike or scooter costs money of its own: no "free"
  if (it.legs.some((l) => l.kind === "rental")) return undefined;
  const found = new Map<TransitStop, string | undefined>();
  const countryOf = (stop: TransitStop) => {
    if (!found.has(stop)) found.set(stop, countryAt?.(stop.lngLat));
    return found.get(stop);
  };
  // the ids of most Dutch stops don't say the country: no use in asking without it
  for (const look of it.legs[0]?.to.stopId?.startsWith("nl_") ? LOOKS.slice(1) : LOOKS) {
    const fare = ask(core, it, countryOf, look);
    if (fare !== "more") return fare;
  }
  return undefined;
}

/**
 * What takes longer than the rules themselves is only worked out when they need it: where a stop is (most
 * ids say so), then the length of the rides (only Dutch prices go by it).
 */
const LOOKS = ["ids", "places", "lengths"] as const;

function ask(
  core: Core,
  it: TransitItinerary,
  countryOf: (stop: TransitStop) => string | undefined,
  look: (typeof LOOKS)[number],
): Fare | "more" | undefined {
  const w = new Writer();
  const stop = (stop: TransitStop) => {
    w.text(stop.stopId ?? "");
    w.text(look === "ids" ? "?" : (countryOf(stop) ?? ""));
  };
  w.list(
    it.legs.filter((l) => l.kind === "transit"),
    (l) => {
      w.text(l.mode ?? "");
      w.text(l.agency ?? "");
      w.text(l.line ?? "");
      w.f64(l.start);
      w.f64(l.end);
      w.f64(look === "lengths" ? lineLength(l.shape) / 1000 : Number.NaN);
      stop(l.from);
      stop(l.to);
    },
  );
  const r = core.call("fare", w.bytes());
  const kind = r.u8();
  const cents = r.i32();
  if (kind === 1) return { kind: "free" };
  if (kind === 2) return { kind: "deutschlandticket" };
  if (kind === 3) return { kind: "estimate", cents };
  if (kind === 4) return { kind: "single", cents, ticket: r.text() };
  if (kind === 5) return "more";
  return undefined;
}

/**
 * `itineraryFare` for a component: says nothing until the shared code is there. After a failed
 * download, other `itineraries` (a new search) try again.
 */
export function useFares(
  itineraries: TransitItinerary[],
): (it: TransitItinerary) => Fare | undefined {
  const countryAt = useCountryAt(true);
  const [core, setCore] = useState(loadedPlan);
  // biome-ignore lint/correctness/useExhaustiveDependencies: other `itineraries` try again
  useEffect(() => {
    if (core) return;
    let cancelled = false;
    loadPlan().then(
      (loaded) => !cancelled && setCore(loaded),
      () => {}, // (no fares, the connections are what counts)
    );
    return () => {
      cancelled = true;
    };
  }, [core, itineraries]);
  return useMemo(() => {
    const known = new WeakMap<TransitItinerary, { fare: Fare | undefined }>();
    const work = (it: TransitItinerary) => {
      try {
        return core && itineraryFare(core, it, countryAt);
      } catch {
        return undefined;
      }
    };
    return (it) => {
      const found = known.get(it) ?? { fare: work(it) };
      known.set(it, found);
      return found.fare;
    };
  }, [core, countryAt]);
}
