import type { AskQuery, AskStop } from "@openwebmap/shared/ask";
import { fold } from "../src/extract/match.ts";

/** Whether two queries ask for the same: what differs only in wording or in extra kinds counts as equal. */
export function sameQuery(mine: AskQuery, gold: AskQuery): boolean {
  return (
    mine.stops.length === gold.stops.length &&
    sameWhere(mine.where, gold.where) &&
    (mine.sort ?? "") === (gold.sort ?? mine.sort ?? "") &&
    // a wish nobody can check has to be said, in whatever words
    !!mine.notUnderstood.length === !!gold.notUnderstood.length &&
    gold.stops.every((g, i) => sameStop(mine.stops[i] as AskStop, g))
  );
}

function sameWhere(a: AskQuery["where"], b: AskQuery["where"]): boolean {
  // (without a position "near me" and the map in view are looked for alike)
  const near = (w: AskQuery["where"]) => (w.kind === "me" ? "map" : w.kind);
  if (near(a) !== near(b)) return false;
  if (a.kind === "place" && b.kind === "place") return alike(a.text, b.text);
  if (a.kind === "route" && b.kind === "route")
    return alike(a.to, b.to) && alike(a.from ?? "", b.from ?? "") && !a.from === !b.from;
  return true;
}
const alike = (a: string, b: string) => {
  const [x, y] = [fold(a), fold(b)];
  return x.includes(y) || y.includes(x);
};

const required = (s: { traits: AskStop["traits"] }) =>
  s.traits
    .filter((t) => !t.optional)
    .map((t) => t.id)
    .sort()
    .join();

const food = (s: AskStop) => [...(s.cuisine ?? []), ...(s.dish ?? [])];

function sameStop(a: AskStop, b: AskStop): boolean {
  return (
    b.find.some((f) => a.find.includes(f)) &&
    required(a) === required(b) &&
    // (pizza is a dish and a cuisine)
    !!food(a).length === !!food(b).length &&
    (!food(b).length || food(b).some((d) => food(a).some((x) => alike(x, d)))) &&
    (a.name ? fold(a.name) : "") === (b.name ? fold(b.name) : "") &&
    a.price?.max === b.price?.max &&
    a.price?.of === b.price?.of &&
    a.time?.day === b.time?.day &&
    a.time?.at === b.time?.at &&
    a.time?.until === b.time?.until &&
    !!a.time?.kitchen === !!b.time?.kitchen &&
    a.nearby.length === b.nearby.length &&
    b.nearby.every((n, i) => {
      const m = a.nearby[i];
      return !!m && n.find.some((f) => m.find.includes(f)) && required(m) === required(n);
    })
  );
}
