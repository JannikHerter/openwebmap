// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { box, click, fill, openApp, option, press, tick, waitFor } from "../test/app.tsx";

const SEARCH = "Search places and addresses";
const API = "/api/search/api";
const amsterdam = {
  features: [
    {
      geometry: { coordinates: [4.8924534, 52.3730796] },
      properties: {
        ...{ osm_type: "R", osm_id: 271110, osm_key: "place", osm_value: "city" },
        ...{ type: "city", name: "Amsterdam", countrycode: "NL" },
      },
    },
  ],
};

test("the box keeps the name of the place chosen, Escape closes its card", async () => {
  const { $ } = await openApp("/", { routes: { [API]: amsterdam }, now: "2026-05-04T12:00:00Z" });
  await fill(box(SEARCH), "Amsterdam");
  await click(await option(/Amsterdam/));
  const card = () => $(".place-card h2")?.textContent;
  expect(card()).toBe("Amsterdam");
  // it used to clear itself when it lost focus, a moment later
  await waitFor(() => expect(box(SEARCH).getAttribute("aria-expanded")).toBe("false"));
  await tick(1_000);
  expect(box(SEARCH).value).toBe("Amsterdam");
  await press("Escape", document.body);
  expect(card()).toBeUndefined();
});

test("search reads plus codes, and place cards show them", async () => {
  const { $, asked } = await openApp("/", { routes: { [API]: amsterdam } });
  // a short code and the town it is near: the Rijksmuseum
  await fill(box(SEARCH), "9V5P+X3 Amsterdam");
  await click(await option(/Plus code · Amsterdam/));
  expect($(".place-card")?.getAttribute("aria-label")).toMatch(/^9V5P\+X3 Amsterdam/);
  expect($(".place-plus-code")?.textContent).toContain("9F469V5P+X3");
  expect($(".place-plus-code button")?.getAttribute("aria-label")).toBe("Copy plus code");
  // a full code needs no search: the Brandenburg Gate
  const before = asked(API).length;
  await fill(box(SEARCH), "9F4MG98H+G3");
  await click(await option(/Plus code/));
  expect($(".place-card")?.getAttribute("aria-label")).toBe("9F4MG98H+G3");
  expect($(".place-plus-code")?.textContent).toContain("9F4MG98H+G3");
  expect(asked(API)).toHaveLength(before);
});

test("search is biased to the visible map area", async () => {
  const { asked, map } = await openApp("/#map=13/51.2277/6.7735"); // Düsseldorf
  await fill(box(SEARCH), "Bahnhofstraße");
  const near = () => {
    const { searchParams } = asked(API)[0] ?? new URL("http://none");
    return [searchParams.get("lon"), searchParams.get("lat")].map((v) => Number(v).toFixed(2));
  };
  await waitFor(() => expect(near()).toEqual(["6.77", "51.23"]));
  expect(map.getCenter().lng).toBeCloseTo(6.7735);
});
