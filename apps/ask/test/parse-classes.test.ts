import type { AskStop } from "@openwebmap/shared/ask";
import { expect, it, vi } from "vitest";
import { type Lexicon, parseRules } from "../src/parse/rules.ts";

/**
 * Whole classes of sentences instead of single ones: every wish next to every other, in every
 * order and with every word that joins them. What comes out has to be right or handed back.
 */

// (thousands of sentences take their time on a busy machine)
vi.setConfig({ testTimeout: 60_000 });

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

it("eats somewhere to eat, whatever is beside it", () => {
  const foods = [
    ...["Frühstück", "Brunch", "vegan", "glutenfrei", "Kuchen", "Pizza", "Döner", "Italiener"],
    ...["Mittagstisch", "vegan essen", "breakfast", "cake", "sushi", "ontbijt", "petit déjeuner"],
  ];
  const besides: Array<[words: string, find: string]> = [
    ...["am See", "an einem See", "neben einem See", "by the lake", "near a lake"].map(
      (w): [string, string] => [w, "water=lake"],
    ),
    ...["mit Spielplatz", "neben einem Spielplatz", "near a playground", "bij een speeltuin"].map(
      (w): [string, string] => [w, "leisure=playground"],
    ),
    ...["near a park", "neben dem Park", "près d'un parc"].map((w): [string, string] => [
      w,
      "leisure=park",
    ]),
  ];
  let both = 0;
  for (const food of foods)
    for (const [beside, find] of besides)
      for (const question of [`${food} ${beside}`, `${beside} ${food}`]) {
        const stop = sure(question);
        if (!stop) continue;
        expect(stop.find, question).toContain("amenity=restaurant");
        expect(stop.nearby, question).toMatchObject([{ find: [find] }]);
        both++;
      }
  expect(both).toBeGreaterThan(foods.length * besides.length);
  // (a lake has no breakfast, and a museum may be a second wish)
  for (const question of [
    ...["See mit Frühstück", "Spielplatz mit Kuchen", "vegan im Park", "playground with brunch"],
    ...["Frühstück, Museum", "Frühstück und Museum", "Pizza mit Eis", "vegan und ein Kino"],
  ])
    expect(sure(question), question).toBeUndefined();
  for (const question of ["Kuchen im Museum", "Hotel mit Frühstück", "veganer Supermarkt"])
    expect(sure(question)?.traits, question).toHaveLength(1);
});

it("asks for any of the dishes only where the question says or", () => {
  const dishes = ["Schnitzel", "Pommes", "Pizza", "Salat", "Burger", "Maultaschen", "Suppe"];
  for (const one of dishes)
    for (const other of dishes) {
      if (one === other) continue;
      for (const join of [" mit ", " und ", " & ", " + ", ", ", " mit einem ", " with ", " and "])
        expect(sure(`${one}${join}${other}`), `${one}${join}${other}`).toBeUndefined();
      for (const join of [" oder ", "/", " or ", " oder eine "])
        expect(sure(`${one}${join}${other}`)?.dish, `${one}${join}${other}`).toEqual(
          expect.arrayContaining([one, other]),
        );
      const list = `Falafel, ${one} oder ${other}`;
      expect(sure(list)?.dish, list).toEqual(expect.arrayContaining(["Falafel", one, other]));
      // two words in a row are one dish, and not either of them
      expect(sure(`${one} ${other}`)?.dish, `${one} ${other}`).toContain(`${one} ${other}`);
      expect(sure(`${one} ${other}`)?.dish, `${one} ${other}`).not.toContain(one);
      expect(sure(`mit ${other}`, one), `${one} > mit ${other}`).toBeUndefined();
    }
});

it("takes no word for one that is only spelled like it without its dots", () => {
  for (const word of ["Küchen", "Kuechen", "Bürger", "Buerger", "Bär", "thé", "Pärk"])
    for (const question of [word, `${word} in Ulm`, `Wo gibt es ${word}`, `Restaurant mit ${word}`])
      expect(sure(question), question).toBeUndefined();
  for (const word of ["Kuchen", "Burger", "Baeckerei", "Bäckerei", "Backerei", "Döner", "Doener"])
    for (const question of [word, `${word} in Ulm`, `Wo gibt es ${word}`])
      expect(sure(question), question).toBeDefined();
  expect(sure("warme Küche in Ulm")?.time?.kitchen).toBe(true);
});

it("knows that a town may be an everyday word, and that 'in town' is the map's", () => {
  for (const what of ["restaurant", "italiener", "frühstück", "bäcker", "hotel"])
    for (const [town, name] of [
      ["essen", "Essen"],
      ["nice", "Nice"],
    ])
      for (const more of ["", ", sonntag offen", " mit terrasse", " am sonntag"]) {
        const { query, left } = parseRules(`${what} in ${town}${more}`, undefined, lexicon);
        if (more === " mit terrasse" && what === "bäcker") continue;
        // (whether a hotel has a room on Sunday nobody knows)
        if (more === " am sonntag" && what === "hotel") continue;
        expect([query?.where, left], `${what} in ${town}${more}`).toEqual([
          { kind: "place", text: name },
          [],
        ]);
      }
  expect(sure("restaurants in nice places")).toBeDefined();
  for (const said of [
    "Café in der Stadt",
    "Café in der Stadt am Sonntag",
    "café in town",
    "café in the city with wifi",
    "café in de stad",
    "café dans la ville",
    "café en ville",
  ]) {
    const { query, left } = parseRules(said, undefined, lexicon);
    expect([query?.where, left], said).toEqual([{ kind: "map" }, []]);
  }
});

it("hands back what no query can say, in every order", () => {
  const all = [
    // closed
    "Welche Museen haben montags zu?",
    "Bäcker der sonntags zu hat",
    "Hat das Museum heute zu?",
    // for children
    ...["Museum für Kinder", "Museum für die ganze Familie", "museum for kids"],
    ...["musée pour enfants", "Zwembad voor kinderen", "family friendly pub", "kids friendly cafe"],
    // how, and no place
    ...["bar à bière", "bar à jus", "Bank mit Aussicht"],
    ...["bar à vins", "restaurant à volonté", "restaurant à thème", "restaurant in style"],
    ...["Essen bei Kerzenschein", "Hotel in zentraler Lage", "Hotel in toller Lage"],
    // one day
    ...["Restaurant am Muttertag", "Restaurant am Valentinstag", "Café am Neujahrstag"],
    // the parking is to be free, not the hotel
    ...["Hotel mit kostenlosem Parkplatz", "Hôtel avec parking gratuit", "Bank am See"],
    ...["musée avec toilettes gratuites", "bar avec concert gratuit"],
    // no place, and no hour
    ...["A romantic place for dinner on Saturday", "Biergarten bei schönem Wetter"],
    ...["Museum open late on Thursday", "Musée ouvert tard le jeudi"],
  ];
  for (const question of all) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(left, question).not.toEqual([]);
    expect(query?.where ?? { kind: "map" }, question).toEqual({ kind: "map" });
  }
  for (const question of [
    ...["Museum mit Kindern", "Spielplatz für Kinder", "Café mit Spielecke für Kinder"],
    "Biergarten mit Spielplatz für die Kinder",
  ])
    expect(sure(question), question).toBeDefined();
});

it("takes later and earlier for no time of day", () => {
  const first = parseRules("Italienisches Restaurant am Freitag um 19 Uhr", undefined, lexicon);
  for (const said of ["später", "früher", "lieber später", "etwas früher", "later", "plus tard"]) {
    const { query, left } = parseRules(said, first.query, lexicon);
    expect(left, said).not.toEqual([]);
    if (said !== "plus tard") expect(query?.stops[0]?.time?.at, said).toBe("19:00");
  }
});

it("knows the park one walks in from the one one drives to", () => {
  for (const said of [
    ...["where can we park", "where do I park", "somewhere to park near the station"],
    ...[
      "where can you park for free",
      "Wo parke ich am besten?",
      "I need to park",
      "where to park",
    ],
  ])
    expect(sure(said)?.find, said).toEqual(["amenity=parking"]);
  for (const said of [
    ...[
      "park",
      "café next to park",
      "a park with shade",
      "close to park",
      "Park in Ulm",
      "go to park",
    ],
  ])
    expect(JSON.stringify(sure(said)) ?? "leisure=park", said).toContain("leisure=park");
  expect(sure("Hotel mit WLAN und Parkplatz")).toMatchObject({
    traits: [{ id: "wifi" }, { id: "parking" }],
    nearby: [],
  });
});

it("wants a house's own car park and toilets, with an article too", () => {
  for (const [said, id] of [
    ...["Hotel mit einem Parkplatz", "hotel with a car park", "hôtel avec un parking"].map(
      (said) => [said, "parking"],
    ),
    ...["Restaurant mit einer Toilette", "restaurant met een toilet", "café avec un WC"].map(
      (said) => [said, "toilets"],
    ),
  ] as Array<[string, string]>)
    expect(sure(said), said).toMatchObject({ traits: [{ id }], nearby: [] });
  expect(sure("hotel with a car park if possible")?.traits).toEqual([
    { id: "parking", optional: true },
  ]);
  // what is said behind them is about them, not about the house
  for (const said of [
    ...["Restaurant mit einer Toilette, die barrierefrei ist", "restaurant avec wc accessible"],
    ...["restaurant with a toilet that is wheelchair accessible"],
  ])
    expect(sure(said), said).toMatchObject({ traits: [{ id: "wheelchairToilet" }], nearby: [] });
  for (const said of [
    ...["hotel with a car park that is free", "Museum mit Parkplatz, der kostenlos ist"],
    ...["Hotel mit einem Parkplatz, der beleuchtet ist", "hotel with a car park which is quiet"],
    ...["Restaurant mit einer Toilette, das barrierefrei ist"],
    // and "or" never adds a kind of place
    ...["Restaurant mit einer Toilette oder einem Spielplatz"],
    ...["Restaurant mit einem Parkplatz oder einer Toilette", "hotel with a car park or wifi"],
  ]) {
    const { query, left } = parseRules(said, undefined, lexicon);
    expect(left, said).not.toEqual([]);
    expect(query?.stops[0]?.find, said).toHaveLength(1);
  }
  for (const said of ["Hotel mit einem Parkplatz oder einer Tiefgarage", "hotel met parking"])
    expect(sure(said), said).toMatchObject({
      find: ["tourism=hotel"],
      traits: [{ id: "parking" }],
    });
  expect(sure("Hotel mit einem Parkplatz und ruhig")?.traits).toHaveLength(2);
  // so it is behind a question about a restaurant, but a toilet alone is what is looked for
  for (const said of [
    ...["mit einer Toilette, die barrierefrei ist?", "auch mit einem barrierefreien WC?"],
    ...["with an accessible toilet?", "avec des toilettes accessibles ?"],
  ])
    expect(sure(said, "Restaurant mit WLAN"), said).toMatchObject({
      find: ["amenity=restaurant"],
      traits: [{ id: "wifi" }, { id: "wheelchairToilet" }],
    });
  expect(sure("wo ist eine barrierefreie Toilette?", "Restaurant")).toMatchObject({
    find: ["amenity=toilets"],
    traits: [{ id: "wheelchair" }],
  });
  // "in a quiet street" is the hotel
  expect(sure("hôtel avec parking au calme")?.traits).toEqual([{ id: "parking" }, { id: "quiet" }]);
  // a playground has none
  for (const said of [
    ...["Spielplatz mit einer Toilette", "restaurant with a car park close by"],
    ...["Restaurant mit einem Parkplatz in der Nähe", "restaurant with a car park next to it"],
  ])
    expect(sure(said), said).toMatchObject({ traits: [], nearby: [{ withinM: 300 }] });
  expect(sure("Museum mit Parkplatz Eintritt frei")?.traits).toEqual([
    { id: "parking" },
    { id: "free" },
  ]);
});

it("doesn't take the restaurant next door for the hotel's own", () => {
  for (const said of ["Hotel mit Restaurant", "gym with a pool", "hotel met zwembad"])
    expect(parseRules(said, undefined, lexicon).left, said).not.toEqual([]);
  for (const said of ["Hotel mit Restaurant in der Nähe", "hotel near a restaurant"])
    expect(sure(said)?.nearby[0]?.find, said).toEqual(["amenity=restaurant"]);
});

it("sits on a bench and gets money from a bank", () => {
  for (const said of [
    "Park mit Bänken",
    "Spielplatz mit Bänken",
    "Park mit Bank",
    "park with benches",
  ])
    expect(sure(said)?.nearby[0]?.find, said).toEqual(["amenity=bench"]);
  for (const said of ["Bank in Ulm", "Welche Banken haben offen"])
    expect(sure(said)?.find, said).toEqual(["amenity=bank"]);
});

it("knows the free wifi of every spelling", () => {
  for (const said of [
    ...["mit kostenlosem WLAN", "mit gratis WLAN", "mit freiem WLAN", "with free wifi"],
    ...["with free wi-fi", "met gratis wifi", "avec wifi gratuit"],
  ])
    expect(sure(`Café ${said}`)?.traits, said).toEqual([{ id: "wifi" }]);
});

it("looks for no place called winter", () => {
  for (const when of [
    ...["im Winter", "im Sommer", "im Herbst", "in den Ferien", "in den Sommerferien", "im Urlaub"],
    ...["an Weihnachten", "im Januar", "im Schnee", "in der Mittagspause"],
    ...["in winter", "in the summer", "in the snow", "in de zomer", "en hiver"],
  ]) {
    const { query, left } = parseRules(`Museum ${when}`, undefined, lexicon);
    expect(query?.where, when).toEqual({ kind: "map" });
    expect(left, when).not.toEqual([]);
  }
});

it("adds a wish after a then that names nowhere to go", () => {
  for (const then of ["dann", "und dann", "und dann noch"])
    for (const [wish, id] of [
      ["mit Terrasse", "outdoorSeating"],
      ["vegan", "vegan"],
      ["mit WLAN", "wifi"],
    ]) {
      const previous = parseRules("Restaurant", undefined, lexicon).query;
      const { query, left } = parseRules(`${then} ${wish}`, previous, lexicon);
      expect(left, `${then} ${wish}`).toEqual([]);
      expect(query?.stops, `${then} ${wish}`).toMatchObject([{ traits: [{ id }] }]);
    }
});

it("eats at the baker's, and not near one", () => {
  const eaten = [
    ["Frühstück", "breakfast"],
    ["Brunch", "brunch"],
  ];
  const houses = ["Bäcker", "Café", "Hotel", "Restaurant"];
  for (const [meal, id] of eaten)
    for (const house of houses) {
      const question = `${meal} beim ${house}`;
      const stop = sure(question);
      expect(stop, question).toMatchObject({ find: sure(house)?.find, nearby: [] });
      expect(stop?.traits, question).toEqual([{ id }]);
      // near one stays near one
      for (const near of ["in der Nähe von einem", "neben einem"])
        expect(sure(`${meal} ${near} ${house}`)?.nearby, near).toHaveLength(1);
    }
  expect(sure("Restaurant beim Museum")).toMatchObject({
    nearby: [{ find: ["tourism=museum"] }],
  });
});

it("adds a where to the question before, or hands it back, and never starts anew", () => {
  const wheres = [
    ...[
      "am See",
      "an einem See",
      "am Strand",
      "im Park",
      "an einem Spielplatz",
      "neben einem Park",
    ],
    ...["in der Nähe vom Museum", "in der Nähe der Kirche", "beim Museum", "by the lake"],
    ...["close to the park", "at the beach", "in the park", "in de buurt van het museum"],
  ];
  for (const before of ["Restaurant", "Hotel", "Café", "Pizza", "Museum"]) {
    const previous = parseRules(before, undefined, lexicon).query;
    for (const where of wheres)
      for (const lead of [
        ...["", "und ", "aber ", "bitte ", "etwas ", "am liebsten ", "am besten ", "wenn möglich "],
        ...["something ", "one ", "ideally ", "preferably ", "please ", "liefst "],
      ]) {
        const question = `${before} > ${lead}${where}`;
        const { query, left } = parseRules(`${lead}${where}`, previous, lexicon);
        expect(query?.stops, question).toHaveLength(1);
        const { nearby, ...stop } = query?.stops[0] ?? {};
        const { nearby: _, ...old } = previous?.stops[0] ?? {};
        expect(stop, question).toEqual(old);
        expect((nearby?.length ?? 0) + left.length, question).toBeGreaterThan(0);
      }
  }
});

it("wants the side dish as well, and hands both back", () => {
  for (const join of ["und", "mit", "und mit", "and", "with", "en", "et"])
    expect(sure(`${join} Pommes`, "Schnitzel"), join).toBeUndefined();
  for (const join of ["und was ist mit", "oder", "lieber"])
    expect(sure(`${join} Pizza`, "Schnitzel")?.dish, join).toContain("Pizza");
});

it("reads a word with its accent the other way round, and the Swiss without an ß", () => {
  for (const [typed, ours] of [
    ["Crèpes", "Crêpes"],
    ["Crèperie", "Crêperie"],
    ["Restaurant mit Aussenplätzen", "Restaurant mit Außenplätzen"],
    ["Restaurant mit Aussenbereich", "Restaurant mit Außenbereich"],
  ] as const) {
    const [a, b] = [sure(typed), sure(ours)];
    expect(b, ours).toBeDefined();
    expect([a?.find, a?.traits, a?.cuisine], typed).toEqual([b?.find, b?.traits, b?.cuisine]);
  }
});

it("takes no food and no town for a kind of place", () => {
  for (const word of ["Chai", "Chai Latte", "Grill", "Plaza", "Bay", "Restaurant in Regen"])
    expect(sure(word), word).toBeUndefined();
});

it("gets what one eats or drinks where the question says, or hands it back", () => {
  const goods = ["Kaffee", "Eis", "Brötchen", "Mittagessen", "Abendessen", "etwas essen", "Kuchen"];
  const houses = ["Bäcker", "Metzger", "Imbiss", "Café", "Restaurant", "Hotel", "Museum", "Kino"];
  for (const thing of goods)
    for (const house of houses)
      for (const at of ["beim", "im"]) {
        const question = `${thing} ${at} ${house}`;
        const { query, left } = parseRules(question, undefined, lexicon);
        const [stop] = query?.stops ?? [];
        if (at === "beim" && ["Museum", "Kino"].includes(house)) {
          expect(stop?.nearby, question).toHaveLength(1);
          continue;
        }
        // never near one, and never only the coffee
        if (stop?.nearby.length) expect(left, question).not.toEqual([]);
        if (!left.length)
          expect(sure(house)?.find, question).toEqual(expect.arrayContaining(stop?.find ?? ["-"]));
      }
  for (const [question, find] of [
    ["coffee at a bakery", "shop=bakery"],
    ["koffie bij de bakker", "shop=bakery"],
    ["Eis bei der Eisdiele", "amenity=ice_cream"],
    ["vegan essen beim Bäcker", "shop=bakery"],
  ] as const)
    expect(sure(question), question).toMatchObject({ find: [find], nearby: [] });
  expect(sure("Mittagessen beim Metzger")).toBeUndefined();
  for (const thing of goods) {
    const { query, left } = parseRules(`${thing} in Essen`, undefined, lexicon);
    expect([query?.where, left], thing).toEqual([{ kind: "place", text: "Essen" }, []]);
  }
  // a place beside another one stays that
  for (const question of ["Café beim Bäcker", "Kaffee neben einem Bäcker", "Hotel beim Bäcker"])
    expect(sure(question)?.nearby, question).toMatchObject([{ find: ["shop=bakery"] }]);
});

it("knows that only the user knows which hotel is theirs", () => {
  const theirs = [
    [
      ["mein", "unser"],
      ["Hotel", "Büro", "Campingplatz"],
      ["in der Nähe von %sem", "bei %sem"],
    ],
    [
      ["mein", "unser"],
      ["Kita", "Zahnärztin"],
      ["in der Nähe von %ser", "neben %ser"],
    ],
    [
      ["my", "our"],
      ["hotel", "gym", "dentist", "campsite"],
      ["near %s", "close to %s"],
    ],
    [
      ["mijn", "onze"],
      ["hotel", "camping"],
      ["bij %s", "in de buurt van %s"],
    ],
    [["mon", "notre"], ["hôtel", "camping"], ["près de %s"]],
  ] as const;
  for (const [whose, places, nears] of theirs)
    for (const who of whose)
      for (const place of places)
        for (const near of nears) {
          const own = `${near.replace("%s", who)} ${place}`;
          const question = `Café ${own}`;
          const { query, left } = parseRules(question, undefined, lexicon);
          expect(query?.stops[0]?.nearby ?? [], question).toEqual([]);
          const { where } = query ?? {};
          const asks = where?.kind === "place" && where.text.endsWith(place);
          expect(asks || left.length > 0, question).toBe(true);
          // as an addition, too
          const next = parseRules(own, query, lexicon);
          expect(next.query?.stops[0]?.find, own).toEqual(["amenity=cafe"]);
        }
  expect(parseRules("Café auf dem Weg zu meinem Hotel", undefined, lexicon).query?.where).toEqual({
    ...{ kind: "route", to: "meinem Hotel" },
  });
  // what is eaten there is nobody's place
  for (const question of ["Wo gibt es mein Frühstück", "I need my coffee", "für mein Mittagessen"])
    expect(sure(question), question).toBeDefined();
});

it("takes no adjective for a town: after an 'a' comes no name", () => {
  const kinds = [
    ...["fancy", "small", "traditional", "hidden", "lovely"].map((w) => `at a ${w} restaurant`),
    ...["kleinen", "romantischen", "urigen"].map((w) => `in einem ${w} Restaurant`),
    ...["petit", "vieux", "joli"].map((w) => `dans un ${w} restaurant`),
    ...["klein", "oud", "knus"].map((w) => `in een ${w} restaurant`),
    ...["in Laufweite", "im Innenhof", "in the neighbourhood", "dans le quartier", "in de buurt"],
    ...["in schöner Lage", "in Strandnähe", "in Gehdistanz", "in dieser Stadt", "in small places"],
    // when, and not where
    ...["am ersten Weihnachtstag", "am Karfreitag", "am Ostermontag", "à Noël", "in two hours"],
    ...["in zwei Stunden", "over drie uur", "dans deux heures", "in a few days"],
  ];
  for (const where of kinds) {
    const question = `dinner ${where}`;
    const { query } = parseRules(question, undefined, lexicon);
    expect(query?.where.kind, question).not.toBe("place");
    const before = parseRules("Café in Ulm", undefined, lexicon).query;
    const next = parseRules(where, before, lexicon);
    if (next.query && !next.left.length && next.query.where.kind === "place")
      expect(next.query.where.text, where).toBe("Ulm");
  }
  for (const [question, text] of [
    ["restaurant in augsburg", "augsburg"],
    ["restaurant près de paris", "paris"],
    ["Restaurant in der Friedrichsau", "Friedrichsau"],
    ["a cafe near the old town", "old town"],
    ["a cafe near the train station", "train station"],
    ["restaurant près de la cathédrale", "cathédrale"],
    ["Restaurant in Hof", "Hof"],
    ["Café im Stadtteil Söflingen", "Söflingen"],
  ] as const)
    expect(parseRules(question, undefined, lexicon).query?.where, question).toEqual({
      ...{ kind: "place", text },
    });
});

it("keeps the 'my' of words it doesn't know, so that the app asks", () => {
  const theirs = {
    "near my": ["school", "apartment", "university", "parents"],
    "in der Nähe von meinem": ["Bruder", "Arbeitsplatz"],
    "près de mon": ["école", "appartement"],
    "in de buurt van mijn": ["school", "moeder"],
  };
  for (const [near, places] of Object.entries(theirs))
    for (const place of places) {
      const { query } = parseRules(`Café ${near} ${place}, with wifi`, undefined, lexicon);
      const text = `${near.split(" ").at(-1)} ${place}`;
      expect(query?.where, text).toEqual({ kind: "place", text });
    }
});

it("takes coffee to go away, and goes to a museum", () => {
  const takes = (question: string) =>
    parseRules(question, undefined, lexicon).query?.stops[0]?.traits.some(
      (t) => t.id === "takeaway",
    );
  for (const thing of ["coffee", "pizza", "food", "ice cream"])
    expect(takes(`${thing} to go near the station`), thing).toBe(true);
  for (const who of ["I want", "we need", "I'd like", "a nice place", "where"])
    for (const to of ["to a museum", "to the bank", "for dinner"])
      expect(takes(`${who} to go ${to}`), `${who} ${to}`).toBeFalsy();
});

it("has no lunch and no breakfast at eleven in the evening", () => {
  for (const question of [
    ...["a late lunch on Sunday", "late breakfast", "late brunch"],
    ...["spätes Frühstück", "spätes Mittagessen", "un déjeuner tard"],
    ...["frühes Abendessen", "late dinner", "late afternoon coffee"],
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    const at = /afternoon/.test(question) ? "15:00" : undefined;
    expect(query?.stops[0]?.time?.at, question).toBe(at);
    expect(left.length, question).toBeGreaterThan(0);
  }
});

it("goes to the lake when somebody wants to go there, and by it when they want something there", () => {
  const before = parseRules("ein ruhiges Café mit WLAN", undefined, lexicon).query;
  const next = (question: string) => parseRules(question, before, lexicon);
  for (const question of [
    ...["Ich möchte an den See", "Ich will an den Strand", "Wir möchten in den Zoo"],
    ...["take me to a museum", "je veux aller à la plage", "can we go to the zoo"],
  ]) {
    const { query, left } = next(question);
    const [stop] = query?.stops ?? [];
    expect(left.length || !stop?.find.includes("amenity=cafe"), question).toBeTruthy();
    if (!left.length) expect(stop, question).toMatchObject({ traits: [], nearby: [] });
  }
  for (const question of [
    ...["am See", "something by the lake", "ich hätte gern etwas am See"],
    ...["ich möchte am See sitzen", "I want to sit by the lake", "can we sit by the lake?"],
  ])
    expect(next(question).query?.stops[0], question).toMatchObject({ find: ["amenity=cafe"] });
  // "it needn't have any" is no wish for a place without
  for (const question of ["ohne WLAN geht auch", "without wifi is fine too"])
    expect(next(question).left.length, question).toBeGreaterThan(0);
});

it("knows an outdoor pool from an indoor one", () => {
  const traits = (question: string) =>
    parseRules(question, undefined, lexicon).query?.stops[0]?.traits.map((t) => t.id);
  expect(traits("Welches Freibad hat heute offen?")).toEqual(["outdoor"]);
  expect(traits("Hallenbad")).toEqual(["indoor"]);
  expect(traits("Schwimmbad")).toEqual([]);
  expect(traits("Schwimmbad draußen")).toEqual(["outdoor"]);
  // which of two pools, or a pool or a lake, no query can say
  for (const question of ["Schwimmbad, kein Freibad", "Freibad oder See", "Café oder Hallenbad"])
    expect(parseRules(question, undefined, lexicon).left.length, question).toBeGreaterThan(0);
});

it("takes no town for the cheese that is named after it", () => {
  const menus: Lexicon = {
    ...lexicon,
    isDish: (word) => ["gouda", "nizza", "parma", "napoli"].includes(word) || lexicon.isDish(word),
  };
  for (const town of ["Gouda", "Nizza", "Parma", "Napoli"])
    for (const kind of ["Restaurant", "Hotel", "Café"])
      expect(parseRules(`${kind} in ${town}`, undefined, menus).query, town).toMatchObject({
        ...{ stops: [{ traits: [] }], where: { kind: "place", text: town }, notUnderstood: [] },
      });
  const { query, left } = parseRules("restaurant in gouda", undefined, menus);
  expect(query?.stops[0]?.dish ?? left).toEqual(["gouda"]);
  expect(left).toEqual(["gouda"]);
});

it("loses no word because it looks like a small one with an ending", () => {
  for (const word of ["haven", "haves", "wases", "nots", "fores", "youes"])
    expect(parseRules(`restaurant ${word}`, undefined, lexicon).left, word).toEqual([word]);
});

it("calls nothing the cheapest where nobody knows a price", () => {
  for (const question of ["billigste Tankstelle", "cheapest restaurant"])
    expect(parseRules(question, undefined, lexicon).left.length, question).toBe(1);
  expect(parseRules("cheapest pizza under €10", undefined, lexicon)).toMatchObject({
    ...{ query: { sort: "price" }, left: [] },
  });
  // "next Sunday" isn't the nearest
  const { query } = parseRules("Museum nächsten Sonntag", undefined, lexicon);
  expect(query?.sort).toBeUndefined();
  expect(query?.where).toEqual({ kind: "map" });
});

/** The question before a follow-up. */
const ask = (question: string) => parseRules(question, undefined, lexicon).query;

it("never looks for what somebody wants anything but", () => {
  for (const what of ["pizza", "Italian", "a museum", "sushi", "a bar"])
    for (const said of [`anything but ${what}`, `restaurant, anything but ${what}`]) {
      const { query, left } = parseRules(said, undefined, lexicon);
      const [stop] = query?.stops ?? [];
      const wants = stop?.dish || stop?.cuisine || stop?.find.some((f) => /museum|bar/.test(f));
      expect(left.length > 0 || !wants, said).toBe(true);
    }
  for (const said of ["any restaurant but Italian", "any place but a museum", "any shop but Aldi"])
    expect(parseRules(said, undefined, lexicon).left.length, said).toBeGreaterThan(0);
  expect(parseRules("any café but with wifi", undefined, lexicon).left).toEqual([]);
});

it("makes a stop of its own of the evening's meal", () => {
  const evenings = {
    ...{ und: ["abends", "heute Abend"], and: ["tonight"], en: ["'s avonds"], et: ["le soir"] },
  };
  const meals = { und: "essen", and: "dinner", en: "eten", et: "dîner" };
  for (const [and, whens] of Object.entries(evenings))
    for (const when of whens)
      for (const first of ["Museum", "Café", "Frühstück", "erst Museum, dann Café"]) {
        const said = `${first} ${and} ${when} ${meals[and as "und"]}`;
        const { query, left } = parseRules(said, undefined, lexicon);
        expect(left, said).toEqual([]);
        expect(query?.stops.length, said).toBe(first.startsWith("erst") ? 3 : 2);
        const last = query?.stops.at(-1);
        expect([last?.find.includes("amenity=restaurant"), last?.time?.at], said).toEqual([
          ...[true, "19:00"],
        ]);
        expect(query?.stops[0]?.time?.at, said).toBeUndefined();
      }
  // one place, that is open in the evening
  for (const said of ["vegan essen und abends offen", "Restaurant und abends essen"])
    expect(parseRules(said, undefined, lexicon).query?.stops.length, said).toBe(1);
  // whose clock or price is it?
  for (const said of ["Frühstück um 9 und abends essen", "Frühstück und abends essen unter 15 €"])
    expect(parseRules(said, undefined, lexicon).left.length, said).toBe(1);
});

it("takes a no to the answer before for no wish without", () => {
  for (const said of ["no, Greek", "no, a bar", "no I want Greek", "nein, griechisch"]) {
    const { query, left } = parseRules(said, ask("Italian"), lexicon);
    expect(left.length, said).toBeGreaterThan(0);
    expect(query?.stops[0]?.not, said).toBeUndefined();
  }
  expect(parseRules("no Greek", ask("Italian"), lexicon).query?.stops[0]?.not).toBeDefined();
});

it("doesn't look close by for what is in the house, in a follow-up either", () => {
  for (const said of [
    "mit Pool",
    "mit Restaurant und Bar",
    "with a pool",
    "met zwembad en sauna",
  ]) {
    const { query, left } = parseRules(said, ask("Hotel in Ulm"), lexicon);
    expect(left, said).toEqual([said]);
    expect(query?.stops, said).toMatchObject([{ find: ["tourism=hotel"], nearby: [] }]);
  }
  const { query, left } = parseRules("mit Restaurant in der Nähe", ask("Hotel in Ulm"), lexicon);
  expect(left).toEqual([]);
  expect(query?.stops[0]?.nearby).toHaveLength(1);
});

it("stays where the question before was, for what is wanted there", () => {
  for (const said of ["wo kann ich dort parken?", "where can I park there?"])
    expect(parseRules(said, ask("Restaurant in Ulm"), lexicon).query, said).toMatchObject({
      ...{ stops: [{ find: ["amenity=parking"] }], where: { kind: "place", text: "Ulm" } },
    });
});

it("keeps an outing on its day, and says when it can't check one of two times", () => {
  const days = { "Am Samstag": "sa", Morgen: "tomorrow", "Am Sonntag": "su" };
  for (const [said, day] of Object.entries(days))
    for (const and of ["und abends", "dann abends", "und danach"]) {
      const question = `${said} ins Museum ${and} essen gehen`;
      const { query, left } = parseRules(question, undefined, lexicon);
      expect(left, question).toEqual([]);
      expect(
        query?.stops.map((s) => s.time?.day),
        question,
      ).toEqual([day, day]);
    }
  expect(
    ask("Am Samstag ins Museum und heute Abend essen gehen")?.stops.map((s) => s.time?.day),
  ).toEqual(["sa", "today"]);
  for (const question of [
    ...["Restaurant, das mittags und abends geöffnet hat", "restaurant ouvert midi et soir"],
    ...["restaurant open at noon and in the evening", "Schwimmbad morgens oder abends"],
    ...["Tankstelle rund um die Uhr", "supermarkt die 24 uur open is", "open around the clock"],
    ...["bakery open before 6 am", "bakker die voor 8 uur open is", "Friseur vor 8 Uhr"],
  ])
    expect(parseRules(question, undefined, lexicon).left.length, question).toBeGreaterThan(0);
  expect(ask("Bar bis 24 Uhr")?.stops[0]?.time?.until).toBe("00:00");
});

it("opens for dinner in the evening, and for lunch at noon", () => {
  for (const [question, at] of [
    ...[["dinner tomorrow", "19:00"] as const, ["Abendessen am Samstag", "19:00"] as const],
    ...[
      ["Mittagessen am Sonntag", "12:30"] as const,
      ["dinner on Friday at 8 pm", "20:00"] as const,
    ],
    ...[["a diner open on Sunday", undefined] as const],
  ])
    expect(ask(question)?.stops[0]?.time?.at, question).toBe(at);
});

it("doesn't look for a second bar near a bar with cocktails", () => {
  for (const question of ["Bar mit Cocktails", "bar with cocktails", "Bäckerei mit Kaffee"]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect([left.length, query?.stops[0]?.nearby], question).toEqual([1, []]);
  }
});

it("takes a direction for no town, but Norden for one", () => {
  for (const question of ["Restaurant im Norden", "restaurant in the south", "Hotel im Osten"])
    expect(parseRules(question, undefined, lexicon), question).toMatchObject({
      ...{ query: { where: { kind: "map" } }, left: [expect.any(String)] },
    });
  expect(ask("Hotel in Norden")?.where).toEqual({ kind: "place", text: "Norden" });
});

it("doesn't ask for this minute on another day", () => {
  for (const question of [
    ...["Am Sonntag ins Museum und danach in ein Café, das offen hat"],
    ...["Tomorrow the zoo and then a restaurant that's open"],
  ])
    expect(ask(question)?.stops[1]?.time?.at, question).toBeUndefined();
});

it("reads a comma and an evening as another stop, too", () => {
  for (const first of ["brunchen", "frühstücken", "ins Museum"])
    for (const second of ["in eine Bar", "zum Italiener", "essen gehen"])
      for (const by of [", abends ", " und abends ", ", am Abend "]) {
        const question = `Am Samstag ${first}${by}${second}`;
        const { query, left } = parseRules(question, undefined, lexicon);
        expect(left, question).toEqual([]);
        expect(
          query?.stops.map((s) => [s.time?.day, s.time?.at]),
          question,
        ).toEqual([
          ["sa", undefined],
          ["sa", "19:00"],
        ]);
      }
  // ... but not what is about the same place
  for (const question of ["Café, abends offen", "Restaurant, abends Pizza", "Park, abends ruhig"])
    expect(ask(question)?.stops.length, question).toBe(1);
});

it("begins an English night in the evening, and takes no hotel for open at night", () => {
  expect(sure("Italian on Friday night")?.time).toEqual({ day: "fr", at: "19:00" });
  expect(sure("bar open on Friday night")?.time).toEqual({ day: "fr", at: "23:00" });
  expect(sure("restaurant open at night")?.time).toEqual({ day: "today", at: "23:00" });
  for (const question of ["hotel for one night", "Hotel für eine Nacht", "hotel voor één nacht"])
    expect(sure(question), question).toEqual({
      ...{ find: ["tourism=hotel"], traits: [], nearby: [] },
    });
  for (const question of ["Hotel für heute Nacht", "hotel for tonight", "Hotel am Samstag"]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect([left.length > 0, query?.stops[0]?.time], question).toEqual([true, undefined]);
  }
});

it("loses no word that only begins like a small one", () => {
  for (const word of ["danser", "dansen"])
    expect(parseRules(`bar om te ${word}`, undefined, lexicon).left, word).toEqual([word]);
  expect(parseRules("Glace à la fraise", undefined, lexicon).left).toEqual(["fraise"]);
});

it("reads hours in words, and hands back those that may be two", () => {
  for (const [question, at] of [
    ...[
      ["dinner at half past seven", "19:30"] as const,
      ["dinner at half seven", "19:30"] as const,
    ],
    ...[["Abendessen um halb acht", "19:30"] as const, ["dîner à sept heures", "19:00"] as const],
    ...[
      ["brunch at eleven", "11:00"] as const,
      ["Restaurant um acht Uhr abends", "20:00"] as const,
    ],
    ...[["restaurant demain à partir de 19h", "19:00"] as const],
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect([left, query?.stops[0]?.time?.at, query?.where.kind], question).toEqual([[], at, "map"]);
  }
  for (const question of ["restaurant at seven", "Italian at half seven tomorrow"])
    expect(parseRules(question, undefined, lexicon), question).toMatchObject({
      ...{ query: { where: { kind: "map" } }, left: [expect.any(String)] },
    });
  expect(ask("restaurant at Seven Dials")?.where).toEqual({ kind: "place", text: "Seven Dials" });
  expect(ask("Musée à une heure en train")?.where).toMatchObject({ kind: "reach", withinMin: 60 });
});

it("takes walking distance for near, without a number", () => {
  for (const said of ["within walking distance", "fußläufig erreichbar", "zu Fuß erreichbar"])
    expect(ask(`Restaurant ${said}`)?.where, said).toEqual({ kind: "me" });
  for (const said of ["within walking distance of the station", "fußläufig vom Bahnhof"])
    expect(ask(`café ${said}`)?.where.kind, said).toBe("place");
  expect(ask("Restaurant in 10 Minuten zu Fuß erreichbar")?.where).toMatchObject({ withinMin: 10 });
  expect(parseRules("Restaurant in Ulm in walking distance", undefined, lexicon).left).toEqual([
    "in walking distance",
  ]);
});

it("turns 'isn't', '-free' and 'instead of' around", () => {
  const italian = ask("Italiener")?.stops[0]?.cuisine;
  expect(sure("a restaurant that isn't Italian")).toMatchObject({ not: { cuisine: italian } });
  expect(sure("a restaurant that isn't Italian")?.cuisine).toBeUndefined();
  expect(sure("Restaurant statt Imbiss")?.not).toEqual({ find: ["amenity=fast_food"] });
  expect(sure("a dog-free café")?.traits).toEqual([{ id: "dogs", not: true }]);
  expect(sure("gluten-free bakery")?.traits).toEqual([{ id: "glutenFree" }]);
});

it("keeps 'late' late, and a night pharmacy open at night", () => {
  for (const question of ["supermarket open late on Friday night", "I need a night pharmacy"])
    expect(sure(question)?.time?.at, question).toBe("23:00");
  expect(sure("zwembad dat op woensdagmiddag open is")?.time).toEqual({ day: "we", at: "15:00" });
  expect(sure("lunch tussen de middag")?.time?.at).toBe("12:30");
  const night = { day: "fr", at: "23:00" };
  expect(parseRules("on Friday night", ask("pub"), lexicon).query?.stops[0]?.time).toEqual(night);
  expect(
    parseRules("und ein Hotel", ask("Restaurant heute Abend"), lexicon).query?.stops[0]?.time,
  ).toBeUndefined();
});

it("takes a distance, an age and a group for no hour", () => {
  for (const question of [
    ...["un lac à une heure d'ici", "une plage à deux heures", "lac à 2 heures"],
    ...["Spielplatz für Kinder ab sechs am Nachmittag", "Restaurant für Gruppen ab zehn am Abend"],
    ...["restaurant for groups from eight tonight", "Gruppen ab 6 am Abend Restaurant"],
    ...["dinner for around ten", "a restaurant for around eight tonight", "restaurant at one"],
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(left.length, question).toBe(1);
    expect(query?.stops[0]?.time?.at ?? "19:00", question).toMatch(/^(19|15):00$/);
  }
  for (const question of ["lunch at one", "lunch om een", "lunch um eins"])
    expect(sure(question)?.time?.at, question).toBe("13:00");
});

it("reads keywords with commas as one place", () => {
  for (const [question, trait] of [
    ...[["Brunch, Sonntag vormittags, Café mit Terrasse", "outdoorSeating"] as const],
    ...[["breakfast, tomorrow morning, café with wifi", "wifi"] as const],
    ...[["petit-déjeuner, dimanche matin, café avec terrasse", "outdoorSeating"] as const],
  ])
    expect(sure(question), question).toMatchObject({
      ...{ find: ["amenity=cafe"], traits: [expect.anything(), { id: trait }] },
    });
});

it("looks for no shop when a place is to have something", () => {
  for (const question of [
    ...["Burgerladen mit glutenfreien Brötchen", "Italiener mit veganem Eis"],
    ...["Italian with vegan ice cream", "café with books", "Restaurant mit frischem Brot"],
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(left.length, question).toBe(1);
    expect(query?.stops[0]?.nearby, question).toEqual([]);
    expect(query?.stops[0]?.find.join(), question).not.toMatch(/shop=|ice_cream$/);
  }
  expect(sure("Restaurant mit Supermarkt in der Nähe")?.nearby.length).toBe(1);
  expect(sure("Spielplatz mit Bäckerei")?.nearby.length).toBe(1);
});

it("hands back the person's own words", () => {
  for (const [question, words] of [
    ...[
      ["dinner before eight", "eight"] as const,
      ["dîner avant huit heures", "huit heures"] as const,
    ],
    ...[["a hotel in Ulm within walking distance of the station", "station"] as const],
    ...[["Italian at half seven tomorrow", "at half seven"] as const],
  ])
    expect(parseRules(question, undefined, lexicon).left, question).toContain(words);
  expect(ask("Hotel vom Bahnhof aus zu Fuß erreichbar")?.where).toEqual({
    ...{ kind: "place", text: "Bahnhof" },
  });
  expect(ask("restaurant within 10 minutes' walk")?.where).toMatchObject({ withinMin: 10 });
});

it("eats at noon and in the evening, also behind a pub or a hotel", () => {
  for (const question of [
    "lunch zaterdagmiddag",
    "zaterdagmiddag lunchen",
    "lunch op zaterdagmiddag",
  ])
    expect(sure(question)?.time, question).toEqual({ day: "sa", at: "12:30" });
  expect(sure("zwembad woensdagmiddag open")?.time?.at).toBe("15:00");
  for (const [before, question] of [
    ...[["pub", "pizza on Friday night"] as const, ["bar", "sushi on Friday night"] as const],
    ...[["Hotel in Ulm", "Pizza am Freitagabend"] as const],
  ])
    expect(sure(question, before)?.time, question).toEqual({ day: "fr", at: "19:00" });
  expect(sure("on Friday night", "pub")?.time?.at).toBe("23:00");
});

it("doesn't promise food at a bar", () => {
  for (const question of [
    ...["dinner at a pub", "Kneipe, wo man abends essen kann", "a bar where one can eat"],
    ...["un bar où on peut manger", "een kroeg waar je kan eten", "Biergarten zum Mittagessen"],
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(query?.stops.length, question).toBe(1);
    expect(left.length, question).toBe(1);
  }
  for (const question of ["Café, in dem man abends essen kann", "vegan essen in einer Bar"])
    expect(sure(question), question).toBeDefined();
});

it("takes a number for no village, and keeps an hour in front of a place", () => {
  expect(sure("restaurant rond een uur of acht vanavond")?.time?.at).toBe("20:00");
  expect(sure("dîner à 20h en terrasse")?.time?.at).toBe("20:00");
  for (const question of [
    "restaurant rond acht personen",
    "restaurant at one close to the station",
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(left.length, question).toBeGreaterThan(0);
    expect(JSON.stringify(query?.where), question).not.toMatch(/acht|one/);
  }
  expect(ask("Restaurant in Zeven")?.where).toMatchObject({ text: "Zeven" });
});

it("opens at a meal's time, also when nobody names a day", () => {
  for (const [question, at] of [
    ...[["restaurant for lunch", "12:30"] as const, ["Mittagessen am Bahnhof", "12:30"] as const],
    ...[["un resto pour déjeuner", "12:30"] as const, ["Restaurant zum Abendessen", "19:00"]],
    ...[["zu Mittag essen", "12:30"] as const, ["lunchen met de hond", "12:30"] as const],
  ])
    expect(sure(question as string)?.time, question).toEqual({ day: "today", at });
  expect(sure("zum Mittagessen", "Restaurant am Sonntag")).toMatchObject({
    ...{ find: ["amenity=restaurant"], time: { day: "su", at: "12:30" } },
  });
  expect(sure("lunch now")?.time?.at).toBe("now");
  expect(sure("dinner after 8pm")?.time).toEqual({ day: "today", at: "20:00" });
});

it("takes what is for tonight for another stop", () => {
  for (const question of [
    ...["breakfast and for tonight a restaurant", "Frühstück und für heute Abend ein Restaurant"],
    ...["petit-déjeuner et pour ce soir un restaurant", "Café und noch heute Abend essen"],
    ...["ontbijt en voor vanavond een restaurant", "Café und gegen Abend essen"],
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(left, question).toEqual([]);
    expect(
      query?.stops.map((s) => s.time?.at),
      question,
    ).toEqual([undefined, "19:00"]);
  }
});

it("doesn't promise coffee at a bakery, and keeps what a follow-up is about", () => {
  for (const [question, before, find] of [
    ...[["bakery that serves coffee", undefined, "shop=bakery"] as const],
    ...[["Bäcker, bei dem es Kaffee gibt", undefined, "shop=bakery"] as const],
    ...[["Boulangerie avec du café", undefined, "shop=bakery"] as const],
    ...[["wo man Kaffee trinken kann", "Bäckerei", "shop=bakery"] as const],
    ...[["wo man auch essen kann", "Museum", "tourism=museum"] as const],
    ...[["where we can eat", "pub", "amenity=pub"] as const],
  ]) {
    const { query, left } = parseRules(question, before && ask(before), lexicon);
    expect(left.length, question).toBe(1);
    expect(query?.stops[0]?.find, question).toContain(find);
    expect(query?.stops[0]?.nearby, question).toEqual([]);
  }
  expect(sure("Café, wo man Kaffee trinken kann")).toBeDefined();
  expect(sure("Pizza essen in einer Bar")?.dish).toEqual(["Pizza"]);
  expect(sure("wo kann man essen", "Museum")?.find).toContain("amenity=restaurant");
});

it("tells how far from when, and eases the wish behind the French 'de préférence'", () => {
  for (const question of [
    ...["un musée ouvert dimanche à 1h de metz", "un musée ouvert dimanche à 1h en transports"],
    ...["un zoo ouvert samedi à moins de 2h"],
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(left.length, question).toBeGreaterThan(0);
    expect(query?.stops[0]?.time?.at, question).toBeUndefined();
    expect(query?.where, question).toEqual({ kind: "map" });
  }
  expect(sure("bar ouvert samedi à 2h du matin")?.time?.at).toBe("02:00");
  expect(sure("dîner à 20h de préférence en terrasse")).toMatchObject({
    ...{ time: { day: "today", at: "20:00" }, traits: [{ id: "outdoorSeating", optional: true }] },
  });
  expect(sure("breakfast at one of the cafés near the station")).toBeDefined();
});

it("keeps each day with its own stop, and hands back a second day of the same one", () => {
  for (const [question, first, second] of [
    ["dinner tonight and breakfast tomorrow", "today", "tomorrow"],
    ["Museum am Samstag und Restaurant am Sonntag", "sa", "su"],
    ["Museum am Samstag, Zoo am Sonntag", "sa", "su"],
    ["Friday dinner and Saturday brunch", "fr", "sa"],
    ["Italian on Friday and Greek on Saturday", "fr", "sa"],
    ["dîner ce soir et petit-déjeuner demain", "today", "tomorrow"],
    ["museum op zaterdag en restaurant op zondag", "sa", "su"],
    ["Abendessen und morgen Frühstück", "today", "tomorrow"],
    ["restaurant op zondag en dan maandag een museum", "su", "mo"],
    ["Restaurant heute Abend und morgen früh ein Café", "today", "tomorrow"],
  ]) {
    const { query, left } = parseRules(question as string, undefined, lexicon);
    expect(left, question).toEqual([]);
    expect(
      query?.stops.map((s) => s.time?.day),
      question,
    ).toEqual([first, second]);
  }
  for (const question of [
    ...["Café am Samstag und Sonntag", "Restaurant heute oder morgen", "lunch or dinner"],
    ...["supermarket open today and tomorrow", "Mittagessen oder Abendessen am Sonntag"],
  ])
    expect(sure(question), question).toBeUndefined();
  // the terrace is the café's
  const { query } = parseRules("un café en terrasse et ce soir un restaurant", undefined, lexicon);
  expect(query?.stops.map((s) => s.traits.length)).toEqual([1, 0]);
});

it("takes a meal in a follow-up for the hour, not for a new question", () => {
  for (const [question, before, day, at] of [
    ["for lunch tomorrow", "Italian near the station", "tomorrow", "12:30"],
    ["for dinner at 8", "Italian near the station", "today", "20:00"],
    ["zum Mittagessen am Sonntag", "Italiener in Ulm", "su", "12:30"],
    ["pour dîner ce soir", "restaurant italien", "today", "19:00"],
    // the hour that was named stays, if it is one of that meal's
    ["for dinner", "Italian tonight at 8", "today", "20:00"],
    ["zum Abendessen", "Italiener am Sonntag um 13 Uhr", "su", "19:00"],
  ]) {
    const stop = sure(question as string, before);
    expect(stop?.cuisine, question).toContain("italian");
    expect(stop?.time, question).toEqual({ day, at });
  }
  expect(sure("for lunch", "museum")?.find).toContain("amenity=restaurant");
});

it("reads the French 'où' as where, and 2h by train as a trip", () => {
  for (const [question, before, find] of [
    ["où se garer ?", "restaurant à Ulm", "amenity=parking"],
    ["ou se garer ?", "musée", "amenity=parking"],
    ["où sont les toilettes ?", "parc", "amenity=toilets"],
  ])
    expect(sure(question as string, before)?.find, question).toEqual([find]);
  expect(sure("ou un parc", "musée")?.find).toEqual(["tourism=museum", "leisure=park"]);
  for (const [by, mode] of [
    ["train", "transit"],
    ["route", "car"],
    ["voiture", "car"],
  ])
    expect(ask(`un lac à moins de 2h de ${by}`)?.where).toEqual({
      ...{ kind: "reach", mode, withinMin: 120 },
    });
});

it("hands back what a place isn't there for, and the price of a drink", () => {
  for (const [question, before] of [
    ["wo man frühstücken kann", "Park"],
    ["wo man vegan essen kann", "Kino"],
    ["wo man gut frühstücken kann", "Supermarkt"],
    ["Cocktails unter 10 €", undefined],
    ["Bier unter 4 €", undefined],
  ])
    expect(sure(question as string, before), question).toBeUndefined();
  expect(sure("Pizza unter 10 €")?.price?.max).toBe(10);
  expect(sure("rolstoelvriendelijk restaurant")?.traits).toEqual([{ id: "wheelchair" }]);
  expect(sure("naar het museum")?.find).toEqual(["tourism=museum"]);
});

it("reads any question at once, however often a word is repeated", () => {
  // (a pattern that can read them in many ways would never end)
  for (const head of ["1h ", "train ", "at 10 min ", "zurück ", "restaurant "])
    for (const word of [
      "de ",
      "with ",
      "max ",
      "max. , ",
      "à moins de ",
      "or less ",
      "fahrt ",
      "um ",
    ])
      expect(parseRules(head + word.repeat(90), undefined, lexicon).left, word).toBeDefined();
});

it("gives the day behind a 'then' to that stop, unless it can be the whole outing's", () => {
  const days = (question: string) => {
    const { query, left } = parseRules(question, undefined, lexicon);
    return left.length
      ? left
      : query?.stops.map((s) => `${s.time?.day} ${s.time?.at ?? ""}`.trim());
  };
  for (const question of [
    ...["Abendessen um 20 Uhr und dann morgen früh ein Café"],
    ...["dinner at 8 pm and then tomorrow morning a museum"],
    ...["dîner à 20h et puis demain matin un musée"],
  ])
    expect(days(question), question).toEqual(["today 20:00", "tomorrow 09:00"]);
  expect(days("dinner at 8 and then breakfast tomorrow")).toEqual(["today 20:00", "tomorrow"]);
  expect(days("restaurant om 19 uur en dan morgen museum")).toEqual(["today 19:00", "tomorrow"]);
  expect(days("breakfast, then a museum on Sunday")).toEqual(["su", "su"]);
  // that Saturday's dinner, or today's?
  expect(days("dinner at 8, then a bar on Saturday")).toEqual(["Saturday"]);
  for (const question of [
    ...["Restaurant heute Abend, danach eine Bar, morgen Frühstück"],
    ...["Italian tonight and then a bar and brunch tomorrow"],
  ])
    expect(days(question), question).toEqual(["today 19:00", "today", "tomorrow"]);
  // a bar with something is still another place than tomorrow's breakfast
  for (const question of [
    ...["Museum mit Kindern heute, morgen Frühstück", "museum with kids today, tomorrow brunch"],
    ...["Café mit WLAN heute, morgen Brunch"],
  ])
    expect(days(question), question).toEqual(["today", "tomorrow"]);
  expect(days("Bar mit Livemusik heute Abend und morgen Frühstück")).toEqual([
    ...["today 19:00", "tomorrow"],
  ]);
  // one place on two days can't be asked for
  for (const question of [
    ...["ein Café, das am Samstag offen ist und am Sonntag Brunch hat"],
    ...["Restaurant mit Livemusik am Freitag und Brunch am Sonntag"],
    ...["Café, samstags offen, sonntags Brunch"],
  ])
    expect(sure(question), question).toBeUndefined();
  const { query } = parseRules("Museum und morgen Frühstück", undefined, lexicon);
  expect(query?.stops.map((s) => s.traits.length)).toEqual([0, 1]);
});

it("keeps the hour in a follow-up about another day or the same evening", () => {
  expect(sure("for dinner tonight", "Italian tonight at 8")?.time?.at).toBe("20:00");
  expect(sure("und morgen?", "Italiener heute um 20 Uhr")?.time).toEqual({
    ...{ day: "tomorrow", at: "20:00" },
  });
  // (another sort of place, or another meal, has its own hour)
  for (const [question, before, day] of [
    ["und ein Museum am Sonntag?", "Restaurant heute um 20 Uhr", "su"],
    ["und morgen Frühstück?", "Restaurant heute Abend", "tomorrow"],
    ["and for Sunday brunch?", "dinner at 7", "su"],
    ["et une boulangerie demain ?", "restaurant ce soir", "tomorrow"],
    ["en morgen ontbijt?", "restaurant vanavond", "tomorrow"],
  ])
    expect(sure(question as string, before)?.time, question).toEqual({ day });
  for (const [question, before] of [
    ["und morgen Frühstück?", "Museum heute"],
    ["and brunch on Sunday?", "cinema tonight"],
  ])
    expect(sure(question as string, before)?.find, question).toContain("amenity=restaurant");
  expect(sure("und morgen?", "Restaurant heute bis 22 Uhr")?.time?.until).toBe("22:00");
  expect(sure("and tomorrow?", "restaurant open now")?.time).toEqual({ day: "tomorrow" });
  expect(sure("restaurant ouvert dans moins de 2 heures")).toBeUndefined();
  expect(sure("beer garden under €15")?.price?.max).toBe(15);
});

it("knows whose 'Indisch' it is, and where a name ends before the price", () => {
  expect(sure("waar kan ik Indisch eten")?.cuisine).toEqual(["indonesian"]);
  expect(sure("wo kann ich indisch essen")?.cuisine).toEqual(["indian"]);
  for (const question of [
    "Restaurant in Ulm, Hauptgericht unter 15 €",
    "restaurant in Ulm, main course under €15",
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(left, question).toEqual([]);
    expect(query?.where, question).toEqual({ kind: "place", text: "Ulm" });
  }
  expect(sure("somewhere warm to sit until 6pm")).toBeUndefined();
});

it("gives a second meal or another place on the same day its own hour", () => {
  for (const [question, before] of [
    ["and breakfast?", "dinner tonight"],
    ["und Frühstück?", "Restaurant heute Abend"],
    ["et un petit-déjeuner ?", "restaurant ce soir"],
    ["en ontbijt?", "restaurant vanavond"],
  ]) {
    const stop = sure(question as string, before);
    expect(stop?.time, question).toEqual({ day: "today" });
    expect(stop?.traits, question).toEqual([{ id: "breakfast" }]);
  }
  // the other meal, and not both in one place
  for (const [question, before] of [
    ["und Abendessen?", "Frühstück morgen"],
    ["and dinner?", "breakfast tomorrow"],
    ["et dîner ?", "petit-déjeuner demain"],
    ["en avondeten?", "ontbijt morgen"],
  ]) {
    const stop = sure(question as string, before);
    expect(stop?.time, question).toEqual({ day: "tomorrow", at: "19:00" });
    expect(stop?.traits, question).toEqual([]);
  }
  for (const [question, before] of [
    ["und ein Museum heute?", "Restaurant heute um 20 Uhr"],
    ["and a museum today?", "restaurant today at 8 pm"],
    ["et un musée aujourd'hui ?", "restaurant ce soir"],
    ["en een museum vandaag?", "restaurant vanavond"],
  ]) {
    const stop = sure(question as string, before);
    expect(stop?.find, question).toEqual(["tourism=museum"]);
    expect(stop?.time, question).toEqual({ day: "today" });
  }
  // (the same dinner on another day, only outside or Italian)
  for (const [question, before, at] of [
    ["und morgen mit Terrasse?", "Restaurant heute um 20 Uhr", "20:00"],
    ["and Italian tomorrow?", "dinner tonight at 8", "20:00"],
    ["und morgen Pizza?", "Italiener heute Abend", "19:00"],
  ])
    expect(sure(question as string, before)?.time, question).toEqual({ day: "tomorrow", at });
});

it("looks for breakfast elsewhere if somebody asks where to have it", () => {
  for (const [question, before] of [
    ["und wo kann ich frühstücken?", "Museum"],
    ["and where can I have breakfast?", "Park"],
    ["en waar kan ik ontbijten?", "museum"],
    ["et où prendre le petit-déjeuner ?", "musée"],
  ]) {
    const stop = sure(question as string, before);
    expect(stop?.find, question).toContain("amenity=restaurant");
    expect(stop?.traits, question).toEqual([{ id: "breakfast" }]);
  }
});

it("takes neither what is in a dish nor how one eats it for a place", () => {
  const read = (question: string) => {
    const { query, left } = parseRules(question, undefined, {
      isDish: (w) => ["pizza", "sandwich", "steak", "schnitzel", "hahnchen"].includes(w),
    });
    return [query?.where, left];
  };
  const map = { kind: "map" };
  const place = (text: string) => ({ kind: "place", text });
  for (const [question, left] of [
    ["une pizza au thon", "au thon"],
    ["une glace au chocolat", "au chocolat"],
    ["un sandwich au jambon", "au jambon"],
    ["un steak au poivre", "au poivre"],
    ["Essen am Kamin", "Kamin"],
    ["Schnitzel in Rahmsoße", "Rahmsoße"],
    ["Hähnchen am Spieß", "Spieß"],
  ] as const) {
    expect(read(question), question).toEqual([map, [left]]);
    const town = question.startsWith("un") ? "à Metz" : "in Ulm";
    expect(read(`${question} ${town}`), `${question} ${town}`).toEqual([
      ...[place(town.slice(-4).trim()), [left]],
    ]);
  }
  // but these are places
  expect(read("une pizza au Mans")).toEqual([place("Mans"), []]);
  expect(read("un steak au centre-ville")).toEqual([place("centre-ville"), []]);
  expect(read("Restaurant am Münster")).toEqual([place("Münster"), []]);
  // and this is a drink
  const milky = sure("café au lait à moins de 4 €");
  expect(milky?.dish).toContain("milchkaffee");
  expect(milky?.price).toMatchObject({ max: 4, of: "coffee" });
});

it("asks for the cake's price in a café with cake, and for the coffee's otherwise", () => {
  for (const [question, of] of [
    ["Café mit Kuchen unter 5 €", "main"],
    ["café with cake under €5", "main"],
    ["Kaffee unter 3 €", "coffee"],
  ])
    expect(sure(question as string)?.price?.of, question).toBe(of);
  // (the two together: neither's price says that)
  for (const both of ["Kaffee und Kuchen unter 5 €", "koffie met gebak onder de 5 euro"])
    expect(parseRules(both).left, both).toEqual(["5"]);
  expect(ask("Cappuccino und Kuchen unter 6 €")?.stops[0]?.price).toBeUndefined();
  expect(ask("Kaffee und ein Stück Kuchen unter 6 €")?.stops[0]?.price).toBeUndefined();
  expect(ask("Café und danach Kuchen unter 15 €")?.stops[1]?.price?.max).toBe(15);
});

it("reads the English article in a follow-up, and a Dutch menu's 'Indisch'", () => {
  for (const [question, find] of [
    ["and a bar?", "amenity=bar"],
    ["and a museum?", "tourism=museum"],
    ["and a hotel?", "tourism=hotel"],
  ])
    expect(sure(question as string, "restaurant")?.find, question).toContain(find);
  // (the French "à", with or without its accent)
  expect(parseRules("à Ulm", parseRules("restaurant").query).query?.where).toEqual({
    ...{ kind: "place", text: "Ulm" },
  });
  expect(sure("Indisch restaurant in Den Haag")?.cuisine).toEqual(["indonesian"]);
  expect(sure("Indisches Restaurant in Ulm")?.cuisine).toEqual(["indian"]);
});

it("takes neither the hour nor the breakfast along to something else", () => {
  const next = (before: string, question: string) =>
    parseRules(question, ask(before), lexicon).query?.stops[0];
  for (const [before, question, day] of [
    ["Restaurant heute um 20 Uhr", "und ein Museum?", "today"],
    ["dinner tonight", "and a museum?", "today"],
    ["restaurant tonight at 8", "and a park?", "today"],
    ["Frühstück morgen um 9 Uhr", "und ein Museum?", "tomorrow"],
    ["Bäckerei morgen um 8 Uhr", "und am Sonntag Pizza?", "su"],
  ] as const)
    expect(next(before, question)?.time, `${before}, ${question}`).toEqual({ day });
  // (instead of the dinner)
  expect(next("Restaurant heute um 20 Uhr", "lieber ein Kino")?.time?.at).toBe("20:00");
  for (const [before, question, at] of [
    ["breakfast tomorrow", "and pizza tonight?", "19:00"],
    ["Frühstück morgen", "und heute Abend Pizza?", "19:00"],
    ["brunch on Sunday", "and an Italian tonight?", "19:00"],
    ["petit-déjeuner demain", "et une pizza ce soir ?", "19:00"],
    ["ontbijt morgen", "en vanavond een pizza?", "19:00"],
    ["Frühstück", "und ein Restaurant für heute Abend?", "19:00"],
    ["Mittagstisch heute", "und heute Abend Sushi?", "19:00"],
    ["Frühstück morgen um 9 Uhr", "und am Sonntag Pizza?", undefined],
  ] as const) {
    const stop = next(before, question);
    expect([stop?.traits, stop?.time?.at], `${before}, ${question}`).toEqual([[], at]);
  }
  // what the breakfast is like is still about it
  for (const question of ["und mit Pizza?", "und vegan?", "und am Sonntag?"])
    expect(
      next("Frühstück morgen um 9 Uhr", question)?.traits.map((t) => t.id),
      question,
    ).toContain("breakfast");
});

it("looks beyond the café or the bakery when asked for another place", () => {
  for (const [before, question] of [
    ["Café", "und ein Italiener?"],
    ["café", "en een Italiaan?"],
    ["Bäckerei", "und wo gibt es Pizza?"],
    ["bar tonight", "and where can I get pizza?"],
    ["Bar heute Abend", "und wo kann ich morgen frühstücken?"],
  ] as const)
    expect(sure(question, before)?.find, question).toContain("amenity=restaurant");
  expect(sure("und wo gibt es Pizza?", "Thailänder")?.cuisine).toBeUndefined();
  expect(sure("mit Pizza", "Café")?.find).toEqual(["amenity=cafe"]);
  expect(sure("und wo kann ich dort frühstücken?", "Hotel")?.find).toEqual(["tourism=hotel"]);
});

it("knows how something is served from where it is", () => {
  for (const question of [
    ...["où acheter un pain au chocolat ?", "un pain au chocolat à Metz"],
    ...["Parkplatz am Haus", "Frühstück im Zimmer", "Pizza im Holzofen", "breakfast in bed"],
    ...["Pizza im Brötchen", "Pizza in Butter", "Pizza im Speckmantel"],
    ...["petit-déjeuner au thon", "une pizza végane au thon"],
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(left.length, question).toBeGreaterThan(0);
    const { where } = query ?? {};
    expect(where?.kind === "place" ? where.text : "Metz", question).toBe("Metz");
  }
  expect(parseRules("Pizza im Brötchen", undefined, lexicon).query?.stops[0]?.find).toContain(
    "amenity=restaurant",
  );
  for (const [question, text] of [
    ["Hotel am Rennsteig", "Rennsteig"],
    ["Hotel in Mantel", "Mantel"],
    ["Hotel in Pfaffenhofen", "Pfaffenhofen"],
    ["restaurant végan au port", "port"],
  ] as const) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect([left, query?.where], question).toEqual([[], { kind: "place", text }]);
  }
});

it("keeps the evening for a cinema after dinner and for a bar after the cinema", () => {
  for (const [before, question] of [
    ["Restaurant heute Abend", "und ein Kino?"],
    ["cinema tonight", "and a bar?"],
  ] as const)
    expect(sure(question, before)?.time, question).toEqual({ day: "today", at: "19:00" });
  expect(sure("und eine Bar?", "Museum morgen um 9 Uhr")?.time).toEqual({ day: "tomorrow" });
});

it("stays at the café for what is about the café", () => {
  for (const [before, question, find] of [
    ["Café", "und wo kann ich draußen sitzen?", "amenity=cafe"],
    ["pub", "and where can I watch football?", "amenity=pub"],
    ["café", "waar kan ik buiten zitten?", "amenity=cafe"],
    ["Café", "und ein italienisches?", "amenity=cafe"],
    ["café", "en een Italiaans?", "amenity=cafe"],
    ["café", "and an Italian one?", "amenity=cafe"],
  ] as const) {
    const stop = sure(question, before);
    expect(stop?.find, question).toContain(find);
    expect(stop?.find, question).not.toContain("amenity=restaurant");
  }
  for (const [before, question] of [
    ["Café", "und eine Pizzeria?"],
    ["bar", "and a steakhouse?"],
    ["café", "et une crêperie ?"],
  ] as const)
    expect(sure(question, before)?.find, question).toContain("amenity=restaurant");
});

it("takes no meal and no hour along to another kind of place", () => {
  for (const [before, question, day] of [
    ["brunch on Sunday", "and a bar?", "su"],
    ["Frühstück morgen um 9 Uhr", "und eine Bar?", "tomorrow"],
    ["breakfast tomorrow", "and where can I get pizza?", "tomorrow"],
    ["Bäckerei morgen um 8 Uhr", "und wo gibt es Pizza?", "tomorrow"],
    ["Café morgen um 9 Uhr", "und ein Italiener?", "tomorrow"],
    ["lunch tomorrow", "and a pub?", "tomorrow"],
    ["Restaurant heute bis 22 Uhr offen", "und ein Museum?", "today"],
  ] as const) {
    const stop = sure(question, before);
    expect([stop?.traits, stop?.time], `${before}, ${question}`).toEqual([[], { day }]);
  }
  expect(sure("und eine Bar?", "Kuchen")?.traits).toEqual([]);
  // (still for breakfast)
  expect(sure("lieber ein Café", "Frühstück morgen um 9 Uhr")).toMatchObject({
    ...{ find: ["amenity=cafe"], traits: [{ id: "breakfast" }], time: { at: "09:00" } },
  });
});

it("looks for the café nearby at the museum, and not at the user", () => {
  const ulm = { kind: "place", text: "Ulm" };
  for (const question of [
    "Museum in Ulm und danach ein Café in der Nähe",
    "museum in Ulm, then a café nearby",
    "musée à Ulm, puis un café à proximité",
    "museum in Ulm en daarna een café in de buurt",
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect([left, query?.where, query?.stops[1]?.where], question).toEqual([[], ulm, undefined]);
  }
  const after = (question: string) =>
    parseRules(question, ask("Museum in Ulm"), lexicon).query?.where;
  expect(after("und ein Café in der Nähe?")).toEqual(ulm);
  expect(after("und ein Café bei mir in der Nähe?")).toEqual({ kind: "me" });
  expect(parseRules("museum, then a café nearby", undefined, lexicon).query?.where).toEqual({
    kind: "map",
  });
  const mine = parseRules("Museum in Ulm und danach ein Café in meiner Nähe", undefined, lexicon);
  expect(mine.query?.stops[1]?.where).toEqual({ kind: "me" });
  // (nearest to the museum: that no query can say)
  expect(parseRules("museum in Ulm, then the nearest café", undefined, lexicon).left).toEqual([
    "nearest",
  ]);
});

it("keeps the meal and the hour for the same kind of place", () => {
  for (const [before, question, traits] of [
    ["Hotel mit Frühstück", "und ein ruhiges Hotel?", ["breakfast", "quiet"]],
    ["hotel with breakfast", "and a hotel with parking?", ["breakfast", "parking"]],
    ["Café mit Kuchen", "und ein Café mit WLAN?", ["cake", "wifi"]],
    [
      "Restaurant mit Mittagstisch",
      "und ein Restaurant mit Terrasse?",
      ["lunchMenu", "outdoorSeating"],
    ],
  ] as const)
    expect(
      sure(question, before)?.traits.map((t) => t.id),
      question,
    ).toEqual(traits);
  expect(sure("und ein Café mit Terrasse?", "Café morgen um 9 Uhr")?.time?.at).toBe("09:00");
  expect(sure("and a vegan restaurant?", "restaurant tomorrow at 1pm")?.time?.at).toBe("13:00");
});

it("looks for food nearby where the place before is, too", () => {
  const ulm = { kind: "place", text: "Ulm" };
  for (const question of [
    ...["und danach Pizza in der Nähe", "und danach Kaffee und Kuchen in der Nähe"],
    ...["und danach zum Italiener in der Nähe", "gibt es einen Spielplatz in der Nähe?"],
    ...[
      "and then a pizza nearby",
      "is there a playground nearby?",
      "where can I get pizza nearby?",
    ],
  ]) {
    const { query, left } = parseRules(question, ask("Zoo in Ulm"), lexicon);
    expect([left, query?.where, query?.stops.at(-1)?.where], question).toEqual([
      [],
      ulm,
      undefined,
    ]);
  }
  // (a new question, or about where they are)
  for (const question of ["Café in der Nähe", "gibt es ein Café in meiner Nähe?"])
    expect(parseRules(question, ask("Zoo in Ulm"), lexicon).query?.where).toEqual({ kind: "me" });
});

it("looks for the thing nearby, wherever in the question 'nearby' stands", () => {
  const near = [
    ["gibt es in der Nähe einen Supermarkt, der sonntags offen hat?", ["shop=supermarket"], "su"],
    ["gibt es in der Nähe einen Spielplatz?", ["leisure=playground"]],
    ["welche Cafés gibt es in der Nähe?", ["amenity=cafe"]],
    ["ist ein Café in der Nähe?", ["amenity=cafe"]],
    ["quels cafés y a-t-il à proximité ?", ["amenity=cafe"]],
    ["welke cafés zijn er in de buurt?", ["amenity=cafe"]],
    ["was gibt es in der Nähe zu essen?"],
    ["wo können wir in der Nähe was essen?"],
    ["what is there to eat nearby?"],
    ["can I get pizza nearby?"],
    ["kan ik in de buurt pizza eten?"],
  ] as const;
  for (const [before, where] of [
    ["Museum in Ulm", { kind: "place", text: "Ulm" }],
    ["Hotel in Ulm", { kind: "place", text: "Ulm" }],
    ["Tagesausflug mit dem Zug in ein Museum", { kind: "reach", mode: "transit", withinMin: 120 }],
  ] as const)
    for (const [question, find, day] of near) {
      const said = `${before} > ${question}`;
      const { query, left } = parseRules(question, ask(before), lexicon);
      expect([left, query?.where, query?.stops.length], said).toEqual([[], where, 1]);
      const stop = query?.stops[0];
      expect([stop?.nearby, stop?.time?.day], said).toEqual([[], day]);
      if (find) expect(stop?.find, said).toEqual(find);
      else expect(stop?.find, said).toContain("amenity=restaurant");
    }
  const cafe = parseRules(
    "und danach ein Café in der Nähe",
    ask("Tagesausflug mit dem Zug in ein Museum"),
    lexicon,
  ).query;
  expect([cafe?.where.kind, cafe?.stops.length, cafe?.stops[1]?.where]).toEqual([
    "reach",
    2,
    undefined,
  ]);
  // (near something is still near it)
  for (const question of [
    "wo gibt es ein Hotel in der Nähe eines Parks?",
    "gibt es ein Hotel in der Nähe von einem Park?",
    "is there a hotel near a park?",
  ])
    expect(sure(question)?.nearby, question).toHaveLength(1);
});

it("means the evening by 'still open after ten'", () => {
  for (const [question, at] of [
    ["Restaurant, das nach zehn Uhr noch offen hat", "22:00"],
    ["Restaurant dat na tien uur nog open is", "22:00"],
    ["restaurant encore ouvert après dix heures", "22:00"],
    ["Restaurant nach 22 Uhr noch offen", "22:00"],
    ["Restaurant nach 14 Uhr noch offen", "14:00"],
    ["Restaurant nach 10 Uhr morgens noch offen", "10:00"],
    ["wo kann man nach 10 Uhr noch was essen?", "22:00"],
    ["wo kann man nach 10 Uhr noch warm essen?", "22:00"],
    ["wo bekommt man nach 10 Uhr noch Pizza?", "22:00"],
    ["where can I still eat after 10 o'clock?", "22:00"],
    ["waar kan ik na 10 uur nog eten?", "22:00"],
    ["où peut-on encore manger après 10h ?", "22:00"],
    ["noch ein Café nach 10 Uhr", "10:00"],
    ["Still open after 10 o'clock restaurant", "22:00"],
    ["Noch was essen nach 10 Uhr", "22:00"],
    ["ist nach 10 Uhr noch ein Restaurant offen?", "22:00"],
    ["waar is na 10 uur nog een restaurant open?", "22:00"],
    ["où trouver encore un restaurant après 10h ?", "22:00"],
    ["Noch offene Restaurants nach 10 Uhr", "22:00"],
    ["wo kann man nach 10 Uhr noch in Ulm essen?", "22:00"],
    ["wo kann man nach 10 Uhr noch mit Kindern essen?", "22:00"],
    ["wo kann man nach 10 Uhr noch zum Essen gehen?", "22:00"],
    ["waar kan ik na 10 uur nog in Gent eten?", "22:00"],
    ["After 10 o'clock, where can we still eat?", "22:00"],
    ["Es ist nach 10 Uhr, wo kann ich noch essen?", "22:00"],
    ["Après 10h, où peut-on encore manger ?", "22:00"],
    ["Na 10 uur, waar kunnen we nog eten?", "22:00"],
    // (that "still" is about something else)
    ["Restaurant am Sonntag nach 11 Uhr, danach noch ein Museum", "11:00"],
    ["Restaurant on Sunday after 11:30, then still a park", "11:30"],
    ["restaurant zondag na 11 uur, daarna nog een museum", "11:00"],
    ["restaurant dimanche après 11h, puis encore un musée", "11:00"],
    ["Restaurant am Samstag nach 10 Uhr, am besten noch mit Terrasse", "10:00"],
    ["Bar, die heute Abend nach 11 Uhr noch offen hat", "23:00"],
    ["bakery still open after 11 am", "11:00"],
    ["Frühstück, das nach 11 Uhr noch offen ist", "11:00"],
    ["Bäckerei nach 8 Uhr offen", "08:00"],
  ] as const)
    expect(sure(question)?.time?.at, question).toBe(at);
  // (a bakery on Sunday or a club at six: nobody knows)
  for (const question of [
    "Bäckerei, die sonntags nach 11 Uhr noch offen hat",
    "bakery still open after 11 o'clock on Sunday",
    "bakker die zondag na 11 uur nog open is",
    "boulangerie encore ouverte après 11h le dimanche",
    "Club, der nach 6 Uhr noch offen ist",
    "Café mit Mittagstisch, das sonntags nach 11 Uhr noch offen hat",
    "Bäckerei neben einem Restaurant, die sonntags nach 11 Uhr noch offen hat",
    "Bäckerei in Essen, die sonntags nach 11 Uhr noch offen hat",
    "wo gibt es nach 11 Uhr noch Mittagessen?",
    "Wo kann man nach 11 Uhr noch in eine Bar gehen?",
    "It's after 10 o'clock, where can I still get a pizza?",
    "Après 10h, où trouver encore un restaurant ?",
    "Am Sonntag nach 10 Uhr, wo gibt es noch Brötchen?",
  ])
    expect(sure(question), question).toBeUndefined();
  const again = "und nach 11 Uhr noch offen?";
  expect(sure(again, "Restaurant in Ulm")?.time?.at).toBe("23:00");
  expect(sure(again, "Bäckerei in Ulm")).toBeUndefined();
  for (const [question, before] of [
    ["still open after 10 o'clock?", "restaurant in Ulm"],
    ["still open after 10 o'clock?", "restaurant tonight"],
    ["und noch offen nach 10 Uhr?", "Restaurant in Ulm"],
    ["nog open na 10 uur?", "restaurant in Gent"],
    ["encore ouvert après 10h ?", "restaurant à Metz"],
  ] as const)
    expect(sure(question, before)?.time?.at, `${before} > ${question}`).toBe("22:00");
  expect(sure("still open after 11 o'clock?", "bakery")).toBeUndefined();
  expect(
    sure("und eine Bäckerei, die nach 10 Uhr noch offen hat?", "Restaurant heute Mittag"),
  ).toBeUndefined();
});

it("takes 'what can we do there?' for no question about the same places", () => {
  for (const [question, before] of [
    ["was können wir danach machen?", "Museum in Ulm"],
    ["was kann man dort machen?", "Hotel in Ulm"],
    ["what can we do there?", "hotel in Ulm"],
    ["what is there to do nearby?", "hotel in Ulm"],
    ["what is there to do afterwards?", "zoo in Ulm"],
    ["was kann man morgen machen?", "Restaurant heute Abend"],
    ["what's nearby?", "hotel in Ulm"],
    ["was gibt es in der Nähe?", "Hotel in Ulm"],
  ] as const)
    expect(sure(question, before), question).toBeUndefined();
  // what names nothing to look for says nothing about the same places, however it is asked
  for (const [befores, questions] of [
    [
      ["Hotel in Ulm", "Museum in Ulm", "Restaurant heute Abend", "Café in Ulm"],
      [
        ...["was gibt es dort?", "was gibt es in der Umgebung?", "was gibt es in der Nähe?"],
        ...["wo können wir danach hingehen?", "was kann man da sehen?", "wo ist das?"],
      ],
    ],
    [
      ["hotel in Ulm", "museum in Ulm", "restaurant tonight"],
      [
        ...["what can we see there?", "what is there to see?", "where can we go afterwards?"],
        ...["anything to do nearby?", "something to do with kids", "what's nearby?"],
      ],
    ],
    [
      ["hôtel à Metz", "musée à Metz"],
      ["qu'y a-t-il à proximité ?", "que voir à proximité ?", "qu'y a-t-il à faire ?"],
    ],
    [
      ["hotel in Gent", "museum in Gent"],
      ["wat is er in de buurt?", "wat kunnen we daar zien?", "wat is er te doen?"],
    ],
  ] as const)
    for (const before of befores)
      for (const question of questions)
        expect(sure(question, before), `${before} > ${question}`).toBeUndefined();
  // (these do)
  for (const [question, trait] of [
    ["gibt es was mit Parkplatz in der Nähe?", "parking"],
    ["gibt es was Ruhiges in der Nähe?", "quiet"],
    ["are there any with parking nearby?", "parking"],
  ] as const) {
    const stop = sure(question, "Hotel in Ulm");
    expect([stop?.find, stop?.traits.map((t) => t.id)], question).toEqual([
      ["tourism=hotel"],
      [trait],
    ]);
  }
  for (const question of [
    ...["where can we go if it rains?", "something for a rainy day"],
    ...["where can we go with a dog?", "wo kann man draußen was machen?"],
    ...["was gibt es in Neu-Ulm?"],
  ])
    expect(sure(question, "Hotel in Ulm"), question).toBeUndefined();
  for (const [question, text] of [
    ["gibt es was am Bahnhof?", "Bahnhof"],
    ["anything near the station?", "station"],
    ["gibt es auch was in Neu-Ulm?", "Neu-Ulm"],
  ] as const) {
    const { query, left } = parseRules(question, ask("Hotel in Ulm"), lexicon);
    expect([left, query?.stops[0]?.find, query?.where], question).toEqual([
      [],
      ["tourism=hotel"],
      { kind: "place", text },
    ]);
  }
  expect(sure("where can we go with a dog?", "Restaurant in Ulm")?.traits[0]?.id).toBe("dogs");
  for (const question of ["in der Nähe?", "gibt es was Günstigeres in der Nähe?", "ist offen?"])
    expect(sure(question, "Hotel in Ulm")?.find, question).toEqual(["tourism=hotel"]);
});

it("looks for the same places by the lake, and for no lake with a terrace", () => {
  for (const [question, before, trait, near] of [
    ["mit Terrasse am See", "Restaurant in Ulm", "outdoorSeating", "water=lake"],
    ["am See mit Terrasse", "Restaurant in Ulm", "outdoorSeating", "water=lake"],
    ["with a terrace near a park", "restaurant in Ulm", "outdoorSeating", "leisure=park"],
    ["dog friendly near a playground", "restaurant in Ulm", "dogs", "leisure=playground"],
    ["mit Parkplatz am See", "Hotel in Ulm", "parking", "water=lake"],
  ] as const) {
    const { query, left } = parseRules(question, ask(before), lexicon);
    const stop = query?.stops[0];
    expect([left, stop?.find, query?.where], question).toEqual([
      [],
      ask(before)?.stops[0]?.find,
      { kind: "place", text: "Ulm" },
    ]);
    expect([stop?.traits, stop?.nearby.map((n) => [n.find, n.traits])], question).toEqual([
      [{ id: trait }],
      [[[near], []]],
    ]);
  }
  // (a view, and then the day or the meal)
  expect(sure("a café with a view on Sunday")?.time?.day).toBe("su");
  expect(sure("café met uitzicht op zondag")?.time?.day).toBe("su");
  expect(sure("Restaurant mit Aussicht zum Mittagessen")?.time?.at).toBe("12:30");
  expect(sure("schwäbisches Restaurant")?.cuisine).toEqual(["swabian"]);
  for (const question of ["etwas mit Terrasse am See", "with a view of the lake"]) {
    expect(sure(question), question).toBeUndefined();
    expect(sure("with a view of the lake", "restaurant in Ulm")).toBeUndefined();
  }
  expect(sure("ruhiger See")?.find).toEqual(["water=lake"]);
  expect(sure("mit Hund in den Park", "Restaurant in Ulm")?.find).toEqual(["leisure=park"]);
});

it("asks where to eat in the town the question before was about", () => {
  for (const [question, before, town] of [
    ["wo können wir essen?", "Hotel in Ulm", "Ulm"],
    ["where can we eat?", "museum in Ulm", "Ulm"],
    ["wo gibt es Pizza?", "Hotel in Ulm", "Ulm"],
    ["où peut-on manger ?", "hôtel à Metz", "Metz"],
    ["waar kunnen we eten?", "hotel in Gent", "Gent"],
    ["where's a good bar?", "hotel in Ulm", "Ulm"],
    ["wo kann ich essen?", "Frühstück in Ulm, dann ein Museum in Blaubeuren", "Blaubeuren"],
  ] as const) {
    const { query, left } = parseRules(question, ask(before), lexicon);
    expect([left, query?.where], question).toEqual([[], { kind: "place", text: town }]);
  }
});

it("looks for a place that has something nearby, too", () => {
  for (const [question, find, near] of [
    [
      "Gibt es ein Café, das in der Nähe einen Spielplatz hat?",
      "amenity=cafe",
      "leisure=playground",
    ],
    ["Welches Café hat in der Nähe einen Spielplatz?", "amenity=cafe", "leisure=playground"],
    ["Wo ist ein Spielplatz und in der Nähe ein Café?", "leisure=playground", "amenity=cafe"],
  ] as const) {
    const stop = sure(question);
    expect([stop?.find, stop?.nearby[0]?.find], question).toEqual([[find], [near]]);
  }
  // (a smoking area is in the house, and we don't know which have one)
  expect(sure("Restaurant mit Raucherbereich")).toBeUndefined();
  // a brand, and not any bank
  const banks: Lexicon = {
    isDish: () => false,
    brand: (w) => (w === "sparkasse" ? { name: "Sparkasse", find: ["amenity=bank"] } : undefined),
  };
  const { query } = parseRules("Sparkasse in der Nähe", undefined, banks);
  expect(query?.stops[0]?.name).toBe("Sparkasse");
  expect(sure("Sparkasse in der Nähe")).toBeUndefined();
});

it("drops no cocktails, no neighbour's price and no view of a town", () => {
  for (const question of [
    "a bar with live music and cocktails",
    "Bar mit Terrasse und Cocktails",
    "bar met livemuziek en cocktails",
    "bar avec musique live et cocktails",
    "playground near a restaurant under €15",
    "Spielplatz in der Nähe eines Restaurants unter 15 €",
    "Restaurant neben einem Café unter 15 €",
    "a bar with a view of Ulm",
    "bar with views of Ulm",
  ])
    expect(sure(question), question).toBeUndefined();
  expect(sure("restaurant near a playground under €15")?.price?.max).toBe(15);
  expect(sure("Restaurant unter 15 € neben einem Café")?.price?.of).toBe("main");
  expect(sure("bar with a view in Ulm")?.traits.map((t) => t.id)).toEqual(["view"]);
});

it("goes on beside and near what was asked before", () => {
  for (const [question, before] of [
    ["und ein Café daneben", "Spielplatz"],
    ["and a café next to it", "playground"],
    ["en een café ernaast", "speeltuin"],
  ] as const)
    expect(sure(question, before), question).toBeUndefined();
  expect(sure("with a café next to it", "playground")?.nearby).toHaveLength(1);
  expect(sure("gibt es daneben ein Café?", "Spielplatz")?.nearby).toHaveLength(1);
  for (const [question, before, where] of [
    ["then lunch nearby", "museum on Sunday", undefined],
    ["danach ein Café in der Nähe", "Museum am Sonntag", undefined],
    ["und danach ein Café in meiner Nähe", "Museum", { kind: "me" }],
  ] as const) {
    const { query } = parseRules(question, parseRules(before).query);
    expect(query?.stops, question).toHaveLength(2);
    expect(query?.stops[1]?.where, question).toEqual(where);
    expect(query?.where.kind, question).toBe("map");
  }
  for (const question of ["a bar for cocktails", "un bar pour des cocktails"])
    expect(sure(question)?.find, question).toContain("amenity=bar");
});

it("looks for no terrace at a table tennis table in the open", () => {
  // (nor as a further wish)
  for (const [before, wish] of [
    ...[["Kino", "und im Freien?"] as const, ["Spielplatz", "und draußen"] as const],
    ...[["Museum", "im Freien"] as const, ["Tischtennis", "draußen"] as const],
  ]) {
    const { query, left } = parseRules(wish, parseRules(before, undefined, lexicon).query, lexicon);
    expect(left, before).toEqual([wish.replace("?", "")]);
    expect(query?.stops[0]?.traits, before).toEqual([]);
    expect(query?.stops[0]?.find, before).toEqual(
      parseRules(before, undefined, lexicon).query?.stops[0]?.find,
    );
  }
  const pool = parseRules("Schwimmbad", undefined, lexicon).query;
  expect(parseRules("und draußen?", pool, lexicon).query?.stops[0]?.traits).toEqual([
    { id: "outdoor" },
  ]);
  for (const question of ["Tischtennisplatte im Freien", "Kino im Freien", "Klettern im Freien"])
    expect(parseRules(question, undefined, lexicon).left, question).toEqual(["im Freien"]);
  for (const question of ["Restaurant im Freien", "Eisdiele draußen", "Museum mit Terrasse"])
    expect(
      sure(question)?.traits.map((t) => t.id),
      question,
    ).toEqual(["outdoorSeating"]);
});

it("stays at the ice cream parlour, the bakery or the supermarket for one more wish", () => {
  for (const [before, wish, find, trait] of [
    ["Eisdiele", "vegan?", "amenity=ice_cream", "vegan"],
    ["Eisdiele", "draußen?", "amenity=ice_cream", "outdoorSeating"],
    ["Bäckerei in Ulm", "glutenfrei?", "shop=bakery", "glutenFree"],
    ["bakery", "gluten free?", "shop=bakery", "glutenFree"],
    ["boulangerie", "sans gluten ?", "shop=bakery", "glutenFree"],
    ["Supermarkt", "vegan", "shop=supermarket", "vegan"],
  ] as const) {
    const earlier = parseRules(before, undefined, lexicon).query;
    const { query, left } = parseRules(wish, earlier, lexicon);
    const stop = query?.stops[0];
    expect([left, stop?.find, stop?.traits.map((t) => t.id)], before).toEqual([
      ...[[], earlier?.stops[0]?.find, [trait]],
    ]);
    expect(stop?.find, before).toContain(find);
    expect(query?.where, before).toEqual(earlier?.where);
  }
  // (nobody asks an electrician for vegan ones)
  const trade = parseRules("Elektriker", undefined, lexicon).query;
  expect(trade?.stops[0]?.find).toContain("craft=electrician");
  expect(parseRules("vegan?", trade, lexicon).query?.stops[0]?.find).not.toContain(
    "craft=electrician",
  );
  // (a museum has no vegan ones)
  const museum = parseRules("Museum", undefined, lexicon).query;
  expect(parseRules("vegan?", museum, lexicon).query?.stops[0]?.find).not.toContain(
    "tourism=museum",
  );
});

it("takes no set phrase for a place", () => {
  for (const [question, phrase] of [
    ["Café im Notfall mit Terrasse", "im Notfall"],
    ["Café zur Not mit Terrasse", "zur Not"],
    ["Café auf jeden Fall mit Terrasse", "auf jeden Fall"],
    ["is there any cafe with a terrace at all?", "at all"],
    ["café, in ieder geval met terras", "in ieder geval"],
    ["un café avec au moins une terrasse", "au moins"],
  ] as const) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(query?.where.kind, question).not.toBe("place");
    expect(query?.stops[0]?.traits, question).toMatchObject([{ id: "outdoorSeating" }]);
    expect(query?.stops[0]?.traits[0]?.not, question).toBeFalsy();
    expect(query?.stops[0]?.time, question).toBeUndefined();
    expect(left, question).toEqual([phrase]);
  }
  const alone = parseRules("Hotels in Ulm", undefined, lexicon).query;
  expect(parseRules("zur Not", alone, lexicon).query?.stops).toEqual(alone?.stops);
});

it("ends a landmark's name in front of an hour", () => {
  for (const question of [
    ...["cafe near the station before 7", "cafe near the station until 10"],
    ...["bar near the station after midnight", "bar near the station after work"],
    ...["restaurant near the station before the show", "bar near the station after the game"],
    ...["restaurant near the station after breakfast", "pub near the station before Sunday"],
  ]) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(query?.where, question).toMatchObject({ text: "station" });
    expect(left.length, question).toBeGreaterThan(0);
  }
});

it("knows a vegan breakfast from a breakfast and vegan dishes", () => {
  const ofMeal = (question: string) =>
    parseRules(question, undefined, lexicon).query?.stops[0]?.traits.flatMap((t) =>
      t.ofMeal ? [t.id] : [],
    );
  for (const question of [
    ...["veganes Frühstück", "vegan brunch", "veganistisch ontbijt", "petit-déjeuner végétalien"],
    ...["vegan options for breakfast", "veganer Mittagstisch"],
    ...["breakfast with vegan options", "petit-déjeuner végan"],
    ...["Hotel, in dem das Frühstück auch vegan ist", "hotel with a breakfast that is vegan"],
  ])
    expect(ofMeal(question), question).toEqual(["vegan"]);
  expect(ofMeal("vegan und glutenfrei frühstücken")).toEqual(["vegan", "glutenFree"]);
  for (const question of [
    ...["Café mit Frühstück und veganen Gerichten", "Hotel mit Frühstück, vegan"],
    ...["vegane Restaurants mit Frühstück", "Frühstück ohne vegan"],
  ])
    expect(ofMeal(question), question).toEqual([]);
});

it('takes "in denen" for no place', () => {
  for (const [question, trait] of [
    ["Cafés, in denen man arbeiten kann", "laptop"],
    ["Restaurants, in denen man draußen sitzen kann", "outdoorSeating"],
    ["cafes in which you can sit outside", "outdoorSeating"],
  ] as const) {
    const { query, left } = parseRules(question, undefined, lexicon);
    expect(left, question).toEqual([]);
    expect(query?.where.kind, question).not.toBe("place");
    expect(query?.stops[0]?.traits, question).toMatchObject([{ id: trait }]);
  }
});
