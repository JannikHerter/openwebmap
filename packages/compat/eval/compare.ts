/**
 * Compares the runs "before" and "after" by the rule in README.md, for what a program can tell:
 * errors, objects, places. How it looks is judged by eye, in <data>/verdicts.json.
 *
 *   node eval/compare.ts [corpus|corpus-holdout]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

interface Seen {
  counts: Record<string, number>;
  /** After the steps. */
  countsAfter?: Record<string, number>;
  map: { zoom?: number; at?: [number, number] | null } | null;
  errors: string[];
  log: string[];
  failed?: string;
  loaded: number;
  unknown?: Record<string, number>;
  steps?: Array<{ ok: boolean; why?: string; errors: string[] }>;
  shown?: Array<{ size: number[]; drawn: boolean; markers: number }>;
}

const set = process.argv[2] ?? "corpus";
const data =
  process.env.OWM_COMPAT_DATA ?? join(homedir(), "openwebmap/data/research/open-platform");
const read = <T>(path: string) =>
  existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : undefined;
const verdicts = read<Record<string, string>>(join(data, "verdicts.json")) ?? {};

/** What a visitor sees; the rest (points, positions) is counted by what a page does with it. */
const VISIBLE =
  /^(Map|Marker|marker\.|InfoWindow|Polyline|Polygon|Circle|Rectangle|OverlayView|GroundOverlay|KmlLayer|Data$|visualization\.|drawing\.|places\.|Geocoder|Directions|DistanceMatrix|StreetView)/;
/** An error by its message, without addresses and lines. */
const message = (e: string) =>
  (e.split(" | ")[0] ?? "").replace(/^Uncaught /, "").replace(/\d{6,}/g, "N");
// (the recorder and our script say it differently: the page took its callback away again)
const known = (e: string) =>
  /callback missing|InvalidValueError: .* is not a function/.test(e) ? "callback" : message(e);

let fine = 0;
let all = 0;
for (const host of readdirSync(join(data, set)).filter((d) => d.endsWith(".host"))) {
  const id = host.slice(0, -5);
  const spec = read<{ kind: string }>(join(data, set, host, "run.json"));
  if (!spec || spec.kind === "not-runnable") continue;
  const before = read<Seen>(join(data, "runs", `${set}-before`, `${id}.json`));
  const after = read<Seen>(join(data, "runs", `${set}-after`, `${id}.json`));
  if (!before || !after) {
    console.log(`${id}: not run${before ? "" : " before"}${after ? "" : " after"}`);
    continue;
  }
  all++;
  const bad: string[] = [];
  if (after.failed) bad.push(after.failed);
  const old = new Set(before.errors.map(known));
  for (const e of new Set(after.errors.map(known))) if (!old.has(e)) bad.push(`new error: ${e}`);
  for (const name of Object.keys(after.unknown ?? {})) bad.push(`missing: google.maps.${name}`);
  const differ = (was: Record<string, number>, is: Record<string, number>, when: string) => {
    for (const name of new Set([...Object.keys(was), ...Object.keys(is)]))
      if (VISIBLE.test(name) && (was[name] ?? 0) !== (is[name] ?? 0))
        bad.push(`${name}${when}: ${is[name] ?? 0} instead of ${was[name] ?? 0}`);
  };
  differ(before.counts, after.counts, "");
  differ(before.countsAfter ?? {}, after.countsAfter ?? {}, " after use");
  const [a, b] = [before.map, after.map];
  if (a?.at && b?.at && Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]) > 0.01)
    bad.push(`place: ${b.at.map((v) => v.toFixed(3))} instead of ${a.at.map((v) => v.toFixed(3))}`);
  if (a?.zoom !== undefined && b?.zoom !== undefined && a.zoom !== b.zoom)
    bad.push(`zoom: ${b.zoom} instead of ${a.zoom}`);
  (after.steps ?? []).forEach((s, i) => {
    if (!s.ok && before.steps?.[i]?.ok) bad.push(`step ${i + 1}: ${s.why?.slice(0, 80)}`);
  });
  for (const line of after.log) if (line.includes("wasn't drawn")) bad.push(line);
  if (!bad.length) fine++;
  console.log(`${bad.length ? "look" : "same"}  ${id}  [${verdicts[id] ?? "?"}]`);
  for (const line of bad) console.log(`        ${line}`);
}
console.log(`${fine} of ${all} the same as before by program`);
