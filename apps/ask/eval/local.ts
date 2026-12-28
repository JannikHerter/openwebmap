/**
 * Has a small open model read questions and writes down what it said, for parse.ts and run.ts:
 *   llama-server -m model.gguf -c 8192 --port 8099
 *   node apps/ask/eval/local.ts <http://localhost:8099> <model's name> <questions.json> <readings.json>
 * Free: nothing leaves the machine. Run again, it goes on where it stopped.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { AskQuery } from "@openwebmap/shared/ask";
import { LocalModel } from "../src/model/local.ts";

const [url, name, questions, out] = process.argv.slice(2);
if (!url || !name || !questions || !out) {
  console.error("local.ts <url> <model> <questions.json> <readings.json>");
  process.exit(2);
}
const entries = JSON.parse(readFileSync(questions, "utf8")) as Array<{
  id: string;
  question: string;
  previous?: AskQuery;
}>;
const readings: Record<string, AskQuery | null> = existsSync(out)
  ? JSON.parse(readFileSync(out, "utf8"))
  : {};
const model = new LocalModel({ url, name });
const times: number[] = [];
const failed: Record<string, number> = {};
const tokens = { input: 0, cached: 0, output: 0 };
for (const e of entries) {
  if (e.id in readings) continue;
  const start = Date.now();
  const reading = await model.read(e.question, e.previous);
  times.push(Date.now() - start);
  if ("failed" in reading) failed[reading.failed] = (failed[reading.failed] ?? 0) + 1;
  else readings[e.id] = reading.query;
  for (const k of ["input", "cached", "output"] as const) tokens[k] += reading.tokens?.[k] ?? 0;
  writeFileSync(out, JSON.stringify(readings));
  if (times.length % 20 === 0) console.log(`${times.length} of ${entries.length}`);
}
times.sort((a, b) => a - b);
const at = (share: number) => Math.round((times[Math.floor(times.length * share)] ?? 0) / 100) / 10;
console.log(
  JSON.stringify({
    model: name,
    asked: times.length,
    failed,
    tokens,
    s: { median: at(0.5), p90: at(0.9) },
  }),
);
