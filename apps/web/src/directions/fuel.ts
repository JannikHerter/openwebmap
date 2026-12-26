import type { Maneuver } from "./valhalla.ts";

/**
 * A rough energy estimate per route from the average speed of each stretch (a typical
 * mid-size car; real use depends on the car, load, weather and driving). Points
 * (speed km/h, use per 100 km) of a U-shaped curve: slow city traffic and fast motorway
 * driving cost the most.
 */
const PETROL_L: Array<[number, number]> = [
  [10, 11],
  [30, 7.8],
  [60, 5.6],
  [90, 5.4],
  [110, 6.3],
  [130, 7.6],
  [160, 10],
];
const EV_KWH: Array<[number, number]> = [
  [10, 17],
  [30, 13],
  [60, 13.5],
  [90, 15.5],
  [110, 18.5],
  [130, 22],
  [160, 29],
];
/** Tailpipe CO₂ per litre. See docs/data-sources/charging.md and Android's Fuel.kt. */
const CO2_PER_L = { petrol: 2.31, diesel: 2.64, hybrid: 2.31 };
export type CarFuel = keyof typeof CO2_PER_L;

// A petrol hybrid saves more in stop-start traffic than on the open road.
const HYBRID_FACTOR: Array<[number, number]> = [
  [30, 0.65],
  [90, 0.9],
];

function interpolate(curve: Array<[number, number]>, kmh: number): number {
  const first = curve[0] as [number, number];
  const last = curve[curve.length - 1] as [number, number];
  if (kmh <= first[0]) return first[1];
  if (kmh >= last[0]) return last[1];
  for (let i = 1; i < curve.length; i++) {
    const [v1, c1] = curve[i] as [number, number];
    const [v0, c0] = curve[i - 1] as [number, number];
    if (kmh <= v1) return c0 + ((c1 - c0) * (kmh - v0)) / (v1 - v0);
  }
  return last[1];
}

/** An electric mid-size car at a steady speed on a flat road in mild weather. */
export const evKwhPer100Km = (kmh: number): number => interpolate(EV_KWH, kmh);

export function energyEstimate(
  maneuvers: Pick<Maneuver, "lengthM" | "timeS">[],
  electric: boolean,
  fuel: CarFuel = "petrol",
): { amount: number; co2Kg?: number } {
  let amount = 0;
  for (const m of maneuvers) {
    if (m.lengthM <= 0 || m.timeS <= 0) continue;
    const kmh = m.lengthM / 1000 / (m.timeS / 3600);
    const factor =
      fuel === "hybrid" ? interpolate(HYBRID_FACTOR, kmh) : fuel === "diesel" ? 0.8 : 1;
    const rate = electric ? evKwhPer100Km(kmh) : interpolate(PETROL_L, kmh) * factor;
    amount += (rate * m.lengthM) / 100_000;
  }
  return electric ? { amount } : { amount, co2Kg: amount * CO2_PER_L[fuel] };
}
