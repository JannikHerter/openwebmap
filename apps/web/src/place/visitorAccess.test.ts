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
  expect(visitorAccess({ ...castle, tags: { description: "Private residence" } })).toBeUndefined();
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
