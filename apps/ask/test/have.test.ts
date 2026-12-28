import type { AskQuery } from "@openwebmap/shared/ask";
import { expect, it } from "vitest";
import { asWith, kindWith } from "../src/parse/have.ts";
import { parseRules } from "../src/parse/rules.ts";
import { readQuery } from "../src/query.ts";

const ask = (question: string, previous?: AskQuery) => parseRules(question, previous);
const after = (first: string, then: string) => ask(then, ask(first).query);

it("reads what the places shown have, and doesn't look for the thing itself", () => {
  for (const [first, then] of [
    ...[
      ["Hotel", "welche haben einen Parkplatz?"],
      ["Hotel", "welche davon haben Parkplätze?"],
      ["Hotel", "hat es einen Parkplatz?"],
      ["Hotel", "haben die einen Parkplatz?"],
      ["Hotel", "gibt es dort Parkplätze?"],
      ["Hotel", "die einen Parkplatz haben"],
      ["Hotel in Ulm", "gibt es dort Parkplätze?"],
    ],
    ...[
      ["hotel", "which ones have parking?"],
      ["hotel", "which of them have a car park?"],
      ["hotel", "does it have parking?"],
      ["hotel", "has it got parking?"],
      ["hotel", "is there parking there?"],
      ["hotel", "and that have parking"],
    ],
    ...[
      ["hôtel", "lesquels ont un parking ?"],
      ["hôtel", "il y a un parking sur place ?"],
      ["hotel", "welke hebben een parkeerplaats?"],
      ["hotel", "heeft het een parkeerplaats?"],
    ],
  ] as Array<[string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.stops, then).toMatchObject([
      { find: ["tourism=hotel"], traits: [{ id: "parking" }], nearby: [] },
    ]);
  }
});

it("reads an accessible toilet, breakfast and a dish the same way", () => {
  const traits = (first: string, then: string) =>
    after(first, then).query?.stops[0]?.traits.map((t) => t.id);
  expect(traits("Restaurant", "welche haben eine barrierefreie Toilette?")).toEqual([
    "wheelchairToilet",
  ]);
  expect(traits("restaurant", "qui a des toilettes accessibles ?")).toEqual(["wheelchairToilet"]);
  expect(after("Hotel", "does it have breakfast?").query?.stops[0]).toMatchObject({
    find: ["tourism=hotel"],
    traits: [{ id: "breakfast" }],
  });
});

it("shows the person's own words for what it didn't understand", () => {
  expect(after("Hotel", "welche haben einen Parkplatz oder WLAN?").left).toEqual([
    "einen Parkplatz oder WLAN",
  ]);
  expect(after("Hotel", "welche haben eine Rutsche?").left.join(" ")).not.toMatch(/mit/);
});

it("never makes another kind of place of those shown", () => {
  expect(after("Café", "hat eins davon in der Nähe einen Park?").query?.stops).toMatchObject([
    { find: ["amenity=cafe"], nearby: [{ find: ["leisure=park"] }] },
  ]);
  for (const then of ["gibt es dort was in der Nähe?", "welche haben sonst noch was?"])
    expect(after("Café", then).left, then).not.toEqual([]);
  for (const then of ["haben die WLAN und wo ist ein Park?", "hat es einen Weg in den Park?"]) {
    const { query, left } = after("Hotel mit WLAN", then);
    expect(left, then).toEqual([then]);
    expect(query?.stops, then).toEqual(ask("Hotel mit WLAN").query?.stops);
  }
});

it("leaves opening hours, towns and other questions alone", () => {
  for (const other of [
    ...["welche haben sonntags offen?", "haben die morgen auf?", "which ones are open?"],
    ...["gibt es Parkplätze?", "und ein Café?", "with parking"],
  ])
    expect(asWith(other), other).toBeUndefined();
  // in Ulm, not beside the restaurant
  expect(after("Restaurant in Ulm", "gibt es dort ein Café?").query?.stops).toMatchObject([
    { find: ["amenity=cafe"], nearby: [] },
  ]);
});

it("reads a first question about what a kind of place has", () => {
  for (const question of [
    ...["Welche Hotels haben einen Parkplatz?", "which hotels have parking?"],
    ...["hotels that have a car park", "un hôtel qui a un parking"],
    ...["welke hotels hebben een parkeerplaats?"],
  ]) {
    const { query, left } = ask(question);
    expect(left, question).toEqual([]);
    expect(query?.stops, question).toMatchObject([
      { find: ["tourism=hotel"], traits: [{ id: "parking" }] },
    ]);
  }
  expect(kindWith("Welche Museen haben sonntags geöffnet?")).toBeUndefined();
});

it("keeps the kind of place when a list goes on to a car park", () => {
  for (const [first, then, traits] of [
    ["Hotel", "mit WLAN und Parkplatz?", ["wifi", "parking"]],
    ["Hotel", "mit Terrasse und Parkplatz?", ["outdoorSeating", "parking"]],
    ["hotel", "with breakfast and parking?", ["breakfast", "parking"]],
    ["hotel", "with wifi, parking?", ["wifi", "parking"]],
    ["hotel", "is there wifi and parking there?", ["wifi", "parking"]],
    ["hôtel", "avec wifi et un parking ?", ["wifi", "parking"]],
    ["hotel", "met wifi en een parkeerplaats?", ["wifi", "parking"]],
    ["hotel", "with wifi and an accessible toilet?", ["wifi", "wheelchairToilet"]],
    ["hotel", "with kids and an accessible toilet?", ["wheelchairToilet"]],
  ] as Array<[string, string, string[]]>) {
    const { query } = after(first, then);
    expect(query?.stops, then).toMatchObject([
      { find: ["tourism=hotel"], traits: traits.map((id) => ({ id })), nearby: [] },
    ]);
  }
  // what no query can say is handed back
  for (const then of [
    ...["mit WLAN oder Parkplatz?", "mit WLAN und Parkplatz in der Nähe?"],
    ...["mit Kindern und einem Museum?", "mit WLAN und einem Restaurant?"],
  ]) {
    const { query, left } = after("Hotel", then);
    expect(left, then).not.toEqual([]);
    expect(query?.stops[0]?.find, then).toEqual(["tourism=hotel"]);
  }
  // but these go somewhere else
  for (const [then, find] of [
    ["mit Kindern, wo ist ein Museum?", "tourism=museum"],
    ["mit dem Hund in den Park?", "leisure=park"],
    ["with kids, where is an accessible toilet?", "amenity=toilets"],
    ["ein Museum mit WLAN und Parkplatz", "tourism=museum"],
  ] as Array<[string, string]>)
    expect(after("Hotel", then).query?.stops[0]?.find, then).toEqual([find]);
});

it("reads the small words in between: also, too, still", () => {
  for (const [first, then] of [
    ["Hotel", "gibt es dort auch einen Parkplatz?"],
    ["Hotel", "welche haben auch Parkplätze?"],
    ["hotel", "is there also parking there?"],
    ["hotel", "is there parking there too?"],
    ["hotel", "any that also have parking?"],
    ["hôtel", "il y a aussi un parking là-bas ?"],
    ["hotel", "welke hebben ook een parkeerplaats?"],
  ] as Array<[string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.stops, then).toMatchObject([
      { find: ["tourism=hotel"], traits: [{ id: "parking" }] },
    ]);
  }
});

it("keeps the town when something else is looked for there", () => {
  for (const [then, find] of [
    ["gibt es dort Kuchen und Kaffee?", "amenity=cafe"],
    ["gibt es dort auch ein Café?", "amenity=cafe"],
    ["is there also a hotel there?", "tourism=hotel"],
  ] as Array<[string, string]>) {
    const { query } = after("Restaurant in Ulm", then);
    expect(query?.where, then).toMatchObject({ kind: "place", text: "Ulm" });
    expect(query?.stops[0]?.find, then).toContain(find);
  }
});

it("says of a place beside another only what is said of it", () => {
  for (const question of [
    ...["Which bakeries near a park have parking?", "which cafes have a playground near them"],
  ])
    expect(kindWith(question), question).toBeUndefined();
});

it("tells who comes along from what a place should have", () => {
  for (const [then, find] of [
    ["mit Kindern, ein Museum?", "tourism=museum"],
    ["und mit den Kindern ein Museum?", "tourism=museum"],
    ["with kids, a museum?", "tourism=museum"],
    ["and with kids a museum?", "tourism=museum"],
    ["avec des enfants, un musée ?", "tourism=museum"],
    ["met kinderen, een museum?", "tourism=museum"],
  ] as Array<[string, string]>) {
    const { query, left } = after("Restaurant", then);
    expect(left, then).toEqual([]);
    expect(query?.stops, then).toMatchObject([{ find: [find], nearby: [] }]);
  }
});

it("keeps the kind of place when the car park is to be free", () => {
  for (const [then, wish, left] of [
    ["mit kostenlosem Parkplatz?", "parking", ["kostenlosem"]],
    ["mit WLAN und einem kostenlosen Parkplatz?", "parking", ["kostenlosen"]],
    ["mit WLAN, kostenlosem Parkplatz?", "parking", ["kostenlosem"]],
    ["with free parking?", "parking", ["free"]],
    ["is there one with free parking?", "parking", ["free"]],
    ["with a terrace and accessible parking?", "parking", ["accessible"]],
    ["met terras en schone toiletten?", "toilets", []],
  ] as Array<[string, string, string[]]>) {
    const read = after("Hotel", then);
    expect(read.left, then).toEqual(left);
    expect(read.query?.stops[0]?.find, then).toEqual(["tourism=hotel"]);
    expect(
      read.query?.stops[0]?.traits.map((t) => t.id),
      then,
    ).toContain(wish);
    expect(
      read.query?.stops[0]?.traits.map((t) => t.id),
      then,
    ).not.toContain("free");
  }
  // (the wifi may be free)
  expect(after("Hotel", "mit WLAN, kostenlos?").left).toEqual([]);
});

it("asks for one that has it", () => {
  for (const then of [
    ...["is there one there that has parking?", "are there any that have parking?"],
    ...[
      "is there one with parking?",
      "gibt es eins mit Parkplatz?",
      "is er een met parkeerplaats?",
    ],
  ])
    expect(after("Hotel", then).query?.stops, then).toMatchObject([
      { find: ["tourism=hotel"], traits: [{ id: "parking" }] },
    ]);
});

it("ends a French place's name in front of the verb", () => {
  const { query, left } = ask("Quels restaurants près de la gare ont une terrasse ?");
  expect(left).toEqual([]);
  expect(query?.where).toMatchObject({ text: "gare" });
});

it("forgets what it didn't understand about another kind of place", () => {
  expect(after("Zoo mit Rutsche", "und ein Café?").query?.notUnderstood).toEqual([]);
  expect(after("Restaurant mit Rutsche", "mit WLAN?").query?.notUnderstood).toEqual(["Rutsche"]);
});

it("doesn't look for the second thing of a list with a comma", () => {
  for (const [first, then, find] of [
    ["Restaurant", "mit Terrasse, Spielplatz?", "amenity=restaurant"],
    ["Hotel", "mit Parkplatz, Restaurant?", "tourism=hotel"],
    ["museum", "with toilets, a cafe", "tourism=museum"],
    ["hôtel", "avec parking, restaurant", "tourism=hotel"],
    ["hotel", "met parkeerplaats, restaurant", "tourism=hotel"],
  ] as Array<[string, string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toHaveLength(1);
    expect(query?.stops[0]?.find, then).toEqual([find]);
  }
});

it("means the water when a pool is to be outside", () => {
  for (const [first, then] of [
    ["zwembad", "liever buiten?"],
    ["swimming pool", "rather outside"],
    ["Hallenbad", "lieber draußen?"],
  ] as Array<[string, string]>)
    expect(after(first, then).query?.stops[0]?.traits, then).toEqual([{ id: "outdoor" }]);
});

it("doesn't take eating outside after a pool for the pool's water", () => {
  for (const [first, then] of [
    ["Schwimmbad", "und draußen essen?"],
    ["Schwimmbad", "draußen ein Café"],
    ["zwembad", "waar kan ik buiten eten?"],
  ] as Array<[string, string]>)
    expect(after(first, then).query?.stops[0]?.traits, then).toEqual([{ id: "outdoorSeating" }]);
  for (const [first, then] of [
    ["Schwimmbad", "welche sind draußen?"],
    ["Schwimmbad", "morgen draußen?"],
    ["Schwimmbad", "draußen schwimmen"],
    ["swimming pool", "which ones are outside?"],
    ["zwembad", "buiten op zondag"],
    ["piscine", "dehors avec les enfants"],
  ] as Array<[string, string]>)
    expect(after(first, then).query?.stops, then).toMatchObject([
      { find: ask(first).query?.stops[0]?.find, traits: [{ id: "outdoor" }] },
    ]);
  expect(after("Freibad", "lieber drinnen").query?.stops[0]?.traits).toEqual([{ id: "indoor" }]);
});

it("reads 'as well as' as 'and'", () => {
  for (const [and, other] of [
    ["with wifi and parking", "with wifi as well as parking"],
    ["with a terrace and a playground?", "with a terrace as well as a playground?"],
  ] as Array<[string, string]>)
    expect(after("hotel", other), other).toEqual(after("hotel", and));
  // (and shows the person's own words)
  const own = "with wifi as well as parking, then a museum";
  expect(after("hotel", own).left).toEqual([own]);
});

it("doesn't make any place to eat of a hotel with a terrace", () => {
  for (const then of [
    ...["mit Terrasse, danach ein Museum", "with breakfast and then a museum"],
    ...["avec une terrasse, puis un musée", "met ontbijt en daarna een museum"],
    ...["Terrasse, danach ein Museum", "vegan, danach eine Bar", "mit Pizza, danach ins Kino"],
  ]) {
    const { query, left } = after("Hotel in Ulm", then);
    expect(left, then).toEqual([then]);
    expect(query?.stops, then).toMatchObject([{ find: ["tourism=hotel"], traits: [] }]);
    expect(query?.where, then).toMatchObject({ text: "Ulm" });
  }
});

it("adds a stop for what comes afterwards", () => {
  for (const then of ["und danach was Veganes", "danach was Veganes", "and then something vegan"]) {
    const { query, left } = after("Kino", then);
    expect(left, then).toEqual([]);
    expect(query?.stops, then).toMatchObject([
      { find: ["amenity=cinema"], traits: [] },
      { traits: [{ id: "vegan" }] },
    ]);
  }
  expect(after("cinema", "and then something quiet").left).toEqual(["and then something quiet"]);
  // (still the same restaurant)
  expect(after("Restaurant", "und dann noch vegan").query?.stops).toHaveLength(1);
});

it("doesn't look for the terrace at the bar in the evening", () => {
  for (const then of ["mit Terrasse, abends eine Bar", "ruhig und abends ins Kino"]) {
    const { query, left } = after("Hotel", then);
    expect(query?.stops[0]?.find).toEqual(["tourism=hotel"]);
    expect(left).toEqual([then]);
  }
  for (const then of ["mit Kindern, heute Abend ein Restaurant", "mit Hund, morgen ein Restaurant"])
    expect(after("Museum", then), then).toMatchObject({
      query: { stops: [{ find: ["amenity=restaurant"] }] },
      left: [],
    });
});

it("takes a cuisine for a wish about the places shown", () => {
  for (const [first, thens] of [
    ["Restaurant in Ulm heute Abend", ["welche sind italienisch?", "am liebsten italienisch"]],
    ["Restaurant in Ulm heute Abend", ["italienisch wäre schön", "welche machen Pizza?"]],
    ["restaurant in Ulm tonight", ["which ones are Italian?", "is there an Italian one?"]],
    ["restaurant in Ulm tonight", ["which ones serve pizza?", "preferably an Italian restaurant"]],
    ["restaurant à Ulm ce soir", ["de préférence italien", "lesquels sont italiens ?"]],
    ["restaurant in Ulm vanavond", ["liefst Italiaans", "welke zijn Italiaans?"]],
  ] as Array<[string, string[]]>)
    for (const then of thens) {
      const { query, left } = after(first, then);
      const old = ask(first).query;
      expect(left, then).toEqual([]);
      expect(query?.where, then).toEqual(old?.where);
      expect(query?.stops, then).toMatchObject([
        { find: old?.stops[0]?.find, time: { day: "today" } },
      ]);
      expect(query?.stops[0]?.cuisine ?? query?.stops[0]?.dish, then).toBeTruthy();
    }
  // (no museum is Italian)
  const { query, left } = after("Museum in Ulm", "am liebsten italienisch");
  expect(left).toEqual(["am liebsten italienisch"]);
  expect(query?.stops).toEqual(ask("Museum in Ulm").query?.stops);
  expect(after("Supermarkt in Ulm", "am liebsten vegan")).toMatchObject({
    query: { stops: [{ find: ["shop=supermarket"], traits: [{ id: "vegan" }] }] },
    left: [],
  });
});

it("takes 'then something' after a restaurant for a wish", () => {
  for (const [first, then, trait] of [
    ["Restaurant heute Abend", "dann was Veganes", "vegan"],
    ["restaurant tonight", "then something with a terrace", "outdoorSeating"],
    ["Hotel in Ulm", "dann etwas mit Parkplatz", "parking"],
    ["cafe", "then somewhere with wifi", "wifi"],
  ] as Array<[string, string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    const [stop] = ask(first).query?.stops ?? [];
    expect(query?.stops, then).toMatchObject([{ ...stop, traits: [{ id: trait }] }]);
  }
});

it("adds a stop when 'then something' says where to go", () => {
  for (const [then, find] of [
    ["dann irgendwo ein Eis essen", "amenity=ice_cream"],
    ["und dann was trinken", "amenity=bar"],
    ["and then somewhere for ice cream", "amenity=ice_cream"],
    ["then somewhere for a coffee", "amenity=cafe"],
    ["dann irgendwo Kaffee und Kuchen", "amenity=restaurant"],
  ] as Array<[string, string]>) {
    const { query, left } = after("Restaurant in Ulm", then);
    expect(left, then).toEqual([]);
    expect(
      query?.stops.map((s) => s.find[0]),
      then,
    ).toEqual(["amenity=restaurant", find]);
  }
});

it("keeps the hotel in Ulm when something to eat comes next", () => {
  for (const then of ["dann etwas mit Frühstück", "dann was Italienisches", "dann was essen"]) {
    const { query, left } = after("Hotel in Ulm", then);
    expect(left, then).toEqual([]);
    expect(query?.stops[0], then).toMatchObject({ find: ["tourism=hotel"], traits: [] });
    expect(query?.stops, then).toHaveLength(2);
    expect(query?.where, then).toMatchObject({ kind: "place" });
  }
});

it("doesn't look for a pool that is inside and outside", () => {
  for (const then of ["welche sind draußen?", "lieber draußen heute Abend"])
    expect(after("Hallenbad", then).query?.stops[0]?.traits, then).toEqual([{ id: "outdoor" }]);
});

it("ties a new question to the one before by no preference at its end", () => {
  for (const [first, then] of [
    ["vegan restaurant in Ulm tonight", "sushi near the station, ideally with a terrace"],
    ["ruhiges Café in Ulm mit WLAN", "Pizza unter 10 Euro, am liebsten mit Terrasse"],
    ["cafe in Ulm", "where can I get a burger, preferably vegan?"],
    ["Café in Ulm", "Sushi, wenn möglich in der Nähe"],
    ["Museum in Ulm", "Pizza, am liebsten mit Terrasse"],
  ] as Array<[string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.stops, then).toEqual(ask(then).query?.stops);
  }
});

it("asks whether there is an Italian among the restaurants shown", () => {
  for (const [first, then] of [
    ["restaurant in Ulm tonight", "any Italian ones?"],
    ["restaurant in Ulm tonight", "is there an Italian restaurant?"],
    ["Restaurant in Ulm heute Abend", "ist ein Italiener dabei?"],
    ["Restaurant in Ulm heute Abend", "Italienisch essen wäre schön"],
  ] as Array<[string, string]>) {
    const { query, left } = after(first, then);
    const old = ask(first).query;
    expect(left, then).toEqual([]);
    expect(query, then).toMatchObject({
      where: old?.where,
      stops: [{ ...old?.stops[0], traits: [] }],
    });
    expect(query?.stops[0]?.cuisine, then).toContain("italian");
  }
  // (a supermarket and a museum are none)
  expect(after("Museum in Ulm", "gibt es einen Italiener?").query?.stops[0]?.find).not.toContain(
    "tourism=museum",
  );
  for (const inIt of [
    ...["mit italienischem Restaurant", "near an Italian restaurant"],
    ...["mit einem Italiener in der Nähe", "mit italienischer Küche", "bei einem Italiener"],
    ...["in der Nähe eines Italieners", "next to an Italian restaurant"],
    ...["und mit italienischem Restaurant", "vlakbij een Italiaans restaurant"],
  ])
    expect(after("Hotel in Ulm", inIt).left).toEqual([inIt]);
});

it("keeps the café when it should have breakfast, and leaves the hotel to eat", () => {
  expect(after("Café in Ulm", "dann was mit Frühstück")).toMatchObject({
    query: {
      where: { kind: "place" },
      stops: [{ find: ["amenity=cafe"], traits: [{ id: "breakfast" }] }],
    },
    left: [],
  });
  for (const [first, then] of [
    ["Hotel in Ulm", "dann was Veganes essen"],
    ["Hotel in Ulm", "dann irgendwo draußen sitzen"],
    ["Bar in Ulm", "dann irgendwo Pizza"],
    ["Frühstück in Ulm morgen", "dann was Italienisches"],
  ] as Array<[string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.stops, then).toHaveLength(2);
    expect(query?.stops[0], then).toEqual(ask(first).query?.stops[0]);
  }
});

it("looks for a toilet near the playground, not near me", () => {
  for (const [first, then] of [
    ["Spielplatz in Ulm", "mit WC in der Nähe"],
    ["playground in Ulm", "with a toilet nearby"],
    ["Spielplatz in Ulm", "und mit WC in der Nähe"],
    ["playground in Ulm", "and with toilets nearby"],
    ["aire de jeux à Ulm", "et avec toilettes à proximité"],
  ] as Array<[string, string]>)
    expect(after(first, then)).toMatchObject({
      query: {
        where: { kind: "place" },
        stops: [{ find: ["leisure=playground"], nearby: [{ find: ["amenity=toilets"] }] }],
      },
      left: [],
    });
  expect(after("Restaurant in Ulm", "mit Parkplatz in der Nähe")).toMatchObject({
    query: { where: { kind: "place" }, stops: [{ traits: [{ id: "parking" }] }] },
    left: [],
  });
});

it("looks for the Indian instead of the pizza", () => {
  for (const [first, then, cuisine] of [
    ["Pizza in Ulm", "gibt es einen Inder?", "indian"],
    ["Pizza in Ulm", "und einen Inder?", "indian"],
    ["Pizza in Ulm", "dann was Asiatisches", "asian"],
    ["burger in Ulm", "any Thai food?", "thai"],
    ["pizza in Ulm", "is there an Indian restaurant?", "indian"],
  ] as Array<[string, string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toEqual(ask(first).query?.where);
    expect(query?.stops[0]?.cuisine, then).toContain(cuisine);
    expect(query?.stops[0]?.dish, then).toBeUndefined();
  }
  // (nobody knows whether instead of it, but a pizza may well be Italian and a schnitzel Swabian)
  for (const unclear of ["indisch wäre schön", "und indisch?"])
    expect(after("Pizza in Ulm", unclear).left).toEqual([unclear]);
  for (const [first, then] of [
    ["Pizza in Ulm", "gibt es einen Italiener?"],
    ["Schnitzel in Ulm", "am liebsten schwäbisch"],
    ["Pizza in Ulm", "welche sind griechisch?"],
  ] as Array<[string, string]>) {
    const { query } = after(first, then);
    expect(query?.stops[0]?.dish, then).toEqual(ask(first).query?.stops[0]?.dish);
    expect(query?.stops[0]?.cuisine, then).toBeTruthy();
  }
});

it("takes the terrace along into 'an Italian with a terrace would be nice'", () => {
  for (const [first, then] of [
    ["Restaurant in Ulm heute Abend", "Italienisch mit Terrasse wäre schön"],
    ["Restaurant in Ulm heute Abend", "gibt es einen Italiener mit Terrasse?"],
    ["restaurant in Ulm tonight", "is there an Italian with a terrace?"],
  ] as Array<[string, string]>) {
    const { query, left } = after(first, then);
    const old = ask(first).query;
    expect(left, then).toEqual([]);
    expect(query, then).toMatchObject({
      where: old?.where,
      stops: [{ time: old?.stops[0]?.time, traits: [{ id: "outdoorSeating" }] }],
    });
  }
});

it("wants the hotel's car park, however kindly one asks", () => {
  for (const then of ["gerne mit Parkplatz", "gern mit Parkplatz", "am liebsten mit Parkplatz"])
    expect(after("Hotel in Ulm", then), then).toMatchObject({
      query: {
        where: { kind: "place" },
        stops: [{ find: ["tourism=hotel"], traits: [{ id: "parking" }] }],
      },
      left: [],
    });
});

it("knows which kitchen a dish comes from", () => {
  const known = ["lasagne", "gyros", "tintenfisch", "rumpsteak"];
  const lexicon = { isDish: (word: string) => known.includes(word) };
  const said = (first: string, then: string) => {
    const { query, left } = parseRules(then, parseRules(first, undefined, lexicon).query, lexicon);
    const stop = query?.stops[0];
    return [stop?.cuisine?.[0], stop?.dish?.[0], left.length, query?.where.kind];
  };
  for (const [first, then, cuisine, dish] of [
    // its own, or one that any kitchen has: both
    ["Italiener in Ulm", "gibt es Lasagne?", "italian", "Lasagne"],
    ["Inder in Ulm", "gibt es Curry?", "indian", "Curry"],
    ["Grieche in Ulm", "gibt es Fisch?", "greek", "Fisch"],
    ["Lasagne in Ulm", "gibt es einen Italiener?", "italian", "Lasagne"],
    ["Gyros in Ulm", "und einen Griechen?", "greek", "Gyros"],
    ["Salat in Ulm", "und einen Italiener?", "italian", "Salat"],
    // another one's: instead of it
    ["Italiener in Ulm", "gibt es Döner?", undefined, "Döner"],
    ["Italiener in Ulm", "und wo gibt es Sushi?", undefined, "Sushi"],
    ["Lasagne in Ulm", "gibt es einen Inder?", "indian", undefined],
    // a kitchen keeps what isn't another one's for sure
    ["Grieche in Ulm", "gibt es auch Tintenfisch?", "greek", "Tintenfisch"],
    ["Steakhaus in Ulm", "gibt es Rumpsteak?", "steak_house", "Rumpsteak"],
    ["Italiener in Ulm", "gibt es frische Pasta?", "italian", "Pasta"],
    ["Chinese in Ulm", "gibt es Nudeln?", "chinese", "Nudeln"],
    // but nobody asks for a Greek because of the squid
    ["Tintenfisch in Ulm", "gibt es einen Inder?", "indian", undefined],
    ["Couscous in Ulm", "gibt es einen Italiener?", "italian", undefined],
    ["Italiener in Ulm", "gibt es Couscous?", undefined, "Couscous"],
    // ("asian" is more than sushi)
    ["Sushi in Ulm", "gibt es was Asiatisches?", "asian", undefined],
  ] as const)
    expect(said(first, then), `${first} › ${then}`).toEqual([cuisine, dish, 0, "place"]);
  for (const then of ["und Döner?", "Döner wäre schön", "am liebsten Döner"])
    expect(said("Italiener in Ulm", then), then).toEqual(["italian", undefined, 1, "place"]);
});

it("looks for an Italian, and not for an Italian bar", () => {
  const eats = ["amenity=restaurant"];
  for (const [first, then] of [
    ["Bar in Ulm", "ein Italiener wäre schön"],
    ["Café in Ulm", "ein Italiener mit Terrasse wäre schön"],
    ["Bäckerei in Ulm", "gibt es einen Italiener?"],
    ["bar in Ulm", "an Italian restaurant would be nice"],
    ["dinner in Ulm tonight", "an Italian restaurant would be nice"],
    ["Restaurant in Ulm", "ein guter Italiener wäre schön"],
    ["Restaurant in Ulm", "gibt es einen richtig guten Italiener?"],
    ["Bar in Ulm", "ein guter Italiener wäre schön"],
    ["Café in Ulm", "am liebsten ein gemütlicher Italiener"],
    ["bar in Ulm", "a good Italian would be nice"],
    ["Bar in Ulm", "ein ganz guter Italiener wäre schön"],
    ["Bar in Ulm", "ein hundefreundlicher Italiener wäre schön"],
  ] as Array<[string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query, then).toMatchObject({
      where: { kind: "place" },
      stops: [{ find: expect.arrayContaining(eats), cuisine: ["italian", "pizza"] }],
    });
  }
  // (an Italian café, or an Italian? Instead of the Italian or the bar?)
  for (const [first, then] of [
    ["Café in Ulm", "italienisch wäre schön"],
    ["Italiener in Ulm und danach eine Bar", "ein Grieche wäre schön"],
    ["Museum in Ulm und danach ein Café", "ein guter Italiener wäre schön"],
  ] as Array<[string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([then]);
    expect(query?.stops, then).toEqual(ask(first).query?.stops);
  }
});

it("takes 'ein günstiger Italiener' for a cheap one, not for a cheaper one", () => {
  const { query, left } = after("Bar in Ulm", "ein günstiger Italiener wäre schön");
  expect(left).toEqual(["günstiger"]);
  expect(query?.than).toBeUndefined();
  expect(after("Restaurant in Ulm", "günstiger").query?.than).toBe("cheaper");
  for (const then of ["mit günstiger Pizza", "ein guter, günstiger Italiener"])
    expect(after("Restaurant in Ulm", then), then).toMatchObject({ left: ["günstiger"] });
  expect(after("Hotel in Ulm", "mit günstiger Tiefgarage").query?.than).toBeUndefined();
});

it("stays in the town with a price, a time and a French article", () => {
  for (const [first, then] of [
    ["Grieche in Ulm", "gibt es Pommes unter 12 Euro?"],
    ["Italian in Ulm", "is there pizza under €12?"],
    ["Italiener in Ulm", "gibt es heute Abend Pizza?"],
    ["un italien à Ulm", "il y a des pizzas ?"],
    ["un italien à Ulm", "il y a de la pizza ?"],
  ] as Array<[string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where.kind, then).toBe("place");
    expect(query?.stops[0]?.cuisine, then).toEqual(ask(first).query?.stops[0]?.cuisine);
    expect(query?.stops[0]?.dish, then).toBeTruthy();
  }
});

it("holds what two may spend against no main dish", () => {
  for (const [question, left] of [
    ["dinner for two under 40 euros", "for two"],
    ["Abendessen zu zweit unter 40 Euro", "zu zweit"],
    ["Dîner pour deux à moins de 50 euros", "pour deux"],
  ] as Array<[string, string]>)
    expect(ask(question).left, question).toEqual([left]);
  expect(ask("dinner for two").left).toEqual([]);
});

it("hands back what is near a hotel, however good it is", () => {
  for (const then of [
    ...["bei einem guten Italiener", "mit gutem Italiener in der Nähe", "near a pizza place"],
    ...["near a good Italian restaurant", "dicht bij een goede Italiaan"],
  ])
    expect(after("Hotel in Ulm", then), then).toMatchObject({
      query: { stops: [{ find: ["tourism=hotel"] }], where: { kind: "place" } },
      left: [then],
    });
});

it("leaves the hotel's car park at the hotel", () => {
  const traits = (first: string, then: string) =>
    after(first, then).query?.stops.map((s) => s.traits.map((t) => t.id));
  expect(traits("Hotel in Ulm mit Parkplatz", "und ein Restaurant in der Nähe?")).toEqual([[]]);
  // (whoever has a dog still has it)
  expect(traits("Hotel in Ulm mit Hund", "und ein Restaurant?")).toEqual([["dogs"]]);
  expect(traits("Schwimmbad in Ulm mit Parkplatz", "lieber ein See")).toEqual([["parking"]]);
});

it("remembers for whom it is until a price comes", () => {
  for (const [first, then, left] of [
    ["dinner for two", "under 40 euros", "for two"],
    ["Abendessen zu zweit in Ulm", "unter 40 Euro", "zu zweit"],
    ["Dîner pour deux", "à moins de 40 euros", "pour deux"],
    ["Abendessen mit der Familie", "unter 50 Euro", "mit der Familie"],
  ] as Array<[string, string, string]>)
    expect(after(first, then).left, then).toEqual([left]);
  const outside = after("dinner for two", "outside");
  expect(outside.left).toEqual([]);
  expect(parseRules("under 40 euros", readQuery(outside.query)).left).toEqual(["for two"]);
  // (a question of its own, about somebody else)
  expect(after("dinner for two", "pizza under 12 euros in Ulm").left).toEqual([]);
  for (const total of [
    "dinner under 40 euros in total",
    "restaurant in Ulm under 40 euros in total",
  ])
    expect(ask(total).left, total).toEqual(["in total"]);
});

it("tells a cheap one from a cheaper one", () => {
  const than = (then: string) => after("Restaurant in Ulm", then).query?.than;
  for (const cheap of [
    ...[
      "ein günstiger, guter Italiener",
      "ein billiger, netter Grieche",
      "ein günstiger Italiener",
    ],
    ...["ein günstiger und guter Italiener", "ein günstiger, aber guter Italiener"],
    ...["mit günstiger, guter Pizza", "günstiger Mittagstisch", "ein günstiger, veganer Imbiss"],
  ]) {
    expect(than(cheap), cheap).toBeUndefined();
    expect(after("Restaurant in Ulm", cheap).left.length, cheap).toBeGreaterThan(0);
  }
  for (const cheaper of [
    ...["günstiger", "etwas günstiger", "günstiger mit Terrasse", "etwas günstiger mit Terrasse"],
    ...["günstiger mit Hund", "günstiger zum Mitnehmen", "günstiger draußen sitzen"],
    ...["günstiger, mit Terrasse", "günstiger und vegan", "günstiger, vegan"],
  ])
    expect(than(cheaper), cheaper).toBe("cheaper");
});

it("leaves a price with what it was for", () => {
  const price = (first: string, then: string) => after(first, then).query?.stops.at(-1)?.price?.max;
  for (const [first, then] of [
    ["Pizza unter 12 Euro", "und wo kann man danach noch was trinken?"],
    ["Restaurant unter 15 Euro", "und ein Eis?"],
    ["Restaurant unter 15 Euro", "und eine Bar?"],
    ["Restaurant unter 15 Euro", "und eine Bäckerei?"],
    ["Café unter 4 Euro", "und ein Restaurant?"],
  ] as Array<[string, string]>)
    expect(price(first, then), then).toBeUndefined();
  expect(price("Restaurant unter 15 Euro", "lieber ein Biergarten")).toBe(15);
  expect(price("Restaurant unter 15 Euro", "und vegan?")).toBe(15);
  expect(price("Café unter 4 Euro", "und mit WLAN?")).toBe(4);
});

it("keeps the kitchen when a dish is asked for a day or a price", () => {
  for (const [first, then] of [
    ["Italiener in Ulm", "gibt es am Sonntag Pizza?"],
    ["Italian in Ulm", "is there pizza on Sunday?"],
    ["Italian in Ulm", "is there pizza for under €12?"],
  ] as Array<[string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where.kind, then).toBe("place");
    expect(query?.stops[0]?.cuisine, then).toEqual(ask(first).query?.stops[0]?.cuisine);
    expect(query?.stops[0]?.dish, then).toBeTruthy();
  }
  const french = after("Restaurant à Ulm", "il y a des restaurants italiens ?");
  expect(french).toMatchObject({ left: [], query: { where: { kind: "place" } } });
});

it("takes what is missed for a wish", () => {
  for (const [no, yes] of [
    ["Gibt es kein veganes Restaurant in Ulm?", "Gibt es ein veganes Restaurant in Ulm?"],
    ["Gibt es hier kein Café mit Terrasse?", "Gibt es hier ein Café mit Terrasse?"],
    ["Gibt es in Ulm keinen Italiener?", "Gibt es in Ulm einen Italiener?"],
    ["Is there no Italian restaurant in Ulm?", "Is there any Italian restaurant in Ulm?"],
    ["Aren't there any vegan restaurants in Ulm?", "Are there any vegan restaurants in Ulm?"],
    ["Il n'y a pas de restaurant végan à Ulm ?", "Il y a un restaurant végan à Ulm ?"],
    ["Zijn er geen cafés met terras in Ulm?", "Zijn er cafés met terras in Ulm?"],
    [
      "Gibt es keine veganen und keine vegetarischen Restaurants?",
      "Gibt es vegane und vegetarische Restaurants?",
    ],
  ] as Array<[string, string]>) {
    expect(ask(no).left, no).toEqual([]);
    expect(ask(no).query, no).toEqual(ask(yes).query);
  }
  for (const [no, yes] of [
    ["Gibt es in Ulm nichts Veganes zu essen?", "Gibt es in Ulm etwas Veganes zu essen?"],
    ["Is er niets vegetarisch in Ulm?", "Is er iets vegetarisch in Ulm?"],
    ["Gibt es heute Abend kein veganes Restaurant?", "Gibt es heute Abend ein veganes Restaurant?"],
    ["Gibt es sonntags kein ruhiges Café?", "Gibt es sonntags ein ruhiges Café?"],
    [
      "Gibt es rund um den Bahnhof kein ruhiges Café?",
      "Gibt es rund um den Bahnhof ein ruhiges Café?",
    ],
    ["Is er in het centrum geen rustig café?", "Is er in het centrum een rustig café?"],
    ["Is there still no vegan restaurant?", "Is there still any vegan restaurant?"],
    ["Es gibt hier kein veganes Restaurant", "Es gibt hier ein veganes Restaurant"],
    ["There aren't any vegan restaurants here?", "Are there any vegan restaurants here?"],
    ["Y'a pas un restaurant végan ici ?", "Il y a un restaurant végan ici ?"],
  ] as Array<[string, string]>)
    expect(ask(no), no).toEqual(ask(yes));
  // (without "gibt es" it is read as the wish, and the "no" handed back)
  expect(ask("Kein veganes Restaurant in der Nähe?")).toMatchObject({
    left: ["Kein"],
    query: { stops: [{ traits: [{ id: "vegan" }] }], notUnderstood: ["Kein"] },
  });
  expect(ask("no").left).toEqual(["no"]);
  expect(after("Bar in Ulm", "there is no live music").query?.stops[0]?.traits).toEqual([
    { id: "liveMusic", not: true },
  ]);
  for (const then of ["gibt es kein veganes?", "is there no vegan one?", "there's no vegan one"])
    expect(after("Restaurant in Ulm", then).query?.stops[0]?.traits, then).toEqual([
      { id: "vegan" },
    ]);
  // (a real "no", and what nobody misses)
  for (const no of [
    ...["Gibt es Restaurants in Ulm, die nicht vegan sind?", "Restaurant in Ulm, nicht vegan"],
    ...["Restaurant in Ulm, but not vegan"],
  ])
    expect(ask(no).query?.stops[0]?.traits, no).toEqual([{ id: "vegan", not: true }]);
  expect(after("Restaurant in Ulm", "kein Italiener").query?.stops[0]?.not?.cuisine).toBeTruthy();
  expect(after("Restaurant in Ulm", "gibt es keine Musik?").left).toEqual(["keine", "Musik"]);
  // (what is left stays the person's words)
  expect(ask("Gibt es in Ulm keinen Kinderarzt?").left.join(" ")).not.toMatch(/einen(?<!keinen)/);
});

it("still compares when more is wished", () => {
  for (const then of [
    ...["günstiger, ruhig und mit Frühstück", "etwas günstiger, gutes Frühstück"],
    ...["ein bisschen günstiger", "a bit cheaper", "un peu moins cher", "iets goedkoper"],
  ])
    expect(after("Hotel in Ulm", then), then).toMatchObject({
      left: [],
      query: { than: "cheaper", stops: [{ find: ["tourism=hotel"] }], where: { kind: "place" } },
    });
});

it("holds a coffee's price against no meal", () => {
  const price = (first: string, then: string) => after(first, then).query?.stops.at(-1)?.price?.max;
  for (const [first, then] of [
    ["Kaffee unter 3 Euro", "und ein Restaurant?"],
    ["coffee under €3", "and dinner?"],
    ["lunch under €12", "and coffee?"],
    ["Pizza unter 10 Euro", "lieber Eis"],
  ] as Array<[string, string]>)
    expect(price(first, then), then).toBeUndefined();
  expect(price("Café unter 4 Euro", "mit Terrasse")).toBe(4);
  expect(price("Pizza unter 10 Euro", "lieber Burger")).toBe(10);
});

it("reads a French price in front of the place", () => {
  expect(ask("Un restaurant à moins de 15 euros près de la gare").query).toEqual(
    ask("Un restaurant près de la gare à moins de 15 euros").query,
  );
  expect(ask("Est-ce qu'il y a un restaurant à Ulm ?").left).toEqual([]);
});

it("knows two steps and two o'clock from two people", () => {
  expect(after("restaurant à deux pas d'ici", "moins de 15 euros").left).toEqual([]);
  expect(after("lunch voor twee uur in Ulm", "onder 15 euro").left).toEqual([]);
  expect(after("dinner for two", "under 20 euros per person").left).toEqual(["per", "person"]);
});

it("reads a question that only repeats itself in no time", () => {
  // (a pattern with two ways to read "hier" would take years, and run into Vitest's limit)
  for (const [start, again, end] of [
    ["gibt es ", "hier ", "kein"],
    ["gibt es ", "in der hier ", "kein"],
    ["is there ", "in the here ", "no"],
    ["il n'y a ", "ici à la ", "pas"],
    ["", "und ,  ", "gibt es"],
  ] as Array<[string, string, string]>)
    expect(ask(start + again.repeat(35) + end).left.length).toBeGreaterThanOrEqual(0);
});

it("knows the Dutch and French diner from the American one", () => {
  const at = (question: string) => ask(question).query?.stops[0]?.time?.at;
  expect(at("diner rond half acht")).toBe("19:30");
  expect(at("restaurant voor diner rond 7 uur")).toBe("19:00");
  expect(at("diner vers 8 heures")).toBe("20:00");
  expect(at("souper vers 8 heures")).toBe("20:00");
  expect(at("diner open at 8 am")).toBe("08:00");
});

it("reads a Sunday brunch in one word, and two people", () => {
  expect(ask("Sonntagsbrunch in Ulm").query).toEqual(ask("Brunch am Sonntag in Ulm").query);
  expect(ask("Restaurant für zwei Personen in Ulm").left).toEqual([]);
  expect(ask("restaurant sans viande à Ulm").query?.stops[0]?.traits).toEqual([
    { id: "vegetarian" },
  ]);
  // (a café may have such bread, too)
  expect(ask("breakfast with gluten-free bread").left).toEqual(["bread"]);
});

it("knows out of town from out in the open", () => {
  for (const [question, left] of [
    ["restaurant outside Ulm", "outside"],
    ["a restaurant just outside of Ulm", "outside"],
    ["hotel buiten Ulm", "buiten"],
    ["restaurant en dehors d'Ulm", "dehors"],
    ["swimming pool outside Ulm", "outside"],
  ] as Array<[string, string]>) {
    expect(ask(question).left, question).toContain(left);
    expect(ask(question).query?.stops[0]?.traits, question).toEqual([]);
  }
  for (const open of ["restaurant outside in Ulm", "eat outside in Ulm", "manger dehors à Ulm"])
    expect(ask(open), open).toMatchObject({
      left: [],
      query: { stops: [{ traits: [{ id: "outdoorSeating" }] }] },
    });
});

it("reads what is asked, and not what is missing elsewhere", () => {
  const clause = "Im Hotel gibt es kein Frühstück";
  const { query, left } = ask(`${clause}, wo kann ich in Ulm frühstücken?`);
  expect(left).toEqual([clause]);
  expect(query?.stops).toEqual(ask("wo kann ich in Ulm frühstücken?").query?.stops);
  expect(ask("Hier gibt es kein Café, wo ist das nächste?").query?.stops[0]?.find).toEqual([
    "amenity=cafe",
  ]);
});

it("doesn't put a dinner in the morning, wherever its hour stands", () => {
  for (const question of [
    "restaurant om half acht voor diner in Ulm",
    "restaurant demain à 8h pour diner",
    "waar kunnen we om 8 uur dineren",
  ])
    expect(ask(question).query?.stops[0]?.time?.at, question).toMatch(/^(19|20):/);
});

it("asks for music that is missed, and against music somebody states", () => {
  const live = (then: string) => after("Bar in Ulm", then).query?.stops[0]?.traits;
  expect(live("gibt es keine Livemusik?")).toEqual([{ id: "liveMusic" }]);
  expect(live("there is no live music")).toEqual([{ id: "liveMusic", not: true }]);
  expect(after("Restaurant in Ulm", "es gibt keins mit Terrasse").left).toEqual(["keins"]);
});

it("still sits outside on a Sunday", () => {
  for (const [first, then] of [
    ["", "manger dehors le dimanche à Ulm"],
    ["Restaurant à Ulm", "dehors le dimanche ?"],
    ["", "eat outside in Ulm on Sunday"],
  ] as Array<[string, string]>) {
    const { query, left } = first ? after(first, then) : ask(then);
    expect(left, then).toEqual([]);
    expect(query?.stops[0], then).toMatchObject({
      traits: [{ id: "outdoorSeating" }],
      time: { day: "su" },
    });
  }
});

it("keeps what was asked for in front of a where", () => {
  expect(ask("an Italian restaurant that is not a chain, where we can sit outside")).toMatchObject({
    left: [],
    query: {
      stops: [
        {
          find: ["amenity=restaurant"],
          cuisine: expect.arrayContaining(["italian"]),
          traits: [{ id: "independent" }, { id: "outdoorSeating" }],
        },
      ],
    },
  });
  expect(
    ask("a hotel that has no breakfast, where dogs are allowed").query?.stops[0]?.find,
  ).toEqual(["tourism=hotel"]);
  expect(ask("The hotel doesn't have breakfast, where can I have breakfast in Ulm?").left).toEqual([
    "The hotel doesn't have breakfast",
  ]);
});

it("holds no cappuccino's price against the cake", () => {
  for (const both of ["Kuchen und Kaffee unter 6 €", "café et gâteau à moins de 6 €"])
    expect(ask(both).left, both).toEqual(["6"]);
  expect(ask("Wochenendbrunch in Ulm").query).toEqual(ask("Brunch am Wochenende in Ulm").query);
});

it("never wishes for what a sentence says is missing", () => {
  for (const [said, clause] of [
    ["We have no wifi, where is a cafe with wifi?", "We have no wifi"],
    ["We have no wifi, is there a cafe with wifi?", "We have no wifi"],
    ["Wir haben kein WLAN und suchen ein Café mit WLAN", "Wir haben kein WLAN"],
    ["We hebben geen wifi, waar is een café met wifi?", "We hebben geen wifi"],
    ["L'hôtel n'a pas de wifi, où trouver un café avec wifi ?", "L'hôtel n'a pas de wifi"],
    // (whatever stands between the two)
    ["no wifi here, a cafe with wifi please", "no wifi"],
  ] as const) {
    const { query, left } = ask(said);
    expect(left, said).toEqual([clause]);
    expect(query?.stops[0], said).toMatchObject({
      find: ["amenity=cafe"],
      traits: [{ id: "wifi" }],
    });
  }
  // (nor a café without breakfast)
  expect(ask("Our hotel has no breakfast, is there a cafe in Ulm?")).toMatchObject({
    left: ["Our hotel has no breakfast"],
    query: { stops: [{ find: ["amenity=cafe"], traits: [] }] },
  });
  // (but a wish stays one, and the dog comes along)
  expect(ask("Keine Kette, wo kann man in Ulm essen?")).toMatchObject({
    left: [],
    query: { stops: [{ traits: [{ id: "independent" }] }] },
  });
  expect(ask("Where is a cafe that has no wifi?")).toMatchObject({
    left: [],
    query: { stops: [{ traits: [{ id: "wifi", not: true }] }] },
  });
  expect(ask("We have a dog and no car, where can we eat?").query?.stops[0]?.traits).toEqual([
    { id: "dogs" },
  ]);
});

it("hands back 'near there', and reads 'a kiosk or a café nearby' as near the playground", () => {
  for (const [then, there] of [
    ["where can we eat near there?", "near there"],
    ["wo gibt es dort in der Nähe ein Café?", "dort in der Nähe"],
    ["où manger près de là ?", "près de là"],
  ] as const)
    expect(after("Museum in Ulm", then).left, then).toEqual([there]);
  expect(ask("un café près de la gare").left).toEqual([]);
  for (const [said, where] of [
    ["Spielplatz mit Kiosk oder Café in der Nähe", "map"],
    ["restaurant with a park or playground nearby", "map"],
    ["Spielplatz mit Kiosk oder Café in meiner Nähe", "me"],
  ] as const)
    expect(ask(said), said).toMatchObject({ left: [], query: { where: { kind: where } } });
});

it("takes a pizza away, and a wheelchair along", () => {
  const traits = (said: string) => ask(said).query?.stops[0]?.traits.map((t) => t.id);
  expect(traits("Restaurant, in das man den Rollstuhl mitnehmen kann")).toEqual(["wheelchair"]);
  expect(ask("Restaurant, in das ich meinen Kinderwagen mitnehmen kann")).toMatchObject({
    left: ["meinen Kinderwagen mitnehmen"],
    query: { stops: [{ traits: [] }], where: { kind: "map" } },
  });
  for (const food of ["Wo kann ich eine Pizza mitnehmen?", "Pizza zum Mitnehmen mit Rollstuhl"])
    expect(traits(food), food).toContain("takeaway");
});

it("cuts nothing off a question that goes on with 'I need …'", () => {
  for (const said of [
    "Where is a cafe, not too loud, I need wifi",
    "Wo ist ein Café, nicht zu laut, ich brauche WLAN",
    "Y a-t-il un café, pas trop bruyant, je cherche du wifi",
  ])
    expect(ask(said), said).toMatchObject({
      left: [],
      query: { stops: [{ find: ["amenity=cafe"], traits: [{ id: "quiet" }, { id: "wifi" }] }] },
    });
  expect(ask("We are vegan and have no car, where can we eat?").query?.stops[0]?.traits).toEqual([
    { id: "vegan" },
  ]);
  // (what is missing may be said behind the question, too)
  expect(ask("Where is a cafe? We have no wifi.")).toMatchObject({
    left: ["We have no wifi"],
    query: { stops: [{ find: ["amenity=cafe"], traits: [] }] },
  });
});

it("hears why somebody asks, wherever it stands", () => {
  for (const [said, why] of [
    ["Where is a cafe? We have no wifi. Thanks!", "We have no wifi"],
    ["Ich brauche ein Café, da wir hier kein WLAN haben", "da wir hier kein WLAN haben"],
    ["Ik zoek een café want we hebben geen wifi", "want we hebben geen wifi"],
    ["Je cherche un café parce qu'on n'a pas de wifi", "parce qu'on n'a pas de wifi"],
  ] as const)
    expect(ask(said), said).toMatchObject({
      left: [why],
      query: { stops: [{ find: ["amenity=cafe"], traits: [] }] },
    });
  expect(ask("Unser Hotel ist ohne Frühstück, wo kann man frühstücken?").query).toMatchObject({
    stops: [{ traits: [{ id: "breakfast" }] }],
    notUnderstood: ["Unser Hotel", "ohne Frühstück"],
  });
  expect(ask("Restaurant ohne Terrasse, danke")).toMatchObject({
    left: [],
    query: { stops: [{ traits: [{ id: "outdoorSeating", not: true }] }] },
  });
});

it("doesn't turn a no round because its reason names the thing again", () => {
  for (const [said, id] of [
    ["Restaurant without dogs please, I'm allergic to dogs", "dogs"],
    ["Café ohne Hunde, meine Tochter hat Angst vor Hunden", "dogs"],
    ["Hotel, ohne Frühstück, wir machen selbst Frühstück", "breakfast"],
  ] as const) {
    const { query, left } = ask(said);
    expect(query?.stops[0]?.traits, said).toEqual([{ id, not: true }]);
    expect(left.length, said).toBeGreaterThan(0);
  }
});

it("knows where 'near there' is when the question says it", () => {
  for (const said of [
    "first a museum, then lunch near there",
    "Café am Münster, gibt es dort in der Nähe einen Spielplatz?",
  ])
    expect(ask(said).left, said).toEqual([]);
  // ("ein Café unter 3 €" and a cake: the coffee's price)
  expect(ask("Coffee under €3 with cake")).toMatchObject({
    left: [],
    query: { stops: [{ price: { max: 3 } }] },
  });
  const kids = ask("Wo kann ich Pizza für die Kinder mitnehmen?").query?.stops[0]?.traits;
  expect(kids).toEqual([{ id: "takeaway" }]);
});

it("hears 'danach' in the middle of a question, too", () => {
  for (const then of ["und wo kann man danach was trinken?", "und danach was trinken?"])
    expect(after("Pizza heute Abend um 20 Uhr", then).query?.stops, then).toMatchObject([
      { dish: ["Pizza"], time: { at: "20:00" } },
      { find: ["amenity=bar", "amenity=pub"], time: { day: "today" } },
    ]);
  // (the breakfast isn't the zoo's)
  for (const then of ["und wo kann ich danach frühstücken?", "und danach frühstücken?"])
    expect(after("Zoo in Ulm", then), then).toMatchObject({
      left: [],
      query: {
        stops: [
          { find: ["tourism=zoo"], traits: [] },
          { find: expect.arrayContaining(["amenity=restaurant"]), traits: [{ id: "breakfast" }] },
        ],
      },
    });
  const unread = "wo kann man danach spazieren und xyz machen?";
  expect(after("Restaurant in Ulm", unread).left).toEqual([unread]);
});

it("looks for no place called 'least'", () => {
  for (const said of [
    "vegan or at least vegetarian restaurant",
    "restaurant open until at least 10pm",
  ])
    expect(ask(said), said).toMatchObject({ query: { where: { kind: "map" } } });
  expect(ask("restaurant for at least 10 €").left).toEqual(["at least 10 €"]);
});

it("reads what one can do there as a wish about the places shown", () => {
  for (const [then, trait] of [
    ...[
      ["kann man da parken?", "parking"],
      ["und kann ich dort auch parken?", "parking"],
      ["kann man da frühstücken?", "breakfast"],
      ["servieren die Frühstück?", "breakfast"],
      ["kann man da vegan essen?", "vegan"],
      ["ist das Frühstück dabei?", "breakfast"],
      ["ist das Frühstück gut?", "breakfast"],
      ["kann man da draußen essen?", "outdoorSeating"],
      ["Frühstück dabei?", "breakfast"],
      ["bekommt man dort Frühstück?", "breakfast"],
      ["welche bieten Parkplätze an?", "parking"],
      ["bei welchen kann man parken?", "parking"],
      ["bei welchem gibt es Frühstück?", "breakfast"],
      ["gibt es bei denen Parkplätze?", "parking"],
    ],
    ...[
      ["can I park there?", "parking"],
      ["do they serve breakfast?", "breakfast"],
      ["can we have breakfast there?", "breakfast"],
      ["in which is there parking?", "parking"],
      ["can't I park there?", "parking"],
      ["do you get breakfast there?", "breakfast"],
      ["which ones include breakfast?", "breakfast"],
      ["which ones can I park at?", "parking"],
    ],
    ...[
      ["kun je er parkeren?", "parking"],
      ["peut-on y prendre le petit-déjeuner ?", "breakfast"],
    ],
  ] as const) {
    const { query, left } = after("Hotels in Ulm", then);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toEqual(ask("Hotels in Ulm").query?.where);
    expect(query?.stops, then).toMatchObject([
      { find: ["tourism=hotel"], traits: [{ id: trait }], nearby: [] },
    ]);
  }
});

it("hands back what it can't say of the places shown, and searches for nothing else", () => {
  const before = ask("Hotels in Ulm").query;
  for (const then of [
    ...["kann man da auch essen?", "gibt es da was zu essen?", "haben die was zu essen?"],
    ...["kann man da um 20 Uhr essen?", "kann man da schwimmen?", "servieren die Essen?"],
    ...["does it serve food?", "can we eat there at 8pm?", "do they do lunch?"],
    ...["can we eat there and then go to the cinema?", "kann man da mit Hund essen?"],
    ...["kann man da parken und in der Nähe essen?", "ist der Parkplatz kostenlos?"],
    ...["is the parking free?", "ist der Pool beheizt?"],
    // (whose Sunday it is)
    ...["wo kann man am Sonntag hin und danach ein Eis essen?"],
    // (all of it, or nothing)
    ...["kann man da parken und essen?", "kun je er parkeren en eten?"],
    ...["on peut y manger et se garer ?", "kann man da frühstücken und zu Abend essen?"],
    ...["can we eat and have breakfast there?", "kann man da draußen sitzen und essen?"],
    ...["kann man da parken oder essen?", "ist ein Restaurant dabei?"],
    ...["kun je er ook eten?", "on peut y manger ?", "est-ce qu'on peut y déjeuner ?"],
  ]) {
    const { query, left } = ask(then, before);
    expect(left.length, then).toBeGreaterThan(0);
    expect(query?.stops, then).toEqual(before?.stops);
    expect(query?.where, then).toEqual(before?.where);
  }
  // (nearby is another search, and so is the first question)
  expect(after("Hotels in Ulm", "kann man in der Nähe parken?").query?.stops[0]?.find).toEqual([
    "amenity=parking",
  ]);
  expect(ask("kann man da parken?").query?.stops[0]?.find).toEqual(["amenity=parking"]);
});

it("keeps both places of a follow-up that names two", () => {
  for (const [then, first, second] of [
    ["wo gibt es ein Café und danach ein Kino?", "amenity=cafe", "amenity=cinema"],
    ["where can I find a cafe, and after that a cinema?", "amenity=cafe", "amenity=cinema"],
    ["waar is een café en daarna een bioscoop?", "amenity=cafe", "amenity=cinema"],
  ] as const) {
    const finds = after("Hotels in Ulm", then).query?.stops.map((s) => s.find.join());
    expect(finds, then).toEqual(expect.arrayContaining([first, second]));
  }
});

it("takes several wishes out of one question, and doesn't promise what is included", () => {
  for (const then of [
    "kann man da parken und frühstücken?",
    "can I park and have breakfast there?",
  ]) {
    const { query, left } = after("Hotels in Ulm", then);
    expect(left, then).toEqual([]);
    expect(query?.stops, then).toMatchObject([
      { find: ["tourism=hotel"], traits: [{ id: "parking" }, { id: "breakfast" }] },
    ]);
  }
  for (const then of [
    "can we have breakfast there and park?",
    "is there breakfast there and parking?",
  ])
    expect(after("Hotels in Ulm", then).query?.stops, then).toMatchObject([
      { find: ["tourism=hotel"], traits: [{ id: "breakfast" }, { id: "parking" }] },
    ]);
  // (what is known already, or who comes along, is no reason to hand it back)
  for (const [first, then, ids] of [
    ["Restaurants in Ulm", "kann man da mit Hund und Kindern essen?", ["dogs"]],
    ["Restaurants in Ulm", "can we eat there with kids and a dog?", ["dogs"]],
    ["Restaurants in Ulm", "kann man da draußen sitzen und essen?", ["outdoorSeating"]],
    [
      "Restaurant mit Terrasse",
      "kann man da draußen sitzen und vegan essen?",
      ["outdoorSeating", "vegan"],
    ],
  ] as const) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(
      query?.stops.map((s) => s.traits.map((t) => t.id)),
      then,
    ).toEqual([ids]);
  }
  for (const then of [
    "ist das Frühstück vegan?",
    "is the breakfast vegan?",
    "le petit-déjeuner est végan ?",
    "ist das Frühstück auch vegan?",
    "ist das Frühstück dort vegan?",
    "is the breakfast also vegan?",
    "is breakfast vegan?",
    "is het ontbijt ook veganistisch?",
    "le petit-déjeuner est-il végan ?",
  ])
    expect(after("Hotels in Ulm", then).query?.stops, then).toMatchObject([
      { find: ["tourism=hotel"], traits: [{ id: "breakfast" }, { id: "vegan", ofMeal: true }] },
    ]);
  const own = after("Parkplatz in Ulm", "ist der Parkplatz kostenlos?").query;
  expect(own?.stops).toMatchObject([{ find: ["amenity=parking"], traits: [{ id: "free" }] }]);
  expect(own?.where).toMatchObject({ text: "Ulm" });
  const paid = after("Hotels in Ulm", "is breakfast included?");
  expect(paid.left).toEqual(["included"]);
  expect(paid.query?.notUnderstood).toEqual(["included"]);
  expect(paid.query?.stops).toMatchObject([
    { find: ["tourism=hotel"], traits: [{ id: "breakfast" }] },
  ]);
  // (the dog comes along)
  expect(after("Restaurants in Ulm", "ist der Hund dabei?").query?.stops).toMatchObject([
    { find: ["amenity=restaurant"], traits: [{ id: "dogs" }] },
  ]);
  // (no second place is named in front of it)
  expect(
    after("Restaurant in Ulm", "where can I go with kids and afterwards get ice cream?").query
      ?.stops,
  ).toHaveLength(2);
});

it("loses nothing of the search when one asks about the places shown", () => {
  for (const [first, then, stop] of [
    ["Italiener", "kann man da draußen essen?", { cuisine: ["italian", "pizza"] }],
    ["Burger unter 12 Euro", "kann man da draußen essen?", { price: { max: 12 } }],
    ["Burger, vegan", "kann man bei denen draußen essen?", { traits: [{ id: "vegan" }, {}] }],
    ["Sushi heute Abend", "kann man da draußen essen?", { time: { at: "19:00" } }],
    ["Mittagstisch", "can we eat outside there?", { traits: [{ id: "lunchMenu" }, {}] }],
    ["griechisch essen", "kun je er buiten eten?", { cuisine: ["greek"] }],
  ] as const) {
    const { query, left } = after(first, then);
    expect(left, first).toEqual([]);
    expect(query?.stops, first).toMatchObject([stop]);
    expect(
      query?.stops[0]?.traits.map((t) => t.id),
      first,
    ).toContain("outdoorSeating");
  }
});

it("stays with the places shown, or says it doesn't know", () => {
  for (const [first, then, trait] of [
    ["Restaurants in Ulm", "ist das Essen vegan?", "vegan"],
    ["Restaurants in Ulm", "is the food vegan?", "vegan"],
    ["Hotels in Ulm", "are toilets accessible?", "wheelchairToilet"],
    ["Restaurants in Ulm", "ist bei denen ein Parkplatz?", "parking"],
    ["Restaurants in Ulm", "sind bei denen Parkplätze?", "parking"],
    ["Café in Ulm", "ist das Café ruhig?", "quiet"],
  ] as const) {
    const { query, left } = after(first, then);
    const was = ask(first).query;
    expect(left, then).toEqual([]);
    expect(query?.where, then).toEqual(was?.where);
    expect(query?.stops, then).toMatchObject([
      { find: was?.stops[0]?.find, traits: [{ id: trait }] },
    ]);
  }
  const monday = after("Museum in Ulm", "ist das Museum am Montag offen?").query;
  expect(monday).toMatchObject({ where: { text: "Ulm" }, stops: [{ time: { day: "mo" } }] });
  for (const [first, then] of [
    ...["is parking free?", "ist Parken kostenlos?", "is parkeren gratis?"].map((q) => [
      "Hotels in Ulm",
      q,
    ]),
    // (when the house is open says nothing of its toilets)
    ["Restaurant in Ulm", "are the toilets open?"],
    ["Hotels in Ulm", "is the car park open at night?"],
    ["Hotels in Ulm", "ist das Frühstück ab 7 Uhr?"],
    ["Hotels in Ulm", "ist das Restaurant gut?"],
    ["Italiener", "ist das Café ruhig?"],
  ] as Array<[string, string]>) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([then]);
    expect({ ...query, notUnderstood: [] }, then).toEqual(ask(first).query);
  }
  // (a new question stays one)
  expect(after("Restaurants", "ist die Bibliothek heute offen?").query?.stops[0]?.find).toEqual([
    "amenity=library",
  ]);
  expect(after("Hotel in Ulm", "ist der Zoo heute offen?").query?.stops[0]?.find).toEqual([
    "tourism=zoo",
  ]);
});

it("still knows what nobody understood in the search before", () => {
  for (const [first, then, missed] of [
    ["kosher restaurant in Ulm", "is the food vegan?", "kosher"],
    ["Hotel mit Hallenbad in Ulm", "kann man da parken?", "Hallenbad"],
    ["Hotel mit Hallenbad in Ulm", "ist das Hotel ruhig?", "Hallenbad"],
    ["Hotel mit Hallenbad in Ulm", "ist das Restaurant gut?", "Hallenbad"],
    ["Museum für Kinder in Ulm", "ist das Museum am Montag offen?", "Kinder"],
    ["kosher restaurant in Ulm", "kann man draußen essen?", "kosher"],
  ] as const) {
    expect(ask(first).left.join(), first).toContain(missed);
    expect(after(first, then).query?.notUnderstood.join(), then).toContain(missed);
  }
  // (and never more words than the service takes)
  let query = ask("kosher restaurant in Ulm").query;
  for (let i = 0; i < 12; i++)
    query = ask(`ist das Restaurant ${"abcdefghijkl"[i]}xq?`, query).query;
  expect(query?.notUnderstood.length).toBeLessThanOrEqual(8);
  expect(query?.notUnderstood).toContain("kosher");
});

it('stays with the places shown without a "da", too', () => {
  for (const [then, trait] of [
    ["kann man draußen essen?", "outdoorSeating"],
    ["kann man vegan essen?", "vegan"],
    ["kann man das Essen mitnehmen?", "takeaway"],
    ["gibt es das Essen auch zum Mitnehmen?", "takeaway"],
    ["gibt es Frühstück?", "breakfast"],
    ["can you eat outside?", "outdoorSeating"],
    ["can you get the food to go?", "takeaway"],
    ["kun je vegan eten?", "vegan"],
    ["is er vegetarisch eten?", "vegetarian"],
    ["on peut manger dehors ?", "outdoorSeating"],
    ["peut-on manger végan ?", "vegan"],
  ] as const)
    for (const first of ["Italiener in Ulm", "Burger unter 15 Euro in Ulm"]) {
      const was = ask(first).query;
      const { query, left } = after(first, then);
      expect(left, then).toEqual([]);
      expect(query, then).toEqual({
        ...was,
        stops: [{ ...was?.stops[0], traits: [{ id: trait }] }],
      });
    }
  for (const then of ["gibt es Frühstück?", "can you get breakfast?", "kann man frühstücken?"])
    expect(after("Hotels in Ulm", then).query, then).toMatchObject({
      where: { text: "Ulm" },
      stops: [{ find: ["tourism=hotel"], traits: [{ id: "breakfast" }] }],
    });
  for (const then of ["kann man parken?", "can I park?", "kan ik parkeren?", "peut-on se garer ?"])
    expect(after("Restaurants in Ulm", then).query, then).toMatchObject({
      where: { text: "Ulm" },
      stops: [{ find: ["amenity=restaurant"], traits: [{ id: "parking" }] }],
    });
  // (when a hotel is open says nothing of its food, and what is handed back are the person's words)
  for (const then of ["kann man heute Abend essen?", "gibt es was zu essen?"])
    expect(after("Hotels in Ulm", then).left, then).toEqual([then]);
  // (other questions stay new ones)
  expect(after("Museum in Ulm", "kann man draußen essen?").query?.stops[0]?.find).toHaveLength(7);
  const swim = after("Italiener in Ulm", "kann man irgendwo schwimmen?").query;
  expect(swim?.stops[0]?.find).toContain("leisure=swimming_pool");
  const other = after("Italiener in Ulm", "kann man in Neu-Ulm vegan essen?").query;
  expect(other?.where).toMatchObject({ text: "Neu-Ulm" });
});

it("looks for any place when one asks for somewhere", () => {
  for (const [first, then, trait] of [
    ["Hotel in Ulm", "is there a good place for breakfast?", "breakfast"],
    ["Restaurant in Ulm heute Abend", "are there any breakfast places?", "breakfast"],
    ["Restaurant in Ulm heute Abend", "kann man irgendwo frühstücken?", "breakfast"],
    ["Italiener in Ulm", "is there somewhere to have breakfast?", "breakfast"],
    ["Italiener in Ulm", "kun je ergens ontbijten?", "breakfast"],
    ["Hotel in Ulm", "is there anywhere vegan?", "vegan"],
  ] as const) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toMatchObject({ text: "Ulm" });
    expect(query?.stops, then).toMatchObject([{ traits: [{ id: trait }] }]);
    expect(query?.stops[0]?.find, then).toHaveLength(7);
    expect(query?.stops[0]?.time?.at ?? query?.stops[0]?.cuisine, then).toBeUndefined();
  }
  for (const then of ["can I park somewhere?", "kann ich irgendwo parken?"])
    expect(after("Hotel in Ulm", then).query, then).toMatchObject({
      where: { text: "Ulm" },
      stops: [{ find: ["amenity=parking"] }],
    });
  for (const then of [
    "any good places to eat?",
    "gibt es irgendwo Pizza?",
    "is there a cafe somewhere?",
  ])
    expect(after("Hotel in Ulm", then).query?.where, then).toMatchObject({ text: "Ulm" });
  // (these are about the places shown)
  for (const then of ["is this a good place for breakfast?", "is there breakfast?"])
    expect(after("Hotel in Ulm", then).query?.stops, then).toMatchObject([
      { find: ["tourism=hotel"], traits: [{ id: "breakfast" }] },
    ]);
});

it("keeps where, when and who comes along when one asks for somewhere", () => {
  for (const [first, then, where, stop] of [
    ["Hotel near me", "is there somewhere to have breakfast?", { kind: "me" }, {}],
    [
      "Restaurant auf dem Weg nach Stuttgart",
      "kann man irgendwo vegan essen?",
      { kind: "route" },
      {},
    ],
    [
      "dinner in Ulm tonight",
      "are there any vegan places?",
      { text: "Ulm" },
      { time: { at: "19:00" } },
    ],
    [
      "Restaurant unter 15 Euro in Ulm",
      "kann man irgendwo vegan essen?",
      {},
      { price: { max: 15 } },
    ],
    ["Restaurant in Ulm am Sonntag", "kann man irgendwo frühstücken?", {}, { time: { day: "su" } }],
    [
      "Restaurant mit Hund in Ulm",
      "is there somewhere for breakfast?",
      { text: "Ulm" },
      { traits: [{ id: "dogs" }, { id: "breakfast" }] },
    ],
  ] as const) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where, first).toMatchObject(where);
    expect(query?.stops, first).toMatchObject([stop]);
    expect(query?.stops[0]?.find, first).toHaveLength(7);
  }
});

it('reads "these places" as "they"', () => {
  for (const [first, then, trait] of [
    ["Hotel in Ulm", "do these places have breakfast?", "breakfast"],
    ["Hotel in Ulm", "does this place have breakfast?", "breakfast"],
    ["Hotel in Ulm", "can we have breakfast at this place?", "breakfast"],
    ["Hotel in Ulm", "can I park at these places?", "parking"],
    ["Hotel in Ulm", "do these hotels have parking?", "parking"],
    ["Hotel in Ulm", "haben diese Hotels Frühstück?", "breakfast"],
    ["Hotel in Ulm", "heeft de plek ontbijt?", "breakfast"],
    ["Hotel in Ulm", "est-ce que ces hôtels ont un parking ?", "parking"],
    ["Italiener in Ulm", "do any of these places have breakfast?", "breakfast"],
    ["Italiener in Ulm", "sind die Restaurants vegan?", "vegan"],
    ["Restaurant in Ulm heute Abend", "is the place vegan?", "vegan"],
    ["Restaurant in Ulm heute Abend", "are they vegan?", "vegan"],
    ["Hotel in Ulm", "zijn ze rustig?", "quiet"],
    ["Hotel in Ulm", "c'est calme ?", "quiet"],
    ["Hotel in Ulm", "ils sont calmes ?", "quiet"],
  ] as const) {
    const was = ask(first).query;
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query, then).toEqual({ ...was, stops: [{ ...was?.stops[0], traits: [{ id: trait }] }] });
  }
  for (const then of ["do these places have a pool?", "are these places nice?"])
    expect(after("Hotel in Ulm", then), then).toEqual({
      left: [then],
      query: { ...ask("Hotel in Ulm").query, notUnderstood: [then] },
    });
});

it('knows "a place" from "the places"', () => {
  for (const [first, then] of [
    ["Hotel in Ulm", "can you find us a place for breakfast?"],
    ["Hotel in Ulm", "find me a place for breakfast"],
    ["Hotel in Ulm", "can we have breakfast at a nice place?"],
    ["Hotels in Ulm", "on peut trouver un endroit pour le petit-déjeuner ?"],
    ["Italian in Ulm", "can you show me places with breakfast?"],
    ["Italian in Ulm", "any places for breakfast?"],
    ["Hotel in Ulm", "what's the best place for breakfast?"],
    ["Museum in Ulm", "do you have any places for breakfast?"],
  ] as const) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toMatchObject({ text: "Ulm" });
    expect(query?.stops, then).toMatchObject([{ traits: [{ id: "breakfast" }] }]);
    expect(query?.stops[0]?.find, then).toHaveLength(7);
    expect(query?.stops[0]?.cuisine, then).toBeUndefined();
  }
  for (const [first, then, trait] of [
    ["Hotels in Ulm", "any places with breakfast?", "breakfast"],
    ["Hotels in Ulm", "any places with wifi?", "wifi"],
    ["Hotels in Ulm", "which place has breakfast?", "breakfast"],
    ["Italian in Ulm", "any vegan places?", "vegan"],
    ["Restaurant in Ulm", "do these places take cards?", "cards"],
    ["Restaurant in Ulm", "do they take cards?", "cards"],
    ["Hotel in Ulm", "is er ook parkeren bij?", "parking"],
  ] as const) {
    const was = ask(first).query;
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query, then).toEqual({ ...was, stops: [{ ...was?.stops[0], traits: [{ id: trait }] }] });
  }
  const pizza = after("Restaurant in Ulm heute Abend", "gibt es irgendwo Pizza?").query;
  expect(pizza?.stops).toMatchObject([{ time: { day: "today", at: "19:00" } }]);
});

it("keeps the town of any other places, and all of the ones shown", () => {
  for (const [first, then, wish] of [
    ["Hotel in Ulm", "any Italian places?", { cuisine: ["italian", "pizza"] }],
    ["Hotel in Ulm", "any good Italian or Greek places open on Sunday?", { time: { day: "su" } }],
    ["Museum in Ulm", "any pizza places?", { dish: ["pizza"] }],
    ["Zoo in Ulm", "any places with vegan food?", { traits: [{ id: "vegan" }] }],
    ["Museum in Ulm", "which places have cake?", { traits: [{ id: "cake" }] }],
    ["Zoo in Ulm heute Abend", "irgendwo Pizza", { dish: ["Pizza"], time: { at: "19:00" } }],
    ["Hotel in Ulm", "somewhere nice to eat", {}],
  ] as const) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toMatchObject({ text: "Ulm" });
    expect(query?.stops, then).toMatchObject([wish]);
    expect(query?.stops[0]?.find, then).toHaveLength(7);
  }
  for (const [first, then, wish] of [
    ["Pizza in Ulm", "which ones are open for lunch?", { time: { day: "today", at: "12:30" } }],
    ["Italian in Ulm", "welche haben zum Mittagessen offen?", { time: { at: "12:30" } }],
    ["Italian in Ulm", "welke zijn open voor lunch?", { time: { at: "12:30" } }],
    ["Italian in Ulm", "lesquels sont ouverts pour le déjeuner ?", { time: { at: "12:30" } }],
    ["Hotel in Ulm", "which ones are good for breakfast?", { traits: [{ id: "breakfast" }] }],
    ["Pizza in Ulm", "any places with vegan cake?", { traits: [{ id: "vegan" }, { id: "cake" }] }],
    ["Italian in Ulm", "somewhere quiet", { traits: [{ id: "quiet" }] }],
    ["Zoo in Ulm", "any places with toilets?", { traits: [{ id: "toilets" }] }],
  ] as const) {
    const was = ask(first).query;
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toEqual(was?.where);
    expect(query?.stops, then).toMatchObject([{ ...was?.stops[0], ...wish }]);
  }
  for (const [first, then] of [
    ["Hotel in Ulm", "which ones are open for lunch?"],
    ["Zoo in Ulm", "which ones are vegan?"],
  ] as const)
    expect(after(first, then), then).toEqual({
      left: [then],
      query: { ...ask(first).query, notUnderstood: [then] },
    });
  expect(after("Hotel in Ulm", "can you find one with a place to eat?")).toMatchObject({
    left: ["with a place to eat"],
    query: { stops: [{ find: ["tourism=hotel"] }] },
  });
});

it("asks about lunch on the day before", () => {
  const lunch = { day: "su", at: "12:30" };
  for (const [first, then, time] of [
    ["Restaurant in Ulm on Sunday", "which ones are open for lunch?", lunch],
    ["Italiener in Ulm am Sonntag", "welche haben zum Mittagessen offen?", lunch],
    ["Italiener in Ulm am Sonntag", "welke zijn open voor de lunch?", lunch],
    ["Italiener in Ulm am Sonntag", "lesquels sont ouverts pour le déjeuner ?", lunch],
    ["Restaurant in Ulm on Sunday", "are they open for lunch?", lunch],
    ["Museum in Ulm on Sunday", "somewhere for lunch", lunch],
    ["Museum in Ulm on Sunday", "any places for lunch?", lunch],
    ["Pizza in Ulm am Sonntag", "wo kann man zu Mittag essen?", lunch],
    ["Pizza in Ulm am Sonntag", "where can we eat at 8pm?", { day: "su", at: "20:00" }],
    [
      "Restaurant in Ulm am Samstag um 20 Uhr",
      "welche haben zum Abendessen offen?",
      { at: "20:00" },
    ],
    ["Restaurant in Ulm on Sunday", "which ones are open for lunch today?", { day: "today" }],
    ["Restaurant in Ulm on Sunday", "which ones are open now?", { day: "today", at: "now" }],
    ["Restaurant in Ulm on Sunday", "is this one open for lunch?", lunch],
    ["Restaurant in Ulm on Sunday", "what's open for lunch?", lunch],
    ["Museum in Ulm on Sunday", "was hat zum Mittagessen offen?", lunch],
    ["Museum in Ulm on Sunday", "was gibt es zum Mittagessen?", lunch],
    ["Restaurant in Ulm op zondag", "waar kun je lunchen?", lunch],
    // ("nearby" is near the museum)
    ["Museum in Ulm am Sonntag", "wo kann man in der Nähe zu Mittag essen?", lunch],
    ["Museum in Ulm on Sunday", "is there a restaurant nearby for lunch?", lunch],
    ["Museum in Ulm on Sunday", "somewhere nearby for lunch", lunch],
    ["Museum in Ulm on Sunday", "where will we have lunch?", lunch],
    ["Brunch in Ulm am Sonntag um 11 Uhr", "wo kann man zu Mittag essen?", lunch],
    ["Restaurant à Ulm dimanche", "où est-ce qu'on peut déjeuner ?", lunch],
    ["Restaurant in Ulm am Sonntag", "wo könnte man zu Mittag essen?", lunch],
    // (the museum's hour is no meal's)
    ["Museum in Ulm on Sunday at 3pm", "somewhere for lunch", lunch],
    ["Museum in Ulm heute um 11 Uhr", "wo kann man zu Mittag essen?", { at: "12:30" }],
    ["Bar in Ulm am Samstag um 23 Uhr", "wo kann man zu Abend essen?", { day: "sa", at: "19:00" }],
    ["Zoo in Ulm am Sonntag", "welche Lokale haben Kuchen?", { day: "su" }],
    ["Zoo in Ulm am Sonntag", "irgendwo Eis", { day: "su" }],
    [
      "Museum in Ulm am Sonntag",
      "wo kann man um 15 Uhr einen Kaffee trinken?",
      { day: "su", at: "15:00" },
    ],
    ["Zoo in Ulm on Sunday", "wo bekommt man um 15 Uhr ein Eis?", { day: "su", at: "15:00" }],
    ["Restaurant in Ulm on Sunday", "where can we go to the cinema at 9pm?", { day: "su" }],
    ["Restaurant in Ulm tonight at 8", "somewhere for a drink", { day: "today", at: "20:00" }],
    ["restaurant in Ulm open now", "irgendwo eine Bar", { day: "today", at: "now" }],
    ["restaurant in Ulm open now", "irgendwo ein Bäcker", { day: "today", at: "now" }],
    ["Pizza in Ulm am Sonntag", "Restaurant in Ulm zum Mittagessen", { day: "today" }],
  ] as const) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toMatchObject({ text: "Ulm" });
    expect(query?.stops[0]?.time, `${first} › ${then}`).toMatchObject(time);
  }
});

it("knows a question that goes on from a new one", () => {
  const time = (first: string, then: string) => after(first, then).query?.stops[0]?.time;
  for (const [first, then] of [
    ["Restaurant on Sunday", "where can we have lunch?"],
    ["Museum am Sonntag", "wo kann man zu Mittag essen?"],
    ["restaurant op zondag", "waar kunnen we lunchen?"],
    ["Restaurant in der Nähe am Sonntag", "wo kann man zu Mittag essen?"],
  ] as const)
    expect(time(first, then), then).toEqual({ day: "su", at: "12:30" });
  for (const [first, then] of [
    ["Restaurant near me on Sunday", "pharmacy near me open at 8pm"],
    ["Restaurant in der Nähe am Sonntag", "Apotheke in der Nähe, die um 20 Uhr offen hat"],
    ["Restaurant on Sunday", "pharmacy open at 8pm"],
    ["Restaurant on Sunday", "where is a pharmacy open at 8pm?"],
  ] as const)
    expect(time(first, then), then).toEqual({ day: "today", at: "20:00" });
});

it("carries no price, dish or meal on to another one", () => {
  for (const [first, then] of [
    ["Restaurant in Ulm unter 15 Euro am Sonntag um 13 Uhr", "somewhere for a drink"],
    ["Restaurant in Ulm unter 15 Euro am Sonntag um 13 Uhr", "irgendwo ein Café"],
  ] as const) {
    const [stop] = after(first, then).query?.stops ?? [];
    expect(stop?.time, then).toEqual({ day: "su" });
    expect(stop?.price, then).toBeUndefined();
  }
  const [baker] = after("Restaurant in Ulm tonight at 8", "irgendwo ein Bäcker").query?.stops ?? [];
  expect(baker?.time).toEqual({ day: "today" });
  for (const [first, then, wish] of [
    ["breakfast in Ulm on Sunday", "what's open for dinner?", { time: { at: "19:00" } }],
    ["Pizza in Ulm unter 12 Euro", "was gibt es zum Frühstück?", { traits: [{ id: "breakfast" }] }],
    ["bar in Ulm tonight", "what's open for breakfast?", { traits: [{ id: "breakfast" }] }],
  ] as const) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    const [stop] = query?.stops ?? [];
    expect(stop, then).toMatchObject(wish);
    expect(stop?.find, then).toHaveLength(7);
    expect([stop?.dish, stop?.price], then).toEqual([undefined, undefined]);
  }
  expect(after("breakfast in Ulm on Sunday", "what's open for dinner?").query?.stops).toMatchObject(
    [{ traits: [] }],
  );
  // (but an Italian is asked for lunch)
  expect(after("Italiener in Ulm", "what's open for lunch?").query?.stops).toMatchObject([
    { cuisine: ["italian", "pizza"], time: { at: "12:30" } },
  ]);
});

it("carries on what the guests need", () => {
  const ids = (first: string, then: string) => {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toMatchObject({ text: "Ulm" });
    return query?.stops[0]?.traits.map((t) => t.id).sort();
  };
  for (const [first, then, traits] of [
    ["Wheelchair accessible restaurant in Ulm tonight", "somewhere for a drink", ["wheelchair"]],
    ["Dog friendly restaurant in Ulm", "is there a bar somewhere?", ["dogs"]],
    ["Restaurant in Ulm mit Hund", "irgendwo ein Parkplatz", []],
    ["Restaurant in Ulm mit Hund", "irgendwo ein Hotel", ["dogs"]],
    ["Restaurant in Ulm mit Hund", "is there a toilet somewhere?", []],
    ["Wheelchair accessible restaurant in Ulm", "is there a toilet somewhere?", ["wheelchair"]],
    ["Wheelchair accessible restaurant in Ulm", "irgendwo ein Parkplatz", []],
    ["Vegan breakfast in Ulm", "what's open for lunch on Sunday?", ["vegan"]],
    ["Vegan breakfast in Ulm", "what's open for breakfast on Sunday?", ["breakfast", "vegan"]],
    ["Glutenfreie Pizza in Ulm", "was hat zum Mittagessen offen?", ["glutenFree"]],
    ["Halal burger in Ulm", "somewhere for lunch", ["halal"]],
    ["Vegan restaurant in Ulm", "irgendwo Döner", []],
    ["Breakfast in Ulm with a terrace", "what's open for breakfast?", TERRACE],
    ["Bar in Ulm with live music", "what's open for lunch?", []],
    ["Restaurant mit Kinderkarte in Ulm", "was hat zum Mittagessen offen?", ["kidsMenu"]],
  ] as const)
    expect(ids(first, then), `${first} › ${then}`).toEqual(traits);
  const [brunch] =
    after("Brunch in Ulm unter 25 Euro", "what's open for brunch on Sunday?").query?.stops ?? [];
  expect(brunch).toMatchObject({ price: { max: 25 }, time: { day: "su" } });
  // (nobody has breakfast at the hour of dinner)
  const [early] =
    after("Restaurant in Ulm tonight at 8", "what's open for breakfast?").query?.stops ?? [];
  expect(early?.time).toBeUndefined();
});
const TERRACE = ["breakfast", "outdoorSeating"];

it("reads that near us is near me", () => {
  for (const then of [
    "irgendwo bei uns in der Nähe zu Mittag essen",
    "somewhere near us for lunch",
    "ergens bij ons in de buurt lunchen",
  ])
    expect(after("Museum in Ulm am Sonntag", then).query?.where, then).toEqual({ kind: "me" });
  expect(
    after("Museum in Ulm am Sonntag", "show us somewhere nearby for lunch").query?.where,
  ).toMatchObject({ text: "Ulm" });
  const pizza = after("Restaurant in Ulm", "wo gibt es bei uns in der Nähe Pizza?");
  expect(pizza.query?.where).toEqual({ kind: "me" });
  expect(ask("Hundewiese bei mir").query?.where).toEqual({ kind: "me" });
  // (that is where the dog is, and no place to look at)
  for (const then of [
    "wir haben einen Hund bei uns",
    "ich habe den Hund bei mir, geht das?",
    "we hebben een hond bij ons",
  ])
    expect(after("Restaurant in Ulm", then), then).toMatchObject({
      left: [],
      query: { where: { text: "Ulm" }, stops: [{ traits: [{ id: "dogs" }] }] },
    });
  expect(after("Restaurant in Ulm", "iets dicht bij ons hotel").left).not.toEqual([]);
  // (who is asking and for which day is still so)
  for (const then of [
    "somewhere near us for dinner",
    "somewhere near me for dinner",
    "any places near us for dinner?",
    "gibt es bei uns in der Nähe was zum Abendessen?",
    "what's open for dinner near us?",
    "irgendwo bei uns in der Nähe zum Abendessen",
    "ergens bij ons in de buurt voor het avondeten",
  ])
    expect(after("Vegan restaurant in Ulm on Saturday", then), then).toMatchObject({
      left: [],
      query: {
        where: { kind: "me" },
        stops: [{ traits: [{ id: "vegan" }], time: { day: "sa", at: "19:00" } }],
      },
    });
  expect(
    after("Vegan restaurant in Ulm on Saturday", "restaurant near us for lunch").query?.stops,
  ).toMatchObject([{ traits: [], time: { day: "today" } }]);
});

it('takes neither "bei uns" nor "am ruhigsten" for a place', () => {
  for (const [first, then, where] of [
    ["Museum in Ulm", "gibt es bei uns was zum Essen?", { kind: "map" }],
    ["Restaurant in Ulm", "irgendwo bei uns zum Essen", { text: "Ulm" }],
    ["Restaurant in Ulm", "was gibt es bei uns zum Essen?", { text: "Ulm" }],
  ] as const) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toMatchObject(where);
    expect(query?.stops[0]?.find, then).toHaveLength(7);
  }
  // (as a whole, in the person's words)
  for (const [first, then] of [
    ["Restaurant in Ulm", "gibt es bei uns was zum Essen?"],
    ["Restaurant in Ulm", "en bij ons?"],
    ["Hotel in Ulm mit Parkplatz", "welches ist am ruhigsten?"],
  ] as const)
    expect(after(first, then), then).toMatchObject({
      left: [then],
      query: { where: { text: "Ulm" } },
    });
  for (const [question, where] of [
    ["Speeltuin bij ons", { kind: "map" }],
    ["waar kun je bij ons lekker eten?", { kind: "map" }],
    ["Restaurant bij ons in Ulm", { text: "Ulm" }],
    ["Restaurant bei uns zum Abendessen", { kind: "map" }],
    ["Bäckerei bei uns um die Ecke", { kind: "me" }],
    // (one is missed)
    ["Is er bij ons geen bakker open op zondag?", { kind: "map" }],
    ["Is er bij ons in Ulm geen Italiaan?", { text: "Ulm" }],
    ["Gibt es bei uns keinen Italiener?", { kind: "map" }],
  ] as const) {
    const { query, left } = ask(question);
    expect(left, question).toEqual([]);
    expect(query?.where, question).toMatchObject(where);
    expect(query?.stops[0]?.nearby, question).toEqual([]);
  }
  // (how things are where we are is no wish)
  for (const question of [
    "Wo ist ein Café? Bei uns gibt es kein WLAN.",
    "Wo ist ein Restaurant, bei uns gibt es keine Terrasse",
    "Bei uns gibt es kein WLAN, gibt es hier ein Café?",
    "Bij ons is er geen wifi, waar is een café?",
    "Waar is een café? Hier is er geen wifi.",
    "Waar is een café? Bij ons is geen wifi.",
    "Wo ist ein Café? Bei uns zu Hause gibt es kein WLAN.",
    "Wo ist ein Café? Bei uns im Büro ist leider kein WLAN.",
    "Wo ist ein Café? Bei mir haben wir kein WLAN.",
    "Hier bei uns gibt es kein WLAN. Café, bitte.",
    "Waar is een café? Bij ons in het appartement is geen wifi.",
    "Where is a cafe? At our hotel there is no wifi.",
    "Where is a cafe? There's no wifi where we are.",
    "Où est un café ? Ici il n'y a pas de wifi.",
    "Welches Café ist am ehesten ruhig?",
  ]) {
    const { query, left } = ask(question);
    expect(left, question).not.toEqual([]);
    expect(query?.stops[0]?.traits.filter((t) => t.id !== "quiet") ?? [], question).toEqual([]);
    expect(query?.where ?? { kind: "map" }, question).not.toMatchObject({ kind: "place" });
  }
  expect(ask("Welches Café ist am ruhigsten?")).toMatchObject({
    left: ["ruhigsten"],
    query: { where: { kind: "map" } },
  });
});

it("looks for an accessible toilet near the town hall, and for no town hall", () => {
  for (const question of [
    "wheelchair accessible toilet near the town hall",
    "wo ist eine Behindertentoilette beim Rathaus?",
    "toilettes accessibles près de la mairie",
  ])
    expect(ask(question), question).toMatchObject({
      left: [],
      query: {
        stops: [
          {
            find: ["amenity=toilets"],
            traits: [{ id: "wheelchair" }],
            nearby: [{ find: ["amenity=townhall"] }],
          },
        ],
      },
    });
  expect(ask("Museum mit barrierefreier Toilette in der Nähe vom Park").query?.stops).toMatchObject(
    [{ find: ["tourism=museum"], traits: [{ id: "wheelchairToilet" }] }],
  );
});

it('reads "which places" as "which ones", and at no zoo as any place to eat', () => {
  for (const [first, then, wish] of [
    ["Pizza in Ulm", "which places are open for lunch?", { time: { at: "12:30" } }],
    ["Pizza in Ulm", "what places serve breakfast?", { traits: [{ id: "breakfast" }] }],
    ["Pizza in Ulm", "welche Lokale sind ruhig?", { traits: [{ id: "quiet" }] }],
    ["Hotel in Ulm", "what places offer breakfast?", { traits: [{ id: "breakfast" }] }],
    ["Hotel in Ulm", "welke plekken hebben ontbijt?", { traits: [{ id: "breakfast" }] }],
    ["Zoo in Ulm", "quels endroits sont calmes ?", { traits: [{ id: "quiet" }] }],
  ] as const) {
    const was = ask(first).query;
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toEqual(was?.where);
    expect(query?.stops, then).toMatchObject([{ ...was?.stops[0], ...wish }]);
  }
  for (const [first, then, wish] of [
    ["Zoo in Ulm", "which places serve cake?", { traits: [{ id: "cake" }] }],
    ["Museum in Ulm", "which places sell vegan food?", { traits: [{ id: "vegan" }] }],
    ["Zoo in Ulm", "which places are vegan?", { traits: [{ id: "vegan" }] }],
    ["Zoo in Ulm", "welche Orte haben Kuchen?", { traits: [{ id: "cake" }] }],
    ["Pizza in Ulm", "what places are there to eat?", {}],
    ["Hotel in Ulm", "what are the best places for lunch?", { time: { at: "12:30" } }],
  ] as const) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toMatchObject({ text: "Ulm" });
    expect(query?.stops, then).toMatchObject([wish]);
    expect(query?.stops[0]?.find, then).toHaveLength(7);
  }
  // (what is handed back are the person's words)
  for (const [first, then, words] of [
    ["Zoo in Ulm", "welke plekken serveren taart?", "welke plekken serveren taart?"],
    [
      "Zoo in Ulm",
      "any places with breakfast and parking?",
      "any places with breakfast and parking?",
    ],
    [
      "Zoo in Ulm",
      "any places that have cake and parking?",
      "any places that have cake and parking?",
    ],
    ["Hotel in Ulm", "which places are open for lunch?", "which places are open for lunch?"],
    ["Zoo in Ulm", "welche Läden haben sonntags offen?", "Läden"],
  ] as const) {
    const { query, left } = after(first, then);
    expect(left, then).toEqual([words]);
    expect(query?.stops[0]?.find, then).toEqual(ask(first).query?.stops[0]?.find);
  }
});

it('knows "zum Frühstück auf" from "zum Frühstück auf dem Marktplatz"', () => {
  expect(ask("Café zum Frühstück auf?")).toMatchObject({ left: [] });
  const { query, left } = ask("etwas zum Frühstück auf dem Marktplatz");
  expect(left).toEqual(["auf dem Marktplatz"]);
  expect(query?.stops[0]?.find).toHaveLength(7);
  expect(ask("Café zum Frühstück auf dem Weg nach Stuttgart")).toMatchObject({
    left: [],
    query: { where: { kind: "route" } },
  });
});

it('reads "schönen" as no shoes, and "open for breakfast" as no hour', () => {
  expect(ask("wo gibt es einen schönen Spielplatz?")).toMatchObject({
    left: [],
    query: { stops: [{ find: ["leisure=playground"] }] },
  });
  expect(ask("waar kan ik schoenen kopen?").query?.stops[0]?.find).toEqual(["shop=shoes"]);
  for (const question of [
    "restaurants open for breakfast",
    "Cafés, die zum Frühstück offen sind",
  ]) {
    const [stop] = ask(question).query?.stops ?? [];
    expect(stop?.traits, question).toMatchObject([{ id: "breakfast" }]);
    expect(stop?.time, question).toBeUndefined();
  }
});

it("misses what a question that begins with its verb denies", () => {
  for (const [first, then, id] of [
    ["Restaurant in Ulm", "Hebben ze geen terras?", "outdoorSeating"],
    ["Restaurant in Ulm", "hebben ze geen terras", "outdoorSeating"],
    ["Restaurant in Ulm", "Do they have no wifi?", "wifi"],
    ["Restaurant in Ulm", "Do they not have any wifi?", "wifi"],
    ["Restaurant in Ulm", "Ist da kein veganes dabei?", "vegan"],
    ["Hotel in Ulm", "Ist kein Frühstück dabei?", "breakfast"],
    ["Café in Ulm", "Ist da kein WLAN?", "wifi"],
    ["Café in Ulm", "Hat das Café kein WLAN?", "wifi"],
    ["Restaurant in Ulm", "Haben die Restaurants keine Terrasse?", "outdoorSeating"],
    ["Hotel in Ulm", "Heeft het hotel geen ontbijt?", "breakfast"],
    ["Hotel in Ulm", "Bieten die kein Frühstück an?", "breakfast"],
    ["Restaurant in Ulm", "Haben die nicht auch WLAN?", "wifi"],
    ["Restaurant in Ulm", "Hat keins eine Terrasse?", "outdoorSeating"],
    ["Restaurant in Ulm", "Hat keiner davon WLAN?", "wifi"],
    ["Restaurant in Ulm", "Kann man da nicht draußen sitzen?", "outdoorSeating"],
    ["Restaurant in Ulm", "Kun je er niet buiten zitten?", "outdoorSeating"],
    ["Restaurant in Ulm", "Can you not sit outside there?", "outdoorSeating"],
    ["Restaurant in Ulm", "Ils n'ont pas de terrasse ?", "outdoorSeating"],
    ["Restaurant in Ulm", "On ne peut pas manger dehors ?", "outdoorSeating"],
  ] as const) {
    const { query, left } = ask(then, ask(first).query);
    expect(left, then).toEqual([]);
    expect(query?.where, then).toMatchObject({ text: "Ulm" });
    expect(query?.stops[0]?.traits, then).toEqual([{ id }]);
  }
  for (const then of ["Ist da kein Italiener dabei?", "Zit er geen Italiaan bij?"]) {
    const { query, left } = ask(then, ask("Restaurant in Ulm").query);
    expect(left, then).toEqual([then]);
    expect(query?.stops[0]?.cuisine ?? [], then).toEqual([]);
  }
  // (what one asks for that way)
  for (const [then, trait] of [
    ["Sind da keine Hunde erlaubt?", { id: "dogs", not: true }],
    ["Ist das keine Kette?", { id: "independent" }],
    ["Ist es da nicht zu laut?", { id: "quiet" }],
    ["eins, das kein WLAN hat", { id: "wifi", not: true }],
  ] as const)
    expect(ask(then, ask("Restaurant in Ulm").query).query?.stops[0]?.traits, then).toEqual([
      trait,
    ]);
});

it("knows a question that misses something from how things are", () => {
  for (const [question, id] of [
    ["Hier gibt es kein Café, in dem Hunde erlaubt sind?", "dogs"],
    ["Hier gibt es kein Restaurant, das eine Terrasse hat?", "outdoorSeating"],
    ["Bei uns gibt es kein Café, das ruhig ist, oder?", "quiet"],
  ] as const) {
    const { query, left } = ask(question);
    expect(left, question).toEqual([]);
    expect(query?.stops[0]?.traits, question).toEqual([{ id }]);
  }
  // (and what is looked for may follow)
  expect(ask("Im Hotel gibt es kein WLAN. Ein Café mit WLAN bitte").query?.stops[0]).toMatchObject({
    find: ["amenity=cafe"],
    traits: [{ id: "wifi" }],
  });
  // (one is in a hotel already)
  for (const question of [
    "Im Hotel gibt es kein Frühstück.",
    "Bei uns im Hotel gibt es kein WLAN.",
    "In het hotel is er geen ontbijt.",
    "À l'hôtel il n'y a pas de petit-déjeuner.",
  ]) {
    const { query, left } = ask(question);
    expect(left, question).not.toEqual([]);
    expect(query?.stops[0]?.find ?? [], question).not.toContain("tourism=hotel");
  }
});
