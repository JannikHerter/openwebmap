import type { AskQuery, AskStop, AskTime } from "@openwebmap/shared/ask";
import { fold } from "../src/extract/match.ts";

/** Whether two queries ask for the same: what differs only in wording or in extra kinds counts as equal. */
export function sameQuery(mine: AskQuery, gold: AskQuery): boolean {
  return (
    mine.stops.length === gold.stops.length &&
    sameWhere(mine.where, gold.where) &&
    (mine.sort ?? "") === (gold.sort ?? mine.sort ?? "") &&
    mine.than === gold.than &&
    mine.back === gold.back &&
    // a wish nobody can check has to be said, in whatever words
    !!mine.notUnderstood.length === !!gold.notUnderstood.length &&
    gold.stops.every((g, i) => sameStop(mine.stops[i] as AskStop, g))
  );
}

function sameWhere(a: AskQuery["where"], b: AskQuery["where"]): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "place" && b.kind === "place") return samePlace(a.text, b.text);
  if (a.kind === "route" && b.kind === "route")
    return (
      samePlace(a.to, b.to) &&
      sameFrom(a, b) &&
      // (how to get there is only a question of the way)
      (!b.mode || a.mode === b.mode)
    );
  if (a.kind === "reach" && b.kind === "reach")
    return a.mode === b.mode && a.withinMin === b.withinMin && sameFrom(a, b);
  return true;
}
const sameFrom = (a: { from?: string }, b: { from?: string }) =>
  samePlace(a.from ?? "", b.from ?? "");
/** "Neu-Ulm" isn't Ulm, and "Ulm Hauptbahnhof" isn't either; "the Minster" is the Minster. */
const samePlace = (a: string, b: string) => {
  const names = (s: string) =>
    fold(s)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w && !/^(der|die|das|dem|den|the|de|het|le|la|les|du|des|l|in|am|an)$/.test(w))
      .sort()
      .join(" ");
  return names(a) === names(b);
};
const alike = (a: string, b: string) => {
  const [x, y] = [fold(a), fold(b)];
  return x.includes(y) || y.includes(x);
};

const required = (s: { traits: AskStop["traits"] }) =>
  s.traits
    .filter((t) => !t.optional)
    .map((t) => `${t.not ? "not " : ""}${t.id}${t.ofMeal ? " of the meal" : ""}`)
    .sort()
    .join();

/** What it must not be: one of the tags, one of the cuisines, the same names. */
function sameNot(a: AskStop["not"] = {}, b: AskStop["not"] = {}): boolean {
  const some = (x: string[] = [], y: string[] = []) =>
    !x.length === !y.length && (!y.length || y.some((v) => x.includes(v)));
  return (
    some(a.find, b.find) &&
    some(a.cuisine, b.cuisine) &&
    !a.names?.length === !b.names?.length &&
    (b.names ?? []).every((n) => a.names?.some((m) => alike(m, n)))
  );
}

/** "Near" and "next to" are no number: 200 to 300 m, as the README says. */
const isNear = (m: number) => m >= 200 && m <= 300;

const sameTime = (a?: AskTime, b?: AskTime) =>
  a?.day === b?.day &&
  a?.at === b?.at &&
  a?.until === b?.until &&
  !!a?.kitchen === !!b?.kitchen &&
  !!a?.optional === !!b?.optional;

/** "Kässpätzle", "Käsespätzle": one spelling of it is enough, but pizza isn't a burger. */
const isSpelled = (a: string, b: string) => fold(a).slice(0, 3) === fold(b).slice(0, 3);
const DIETS = new Set(["vegan", "vegetarian", "glutenFree", "halal"]);
const food = (s: AskStop) => [...(s.cuisine ?? []), ...(s.dish ?? [])];

function sameStop(a: AskStop, b: AskStop): boolean {
  return (
    b.find.some((f) => a.find.includes(f)) &&
    required(a) === required(b) &&
    // (pizza is a dish and a cuisine)
    !!food(a).length === !!food(b).length &&
    // (nothing else either: "pizza or burger" isn't pizza. A diet has to be true of a dish, and of a
    // cuisine only somewhere on the menu)
    food(a).every((x) => food(b).some((d) => alike(x, d))) &&
    food(b).every((d) => food(a).some((x) => alike(x, d) || isSpelled(x, d))) &&
    (!a.traits.some((t) => DIETS.has(t.id)) || !a.dish?.length === !b.dish?.length) &&
    (a.name ? fold(a.name) : "") === (b.name ? fold(b.name) : "") &&
    a.price?.max === b.price?.max &&
    a.price?.of === b.price?.of &&
    // (without one it is the money of the place)
    (!b.price?.currency || a.price?.currency === b.price.currency) &&
    !!a.price?.optional === !!b.price?.optional &&
    sameNot(a.not, b.not) &&
    !a.where === !b.where &&
    (!a.where || !b.where || sameWhere(a.where, b.where)) &&
    sameTime(a.time, b.time) &&
    a.nearby.length === b.nearby.length &&
    b.nearby.every((n, i) => {
      const m = a.nearby[i];
      return (
        !!m &&
        n.find.some((f) => m.find.includes(f)) &&
        required(m) === required(n) &&
        (m.withinM === n.withinM || (isNear(m.withinM) && isNear(n.withinM))) &&
        sameTime(m.time, n.time) &&
        !!m.optional === !!n.optional
      );
    })
  );
}
