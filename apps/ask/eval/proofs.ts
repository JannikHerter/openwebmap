/**
 * Lists the proofs that people see: every website fact behind a "yes" in the first answers to
 * eval/questions.json, once each, to be judged by reading:
 *   TZ=Europe/Berlin node apps/ask/eval/proofs.ts <store.sqlite> [<how many places per answer>]
 * An answer can name the right place for a wrong reason. run.ts doesn't see that, this does.
 */
import { readFileSync } from "node:fs";
import type { AskCheck, AskQuery } from "@openwebmap/shared/ask";
import { Engine } from "../src/engine.ts";
import { Store } from "../src/store.ts";

const [file, top = "5"] = process.argv.slice(2);
if (!file) {
  console.error("proofs.ts <store.sqlite> [<places per answer>]");
  process.exit(2);
}
const questions = JSON.parse(
  readFileSync(new URL("./questions.json", import.meta.url), "utf8"),
) as Array<{ id: string; query: AskQuery | null }>;
const engine = new Engine(new Store(file));
const clock = {
  now: new Date(2027, 0, 12, 15, 0),
  holidays: () => ({ country: "de", state: "DE-BW" }),
};
const wish = ({ wish: w }: AskCheck) =>
  w.type === "trait"
    ? w.id
    : w.type === "price"
      ? `${w.price.of} ≤ ${w.price.max}`
      : w.type === "dish"
        ? `dish ${w.dish[0]}`
        : w.type === "open" || w.type === "kitchen"
          ? `${w.type} ${w.time.day} ${w.time.at ?? ""}`
          : w.type;

const shown = new Map<string, string>();
for (const { query } of questions) {
  if (!query) continue;
  const { stops } = engine.answer(
    { query, around: [9.9916, 48.3984], radiusM: 5000, limit: Number(top) },
    clock,
  );
  for (const p of stops.flatMap((s) => s.fits))
    for (const c of p.checks)
      if (c.verdict === "yes" && c.evidence?.source === "website")
        shown.set(
          `${p.name}|${wish(c)}|${c.detail?.dish}`,
          `${p.name} | ${wish(c)} | ${c.detail?.hours ?? c.detail?.dish ?? ""} ${c.detail?.price ?? ""} | «${c.evidence.quote ?? ""}» | ${c.evidence.url}`,
        );
}
console.log([...shown.values()].join("\n"));
console.log(shown.size);
