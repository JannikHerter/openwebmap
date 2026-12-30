// better.ts OLD NEW RESULTS…: trips with NEW's timetable against OLD's. A trip got better when NEW has one that leaves no earlier, arrives no
// later, and saves at least 5 minutes or a change; worse the other way round.
import { readFileSync } from "node:fs";
interface T { start: number; end: number; transfers: number; walk: number }
const [a, b, ...files] = process.argv.slice(2) as [string, string, ...string[]];
const all: Record<string, Record<string, { trips?: T[] }>> = {};
for (const f of files) for (const [k, v] of Object.entries(JSON.parse(readFileSync(f, "utf8")))) all[k] ??= v as never;
const gains = (x: T[], y: T[]) => // trips of y that x has nothing as good as
  y.filter((t) => !x.some((s) => s.start >= t.start - 4 && s.end <= t.end + 4 && s.transfers <= t.transfers));
let same = 0, better = 0, worse = 0, both = 0; const list: string[] = [];
const A = all[a] ?? {}, B = all[b] ?? {};
for (const k of Object.keys(A)) {
  const x = A[k]?.trips ?? [], y = B[k]?.trips ?? [];
  const up = gains(x, y), down = gains(y, x);
  if (up.length && down.length) both++; else if (up.length) better++; else if (down.length) worse++; else same++;
  // how much earlier one arrives, leaving when asked
  const best = (z: T[]) => Math.min(...z.map((t) => t.end));
  if (up.length || down.length) list.push(`${k} earliest arrival ${Math.round(best(y) - best(x))} min, trips ${x.length} -> ${y.length}, new good ones ${up.length}, lost ${down.length}`);
}
console.log(`${a} -> ${b}: ${Object.keys(A).length} questions, as good ${same}, better ${better}, worse ${worse}, some better and some worse ${both}`);
console.log(list.join("\n"));
