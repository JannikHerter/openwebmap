// @vitest-environment happy-dom
import { expect, test } from "vitest";
import {
  act,
  box,
  button,
  click,
  fill,
  goBack,
  goForward,
  openApp,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";

const place = (id: number, name: string, kind: string, east: number) => ({
  geometry: { coordinates: [6.9603 + east, 50.9375] },
  properties: { osm_type: "N", osm_id: id, osm_key: "amenity", osm_value: kind, name },
});
const RESTAURANTS = [place(1, "Far", "restaurant", 0.004), place(2, "Near", "restaurant", 0.001)];
const CAFES = [place(3, "Middle", "cafe", 0.002)];
const routes = {
  "/api/search/reverse": (_: Request, { searchParams }: URL) => {
    const tags = searchParams.getAll("osm_tag");
    return {
      features: [
        ...(tags.includes("amenity:restaurant") ? RESTAURANTS : []),
        ...(tags.includes("amenity:cafe") ? CAFES : []),
      ],
    };
  },
};
const heading = () => document.querySelector(".category h2")?.textContent;

test("a category lists places, also while search fails; Back and Forward move between the views", async () => {
  const { $ } = await openApp("/#map=14/50.9375/6.9603", {
    routes: { ...routes, "/api/search/api": () => new Response("down", { status: 502 }) },
  });
  await fill(box("Search places and addresses"), "Dom");
  expect(await screen.findByText("Search is not available right now.")).toBeTruthy();
  await click(button("Restaurants"));
  expect(heading()).toBe("Nearby");
  await waitFor(() => expect($(".category .list-item")).not.toBeNull());
  await goBack();
  expect(heading()).toBeUndefined();
  expect(button("Cafés")).toBeTruthy();
  await goForward();
  expect(heading()).toBe("Nearby");
});

test("nearby around a selected point: several categories, sorted from that point", async () => {
  const { $, $$, asked, map } = await openApp("/#map=16/50.9375/6.9603", { routes });
  await act(async () => map.pointer("click", [6.9603, 50.9375]));
  expect($(".place-card h2")?.textContent).toBe("Dropped pin");
  // the chips next to the search now search around this point
  const chips = within(screen.getByRole("navigation", { name: /^Near / }));
  await act(async () => map.jumpTo({ center: [6.97, 50.94] }));
  await click(chips.getByRole("button", { name: "Restaurants" }));
  expect(heading()).toMatch(/^Near /);
  const pressed = (name: string) => button(name).getAttribute("aria-pressed");
  expect(pressed("Restaurants")).toBe("true");
  // add cafés as a second category
  expect(pressed("Cafés")).toBe("false");
  await click(button("Cafés"));
  expect(pressed("Cafés")).toBe("true");
  const names = () => $$(".category .result-name").map((el) => el.textContent);
  await waitFor(() => expect(names()).toEqual(["Near", "Middle", "Far"]));
  const lookups = asked("/api/search/reverse").filter((u) => u.searchParams.has("osm_tag"));
  for (const { searchParams } of lookups) {
    expect(Number(searchParams.get("lon"))).toBeCloseTo(6.9603, 3);
    expect(Number(searchParams.get("lat"))).toBeCloseTo(50.9375, 3);
  }
  // the point stays pinned on the map, and back returns to it
  expect($(".marker.pin")).not.toBeNull();
  await click(button("Back"));
  expect($(".place-card h2")?.textContent).toBe("Dropped pin");
});
