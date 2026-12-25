import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { inClosedArea } from "./closed-areas.ts";
import { CLOSED_BOXES } from "./closed-boxes.ts";

// also read by the Android port's test
const towns = readFileSync(join(import.meta.dirname, "fixtures/closed-areas.tsv"), "utf8")
  .trim()
  .split("\n")
  .map((line) => {
    const [lon, lat, state, name] = line.split("\t");
    return { at: [Number(lon), Number(lat)] as [number, number], closed: state === "closed", name };
  });

it("knows the towns in closed areas from those beside them", () => {
  expect(towns.filter((t) => inClosedArea(t.at, ["ge", "am"]) !== t.closed)).toEqual([]);
  // a country we don't serve has its own message
  expect(towns.filter((t) => inClosedArea(t.at, ["de", "tr"]))).toEqual([]);
});

it("has every closed town in one of the boxes the web app looks at first", () => {
  const boxed = ([x, y]: [number, number]) =>
    CLOSED_BOXES.some(([, w, s, e, n]) => x >= w && x <= e && y >= s && y <= n);
  expect(towns.filter((t) => t.closed && !boxed(t.at))).toEqual([]);
});
