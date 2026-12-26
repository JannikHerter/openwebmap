// @vitest-environment page
import type { SharingMap } from "@openwebmap/shared/sharing";
import { expect, test } from "vitest";
import { act, button, change, click, openApp, press, screen, waitFor } from "../test/app.tsx";
import { stationUrl } from "./Sharing.tsx";

const path = "/api/transit/v1/sharing";
const data: SharingMap = {
  providers: [
    {
      id: "w",
      name: "Wheel hire",
      operator: "Town",
      credit: { name: "Publisher", licence: "CC BY 4.0" },
    },
  ],
  points: [
    {
      lat: 50,
      lon: 8,
      provider: "w",
      station: "Market",
      kind: "bike",
      available: 7,
      docks: 12,
      at: Date.now(),
    },
    { lat: 50.001, lon: 8, kind: "scooter", provider: "w", at: Date.now() },
  ],
};
test("a station card asks with the OSM identity, shows the report and links its licence", async () => {
  const app = await openApp("/?place=8,50&name=Market&cat=amenity=bicycle_rental", {
    routes: { [path]: data },
  });
  await waitFor(() =>
    expect(app.$(".sharing-reading")?.textContent).toContain("Bikes available 7 · Free docks 12"),
  );
  expect(app.$(".sharing-reading")?.textContent).toContain("Wheel hire · Town");
  expect(app.$(".sharing-reading")?.textContent).toContain("reported");
  expect(app.$(".sharing-reading a")?.getAttribute("href")).toContain(
    "creativecommons.org/licenses/by/4.0/",
  );
  expect(app.asked(path)[0]?.searchParams.get("card")).toBe("bike");
  const url = stationUrl({
    id: "42",
    name: "Market",
    category: "amenity=car_sharing",
    lngLat: [8, 50],
    tags: { operator: "A & B", ref: "3" },
  });
  expect(url).toContain("card=car&name=Market&operator=A+%26+B&ref=3");
});
test("only the chosen provider gets zones, tapping a dot opens its reading and off clears everything", async () => {
  const app = await openApp("/#map=16/50/8", {
    routes: {
      [path]: (_request, url) =>
        url.searchParams.get("provider") === "w"
          ? { ...data, zones: [[8, 50, 8.001, 50.001, "park"]] }
          : data,
    },
  });
  expect(app.asked(path)).toHaveLength(0);
  await click(button("Map layers"));
  await click(button("Shared vehicles"));
  await press("Escape");
  const { map } = app;
  await waitFor(() => expect(map.data("owm-sharing")).toHaveLength(2));
  expect(app.asked(path)[0]?.searchParams.get("credits")).toBe("1");
  await change(screen.getByLabelText("Riding and parking zones"), "Wheel hire");
  await waitFor(() => expect(map.data("owm-sharing")).toHaveLength(3));
  const dot = map.data("owm-sharing").find((f) => f.properties.index === 1);
  map.features = [{ ...dot, layer: { id: "owm-sharing-points" } }];
  await act(async () => map.pointer("click", [8, 50.001]));
  expect(app.$(".sharing-reading")?.textContent).toContain("Scooter");
  expect(app.$(".sharing-reading")?.textContent).toContain("Publisher");
  expect(app.$(".place-card")).toBeNull();
  await click(button("Map layers"));
  await click(button("Shared vehicles"));
  expect(map.getSource("owm-sharing")).toBeUndefined();
  expect(app.$(".sharing-reading")).toBeNull();
});
