/**
 * How much work a question is in a store of a whole country, in its biggest towns:
 *   TZ=Europe/Berlin node apps/ask/eval/scale.ts <store.sqlite> [<towns>]
 * CPU time, not the clock's; the first look at a town reads from the disk and isn't counted.
 */
import type { AskQuery, AskStop } from "@openwebmap/shared/ask";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { type Clock, Engine } from "../src/engine.ts";
import { Store } from "../src/store.ts";

const [file, most = "12"] = process.argv.slice(2);
if (!file) throw new Error("scale.ts <store.sqlite> [<towns>]");
const store = new Store(file);
const engine = new Engine(store);
const now = new Date(2027, 0, 12, 15, 0);
const clock: Clock = { now, holidays: () => ({ country: "de" }) };
const people = (tags: Record<string, string>) => Number(tags.population ?? 0) || 0;
const towns = store
  .find(["place=city", "place=town"], store.area)
  .sort((a, b) => people(b.tags) - people(a.tags))
  .slice(0, Number(most));

const EATING = ["restaurant", "cafe", "fast_food", "bar", "pub"].map((v) => `amenity=${v}`);
const stop = (find: string[], more: Partial<AskStop> = {}): AskStop => ({
  find,
  traits: [],
  nearby: [],
  ...more,
});
const evening = { day: "today", at: "19:00" } as const;
const QUESTIONS: Record<string, AskStop> = {
  "eating, dogs, open": stop(EATING, { traits: [{ id: "dogs" }], time: evening }),
  "vegan restaurant": stop(["amenity=restaurant"], { traits: [{ id: "vegan" }] }),
  "bench in the shade": stop(["amenity=bench"], { traits: [{ id: "shade" }] }),
  "playground by a café": stop(["leisure=playground"], {
    nearby: [{ find: ["amenity=cafe"], traits: [{ id: "changingTable" }], withinM: 300 }],
  }),
};
const query = (s: AskStop): AskQuery => ({
  stops: [s],
  where: { kind: "map" },
  notUnderstood: [],
});
const rows: Array<[what: string, looked: number, ms: number]> = [];
function measure(what: string, request: Parameters<Engine["answer"]>[0]) {
  engine.answer(request, clock);
  const from = process.cpuUsage();
  const answer = engine.answer(request, clock);
  const { user, system } = process.cpuUsage(from);
  rows.push([what, answer.stops[0]?.looked ?? 0, (user + system) / 1000]);
}
const print = (title: string) => {
  console.log(`\n${title}`);
  for (const [what, looked, ms] of rows.splice(0))
    console.log(`${what.padEnd(42)}${String(looked).padStart(8)}${ms.toFixed(0).padStart(8)} ms`);
};

console.log(JSON.stringify(store.counts()));
for (const { tags, lon, lat } of towns) {
  for (const [what, s] of Object.entries(QUESTIONS))
    measure(what, { query: query(s), around: [lon, lat] });
  print(`${tags.name} (${people(tags)})`);
}
// from the biggest town to each of the others, and what lies around all of them
const [from, ...others] = towns;
if (from) {
  for (const to of others.slice(0, 4)) {
    const line = Array.from({ length: 4000 }, (_, i): [number, number] => [
      from.lon + ((to.lon - from.lon) * i) / 4000 + Math.sin(i / 40) / 200,
      from.lat + ((to.lat - from.lat) * i) / 4000,
    ]);
    for (const [what, s] of Object.entries(QUESTIONS))
      measure(`${what}, ${from.tags.name}–${to.tags.name}`.slice(0, 41), {
        query: query(s),
        around: [from.lon, from.lat],
        route: { polyline: encodePolyline(line, 6), withinM: 1000 },
      });
  }
  const stops = towns.flatMap(({ lon, lat }) =>
    Array.from({ length: 80 }, (_, i): [number, number, number] => [
      lon + Math.sin(i) * 0.002 * i,
      lat + Math.cos(i) * 0.0013 * i,
      1200,
    ]),
  );
  for (const [what, s] of Object.entries(QUESTIONS))
    measure(what, { query: query(s), around: [from.lon, from.lat], reach: { stops } });
  print("along a way, and around the stops of a train area");
}
