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

const FOODS = [
  ["ein Italiener", "ein Grieche", "ein Burger", "ein Döner", "eine Bar", "ein Café", "ein Eis"],
  ["an Italian", "a Greek", "a burger", "sushi", "a bar", "a café", "ice cream", "dinner"],
];
const JOINS = [
  [" und ", " oder ", " und dazu ", "/", " & ", " nach dem Essen, "],
  [" and ", " or ", "/", " & ", " and also "],
];

it("asks one place for two sorts of food only if one place can be both", () => {
  const sorts = (s: AskStop) =>
    [s.cuisine, s.dish, s.find.length < 7 ? s.find : undefined].filter((all) => all?.length);
  let both = 0;
  for (const [i, foods] of FOODS.entries())
    for (const one of foods)
      for (const other of foods)
        for (const join of JOINS[i] as string[]) {
          if (one === other) continue;
          const question = `${one}${join}${other}`;
          const [stop, a, b] = [sure(question), sure(one), sure(other)];
          if (!stop || !a || !b) continue;
          // the same sort of thing, and both of them: "Italian or Greek", "a bar or a café"
          expect(sorts(stop).length, question).toBeLessThanOrEqual(1);
          const all = JSON.stringify(sorts(stop));
          // ("a bar or dinner" is any place to eat, bars too)
          for (const each of [a, b])
            for (const value of sorts(each).flat())
              if (!stop.find.includes(value ?? "")) expect(all, question).toContain(value);
          both++;
        }
  expect(both).toBeGreaterThan(30);
});

it("goes on with another stop, or with another wish, and mixes neither", () => {
  const places = ["Kino", "Museum", "Italiener", "Pizza", "Bar", "Rewe", "Hotel", "Restaurant"];
  const brands: Lexicon = {
    ...lexicon,
    brand: (w) => (w === "rewe" ? { name: "REWE", find: ["shop=supermarket"] } : undefined),
  };
  for (const first of places)
    for (const second of [...places, "essen"]) {
      if (first === second) continue;
      const [a, b] = [first, second].map((q) => parseRules(q, undefined, brands).query?.stops[0]);
      const after = (words: string) =>
        parseRules(words, parseRules(first, undefined, brands).query, brands);
      for (const then of ["und danach", "danach", "und dann", "anschließend"])
        expect(after(`${then} ${second}`), `${first} > ${then} ${second}`).toMatchObject({
          left: [],
          query: { stops: [a, b] },
        });
      const { query, left } = after(`lieber ${second}`);
      // ("Restaurant" and then "lieber essen" says nothing new)
      if (left.length || second === "essen") continue;
      const stop = query?.stops[0];
      const named = `${first} > lieber ${second}`;
      expect(query?.stops, named).toHaveLength(1);
      expect([stop?.name, stop?.dish, stop?.cuisine], named).toEqual([
        b?.name,
        b?.dish,
        b?.cuisine,
      ]);
    }
});

it("finds a lake behind every small word, or hands it back", () => {
  for (const place of ["Hotel", "Café", "Park"])
    for (const words of [
      ...["am See", "am see", "an einem See", "neben einem See", "in der Nähe von einem See"],
      ...["mit See", "nahe dem See", "beim See", "by the lake", "near a lake", "au bord du lac"],
      ...["mit Blick auf den See", "zwischen Wald und See", "über dem See", "im See"],
    ]) {
      const question = `${place} ${words}`;
      const stop = sure(question);
      if (stop) expect(stop.nearby, question).toMatchObject([{ find: ["water=lake"] }]);
    }
  expect(sure("Hotel an einem See")).toBeDefined();
  expect(sure("Restaurant to see")?.nearby).toEqual([]);
});

it("takes the shop next door for no name of the place", () => {
  const brands: Lexicon = {
    ...lexicon,
    brand: (w) => {
      if (w === "aldi") return { name: "Aldi", find: ["shop=supermarket"] };
      return w === "burger king" ? { name: "Burger King", find: ["amenity=fast_food"] } : undefined;
    },
  };
  for (const brand of ["Aldi", "Burger King"])
    for (const beside of [
      "neben",
      "neben dem",
      "direkt neben",
      "bei",
      "next to",
      "near",
      "naast",
    ]) {
      const { query, left } = parseRules(`Café ${beside} ${brand}`, undefined, brands);
      expect(query?.stops[0]?.name, `${beside} ${brand}`).toBeUndefined();
      expect(left.join(" "), `${beside} ${brand}`).toContain(brand);
    }
  expect(parseRules("Aldi in der Nähe", undefined, brands).query?.stops[0]?.name).toBe("Aldi");
});
