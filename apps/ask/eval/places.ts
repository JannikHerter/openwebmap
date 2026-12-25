/**
 * What the stored facts can answer, place by place, for questions somebody already read:
 *   TZ=Europe/Berlin node apps/ask/eval/places.ts <questions.json> <places.tsv> <stores> [<readings.json>] [--ids] [--judge=<out.json>]
 * <questions.json>: entries with `place`; <places.tsv>: its name, anything, and "lon,lat" of its
 * middle; <stores>: the folder with <place>.sqlite. Prints counts only, so a blind set stays
 * blind. `--judge` writes the first answers with their proofs, for somebody else to check.
 *
 * There is no search here but the names on the map: a question "at the main station" looks
 * around what is called that, one that names something else is "not found". A way or a train
 * area is the middle of the place, like the others.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AskCheck, AskPlace, AskQuery, AskStop } from "@openwebmap/shared/ask";
import { distanceLonLatM } from "@openwebmap/shared/geo";
import { holidaysAt } from "../src/area.ts";
import { Engine } from "../src/engine.ts";
import type { Place } from "../src/facts.ts";
import { foldedWords } from "../src/places.ts";
import { readQuery } from "../src/query.ts";
import { Store } from "../src/store.ts";

interface Entry {
  id: string;
  lang: string;
  place: string;
  question: string;
  query: AskQuery | null;
}

const args = process.argv.slice(2);
const [questions, places, stores, readings] = args.filter((a) => !a.startsWith("--"));
const judge = args.find((a) => a.startsWith("--judge="))?.slice(8);
if (!questions || !places || !stores) {
  console.error("places.ts <questions.json> <places.tsv> <stores> [<readings.json>]");
  process.exit(2);
}
const entries = JSON.parse(readFileSync(questions, "utf8")) as Entry[];
const recorded =
  readings && (JSON.parse(readFileSync(readings, "utf8")) as Record<string, unknown>);
const middle = new Map(
  readFileSync(places, "utf8")
    .trim()
    .split("\n")
    .map((l) => l.split("\t"))
    .map(([name, , at]) => [name, (at ?? "").split(",").map(Number) as [number, number]] as const),
);
// a Tuesday afternoon, like eval/run.ts
const clock = { now: new Date(2027, 0, 12, 15, 0), holidays: holidaysAt("de") };

/** fits: something surely does; open: nothing does, nobody knows; no: nothing, and that is known. */
type Outcome =
  | "fits"
  | "open"
  | "no"
  | "nothing there"
  | "asks more than we check"
  | "not found"
  | "not read";
const OUTCOMES: Outcome[] = [
  "fits",
  "open",
  "no",
  "nothing there",
  "asks more than we check",
  "not found",
  "not read",
];
type Counts = Map<string, Map<string, number>>;
const count = (all: Counts, row: string, column: string) => {
  const r = all.get(row) ?? new Map<string, number>();
  all.set(row, r.set(column, (r.get(column) ?? 0) + 1));
};
const byPlace: Counts = new Map();
const byLang: Counts = new Map();
/** Of the places of the right kind within 5 km: for how many is the wish known? */
const known = new Map<string, { asked: number; share: number[]; yes: number[] }>();
const blocked = new Map<string, number>();
const ids = new Map<Outcome, string[]>();
const toJudge: unknown[] = [];

const nameOf = ({ wish }: AskCheck) =>
  wish.type === "trait" ? `${wish.not ? "not " : ""}${wish.id}` : wish.type;
const missing = (p: AskPlace) => p.checks.filter((c) => c.verdict !== "yes" && !optional(c));
const optional = ({ wish }: AskCheck) =>
  !!(
    (wish.type === "trait" && wish.optional) ||
    (wish.type === "nearby" && wish.nearby.optional) ||
    (wish.type === "price" && wish.price.optional) ||
    ((wish.type === "open" || wish.type === "kitchen") && wish.time.optional)
  );

function cover(engine: Engine, store: Store, [lon, lat]: [number, number], stop: AskStop) {
  const dLat = 5000 / 111_000;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  // (a few hundred say it as well as all of a city)
  const all = store.find(stop.find, [lon - dLon, lat - dLat, lon + dLon, lat + dLat]);
  const some = all.filter((_, i) => i % Math.ceil(all.length / 300) === 0);
  const seen = new Map<string, AskCheck[]>();
  for (const p of some)
    for (const c of engine.checks(store.known(p), { ...stop, nearby: [] }, clock))
      seen.set(nameOf(c), [...(seen.get(nameOf(c)) ?? []), c]);
  for (const [name, checks] of seen) {
    const k = known.get(name) ?? { asked: 0, share: [], yes: [] };
    k.asked++;
    k.share.push(checks.filter((c) => c.verdict !== "unknown").length / checks.length);
    k.yes.push(checks.filter((c) => c.verdict === "yes").length);
    known.set(name, k);
  }
}

for (const [place, at] of middle) {
  const mine = entries.filter((e) => e.place === place && e.query);
  if (!mine.length) continue;
  const store = new Store(join(stores, `${place}.sqlite`));
  const engine = new Engine(store);
  const named = new Map<string, Place[]>();
  for (const p of store.all())
    for (const [key, value] of Object.entries(p.tags))
      if (/^(name|alt_name|short_name|name:[a-z]{2})$/.test(key))
        for (const n of value.split(";")) {
          const same = named.get(foldedWords(n));
          if (same) same.push(p);
          else named.set(foldedWords(n), [p]);
        }
  /** What is called that: a district before a shop, then the one closest to the middle. */
  const find = (text: string) => {
    const far = (p: Place) =>
      distanceLonLatM(p.lon, p.lat, at[0], at[1]) + (p.tags.place ? 0 : 5000);
    const whole = foldedWords(text);
    const all =
      named.get(whole) ??
      [...named].filter(([n]) => ` ${n} `.includes(` ${whole} `)).flatMap(([, p]) => p);
    return [...all].sort((a, b) => far(a) - far(b))[0];
  };
  for (const e of mine) {
    const query = recorded ? readQuery(recorded[e.id]) : e.query;
    let outcome: Outcome = "not read";
    const there = query?.where.kind === "place" ? find(query.where.text) : undefined;
    if (query?.where.kind === "place" && !there) outcome = "not found";
    else if (query?.stops.length) {
      const around: [number, number] = there ? [there.lon, there.lat] : at;
      if (!recorded) for (const stop of query.stops) cover(engine, store, at, stop);
      const { stops } = engine.answer({ query, around, limit: 5 }, clock);
      if (query.notUnderstood.length) outcome = "asks more than we check";
      else if (stops.every((s) => s.fits.length)) outcome = "fits";
      else {
        const bad = stops.filter((s) => !s.fits.length);
        if (bad.some((s) => !s.closest.length)) outcome = "nothing there";
        else {
          // the best of what doesn't fit: is something wrong with it, or does nobody know?
          const best = bad.flatMap((s) => (s.closest[0] ? missing(s.closest[0]) : []));
          outcome = best.some((c) => c.verdict === "no") ? "no" : "open";
          for (const n of new Set(best.map(nameOf))) blocked.set(n, (blocked.get(n) ?? 0) + 1);
        }
      }
      if (outcome === "fits")
        toJudge.push({
          id: e.id,
          place,
          question: e.question,
          around,
          stops: stops.map((s) =>
            s.fits.slice(0, 3).map((p) => ({ ...p, tags: store.byRef(p.id)?.tags })),
          ),
        });
    }
    count(byPlace, place, outcome);
    count(byLang, e.lang, outcome);
    ids.set(outcome, [...(ids.get(outcome) ?? []), e.id]);
  }
  store.close();
}

const table = (title: string, all: Counts) => {
  console.log(`\n${title.padEnd(12)}${OUTCOMES.map((o) => o.padStart(o.length + 2)).join("")}`);
  const sum: Counts = new Map();
  for (const r of all.values())
    for (const [o, n] of r) for (let i = 0; i < n; i++) count(sum, "all", o);
  for (const [row, r] of [...all, ...sum])
    console.log(
      row.padEnd(12) + OUTCOMES.map((o) => String(r.get(o) ?? 0).padStart(o.length + 2)).join(""),
    );
};
table("place", byPlace);
table("language", byLang);
const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;
if (known.size)
  console.log("\nwish: asked, known for (median share), places that have it (median)");
for (const [name, k] of [...known].sort((a, b) => b[1].asked - a[1].asked))
  console.log(
    `${name.padEnd(20)}${String(k.asked).padStart(4)}${`${Math.round(median(k.share) * 100)} %`.padStart(8)}${String(median(k.yes)).padStart(6)}`,
  );
console.log(
  `\nwhat the closest place lacks: ${[...blocked]
    .sort((a, b) => b[1] - a[1])
    .map(([n, c]) => `${n} ${c}`)
    .join(", ")}`,
);
if (args.includes("--ids")) for (const [o, all] of ids) console.log(`${o}: ${all.join(" ")}`);
if (judge) writeFileSync(judge, JSON.stringify(toJudge, null, 1));
