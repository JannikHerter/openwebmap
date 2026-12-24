import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { routingQuestions } from "./routing/questions.ts";
import { osmPbf } from "./world/osm.ts";

/**
 * `node packages/bottle/src/routing-questions.ts <seed> <folder>`: a country as OSM data and
 * routing questions on it with their true answers (README, "Routing questions").
 */
const [seed, folder] = process.argv.slice(2);
if (!seed || !folder) throw new Error("routing-questions.ts <seed> <folder>");
const { roads, questions } = routingQuestions(Number(seed));
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, "country.osm.pbf"), osmPbf(roads));
const lines = questions.map((q) => `${JSON.stringify(q)}\n`);
writeFileSync(join(folder, "questions.jsonl"), lines.join(""));
const kinds = new Map<string, number>();
for (const { kind } of questions) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
for (const [kind, n] of kinds) console.log(`${n} ${kind}`);
console.log(`${questions.length} questions, ${roads.restrictions?.length} turn restrictions`);
