/**
 * Reads websites politely and keeps their text for the extraction:
 *   ASK_USER_AGENT="<name/version (contact)>" node apps/ask/scripts/crawl.ts <sites.txt> <out.jsonl>
 * One address per line. Sites already in <out.jsonl> are skipped, so a stopped run goes on where
 * it was. Hosts run side by side, but one host and one server never see two requests at once.
 *
 * <out.jsonl> holds the pages' text: read the facts out of it, then delete it
 * (docs/research/2026-12-website-facts-law.md: once extracted, after 30 days at most).
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { crawlSite, type Site } from "../src/crawl/site.ts";
import { Turns } from "../src/crawl/turns.ts";

const [list, out] = process.argv.slice(2);
const userAgent = process.env.ASK_USER_AGENT;
if (!list || !out || !userAgent) {
  console.error('ASK_USER_AGENT="<name/version (contact)>" crawl.ts <sites.txt> <out.jsonl>');
  process.exit(2);
}
const bot = (userAgent.split("/")[0] ?? "").toLowerCase();

const pdfText = (body: Uint8Array) =>
  new Promise<string>((resolve) => {
    // poppler in a process of its own: a broken PDF can only fail itself. Its default order
    // follows the columns (-layout puts two columns of a menu on one line)
    const p = spawn("pdftotext", ["-l", "20", "-", "-"], {
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 15_000,
    });
    const chunks: Buffer[] = [];
    p.stdout.on("data", (c: Buffer) => chunks.push(c));
    p.on("close", () => resolve(Buffer.concat(chunks).toString("utf8").slice(0, 200_000)));
    p.on("error", () => resolve(""));
    p.stdin.on("error", () => {});
    p.stdin.end(body);
  });

const lines = (file: string) =>
  readFileSync(file, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
const done = new Set<string>();
if (existsSync(out)) {
  // (a run that was cut off left half a line: that site is read again)
  for (const line of lines(out))
    try {
      done.add((JSON.parse(line) as Site).start);
    } catch {}
  if (!readFileSync(out, "utf8").endsWith("\n")) appendFileSync(out, "\n");
}
const queue = [...new Set(lines(list))].filter((l) => !done.has(l)).reverse();
const turns = new Turns({ hostMs: 5000, serverMs: 1000 });
const counts: Record<string, number> = {};
await Promise.all(
  Array.from({ length: Number(process.env.ASK_PARALLEL ?? 32) }, async () => {
    for (let start = queue.pop(); start; start = queue.pop()) {
      const site = await crawlSite(start, { userAgent, bot, pdfText, turns });
      counts[site.outcome] = (counts[site.outcome] ?? 0) + 1;
      appendFileSync(out, `${JSON.stringify(site)}\n`);
    }
  }),
);
console.log(JSON.stringify(counts));
