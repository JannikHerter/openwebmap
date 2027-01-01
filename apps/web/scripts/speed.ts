/**
 * Is a build of the web app faster or slower than another one, and where? Counted, not timed:
 * the app runs in a real Chromium on a simulated clock, processor and network (speed/simulate.ts),
 * so a wait for a CPU doesn't count. One to three rounds.
 * docs/development.md#is-my-build-slower
 *
 *   pnpm --filter @openwebmap/web speed [<A> [<B>]] [options]
 *     A, B: a commit, or a folder with a build. Without them: where this branch left main,
 *     against this checkout with its uncommitted changes. Builds what isn't built yet.
 *     --only=load,search    some of load, jump, zoom, pan, search, click
 *     --desktop             a desktop on a fast connection (otherwise: a mid-range phone on a
 *                           mobile network)
 *     --rtt=<ms> --bps=<n>  another connection: ms to the first byte of an answer, bytes per second
 *                           (phone: 150 and 1250000, desktop: 30 and 12500000)
 *     --scenario=<file.ts>  a flow of your own instead, see speed/scenarios.ts:
 *                           export default async (s: Session) => { … }
 *     --rounds=<n>          always n rounds (1 to 3), otherwise as many as the answer takes
 *     --upstream=<url>      the backend whose answers are recorded (http://localhost:8080)
 *     --record              ask the backend again (a recording is kept for a day)
 *     --fresh               don't use kept results. With identical builds, check repeatability
 *     --json=<file>         the raw rounds of both builds
 *
 * Exits with 1 when B is slower, 0 when it isn't, 2 when it can't tell or something failed.
 * (`pnpm --filter` makes every one but 0 a 1: what it prints counts.)
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { cpus, hostname, release, setPriority } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { buildOf, cache, contentHash, mergeBase } from "./speed/builds.ts";
import { Recording, StaleRecording, sha } from "./speed/recording.ts";
import { report } from "./speed/report.ts";
import { type City, cityOf, MAX_ROUNDS, partOf, SCENARIOS, visit } from "./speed/scenarios.ts";
import { DEVICES, NetworkChanged, Session, Simulator } from "./speed/simulate.ts";
import { compare, type Round, undecided } from "./speed/verdict.ts";

const fail = (message: string): never => {
  console.error(message);
  process.exit(2);
};
// an unknown commit, a build that fails: not "slower"
process.on("uncaughtException", (e) => fail(e.message));
// Playwright only closes its browser on these
for (const signal of ["SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => fail(`stopped by ${signal}`));

/** pnpm runs this in apps/web: paths are the caller's. */
const path = (name: string) => resolve(process.env.INIT_CWD ?? "", name);
const options = new Map<string, string>();
const builds: string[] = [];
for (const arg of process.argv.slice(2)) {
  if (!arg.startsWith("--")) builds.push(arg);
  else {
    const [name = "", ...value] = arg.slice(2).split("=");
    options.set(name, value.join("=") || "1");
  }
}
const KNOWN = /^(only|desktop|rtt|bps|scenario|rounds|upstream|record|fresh|json)$/;
for (const name of options.keys()) if (!KNOWN.test(name)) fail(`unknown option --${name}`);

// nothing here is timed: let everything else on the machine go first
setPriority(19);

const scenarioFile = options.get("scenario") && path(options.get("scenario") as string);
const only = scenarioFile ? [] : (options.get("only")?.split(",") ?? Object.keys(SCENARIOS));
for (const name of only) if (!SCENARIOS[name]) fail(`no scenario "${name}"`);
const own = scenarioFile
  ? ((await import(pathToFileURL(scenarioFile).href)) as {
      default: (s: Session, city: City) => Promise<void>;
    })
  : undefined;
const device = { ...(options.has("desktop") ? DEVICES.desktop : DEVICES.phone) };
for (const [name, key] of [
  ["rtt", "rtt"],
  ["bps", "bandwidth"],
] as const) {
  const value = options.get(name);
  if (value === undefined) continue;
  if (!(Number(value) > 0)) fail(`--${name} is a number above 0`);
  device[key] = Number(value);
}
const setup = { mobile: device.mobile, own: !!own };
const upstream = (options.get("upstream") ?? "http://localhost:8080").replace(/\/$/, "");
const fixed = options.has("rounds") ? Number(options.get("rounds")) : undefined;
if (fixed !== undefined && !(fixed >= 1 && fixed <= MAX_ROUNDS))
  fail(`--rounds is 1 to ${MAX_ROUNDS}`);

const a = buildOf(builds[0] ?? mergeBase(), path);
const b = buildOf(builds[1], path);
const hashes = [contentHash(a.dist), contentHash(b.dist)] as const;
const sameBuild = hashes[0] === hashes[1];
console.log(`A: ${a.name}\nB: ${b.name}`);
if (sameBuild && !options.has("fresh")) {
  console.log("Both builds have the same files: no difference.");
  process.exit(0);
}

let recording = Recording.open(join(cache, "speed-recording"), upstream, options.has("record"));

// --- kept results: only when everything that goes into one is the same ---------------------------
const kept = join(cache, "speed-results");
mkdirSync(kept, { recursive: true });
for (const name of readdirSync(kept)) {
  // another worktree may be tidying up too
  const written = statSync(join(kept, name), { throwIfNoEntry: false })?.mtimeMs;
  if (written && Date.now() - written > 2 * 86400_000) rmSync(join(kept, name), { force: true });
}
const here = import.meta.dirname;
const harness = sha(
  [
    ...readdirSync(join(here, "speed")).map((name) => join(here, "speed", name)),
    join(here, "speed.ts"),
    join(here, "gateway.ts"),
    ...(scenarioFile ? [scenarioFile] : []),
  ]
    .sort()
    .map((file) => sha(readFileSync(file)))
    .join(),
);
// a scenario that is spread over several files isn't covered by its own content
const whole =
  !scenarioFile ||
  !/from\s+"\.\.?\/(?!.*scripts\/speed\/)|import\(/.test(readFileSync(scenarioFile, "utf8"));
const machine = [
  hostname(),
  cpus()[0]?.model,
  release(),
  process.version,
  chromium.executablePath(),
  createRequire(import.meta.url)("@playwright/test/package.json").version,
  execFileSync("fc-list", { encoding: "utf8" }).split("\n").sort(),
];
const resultFile = (build: string, round: number, names: string[]) =>
  join(
    kept,
    `${sha(JSON.stringify([build, round, harness, machine, device, names, upstream, recording.id]))}.json`,
  );

let simulator: Simulator | undefined;
let reused = 0;
async function measure(side: 0 | 1, round: number, names: string[], again = 2): Promise<Round> {
  const file = resultFile(hashes[side], round, names);
  if (whole && !options.has("fresh"))
    try {
      const result = JSON.parse(readFileSync(file, "utf8"));
      if (recording.holds(result.used)) {
        reused++;
        return result.samples;
      }
    } catch {
      // not measured yet
    }
  simulator ??= await Simulator.start(recording);
  recording.begin();
  const city = cityOf(round);
  const session = await Session.run(simulator, side ? b.dist : a.dist, device, async (s) => {
    if (own) await own.default(s, city);
    else await visit(s, city, names);
  }).catch((e) => {
    if (!(e instanceof NetworkChanged) || !again) throw e;
  });
  if (!session) return measure(side, round, names, again - 1);
  // Both sides of an A/A check have the same key. Don't make whichever ran last a baseline.
  if (sameBuild) return session.samples;
  writeFileSync(
    `${file}.${process.pid}`,
    JSON.stringify({ used: recording.used, samples: session.samples }),
  );
  renameSync(`${file}.${process.pid}`, file);
  return session.samples;
}

const rounds: [Round[], Round[]] = [[], []];
/** what the next round still has to look at */
let open = only;
try {
  for (let round = 0; round < (fixed ?? MAX_ROUNDS); round++) {
    try {
      for (const side of round % 2 ? ([1, 0] as const) : ([0, 1] as const))
        rounds[side][round] = await measure(side, round, open);
    } catch (e) {
      if (!(e instanceof StaleRecording)) throw e;
      // the map data was updated: begin again with a recording of the new one
      console.log("The backend's map data has changed: recording it again.");
      await simulator?.close();
      simulator = undefined;
      recording = Recording.open(join(cache, "speed-recording"), upstream, true);
      rounds[0].length = rounds[1].length = 0;
      round = -1;
      open = only;
      continue;
    }
    if (fixed) continue;
    const doubt = undecided(compare(...rounds, setup), round + 1);
    if (!doubt.size) break;
    open = only.filter((name) => [...doubt].some((scenario) => partOf(scenario) === name));
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 2;
} finally {
  await simulator?.close();
}
if (options.has("json"))
  writeFileSync(
    path(options.get("json") as string),
    JSON.stringify({ a, b, device, rounds }, null, 1),
  );
if (!process.exitCode) {
  const rows = compare(...rounds, setup);
  const { text, exitCode } = report(rows, rounds, sameBuild);
  console.log(text);
  console.log(
    `\n${rounds[0].length} round(s)${reused ? `, ${reused} result(s) kept from earlier` : ""}`,
  );
  process.exitCode = exitCode;
}
