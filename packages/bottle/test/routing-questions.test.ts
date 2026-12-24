import { beforeAll, expect, test } from "vitest";
import type { Answer, Forbidden, RoutingQuestion, WayUsed } from "../src/routing/format.ts";
import { routingQuestions } from "../src/routing/questions.ts";
import type { Roads } from "../src/world/roads.ts";

/** Checks the answers by their written form only, not with the search that found them. */
let roads: Roads;
let questions: RoutingQuestion[];
beforeAll(() => {
  ({ roads, questions } = routingQuestions(1));
}, 180_000);

/** The node at which a car leaves a way, if that is one of its ends. */
function leavesAt({ way: id, direction, from, to }: WayUsed): number | undefined {
  const nodes = roads.ways.find((w) => w.id === id)?.nodes ?? [];
  if (direction === "forward") return to === 1 ? nodes.at(-1) : undefined;
  return from === 0 ? nodes[0] : undefined;
}
/** Where among some ways it comes over `from` and `via`: the index of what follows. */
function comesOver(ways: WayUsed[], from: number, via: { node: number } | { ways: number[] }) {
  const run = [from, ...("ways" in via ? via.ways : [])];
  return ways.flatMap((first, i) => {
    if (!run.every((way, k) => ways[i + k]?.way === way)) return [];
    // (OSM's number of a node is one more than ours)
    if ("node" in via && leavesAt(first) !== via.node - 1) return [];
    return [i + run.length];
  });
}

const waysOf = (answer: Answer) => (answer === "no route" ? [] : answer.ways);

/** Does an answer drive over this? Of closures only where the car is there while they last. */
function uses({ question }: RoutingQuestion, answer: Answer, f: Forbidden): boolean {
  const ways = waysOf(answer);
  if ("via" in f) return comesOver(ways, f.from, f.via).some((i) => ways[i]?.way === f.to);
  let at = Date.parse(question.leaves);
  return ways.some((w) => {
    const [begins, ends] = w.direction === "forward" ? [w.from, w.to] : [w.to, w.from];
    const arrives = at;
    at += w.seconds * 1000;
    if (w.way !== f.way || w.direction !== f.direction) return false;
    if (!("since" in f)) return true;
    if (f.from >= Math.max(begins, ends) || f.to <= Math.min(begins, ends)) return false;
    const first = w.direction === "forward" ? Math.max(f.from, begins) : Math.min(f.to, begins);
    const there = arrives + ((first - begins) / (ends - begins)) * w.seconds * 1000;
    return Date.parse(f.since) <= there && there < Date.parse(f.until);
  });
}

test("every kind of question occurs", () => {
  const kinds = [...new Set(questions.map((q) => q.kind))].sort();
  const turns = ["no", "only"].flatMap((rule) =>
    ["node", "way", "ways"].flatMap((via) =>
      ["first", "middle", "last"].map((position) => `turn/${rule}/via-${via}/${position}`),
    ),
  );
  expect(kinds).toEqual(expect.arrayContaining(turns));
  expect(kinds.filter((k) => !k.startsWith("turn/"))).toMatchInlineSnapshot(`
    [
      "access/from-dead-end",
      "access/from-destination",
      "access/from-private",
      "access/one-way",
      "access/through-destination",
      "access/through-private",
      "access/to-dead-end",
      "access/to-destination",
      "access/to-private",
      "behind-the-start/motorway",
      "behind-the-start/motorway-without-an-exit",
      "behind-the-start/one-way-street",
      "closure/ahead-on-the-first-road",
      "closure/before-the-end-on-the-last-road",
      "closure/begins-after-the-car-has-passed",
      "closure/begins-before-the-car-is-there",
      "closure/behind-the-start",
      "closure/beyond-the-end",
      "closure/both-directions",
      "closure/end-inside",
      "closure/ends-before-the-car-is-there",
      "closure/not-yet-but-when-the-car-leaves",
      "closure/on-the-way",
      "closure/other-direction",
      "closure/over-when-the-car-leaves",
      "closure/start-inside",
      "cut-off/end",
      "cut-off/from-the-island",
      "cut-off/start",
      "cut-off/to-the-island",
      "ferry/excluded",
      "ferry/fastest",
      "jam/builds-up-ahead",
      "jam/now",
      "jam/over-when-the-car-leaves",
      "toll/excluded",
      "toll/fastest",
    ]
  `);
});

test("the truth uses nothing forbidden, and leads from one end to the other", () => {
  const byId = new Map(roads.ways.map((w) => [w.id, w]));
  for (const q of questions) {
    const { value } = q.truth;
    expect(
      q.forbidden.filter((f) => uses(q, value, f)),
      q.id,
    ).toEqual([]);
    expect(value === "no route", q.id).toBe(!!q.truth.reason);
    const ways = waysOf(value);
    if (!ways.length) continue;
    expect([ways[0]?.way, ways.at(-1)?.way], q.id).toEqual([
      q.question.from.way,
      q.question.to.way,
    ]);
    const against = ways.filter((w) => byId.get(w.way)?.oneWay && w.direction === "backward");
    expect(against, q.id).toEqual([]);
    // each way goes on at a junction with the one before
    ways.forEach((w, i) => {
      const before = byId.get(ways[i - 1]?.way ?? w.way)?.nodes;
      expect(
        byId.get(w.way)?.nodes.some((n) => before?.includes(n)),
        q.id,
      ).toBe(true);
    });
  }
});

test("the truth keeps every turn restriction of the country", () => {
  for (const q of questions) {
    const ways = waysOf(q.truth.value);
    for (const { id, rule, from, via, to } of roads.restrictions ?? []) {
      const over = "node" in via ? { node: via.node + 1 } : via;
      for (const i of comesOver(ways, from, over))
        if (ways[i])
          expect(ways[i].way === to, `${q.id}: ${rule} ${id}`).toBe(rule.startsWith("only"));
    }
  }
});

test("without what a question is about its answer would be another one", () => {
  for (const q of questions) {
    const [truth, other] = [q.truth.value, q.otherwise.value];
    const named = (a: Answer) => waysOf(a).map((w) => `${w.way} ${w.direction}`);
    expect(named(other), q.id).not.toEqual(named(truth));
    // the faster way it would be is the forbidden one
    if (truth !== "no route" && other !== "no route" && other.seconds < truth.seconds)
      if (q.forbidden.length)
        expect(
          q.forbidden.some((f) => uses(q, other, f)),
          q.id,
        ).toBe(true);
  }
});
