// Do trucks get by with fewer roads with lower bounds of their own (ADR 0023)?
//
//   node scripts/ci/truck-bounds.ts <Valhalla's URL> <URL of one without truck.bounds> <lat,lon> <lat,lon>
//
// The second router falls back to the file that cars and trucks share. Both must find an equally
// good route, and the first must look at fewer roads for it. Counted, so the machine's speed
// doesn't matter. CI runs it on Luxembourg (.github/workflows/dev-routing.yml).
import { roadPieces } from "./expansion.ts";

const [own, shared, ...ends] = process.argv.slice(2);
if (!own || !shared || ends.length !== 2)
  throw new Error("usage: truck-bounds.ts <url> <url without truck.bounds> <lat,lon> <lat,lon>");
const locations = ends.map((s) => {
  const [lat, lon] = s.split(",").map(Number);
  return { lat, lon };
});

async function truck(url: string): Promise<{ cost: number; pieces: number }> {
  const ask = (path: string, extra: object) =>
    fetch(`${url}${path}`, {
      method: "POST",
      body: JSON.stringify({ locations, costing: "truck", ...extra }),
    });
  const route = (await (await ask("/route", {})).json()) as {
    trip?: { summary: { cost: number } };
  };
  if (!route.trip) throw new Error(`no route from ${url}: ${JSON.stringify(route).slice(0, 200)}`);
  return {
    cost: route.trip.summary.cost,
    pieces: await roadPieces(await ask("/expansion", { action: "route" })),
  };
}

const [a, b] = [await truck(own), await truck(shared)];
console.log(`own bounds: cost ${a.cost}, ${a.pieces} road pieces; shared: ${b.cost}, ${b.pieces}`);
// (a search that looks at less can end a little beside the best route: up to 1.3 % in 78 trips)
if (Math.abs(a.cost / b.cost - 1) > 0.02) throw new Error("the routes differ");
if (a.pieces >= b.pieces) throw new Error("no fewer roads: are the trucks' bounds in use?");
