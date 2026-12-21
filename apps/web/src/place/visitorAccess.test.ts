import { expect, test } from "vitest";
import type { Place } from "../search/photon.ts";
import { visitorAccess } from "./visitorAccess.ts";

const castle: Place = {
  id: "R1252853",
  name: "Schloss Vaduz",
  lngLat: [9.5245157, 47.1395686],
  category: "historic=castle",
};

test("the guide applies to the castle, never a name, residence label or viewpoint", () => {
  const tags = { wikidata: "Q694782", access: "private" };
  expect(visitorAccess({ ...castle, tags })).toBe("accessVaduz");
  expect(visitorAccess({ ...castle, tags: { description: "Private residence" } })).toBeUndefined();
  expect(
    visitorAccess({ ...castle, category: "tourism=viewpoint", tags: { wikidata: tags.wikidata } }),
  ).toBeUndefined();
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
