import { expect, test } from "vitest";
import type { Place } from "../search/photon.ts";
import { visitorAccess } from "./visitorAccess.ts";

const castle: Place = {
  id: "R1252853",
  name: "Schloss Vaduz",
  lngLat: [9.5245157, 47.1395686],
  category: "historic=castle",
};

test("Vaduz Castle is private by its own OpenStreetMap tags, unknown without the access tag", () => {
  // openstreetmap.org/relation/1252853: the tags import-geocoder.sh keeps
  const tags = {
    image: "https://photos.app.goo.gl/hZ2CaeWS6WeJoHq77",
    wikidata: "Q694782",
    wikipedia: "de:Schloss Vaduz",
  };
  expect(visitorAccess({ ...castle, tags: { ...tags, access: "private" } })).toBe("accessPrivate");
  expect(visitorAccess({ ...castle, tags })).toBeUndefined();
});

test("only explicit restrictions without conditions or pedestrian exceptions", () => {
  const garden = { ...castle, category: "leisure=garden" };
  const tags = { access: "private" };
  expect(visitorAccess({ ...garden, tags })).toBe("accessPrivate");
  expect(visitorAccess({ ...garden, tags: { access: "no" } })).toBe("accessNoPublic");
  expect(visitorAccess({ ...garden, tags, isPin: true })).toBeUndefined();
  expect(visitorAccess({ ...garden, tags, category: "highway=service" })).toBeUndefined();
  for (const key of ["access:conditional", "foot:conditional", "foot"]) {
    expect(
      visitorAccess({ ...garden, tags: { ...tags, [key]: key === "foot" ? "yes" : "yes @ (Su)" } }),
    ).toBeUndefined();
  }
});

test("who may park or charge: the cars' access, customers included", () => {
  const park = { ...castle, category: "amenity=parking" };
  const access = (value: string, more = {}) =>
    visitorAccess({ ...park, tags: { access: value, ...more } });
  expect(access("private")).toBe("accessPrivate");
  expect(access("permit")).toBe("accessPrivate");
  expect(access("no")).toBe("accessNoPublic");
  expect(access("customers")).toBe("accessCustomers");
  expect(access("yes")).toBeUndefined();
  // people may walk through; cars may use a place closed to others
  expect(access("private", { foot: "yes" })).toBe("accessPrivate");
  expect(access("no", { motorcar: "yes" })).toBeUndefined();
  expect(access("customers", { "access:conditional": "yes @ (18:00-06:00)" })).toBeUndefined();
  expect(
    visitorAccess({
      ...castle,
      category: "amenity=charging_station",
      tags: { access: "customers" },
    }),
  ).toBe("accessCustomers");
  // a sight for customers is one with an entrance fee or a café
  expect(visitorAccess({ ...castle, tags: { access: "customers" } })).toBeUndefined();
});
