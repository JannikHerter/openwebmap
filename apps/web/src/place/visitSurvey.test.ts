import { expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { visitSurvey } from "./visitSurvey.ts";

it("only shows the survey for the two zoos identified by Wikidata", () => {
  const zoo: Place = {
    id: "W9393789",
    name: "Berlin Zoo",
    lngLat: [13.33923, 52.50845],
    category: "tourism=zoo",
    tags: { wikidata: "Q154828" },
  };
  expect(visitSurvey(zoo)?.source).toBe("Zoo Berlin");
  expect(visitSurvey({ ...zoo, tags: { wikidata: "Q702771" } })?.source).toBe("Tierpark Berlin");
  expect(visitSurvey({ ...zoo, tags: { duration: "02:00" } })).toBeUndefined();
  expect(visitSurvey({ ...zoo, category: "railway=station" })).toBeUndefined();
});
