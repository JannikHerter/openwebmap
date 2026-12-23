import { expect, it } from "vitest";
import type { Place } from "./photon.ts";
import { withoutNumber } from "./streetNumber.ts";

const street: Place = {
  id: "W95928372",
  name: "Hauptstraße",
  lngLat: [13.35, 52.49],
  kind: "street",
  addr: { postcode: "10827", city: "Berlin" },
};

it("leaves the cursor between the street and its town", () => {
  const { text, caret } = withoutNumber(street, "haupts") ?? { text: "", caret: 0 };
  expect(`${text.slice(0, caret)}5${text.slice(caret)}`).toBe("Hauptstraße 5, 10827 Berlin");
});

it("is offered until a number is typed", () => {
  const juni = { ...street, name: "Straße des 17. Juni" };
  expect(withoutNumber(juni, "Straße des 17")).toBeDefined();
  expect(withoutNumber(juni, "Straße des 17. Juni 135")).toBeUndefined();
  for (const typed of ["Hauptstraße", "hauptstraße Berlin", "Hauptstraße 10827"])
    expect(withoutNumber(street, typed), typed).toBeDefined();
  for (const typed of [
    "Hauptstr. 5",
    "5 hauptstrasse",
    "Hauptstraße 12a, 10827 Berlin",
    "Hauptstraße , 10827 Berlin",
  ])
    expect(withoutNumber(street, typed), typed).toBeUndefined();
});

it("is only for streets in a known town", () => {
  expect(withoutNumber({ ...street, kind: "house" }, "haupts")).toBeUndefined();
  expect(withoutNumber({ ...street, addr: { postcode: "10827" } }, "haupts")).toBeUndefined();
});
