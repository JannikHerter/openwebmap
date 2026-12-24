import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { findCauses } from "./causes.ts";
import { type Check, hash } from "./check.ts";
import { checkDrive, type Engine, valhalla } from "./drive.ts";
import { type MeasuredTime, parseStretch, parseTime, records, type Stretch } from "./ndw.ts";
import { page, type Report } from "./page.ts";
import { compare, groupBy, score, worstLosses } from "./score.ts";

const USAGE = `node apps/truth/src/main.ts drive --stretches <reistijden_configuratie_meetlocaties.xml.gz>
    --times <reistijden_meetgegevens.xml.gz> --engine today=http://localhost:8002 [--engine new=…]
    --out checks.ndjson [--n 1000] [--by camera,loop,car-data]
    An engine with live traffic: --engine live=http://localhost:8002#live (only cameras can judge it)
node apps/truth/src/main.ts report <checks.ndjson …> [--json report.json] [--html scoreboard.html]
    (docs/truth.md)`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    stretches: { type: "string" },
    times: { type: "string" },
    engine: { type: "string", multiple: true },
    out: { type: "string" },
    n: { type: "string", default: "1000" },
    by: { type: "string", default: "camera,loop,car-data" },
    json: { type: "string" },
    html: { type: "string" },
  },
});

/** Requests at the same time: the machine is shared. */
const AT_ONCE = 2;

async function drive(): Promise<void> {
  const { stretches, times, out } = values;
  const engines: Record<string, Engine> = {};
  for (const e of values.engine ?? []) {
    const at = e.indexOf("=");
    const [url = "", live] = e.slice(at + 1).split("#");
    engines[e.slice(0, at)] = valhalla(url, live === "live");
  }
  if (!stretches || !times || !out || !Object.keys(engines).length) throw new Error(USAGE);
  const measured = new Map<string, MeasuredTime>();
  for await (const xml of records(times, "roa:siteMeasurements")) {
    const t = parseTime(xml);
    if (t) measured.set(t.id, t);
  }
  const perKind = new Map<string, Stretch[]>(values.by.split(",").map((by) => [by, []]));
  for await (const xml of records(stretches, "roa:measurementSite")) {
    const s = parseStretch(xml);
    // short stretches are mostly rounding: NDW gives whole seconds for loops and cameras
    if (s && measured.has(s.id) && s.lengthM >= 400) perKind.get(s.by)?.push(s);
  }
  const checks: Check[] = [];
  const asked: Record<string, string> = {};
  for (const [by, all] of perKind) {
    all.sort((a, b) => hash(a.id) - hash(b.id));
    const before = checks.length;
    let next = 0;
    const worker = async () => {
      while (next < all.length && checks.length - before < Number(values.n)) {
        const s = all[next++] as Stretch;
        const check = await checkDrive(s, measured.get(s.id) as MeasuredTime, engines);
        if (check) checks.push(check);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    asked[by] = `${checks.length - before} of ${next} asked, ${all.length} there`;
  }
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${checks.map((c) => JSON.stringify(c)).join("\n")}\n`);
  console.log(asked);
}

const pct = (x: number) => `${x > 0 ? "+" : ""}${(100 * x).toFixed(1)}%`;

async function report(files: string[]): Promise<void> {
  const texts = await Promise.all(files.map((file) => readFile(file, "utf8")));
  const checks = texts.flatMap((text) =>
    text
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Check),
  );
  const counted = checks.filter((c) => c.truth.heldOut);
  if (counted.length < checks.length)
    console.log(
      `${checks.length - counted.length} checks don't count: an engine knows their truth`,
    );
  const engines = [...new Set(counted.flatMap((c) => Object.keys(c.answers)))];
  const groups = groupBy(counted, (c) => `${c.place.country} ${c.kind} ${c.truth.source}`);
  const times = counted.map((c) => c.at).sort();
  const both = counted.filter((c) => engines.slice(0, 2).every((e) => Number.isFinite(c.error[e])));
  const result: Report = {
    from: times[0] ?? "",
    to: times.at(-1) ?? "",
    scores: engines.flatMap((engine) =>
      [...groups.values()].flatMap((all) => {
        const cs = all.filter((c) => engine in c.answers);
        const [c] = cs;
        if (!c) return [];
        const { kind, place, truth } = c;
        return { country: place.country, kind, source: truth.source, engine, ...score(cs, engine) };
      }),
    ),
    causes: Object.fromEntries(engines.map((e) => [e, findCauses(counted, e)])),
    comparison:
      engines[0] && engines[1]
        ? compare(both, engines[0], engines[1], (c) =>
            [c.place.country, c.truth.source, c.features.road, c.features.limit].join(" "),
          )
        : [],
  };
  console.table(
    result.scores.map((s) => ({
      group: `${s.country} ${s.kind} ${s.source}`,
      engine: s.engine,
      checks: s.checks,
      "off by (median)": pct(s.bias),
      typical: pct(s.typical),
      p90: pct(s.p90),
      ok: s.ok,
      off: s.off,
      unclear: s.unclear,
    })),
  );
  for (const [engine, causes] of Object.entries(result.causes)) {
    console.log(`\nCauses, ${engine}:`);
    for (const c of causes)
      console.log(
        `  ${JSON.stringify(c.where)}: ${pct(c.bias)}, ${c.off} of ${c.checks} off, explains ${pct(c.explains)}; e.g. ${c.examples[0] ?? "-"}`,
      );
  }
  if (engines[0] && engines[1]) {
    console.log(`\n${engines[1]} against ${engines[0]}:`);
    console.table(
      result.comparison
        .filter((c) => c.result !== "too few")
        .map((c) => ({
          group: c.group,
          checks: c.checks,
          typical: `${pct(c.old.typical)} → ${pct(c.new.typical)}`,
          off: `${c.old.off} → ${c.new.off}`,
          result: c.result,
        })),
    );
    for (const c of worstLosses(counted, engines[0], engines[1]))
      console.log(
        `  lost: ${c.id} ${pct(c.error[engines[0]] ?? 0)} → ${pct(c.error[engines[1]] ?? 0)} ${JSON.stringify(c.features)}`,
      );
  }
  if (values.json) await writeFile(values.json, JSON.stringify(result, null, 1));
  if (values.html) await writeFile(values.html, page(result));
}

const [command, ...files] = positionals;
if (command === "drive") await drive();
else if (command === "report" && files.length) await report(files);
else {
  console.error(USAGE);
  process.exitCode = 64;
}
