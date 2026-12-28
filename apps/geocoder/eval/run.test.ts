import { expect, test } from "vitest";
import { type Query, selectQueries } from "./common.ts";

const postcodes: Query[] = ["10000", "20000", "30000"].map((q) => ({
  id: q,
  category: "postcode",
  country: "de",
  path: "/api",
  params: { q },
  expect: { kind: "postcode", postcode: q, lon: 9, lat: 50 },
}));
const reverse: Query = {
  id: "reverse",
  category: "reverse",
  country: "de",
  path: "/reverse",
  params: { lon: "9", lat: "50" },
  expect: { kind: "reverse" },
};
const queries = [reverse, ...postcodes];

test("a cap that fits the filtered set keeps every matching query once", () => {
  expect(selectQueries(queries, "postcode", "3")).toEqual(postcodes);
  expect(selectQueries(queries, "postcode", "500")).toEqual(postcodes);
});

test("a smaller cap spreads the sample over the query set", () => {
  expect(selectQueries(queries, undefined, "2").map((q) => q.id)).toEqual(["reverse", "20000"]);
});
