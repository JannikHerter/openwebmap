import { batteryOf, rangeCovers } from "./ev.ts";
import type { Use } from "./evUse.ts";
import { energyEstimate } from "./fuel.ts";
import type { RouteOptions } from "./travelOptions.ts";
import type { Route } from "./valhalla.ts";

/** Match Android's RouteEnergy.kt. Compare what the cards show, including rounded minutes. */
export function routeEnergy(
  routes: Route[],
  selected: number,
  options: RouteOptions,
  /**
   * What an electric car uses on the selected route. Hills and weather are only known for that
   * one, so the others count with the same.
   */
  use?: Use,
) {
  if (routes.length < 2 || options.vehicle !== "car") return;
  const electric = options.evRangeKm > 0;
  const estimates = routes.map((r) => {
    if (r.speedIncomplete || r.timeS <= 0 || r.maneuvers.some((m) => m.lengthM > 0 && m.timeS <= 0))
      return undefined;
    return energyEstimate(r.maneuvers, electric, options.carFuel).amount;
  });
  const battery = batteryOf(options);
  // the selected route's use per kWh of a mid-size car on a flat road
  const used = (values?: number[]) =>
    electric && estimates[selected] ? (values?.at(-1) ?? 0) / estimates[selected] : 0;
  const [low, high] = [used(use?.low), used(use?.high)];
  const scale = electric ? (((low + high) / 2) * battery.kwh) / battery.fullM : 1;
  const tenths = estimates.map((amount) => {
    const n = Math.round((amount ?? 0) * scale * 10);
    // (an electric car's use isn't known to a tenth of 25 kWh)
    return (electric && n >= 100 ? Math.round(n / 10) * 10 : n) || undefined;
  });
  // Only the original route was checked for planned closures. Charging time is known
  // only for the selected drive, so don't promote trips that need a charging stop.
  const comparable = (index: number) => {
    const r = routes[index] as Route;
    return (
      !r.timeRestricted &&
      !r.passesClosure &&
      r.plannedAvoided !== "impossible" &&
      !r.plannedIncomplete &&
      !(options.avoidPlanned && r.departAt !== undefined) &&
      (!electric || rangeCovers((estimates[index] ?? 0) * high, battery))
    );
  };

  const current = routes[selected];
  const amount = tenths[selected];
  if (!current || !amount || !comparable(selected)) return { tenths };
  let best: { index: number; n: number; timeS: number } | undefined;
  for (const [index, r] of routes.entries()) {
    const n = tenths[index];
    if (!n || n >= amount || !comparable(index)) continue;
    if (options.avoidTolls && r.hasToll) continue;
    if (options.avoidHighways && r.hasHighway) continue;
    if (options.avoidFerries && r.hasFerry) continue;
    if (!best || n < best.n || (n === best.n && r.timeS < best.timeS))
      best = { index, n, timeS: r.timeS };
  }
  if (!best) return { tenths };
  const minutes = (timeS: number) => Math.max(1, Math.round(timeS / 60));
  return {
    tenths,
    saving: {
      index: best.index,
      less: (amount - best.n) / 10,
      minutesExtra: minutes(best.timeS) - minutes(current.timeS),
    },
  };
}
