// Do trucks get by with fewer roads with lower bounds of their own (ADR 0023)?
//
//   node scripts/ci/truck-bounds.ts <Valhalla's URL> <URL of one without truck.bounds> <lat,lon> <lat,lon> …
//
// The second router falls back to the file that cars and trucks share. Both must find
// equally good routes, and the first must look at fewer roads for them. Counted, so the machine's speed
// doesn't matter. CI runs it on Luxembourg (.github/workflows/dev-routing.yml).
import { roadPieces } from "./expansion.ts";

const [own, shared, ...ends] = process.argv.slice(2);
if (!own || !shared || ends.length < 2 || ends.length % 2)
  throw new Error("usage: truck-bounds.ts <url> <url without truck.bounds> <lat,lon> <lat,lon> …");
const places = ends.map((s) => {
  const [lat, lon] = s.split(",").map(Number);
  return { lat, lon };
});

async function truck(url: string, locations: object[]): Promise<{ cost: number; pieces: number }> {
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

// (of 78 trips across Europe one looked at no fewer roads: so the sum of a few counts)
let [ownPieces, sharedPieces] = [0, 0];
for (let i = 0; i < places.length; i += 2) {
  const trip = places.slice(i, i + 2);
  const [a, b] = [await truck(own, trip), await truck(shared, trip)];
  console.log(`own: cost ${a.cost}, ${a.pieces} road pieces; shared: ${b.cost}, ${b.pieces}`);
  // (a search can end a little beside the best route: with the shared file up to 1.3 % in those trips)
  if (Math.abs(a.cost / b.cost - 1) > 0.02) throw new Error("the routes differ");
  ownPieces += a.pieces;
  sharedPieces += b.pieces;
}
if (ownPieces >= sharedPieces) throw new Error("no fewer roads: are the trucks' bounds in use?");
