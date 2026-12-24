/**
 * Measures only the reading of questions, against the queries a person wrote:
 *   node apps/ask/eval/parse.ts <questions.json> <store.sqlite> [<readings.json>] [--ids]
 * Without readings: our rules. With them ({id: AskQuery | null}): a language model's, and what
 * the two do together (the model only where the rules give up). `--ids` names the entries that
 * went wrong, without their words, so a blind set stays blind.
 */
import { readFileSync } from "node:fs";
import type { AskQuery } from "@openwebmap/shared/ask";
import { parseRules } from "../src/parse/rules.ts";
import { readQuery } from "../src/query.ts";
import { Store } from "../src/store.ts";
import { sameQuery } from "./same.ts";

interface Entry {
  id: string;
  lang: string;
  question: string;
  previous?: AskQuery;
  query: AskQuery | null;
  alternatives?: AskQuery[];
}
/** `undefined`: says itself that it doesn't understand. */
type Read = (e: Entry) => AskQuery | null | undefined;

const args = process.argv.slice(2);
const [questions, store, readings] = args.filter((a) => !a.startsWith("--"));
if (!questions || !store) {
  console.error("parse.ts <questions.json> <store.sqlite> [<readings.json>] [--ids]");
  process.exit(2);
}
const entries = JSON.parse(readFileSync(questions, "utf8")) as Entry[];
const dishes = new Store(store).dishWords();
const lexicon = { isDish: (w: string) => dishes.has(w) };

const rules: Read = (e) => {
  const { query, left } = parseRules(e.question, e.previous, lexicon);
  return left.length ? undefined : query;
};

function measure(name: string, read: Read) {
  const right: string[] = [];
  /** The dangerous ones: a query that says something else than the question. */
  const wrong: string[] = [];
  const open: string[] = [];
  for (const e of entries) {
    const got = read(e);
    if (got === undefined) open.push(e.id);
    else if (e.query === null || got === null) (e.query === got ? right : wrong).push(e.id);
    else
      ([e.query, ...(e.alternatives ?? [])].some((g) => sameQuery(got, g)) ? right : wrong).push(
        e.id,
      );
  }
  console.log(
    `${name}: ${right.length} right, ${wrong.length} wrong, ${open.length} not understood, of ${entries.length}`,
  );
  if (args.includes("--ids")) console.log(`  wrong: ${wrong.join(" ")}\n  open: ${open.join(" ")}`);
}

measure("rules", rules);
if (readings) {
  const recorded = JSON.parse(readFileSync(readings, "utf8")) as Record<string, unknown>;
  const model: Read = (e) => {
    const r = recorded[e.id] as AskQuery | null | undefined;
    if (!r?.stops?.length) return r === undefined ? undefined : null;
    return readQuery(r);
  };
  measure("model", model);
  measure("rules, then model", (e) => rules(e) ?? model(e));
}
