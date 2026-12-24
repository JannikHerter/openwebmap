import type { AskStop } from "@openwebmap/shared/ask";
import { expect, it } from "vitest";
import { type Lexicon, parseRules } from "../src/parse/rules.ts";

/**
 * Whole classes of sentences instead of single ones: every wish next to every other, in every
 * order and with every word that joins them. What comes out has to be right or handed back.
 */

const lexicon: Lexicon = { isDish: (w) => ["pizza", "maultaschen"].includes(w) };
/** The first stop, if the question is understood completely. */
function sure(question: string, before?: string): AskStop | undefined {
  const previous = before ? parseRules(before, undefined, lexicon).query : undefined;
  const { query, left } = parseRules(question, previous, lexicon);
  return left.length ? undefined : query?.stops[0];
}

/** What a stop asks for, without what it mustn't be. */
const wanted = (s: AskStop | undefined) =>
  JSON.stringify([
    [s?.find, s?.cuisine ?? [], s?.dish ?? [], s?.name ?? ""],
    s?.traits.filter((t) => !t.not).map((t) => t.id),
    s?.nearby,
  ]);

const LISTS = [
  {
    places: ["Restaurant", "Hotel"],
    nots: ["ohne", "kein", "nicht"],
    joins: [" und ", " oder ", ", ", " & ", "/", " + ", " und keine ", " noch "],
    things: ["Hunde", "Livemusik", "Terrasse", "WLAN", "Pizza", "Spielplatz", "Bar", "Kinder"],
  },
  {
    places: ["restaurant", "hotel"],
    nots: ["without", "no", "not"],
    joins: [" and ", " or ", ", ", " & ", "/", " + ", " nor ", " and no "],
    things: ["dogs", "live music", "terrace", "wifi", "pizza", "playground", "bar", "kids"],
  },
];

it("wants nothing that stands in a list behind a not, whatever joins it", () => {
  for (const { places, nots, joins, things } of LISTS)
    for (const place of places) {
      const plain = wanted(sure(place));
      const allRight = (question: string, before?: string) => {
        const stop = sure(question, before);
        if (stop) expect(wanted(stop), `${before ?? ""} > ${question}`).toBe(plain);
        return stop;
      };
      for (const not of nots)
        for (const thing of things) {
          const alone = allRight(`${place}, ${not} ${thing}`);
          // (nor is it dropped)
          if (alone) expect(alone.traits.length + Object.keys(alone.not ?? {}).length).toBe(1);
          allRight(`${not} ${thing}`, `${place} in Ulm`);
          for (const more of things)
            for (const join of joins) {
              if (more === thing) continue;
              const both = allRight(`${place} ${not} ${thing}${join}${more}`);
              if (both) expect(both, `${thing}${join}${more}`).not.toEqual(alone);
            }
        }
    }
});

const BESIDES = [
  {
    ...{
      places: ["Café", "Restaurant", "Hotel"],
      near: ["nahe einem Park", "neben einem Spielplatz"],
    },
    joins: [" und ", ", ", " & ", " + "],
    wishes: { "mit WLAN": "wifi", "ohne Hunde": "dogs", "mit Terrasse": "outdoorSeating" },
  },
  {
    ...{ places: ["café", "restaurant", "hotel"], near: ["near a park", "next to a playground"] },
    joins: [" and ", ", ", " & ", " + "],
    wishes: { "with wifi": "wifi", "without dogs": "dogs", "with a terrace": "outdoorSeating" },
  },
];

it("gives a wish behind what is close by to the place itself", () => {
  let seen = 0;
  for (const { places, near, joins, wishes } of BESIDES)
    for (const place of places)
      for (const beside of near)
        for (const join of joins)
          for (const [wish, id] of Object.entries(wishes)) {
            const question = `${place} ${beside}${join}${wish}`;
            const stop = sure(question);
            if (!stop) continue;
            seen++;
            expect(stop.traits, question).toMatchObject([{ id }]);
            expect(stop.nearby, question).toHaveLength(1);
            expect(stop.nearby[0]?.traits ?? [], question).toEqual([]);
          }
  expect(seen).toBeGreaterThan(100);
});

type Seen = { there: boolean; optional?: boolean | undefined };
const trait = (id: string) => (s: AskStop) => {
  const found = s.traits.find((t) => t.id === id);
  return { there: !!found, optional: found?.optional };
};
const price = (s: AskStop) => ({ there: !!s.price, optional: s.price?.optional });
const near = (s: AskStop) => ({ there: s.nearby.length === 1, optional: s.nearby[0]?.optional });
const day = (s: AskStop) => ({ there: s.time?.day === "su", optional: s.time?.optional });
const until = (s: AskStop) => ({ there: !!s.time?.until, optional: s.time?.optional });
const EASED: Array<{
  place: string;
  before: string[];
  behind: string;
  wishes: Array<[string, (s: AskStop) => Seen]>;
}> = [
  {
    place: "Restaurant",
    before: ["am liebsten", "idealerweise", "wenn möglich"],
    behind: "wenn möglich",
    wishes: [
      ["vegan", trait("vegan")],
      ["mit Terrasse", trait("outdoorSeating")],
      ["ohne Hunde", trait("dogs")],
      ["nahe einem Park", near],
      ["unter 15 €", price],
      ["sonntags offen", day],
      ["bis 22 Uhr offen", until],
    ],
  },
  {
    place: "museum",
    before: ["ideally", "if possible"],
    behind: "if possible",
    wishes: [
      ["quiet", trait("quiet")],
      ["with wifi", trait("wifi")],
      ["no dogs", trait("dogs")],
      ["near a park", near],
      ["under €15", price],
      ["open on Sunday", day],
      ["open until 10 pm", until],
    ],
  },
];

it("eases the wish that an ideally is about, and no other", () => {
  const check = (question: string, firm: (s: AskStop) => Seen, eased: (s: AskStop) => Seen) => {
    const stop = sure(question);
    expect(stop, question).toBeDefined();
    if (!stop) return;
    expect(firm(stop).there && eased(stop).there, question).toBe(true);
    expect([!!firm(stop).optional, !!eased(stop).optional], question).toEqual([false, true]);
  };
  for (const { place, before, behind, wishes } of EASED)
    for (const [a, isA] of wishes)
      for (const [b, isB] of wishes) {
        // (a day and an hour are one wish)
        if (a === b || [isA, isB].every((f) => f === day || f === until)) continue;
        for (const ideally of before) {
          check(`${place} ${ideally} ${a}, ${b}`, isB, isA);
          check(`${place}, ${ideally} ${a}, ${b}`, isB, isA);
          check(`${place}, ${a}, ${ideally} ${b}`, isA, isB);
        }
        check(`${place} ${a} ${behind}, ${b}`, isB, isA);
        check(`${place} ${a}, ${b} ${behind}`, isA, isB);
      }
});
