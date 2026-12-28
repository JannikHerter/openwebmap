/**
 * Asks real language models, once, and writes down what they said, so that everything after it
 * can be measured without them. The only script here that costs money: `--usd` is a hard limit,
 * booked before each request (src/model/budget.ts). Run again, it goes on where it stopped.
 *   node apps/ask/eval/model.ts questions --out=<dir> --usd=<n> [--key-file=<file>] \
 *     [--models=claude-haiku-5-5,…] <questions.json> …
 *   node apps/ask/eval/model.ts pages --out=<dir> --usd=<n> [--key-file=<file>] <crawl.jsonl> [<sites.txt>]
 * Without a key file it uses the sign-in of `ant auth login`.
 * Questions go out as in the service: without addresses, numbers and links, and of the question
 * before only its outline (src/model/redact.ts). `said` is the reply as it came, with the marks.
 * `--base-url` is for a stand-in server in a trial run.
 */
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import type { AskQuery } from "@openwebmap/shared/ask";
import { jobsOf, type PageReading, together } from "../scripts/page-reading.ts";
import type { Doc, Site } from "../src/crawl/site.ts";
import { Budget } from "../src/model/budget.ts";
import { Caller, Claude, messagesFor } from "../src/model/claude.ts";
import type { Spent } from "../src/model/reader.ts";
import { outline, redact, restore } from "../src/model/redact.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    usd: { type: "string" },
    "key-file": { type: "string" },
    "base-url": { type: "string" },
    models: { type: "string", default: "claude-haiku-5-5,claude-sonnet-5-6,claude-opus-5-6" },
    "at-once": { type: "string", default: "6" },
  },
});
const [what, ...files] = positionals;
const { out, usd } = values;
if (!out || !(Number(usd) > 0) || !files[0] || (what !== "questions" && what !== "pages")) {
  console.error("model.ts questions|pages --out=<dir> --usd=<n> [--key-file=<file>] <files …>");
  process.exit(2);
}
const keyFile = values["key-file"];
const key = keyFile ? readFileSync(keyFile, "utf8").trim() : undefined;
if (key === "") {
  console.error("the key file is empty");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const messages = messagesFor(key, values["base-url"]);
const atOnce = Number(values["at-once"]);
// (its "day" never ends: the limit is for the whole test)
const budget = new Budget(`${out}/budget-${what}.json`, Number(usd), () => new Date(0));

interface Line {
  id: string;
  failed?: string;
  cost?: number;
  tokens?: Spent["tokens"];
  ms?: number;
}
const linesOf = (file: string): Line[] =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Line)
    : [];

class Stop extends Error {}
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** One request within the budget; "too many" and "overloaded" are asked again, they are free. */
async function paid<T extends Spent & object>(most: number, ask: () => Promise<T>): Promise<T> {
  for (let wait = 5000; ; wait = Math.min(wait * 2, 60_000)) {
    const settle = budget.book(most);
    if (!settle) throw new Stop(`the limit of $${usd} is reached`);
    const reply = await ask();
    settle(reply.cost ?? most);
    const failed = "failed" in reply ? String(reply.failed) : "";
    if (/^HTTP (400|401|403|404)/.test(failed)) throw new Stop(failed);
    if (!/^HTTP (429|5\d\d)/.test(failed)) return reply;
    await pause(wait);
  }
}
async function all<T>(items: T[], workers: number, work: (item: T) => Promise<void>) {
  const queue = items.values();
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (const item of queue) await work(item);
    }),
  );
}
const round = (n: number) => Math.round(n * 1e6) / 1e6;

interface Question {
  id: string;
  question: string;
  previous?: AskQuery;
}
async function questions() {
  const asked = files.flatMap((f) => JSON.parse(readFileSync(f, "utf8")) as Question[]);
  for (const model of values.models.split(",")) {
    const file = `${out}/questions-${model}.jsonl`;
    const done = new Set(linesOf(file).map((l) => l.id));
    const claude = new Claude({ model, messages });
    const open = asked.filter((q) => !done.has(q.id));
    const one = async (q: Question) => {
      const { text, taken } = redact(q.question);
      const before = q.previous && outline(q.previous, taken);
      let start = 0;
      const reply = await paid(claude.most(text, before), () => {
        start = performance.now();
        return claude.read(text, before);
      });
      const ms = Math.round(performance.now() - start);
      const said =
        "failed" in reply
          ? { failed: reply.failed }
          : { query: reply.query && restore(reply.query, taken), said: reply.query };
      const { cost, tokens } = reply;
      appendFileSync(file, `${JSON.stringify({ id: q.id, ...said, cost, tokens, ms })}\n`);
    };
    // the first alone: it writes the cache that the others read
    await all(open.slice(0, 1), 1, one);
    await all(open.slice(1), atOnce, one);
    const got = linesOf(file);
    const sum = (of: (l: Line) => number | undefined) => got.reduce((n, l) => n + (of(l) ?? 0), 0);
    const each = (of: (l: Line) => number | undefined) => Math.round(sum(of) / got.length);
    const ms = got.map((l) => l.ms ?? 0).sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        model,
        questions: got.length,
        failed: got.filter((l) => l.failed).length,
        usd: round(sum((l) => l.cost)),
        usdEach: round(sum((l) => l.cost) / got.length),
        tokensEach: {
          input: each((l) => l.tokens?.input),
          cached: each((l) => l.tokens?.cached),
          output: each((l) => l.tokens?.output),
        },
        ms: { median: ms[ms.length >> 1], p90: ms[Math.floor(ms.length * 0.9)] },
      }),
    );
  }
}

async function pages() {
  const [crawl = "", sites] = files;
  const wanted = sites && new Set(readFileSync(sites, "utf8").split("\n").filter(Boolean));
  const file = `${out}/pages.jsonl`;
  const done = new Set(linesOf(file).map((l) => l.id));
  const caller = new Caller({ model: "claude-haiku-5-5", messages });
  const docs = new Map<string, Doc>();
  for await (const line of createInterface({ input: createReadStream(crawl, "utf8") })) {
    const site = JSON.parse(line) as Site;
    if (site.outcome !== "ok" || (wanted && !wanted.has(site.start))) continue;
    for (const d of site.docs) if (!done.has(d.sha256)) docs.set(d.sha256, d);
  }
  console.log(`${docs.size} pages to read, ${done.size} read before`);
  let count = 0;
  await all([...docs.values()], atOnce, async (doc) => {
    const read: PageReading[] = [];
    let cost = 0;
    let failed: string | undefined;
    for (const job of jobsOf(doc)) {
      const reply = await paid(caller.most(job), () => caller.call(job));
      cost += reply.cost ?? caller.most(job);
      if ("failed" in reply) failed = reply.failed;
      else read.push(reply.json as PageReading);
    }
    appendFileSync(
      file,
      `${JSON.stringify({
        id: doc.sha256,
        url: doc.url,
        ...(read.length ? { reading: together(read) } : {}),
        ...(failed ? { failed } : {}),
        cost: round(cost),
      })}\n`,
    );
    count++;
    if (count % 100 === 0) console.log(`${count} pages, $${round(budget.state.usd)}`);
  });
  const got = linesOf(file);
  console.log(
    JSON.stringify({
      pages: got.length,
      failed: got.filter((l) => l.failed).length,
      usd: round(got.reduce((n, l) => n + (l.cost ?? 0), 0)),
    }),
  );
}

try {
  await (what === "questions" ? questions() : pages());
} catch (err) {
  if (!(err instanceof Stop)) throw err;
  console.log(`stopped: ${err.message}`);
  process.exitCode = 1;
}
console.log(`spent: $${round(budget.state.usd)} of $${usd}`);
