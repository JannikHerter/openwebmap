/**
 * Measures the answers to eval/questions.json:
 *   TZ=Europe/Berlin node apps/ask/eval/run.ts <store.sqlite> [gold|rules|<queries.json>] [--show=<id>] [--misses]
 * gold: the engine alone, with the query a person wrote; rules: our word lists read the question;
 * a file: queries somebody else read ({id: AskQuery | null}, a language model's recorded answers).
 */
import { readFileSync } from "node:fs";
import type { AskAnswer, AskAnswerRequest, AskPlace, AskQuery } from "@openwebmap/shared/ask";
import { Engine } from "../src/engine.ts";
import { fold } from "../src/extract/match.ts";
import { kindsOf } from "../src/places.ts";
import { Store } from "../src/store.ts";
import { sameQuery } from "./same.ts";

interface Listed {
  id: string;
  name: string | null;
  why?: string;
}
interface Expected {
  good: Listed[];
  complete?: boolean;
  bad: Listed[];
  unsure?: Listed[];
  none?: boolean;
}
export interface Question {
  id: string;
  lang: string;
  question: string;
  previous?: AskQuery;
  query: AskQuery | null;
  alternatives?: AskQuery[];
  modelNeeded?: boolean;
  answers?: Expected & { stops?: Expected[] };
}

const args = process.argv.slice(2);
const [file, mode = "gold"] = args.filter((a) => !a.startsWith("--"));
const show = args.find((a) => a.startsWith("--show="))?.slice(7);
const misses = args.includes("--misses");
if (!file) {
  console.error("run.ts <store.sqlite> [gold|rules|<queries.json>] [--show=<id>] [--misses]");
  process.exit(2);
}
const questions = JSON.parse(
  readFileSync(new URL("./questions.json", import.meta.url), "utf8"),
) as Question[];

const store = new Store(file);
const read = await (async (): Promise<(q: Question) => AskQuery | null | undefined> => {
  if (mode === "gold") return (q) => q.query;
  if (mode === "rules") {
    const { parseRules } = await import("../src/parse/rules.ts");
    const dishes = store.dishWords();
    const all = new Map<string, AskQuery | undefined>();
    for (const q of questions) {
      const { query, left } = parseRules(q.question, q.previous, { isDish: (w) => dishes.has(w) });
      if (left.length && misses)
        console.log(`${q.id}: "${q.question}" not understood: ${left.join(" | ")}`);
      all.set(q.id, left.length ? undefined : query);
    }
    return (q) => all.get(q.id);
  }
  const recorded = JSON.parse(readFileSync(mode, "utf8")) as Record<string, AskQuery | null>;
  return (q) => recorded[q.id];
})();

const around: [number, number] = [9.9916, 48.3984];
const engine = new Engine(store);
const clock = {
  now: new Date(2027, 0, 12, 15, 0),
  holidays: () => ({ country: "de", state: "DE-BW" }),
};
/** What the app finds out on the device: where the places of a question are, and the way. */
const WHERE = JSON.parse(readFileSync(new URL("./where.json", import.meta.url), "utf8")) as Record<
  string,
  { around: [number, number]; radiusM: number } | { route: string; withinM: number }
>;
function whereOf(query: AskQuery): Omit<AskAnswerRequest, "query"> {
  const { where } = query;
  const text = where.kind === "place" ? where.text : where.kind === "route" ? where.to : "";
  const known = Object.entries(WHERE).find(([k]) => fold(text).includes(fold(k)))?.[1];
  if (known && "route" in known)
    return { around, route: { polyline: known.route, withinM: known.withinM } };
  return known ?? { around, radiusM: 3000 };
}

function whyNot(id: string, q: Question, stop: number): string {
  const place = store.byRef(id);
  const wanted = read(q)?.stops[stop];
  if (!place) return "not in the store";
  if (!wanted) return "not read";
  const failed = engine.checks(place, wanted, clock).filter((c) => c.verdict !== "yes");
  if (!failed.length) return `it is a ${kindsOf(place.tags).join(" ")}`;
  return failed
    .map(
      (c) =>
        `${c.wish.type === "trait" ? c.wish.id : c.wish.type} ${c.verdict} «${c.evidence?.quote ?? ""}» ${c.detail?.hours ?? ""}`,
    )
    .join("; ");
}
const TOP = 10;

const sum = {
  questions: 0,
  read: 0,
  withGood: 0,
  goodFirst: 0,
  goodInTop: 0,
  recall: [] as number[],
  wrongShown: 0,
  none: 0,
  noneRight: 0,
  unrelated: 0,
  unrelatedRight: 0,
};
const lines: string[] = [];

for (const q of questions) {
  const query = read(q);
  if (q.query === null) {
    sum.unrelated++;
    if (!query?.stops.length) sum.unrelatedRight++;
    else lines.push(`${q.id}: unrelated, but read as ${JSON.stringify(query.stops)}`);
    continue;
  }
  sum.questions++;
  const right = !!query && [q.query, ...(q.alternatives ?? [])].some((g) => sameQuery(query, g));
  if (right) sum.read++;
  let answer: AskAnswer | undefined;
  if (query?.stops.length) answer = engine.answer({ query, ...whereOf(query), limit: 50 }, clock);
  const expected = q.answers?.stops ?? (q.answers ? [q.answers] : []);
  const said: string[] = [];
  expected.forEach((e, i) => {
    const fits: AskPlace[] = answer?.stops[i]?.fits ?? [];
    const good = new Set(e.good.map((g) => g.id));
    const wrong = fits.filter((p) => e.bad.some((b) => b.id === p.id));
    sum.wrongShown += wrong.length;
    for (const p of wrong)
      said.push(`WRONG ${p.name ?? p.id}: ${e.bad.find((b) => b.id === p.id)?.why ?? ""}`);
    if (!good.size) {
      if (!e.none) return;
      sum.none++;
      if (!fits.length) sum.noneRight++;
      else said.push(`should find nothing, shows ${fits.map((p) => p.name ?? p.id).join(", ")}`);
      return;
    }
    sum.withGood++;
    if (fits[0] && good.has(fits[0].id)) sum.goodFirst++;
    if (fits.slice(0, TOP).some((p) => good.has(p.id))) sum.goodInTop++;
    const found = e.good.filter((g) => fits.some((p) => p.id === g.id));
    sum.recall.push(found.length / Math.min(good.size, 50));
    const missing = e.good.filter((g) => !found.includes(g));
    if (missing.length)
      said.push(
        `${found.length}/${good.size} good, missing ${missing
          .slice(0, 6)
          .map((g) => `${g.name ?? ""} (${g.id}: ${whyNot(g.id, q, i)})`)
          .join(",\n   ")}`,
      );
  });
  if (mode !== "gold" && query && !right)
    said.unshift(`"${q.question}" read as ${JSON.stringify(query)} not ${JSON.stringify(q.query)}`);
  if (query && said.length) lines.push(`${q.id}: ${said.join(" | ")}`);
  if (show === q.id) {
    console.log(q.question, "\nread:", JSON.stringify(query), "\ngold:", JSON.stringify(q.query));
    for (const s of answer?.stops ?? [])
      for (const p of [
        ...s.fits.slice(0, 8),
        { name: "— closest —", checks: [] },
        ...s.closest.slice(0, 5),
      ])
        console.log(
          " ",
          p.name,
          "id" in p ? `${p.id} ${p.distanceM} m` : "",
          p.checks
            .map(
              (c) =>
                `${c.wish.type === "trait" ? c.wish.id : c.wish.type}=${c.verdict} ${c.evidence?.source ?? ""} «${c.evidence?.quote ?? ""}» ${JSON.stringify(c.detail ?? {})}`,
            )
            .join("; "),
        );
  }
}
if (misses) console.log(lines.join("\n"));
const mean = (l: number[]) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : 0);
console.log(JSON.stringify({ mode, ...sum, recall: Number(mean(sum.recall).toFixed(3)) }));
