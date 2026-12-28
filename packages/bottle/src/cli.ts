import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FAULTS } from "./faults.ts";
import { fromDiff } from "./patch.ts";
import { shrink } from "./shrink.ts";
import { CACHE } from "./sim/bundle.ts";
import type { Plan } from "./world/plan.ts";
import { day } from "./world/world.ts";

/**
 * `bottle <seed>` lives through a day, `bottle <from>-<to>` through many, one line each.
 * `--log` prints what the services log, `--plan` what happens, `--checks` how often each rule was
 * put to the test. `--fault=<name>` plants a made-up fault, `--patch=<file>` applies a diff to the
 * services first, `--until-found` stops at the first day that is
 * bad because of it.
 * `--truth=<file>` adds what the app promised and what was true, in the format of apps/truth.
 * `--shrink` makes each bad day small (for its first broken rule or `--rule=<name>`) and writes it to `.cache/day-<seed>.json`;
 * `--day=<file>` lives through such a file, `--times=<n>` often, and compares the fingerprints.
 */
const flags = process.argv.slice(2);
const which = flags.find((f) => !f.startsWith("--")) ?? "1";
const value = (name: string) =>
  flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);
const fault = value("fault");
const diff = value("patch");
const patch = diff ? fromDiff(diff) : fault ? FAULTS[fault]?.() : undefined;
if (fault && !patch) throw new Error(`faults: ${Object.keys(FAULTS).join(", ")}`);

const [from, to = from] = which.split("-").map(Number) as [number, number];
const seconds = (since: NodeJS.CpuUsage) => {
  const { user, system } = process.cpuUsage(since);
  return ((user + system) / 1e6).toFixed(1);
};
let bad = 0;

const file = value("day");
if (file) {
  const plan = JSON.parse(readFileSync(file, "utf8")) as Plan;
  const prints = new Map<string, number>();
  const times = Number(value("times") ?? 1);
  const print = flags.includes("--log") && ((line: string) => console.log(line));
  for (let i = 0; i < times; i++) {
    const { violations, fingerprint, ms } = await day(plan.seed, {
      plan,
      ...(patch && { patch }),
      ...(print && { print }),
    });
    const outcome = `${fingerprint} ${violations.map((v) => v.rule).join(", ") || "good"}`;
    prints.set(outcome, (prints.get(outcome) ?? 0) + 1);
    if (i) continue;
    console.log(`${plan.hours.toFixed(1)} h in ${(ms / 1000).toFixed(1)} s`);
    for (const { rule, at, what } of violations)
      console.log(`  ✗ ${new Date(at).toISOString()} ${rule}: ${what.slice(0, 1000)}`);
  }
  for (const [outcome, n] of prints) console.log(`${n} × ${outcome}`);
  process.exit(prints.size === 1 ? 0 : 1);
}
// Node 24 never frees a `vm.SourceTextModule` and what it reaches, about 60 MB a day of ours: many
// days run in several processes, one after the other
const BLOCK = 10;
if (to - from >= BLOCK) {
  let failed = false;
  for (let first = from; first <= to; first += BLOCK) {
    const days = `${first}-${Math.min(to, first + BLOCK - 1)}`;
    const args = [
      ...process.execArgv,
      process.argv[1] as string,
      days,
      ...flags.filter((f) => f !== which),
    ];
    const { status } = spawnSync(process.execPath, args, { stdio: "inherit" });
    failed ||= status !== 0;
    if (status && flags.includes("--until-found")) break;
  }
  process.exit(failed ? 1 : 0);
}
for (let seed = from; seed <= to; seed++) {
  const log = flags.includes("--log") && ((line: string) => console.log(line));
  const cpu = process.cpuUsage();
  const result = await day(seed, { ...(log && { print: log }), ...(patch && { patch }) });
  const { violations, ms, events, fingerprint, plan, checks } = result;
  console.log(
    `day ${seed}: ${violations.length} violations, ${plan.items.length} items, ${events} events, ${(ms / 1000).toFixed(1)} s (${seconds(cpu)} s CPU), ${fingerprint}`,
  );
  for (const { rule, at, what } of violations)
    console.log(`  ✗ ${new Date(at).toISOString()} ${rule}: ${what.slice(0, 1000)}`);
  const truth = value("truth");
  if (truth)
    for (const check of result.judged) {
      const features = { ...check.features, fault: fault ?? "none" };
      appendFileSync(truth, `${JSON.stringify({ ...check, features })}\n`);
    }
  if (flags.includes("--checks")) console.log(checks);
  if (flags.includes("--plan")) console.log(JSON.stringify(plan.items, null, 1));
  // what is wrong on this day without the patch too doesn't count as found
  const usual = patch && violations.length ? (await day(seed)).violations.map((v) => v.rule) : [];
  const news = new Set(violations.map((v) => v.rule).filter((rule) => !usual.includes(rule)));
  if (usual.length) console.log(`  without the patch too: ${[...new Set(usual)].join(", ")}`);
  if (patch && news.size) console.log(`  FOUND by ${[...news].join(", ")}`);
  if (patch ? news.size : violations.length) bad++;
  const wanted = value("rule");
  const rule = violations.find(
    (v) => (!patch || news.has(v.rule)) && (!wanted || v.rule === wanted),
  )?.rule;
  if (wanted && !rule && flags.includes("--shrink")) {
    const breaks = violations.some((v) => v.rule === wanted);
    console.log(
      `  not shrunk: ${wanted} ${breaks ? "breaks without the patch too" : `holds on this day${patch ? " with the patch" : ""}`}`,
    );
  }
  if (rule && flags.includes("--shrink")) {
    const small = await shrink(result, rule, { ...(patch && { patch }) }, (l) =>
      console.log(`    ${l}`),
    );
    const to = join(CACHE, `day-${seed}.json`);
    writeFileSync(to, JSON.stringify(small.plan, null, 1));
    const what = small.result.violations.find((v) => v.rule === rule)?.what;
    console.log(
      `  smallest after ${small.tries} tries: ${small.plan.hours.toFixed(1)} h, ${small.plan.items.map((i) => i.kind).join(", ") || "nothing special"}: ${what}\n  ${to}`,
    );
  }
  if ((patch ? news.size : violations.length) && flags.includes("--until-found")) break;
}
process.exitCode = bad ? 1 : 0;
