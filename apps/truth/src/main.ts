import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import type { Area } from "./area.ts";
import { findCauses } from "./causes.ts";
import { type Check, hash } from "./check.ts";
import { checkDrive, type Engine, valhalla } from "./drive.ts";
import {
  isTrusted,
  type MeasuredTime,
  parseStretch,
  parseTime,
  records,
  type Stretch,
} from "./ndw.ts";
import { page, type Report } from "./page.ts";
import { compare, groupBy, mayReplace, score, worstLosses } from "./score.ts";

const USAGE = `node apps/truth/src/main.ts drive --stretches <reistijden_configuratie_meetlocaties.xml.gz>
    --times <reistijden_meetgegevens.xml.gz> --engine today=http://localhost:8002 [--engine new=…]
    --out checks.ndjson [--n 1000] [--by camera,loop,car-data]
    Several --times: each stretch is judged by its first good measurement (cameras need a few cars).
    An engine with live traffic: --engine live=http://localhost:8002#live (only cameras can judge it)
    One with speeds learned from NDW: --engine new=http://localhost:8003#learned --held-back <area.geojson>
node apps/truth/src/main.ts report <checks.ndjson …> [--json report.json] [--html scoreboard.html]
    (docs/truth.md)`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    stretches: { type: "string" },
    times: { type: "string", multiple: true },
    engine: { type: "string", multiple: true },
    out: { type: "string" },
    n: { type: "string", default: "1000" },
    "held-back": { type: "string" },
    by: { type: "string", default: "camera,loop,car-data" },
    json: { type: "string" },
    html: { type: "string" },
  },
});

/** Live answers are about now: older measurements can't judge them. */
const LIVE_MAX_AGE_MS = 15 * 60_000;
/** Requests at the same time: the machine is shared. */
const AT_ONCE = 2;

async function drive(): Promise<void> {
  const { stretches, times, out } = values;
  const engines: Record<string, Engine> = {};
  const heldBack = values["held-back"];
  const area = heldBack && (JSON.parse(await readFile(heldBack, "utf8")) as Area);
  if (area && area.type !== "MultiPolygon") throw new Error(`${heldBack} is no MultiPolygon`);
  for (const e of values.engine ?? []) {
    const at = e.indexOf("=");
    const [url = "", kind] = e.slice(at + 1).split("#");
    if (kind && kind !== "live" && kind !== "learned") throw new Error(USAGE);
    if (kind === "learned" && !area) throw new Error("#learned needs --held-back");
    engines[e.slice(0, at)] = valhalla(
      url,
      kind === "live",
      kind === "learned" ? area || undefined : undefined,
    );
  }
  if (!stretches || !times?.length || !out || !Object.keys(engines).length) throw new Error(USAGE);
  const measured = new Map<string, MeasuredTime[]>();
  let oldest = Number.POSITIVE_INFINITY;
  for (const file of times)
    for await (const xml of records(file, "roa:siteMeasurements")) {
      const t = parseTime(xml);
      if (!t) continue;
      oldest = Math.min(oldest, Date.parse(t.at));
      const before = measured.get(t.id);
      if (before) before.push(t);
      else measured.set(t.id, [t]);
    }
  if (Object.values(engines).some((e) => e.live) && !(Date.now() - oldest < LIVE_MAX_AGE_MS))
    throw new Error("The measurements are too old to judge live answers");
  const perKind = new Map<string, Stretch[]>(values.by.split(",").map((by) => [by, []]));
  for await (const xml of records(stretches, "roa:measurementSite")) {
    const s = parseStretch(xml);
    // short stretches are mostly rounding: NDW gives whole seconds for loops and cameras
    if (s && measured.has(s.id) && s.lengthM >= 400) perKind.get(s.by)?.push(s);
  }
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, "");
  const asked: Record<string, Record<string, number>> = {};
  for (const [by, all] of perKind) {
    all.sort((a, b) => hash(a.id) - hash(b.id));
    const count: Record<string, number> = { there: all.length, checks: 0 };
    asked[by] = count;
    let next = 0;
    const worker = async () => {
      while (next < all.length && (count.checks ?? 0) < Number(values.n)) {
        const s = all[next++] as Stretch;
        const ts = measured.get(s.id) as MeasuredTime[];
        const t = ts.find((t) => isTrusted(s, t)) ?? (ts[0] as MeasuredTime);
        const check = await checkDrive(s, t, engines);
        const as = typeof check === "string" ? check : "checks";
        count[as] = (count[as] ?? 0) + 1;
        if (typeof check !== "string") await appendFile(out, `${JSON.stringify(check)}\n`);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  }
  console.table(asked);
}

const pct = (x: number) => `${x > 0 ? "+" : ""}${(100 * x).toFixed(1)}%`;

async function report(files: string[]): Promise<void> {
  const texts = await Promise.all(files.map((file) => readFile(file, "utf8")));
  const checks = texts.flatMap((text) =>
    text
      .split("\n")
      .filter(Boolean)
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
  const [old, next] = engines;
  if (engines.length > 2) console.log(`Only ${old} and ${next} are compared`);
  // no answer is a loss; a check the other one wasn't asked is none
  // The same question in several runs is one check: asking again tells nothing new
  const both = [
    ...new Map(
      counted
        .filter((c) => old && next && old in c.answers && next in c.answers)
        // the new one's timeouts count against it. The old one's are no win for it: a busy machine looks the same
        .filter((c) => !c.timedOut?.includes(old as string))
        .map((c) => [c.id, c]),
    ).values(),
  ];
  const comparison =
    old && next
      ? compare(
          both,
          old,
          next,
          (c) =>
            [c.place.country, c.kind, c.truth.source, c.features.road, c.features.limit]
              .filter((x) => x !== undefined)
              .join(" "),
          (c) =>
            [c.place.country, c.kind, c.truth.source, c.features.road]
              .filter((x) => x !== undefined)
              .join(" "),
          (c) => `${c.place.country} ${c.kind} ${c.truth.source}`,
        )
      : [];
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
    // the errors of the other kinds are no shares of a time
    causes: Object.fromEntries(
      engines.map((e) => [
        e,
        findCauses(
          counted.filter((c) => c.kind === "drive-time"),
          e,
        ),
      ]),
    ),
    ...(old && next && { compared: { old, new: next, mayReplace: mayReplace(comparison) } }),
    comparison,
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
      "no answer": s.none,
      "of these too slow": s.timedOut,
      unclear: s.unclear,
    })),
  );
  for (const [engine, causes] of Object.entries(result.causes)) {
    console.log(`\nCauses, ${engine}:`);
    for (const c of causes)
      console.log(
        `  ${JSON.stringify(c.where)}: ${pct(c.bias)}, ${c.off} of ${c.checks} off (${c.newlyOff} not above), explains ${pct(c.explains)}; e.g. ${c.examples[0] ?? "-"}`,
      );
  }
  if (old && next) {
    const slow = counted.filter((c) => next in c.answers && c.timedOut?.includes(old)).length;
    if (slow) console.log(`\nNot compared: ${slow} questions ${old} was too slow for`);
    console.log(`\nMay ${next} replace ${old}? ${mayReplace(comparison)}`);
    console.table(
      comparison.map((c) => ({
        group: c.group,
        checks: c.checks,
        typical: `${pct(c.old.typical)} → ${pct(c.new.typical)}`,
        "beyond the truth's range": `${pct(c.change.from)} to ${pct(c.change.to)}`,
        off: `${c.old.off} → ${c.new.off}`,
        result: c.result,
      })),
    );
    const error = (c: Check, e: string) => (e in c.error ? pct(c.error[e] ?? 0) : "no answer");
    for (const c of worstLosses(both, old, next))
      console.log(
        `  lost: ${c.id} ${error(c, old)} → ${error(c, next)} ${JSON.stringify(c.features)}`,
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
