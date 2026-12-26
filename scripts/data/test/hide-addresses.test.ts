import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { hide, plain } from "../../../engine/tools/address-lab/hide.ts";

const SPELLED = [
  "addr:street=Schützenstraße",
  "addr:street=Schuetzenstrasse",
  "addr:street=SCHÜTZEN%20%STR.",
  "addr:place=Hof,addr:street=Schützenstraße",
  "addr:street=Schützenstraße,addr:place=Hof,addr:city=Ort",
];
const why = (n: number, tags: string) => hide(`n${n} v1 Taddr:housenumber=1,${tags} x6 y49`)?.why;

test("a hidden street is hidden however its houses spell it, in any order of tags", () => {
  // which streets are hidden is a matter of chance: enough of them, with a number each
  const numbered = (n: number) =>
    SPELLED.map((tags) => tags.replace("Sch", `${n}Sch`).replace("SCH", `${n}SCH`));
  const streets = Array.from({ length: 200 }, (_, n) =>
    numbered(n).map((tags) => why(n, tags) === "street"),
  );
  for (const hidden of streets) expect(new Set(hidden).size).toBe(1);
  expect(streets.filter((hidden) => hidden[0]).length).toBeGreaterThan(2);
});

test("letters are the same as for the rules", () => {
  // what the rules take for the same letter, from their own table
  const names = new URL("../../../engine/crates/owm-address/src/names.rs", import.meta.url);
  const table = readFileSync(names, "utf8").matchAll(/^ +((?:'.'(?: \| )?)+) => "(\w+)",$/gmu);
  const same = [...table].flatMap(([, letters = "", as = ""]) =>
    [...letters.matchAll(/'(.)'/gu)].map(([, letter = ""]) => [letter, as]),
  );
  expect(same.length).toBeGreaterThan(70);
  for (const [letter, as] of same)
    expect(`${letter} ${plain(`addr:street=11${letter}ng`)}`).toBe(`${letter} 11${as}ng`);
  // a sign of its own after the letter is left out, there too
  expect(plain("addr:street=Ru\u0308ng")).toBe("rung");
});

test("only the address goes, not the number and the name", () => {
  const lines = Array.from({ length: 100 }, (_, n) =>
    hide(`n${n} v1 Tname=Haus,addr:housenumber=1,addr:street=Weg,addr:postcode=9490 x6 y49`),
  );
  const taken = lines.filter((line) => line !== undefined);
  expect(taken.length).toBeGreaterThan(0);
  for (const { line, taken: tags } of taken) {
    expect(line).toMatch(/^n\d+ v1 Tname=Haus,addr:housenumber=1 x6 y49$/);
    expect(tags).toEqual(["addr:street=Weg", "addr:postcode=9490"]);
  }
});
