import { batteryOf, rangeCovers } from "./ev.ts";
import { energyEstimate } from "./fuel.ts";
import type { Route, RouteOptions } from "./valhalla.ts";

/** Match Android's RouteEnergy.kt. Compare what the cards show, including rounded minutes. */
export function routeEnergy(routes: Route[], selected: number, options: RouteOptions) {
  if (routes.length < 2 || options.vehicle !== "car") return;
  const electric = options.evRangeKm > 0;
  const tenths = routes.map((r) => {
    if (r.speedIncomplete || r.timeS <= 0 || r.maneuvers.some((m) => m.lengthM > 0 && m.timeS <= 0))
      return undefined;
    const n = Math.round(energyEstimate(r.maneuvers, electric, options.carFuel).amount * 10);
    return n > 0 ? n : undefined;
  });
  // Only the original route was checked for planned closures. Charging time is known
  // only for the selected drive, so don't promote trips that need a charging stop.
  const comparable = (r: Route) =>
    !r.timeRestricted &&
    !r.passesClosure &&
    r.plannedAvoided !== "impossible" &&
    !r.plannedIncomplete &&
    !(options.avoidPlanned && r.departAt !== undefined) &&
    (!electric || rangeCovers(r.lengthM, batteryOf(options)));

  const current = routes[selected];
  const amount = tenths[selected];
  if (!current || !amount || !comparable(current)) return { tenths };
  let best: { index: number; n: number; timeS: number } | undefined;
  for (const [index, r] of routes.entries()) {
    const n = tenths[index];
    if (!n || n >= amount || !comparable(r)) continue;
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
