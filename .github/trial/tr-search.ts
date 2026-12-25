// Trial: every fifth search of a mix is one in Türkiye, typed letter by letter as in the app.
// node tr-search.ts <mix> <questions.jsonl> <out>    questions: the geocoder eval's format (params.q, lon, lat)
import { readFileSync, writeFileSync } from "node:fs";
import { type Arrival, typing } from "../../scripts/bench/stack/requests.ts";

const [mixFile, questionsFile, out] = process.argv.slice(2) as [string, string, string];
const mix = JSON.parse(readFileSync(mixFile, "utf8")) as Record<string, Arrival[]>;
const questions = readFileSync(questionsFile, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l).params as { q: string; lon?: string; lat?: string });
// (a step through the list that visits every question once, and mixes its categories)
let step = Math.round(questions.length * 0.618) || 1;
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
while (gcd(step, questions.length) > 1) step++;
const turkish = questions.flatMap((_, i) => {
  const { q, lon, lat } = questions[(i * step) % questions.length] as (typeof questions)[number];
  // Ankara, if the question has no map position
  return typing(q, [Number(lon ?? 32.86), Number(lat ?? 39.93)]).map((a) => ({
    ...a,
    kind: "TR typing round",
    calls: a.calls.map((c) => ({ ...c, kind: "TR typing round" })),
  }));
});
const own = mix.search ?? [];
mix.search = own.flatMap((a, i) =>
  i % 4 === 3 ? [a, turkish[((i - 3) / 4) % turkish.length] as Arrival] : [a],
);
writeFileSync(out, JSON.stringify(mix));
const used = Math.min(Math.floor(own.length / 4), turkish.length);
console.log(
  `TR search: ${questions.length} questions, ${turkish.length} rounds, ${used} different ones used, of ${mix.search.length}`,
);
