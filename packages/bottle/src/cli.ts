import { FAULTS } from "./faults.ts";
import { fromDiff } from "./patch.ts";
import { day } from "./world/world.ts";

/**
 * `bottle <seed>` lives through a day, `bottle <from>-<to>` through many, one line each.
 * `--log` prints what the services log, `--plan` what happens, `--checks` how often each rule was
 * put to the test. `--fault=<name>` plants a made-up fault, `--patch=<file>` applies a diff to the
 * services first, `--until-found` stops at the first bad day.
 */
const [which = "1", ...flags] = process.argv.slice(2);
const value = (name: string) =>
  flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);
const fault = value("fault");
const diff = value("patch");
const patch = diff ? fromDiff(diff) : fault ? FAULTS[fault]?.() : undefined;
if (fault && !patch) throw new Error(`faults: ${Object.keys(FAULTS).join(", ")}`);

const [from, to = from] = which.split("-").map(Number) as [number, number?];
const seconds = (since: NodeJS.CpuUsage) => {
  const { user, system } = process.cpuUsage(since);
  return ((user + system) / 1e6).toFixed(1);
};
let bad = 0;
for (let seed = from; seed <= (to as number); seed++) {
  const log = flags.includes("--log") && ((line: string) => console.log(line));
  const cpu = process.cpuUsage();
  const result = await day(seed, { ...(log && { print: log }), ...(patch && { patch }) });
  const { violations, ms, events, fingerprint, plan, checks } = result;
  console.log(
    `day ${seed}: ${violations.length} violations, ${plan.items.length} items, ${events} events, ${(ms / 1000).toFixed(1)} s (${seconds(cpu)} s CPU), ${fingerprint}`,
  );
  for (const { rule, at, what } of violations)
    console.log(`  ✗ ${new Date(at).toISOString()} ${rule}: ${what.slice(0, 600)}`);
  if (flags.includes("--checks")) console.log(checks);
  if (flags.includes("--plan")) console.log(JSON.stringify(plan.items, null, 1));
  if (violations.length) bad++;
  if (violations.length && flags.includes("--until-found")) break;
}
process.exitCode = bad ? 1 : 0;
