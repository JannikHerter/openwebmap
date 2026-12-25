/**
 * How often the travel-time area by public transport is wrong: points on streets inside it and
 * just outside, against the quickest real plan of the hour.
 *
 *   node apps/transit/scripts/reach-check.ts [--n 60] [--time 2027-01-13T08:00:00Z] [lat,lon …]
 *
 * Needs the transit service (TRANSIT_URL, with TRANSIT_PLAN_BURST and TRANSIT_SHARING_BURST at
 * 100000) and Valhalla (TRANSIT_VALHALLA_URL). docs/data-sources/transit.md#where-one-gets-to-in-time
 */
import { parseArgs } from "node:util";
import type { ReachArea } from "../src/reach-area.ts";

const SERVICE = process.env.TRANSIT_URL ?? "http://localhost:18096";
const VALHALLA = process.env.TRANSIT_VALHALLA_URL ?? "http://localhost:8002";
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    n: { type: "string", default: "60" },
    time: { type: "string", default: "2027-01-13T08:00:00Z" },
    minutes: { type: "string", default: "30,60" },
  },
});
const N = Number(values.n);
const time = Date.parse(values.time);
const contours = values.minutes.split(",").map(Number);
/** Plans and circles count whole minutes, each rounded up. */
const SLACK_MIN = 2;

// (the same points in every run)
let seed = 7;
const random = () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};
type P = [number, number];
const inRing = ([x, y]: P, ring: P[]) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i] as P, ring[j] as P];
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return inside;
};
const isIn = (p: P, area: ReachArea) =>
  area.geometry.coordinates.some(
    ([outer, ...gaps]) => inRing(p, outer as P[]) && !gaps.some((g) => inRing(p, g)),
  );
const json = async (url: string, body?: unknown) =>
  (await fetch(url, body ? { method: "POST", body: JSON.stringify(body) } : {})).json();

/** The nearest street one can walk on, if there is one within 100 m. */
async function street([lon, lat]: P): Promise<P | undefined> {
  const found = (await json(`${VALHALLA}/locate`, {
    locations: [{ lat, lon }],
    costing: "pedestrian",
  })) as Array<{
    edges?: Array<{ correlated_lat: number; correlated_lon: number; distance?: number }>;
  }>;
  const e = found[0]?.edges?.[0];
  if (!e) return undefined;
  const [dx, dy] = [(e.correlated_lon - lon) * 70_000, (e.correlated_lat - lat) * 111_000];
  return Math.hypot(dx, dy) < 100 ? [e.correlated_lon, e.correlated_lat] : undefined;
}

/**
 * Minutes from door to door on the quickest trip that leaves within the hour. A walk of up to 30
 * minutes at the end: the area's 20 can take longer on the way there is.
 */
async function quickest(from: string, [lon, lat]: P): Promise<number> {
  const q = new URLSearchParams({
    ...{ fromPlace: from, toPlace: `${lat},${lon}`, time: new Date(time).toISOString() },
    ...{ searchWindow: "3600", timetableView: "true", numItineraries: "1" },
    ...{ maxPreTransitTime: "1200", maxPostTransitTime: "1800", maxDirectTime: "1800" },
  });
  const plan = (await json(`${SERVICE}/api/v6/plan?${q}`)) as {
    itineraries?: Array<{ startTime: string; duration: number }>;
    direct?: Array<{ duration: number }>;
  };
  if (!plan.itineraries) throw new Error(JSON.stringify(plan));
  const inHour = plan.itineraries.filter((i) => Date.parse(i.startTime) < time + 3_600_000);
  return Math.min(...[...inHour, ...(plan.direct ?? [])].map((i) => i.duration / 60));
}

for (const from of positionals) {
  const [lat, lon] = from.split(",").map(Number) as [number, number];
  const query = new URLSearchParams({ lat: `${lat}`, lon: `${lon}`, time: `${time}` });
  const answer = (await json(`${SERVICE}/api/v1/reach?${query}&contours=${contours.join()}`)) as {
    features?: ReachArea[];
    none?: string;
  };
  const { features } = answer;
  if (!features) throw new Error(JSON.stringify(answer));
  if (answer.none) console.log(`${from}: ${answer.none}`);
  for (const area of features) {
    const all = area.geometry.coordinates.flat(2);
    const [west, east] = [Math.min(...all.map((p) => p[0])), Math.max(...all.map((p) => p[0]))];
    const [south, north] = [Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[1]))];
    const near = ([x, y]: P) =>
      [0, 1, 2, 3, 4, 5, 6, 7].some((k) =>
        isIn(
          [x + 0.02 * Math.cos((k * Math.PI) / 4), y + 0.013 * Math.sin((k * Math.PI) / 4)],
          area,
        ),
      );
    const sample = async (inside: boolean) => {
      const out: P[] = [];
      for (let tries = 0; out.length < N && tries < 200_000; tries++) {
        const p: P = [west + random() * (east - west), south + random() * (north - south)];
        if (isIn(p, area) !== inside || (!inside && !near(p))) continue;
        const s = await street(p);
        if (s && isIn(s, area) === inside) out.push(s);
      }
      return out;
    };
    const times = async (points: P[]) => {
      const out: number[] = [];
      const next = points.values();
      const work = async () => {
        for (const p of next) out.push(await quickest(from, p));
      };
      await Promise.all([work(), work(), work()]);
      return out;
    };
    const max = area.properties.contour;
    const [inside, outside] = [await times(await sample(true)), await times(await sample(false))];
    const late = inside.map((m) => m - max).filter((m) => m > SLACK_MIN);
    const missed = outside.filter((m) => m <= max - SLACK_MIN);
    const share = (n: number, of: number) => `${Math.round((100 * n) / of)} %`;
    console.log(
      `${from} ${max} min: inside ${inside.length}, too slow ${share(late.length, inside.length)}` +
        ` (by over 10 min ${share(late.filter((m) => m > 10).length, inside.length)});` +
        ` up to 1.5 km outside ${outside.length}, in time all the same ${share(missed.length, outside.length)}`,
    );
  }
}
