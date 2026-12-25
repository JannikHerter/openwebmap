import type { AskQuery } from "@openwebmap/shared/ask";
import { expect, it } from "vitest";
import { asWith, kindWith } from "../src/parse/have.ts";
import { parseRules } from "../src/parse/rules.ts";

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
