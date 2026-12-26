// @vitest-environment page
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { button, click, openApp, screen, waitFor } from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";
import { askedRouter, stopsOf, straightRoutes } from "../test/router.ts";

const start: LngLat = [7, 50.94],
  end: LngLat = [7, 50.95],
  park: LngLat = [7, 50.948];
const open = () =>
  openApp(`/?dir=${start};${end}&names=Start|Museum&mode=auto`, {
    position: start,
    now: "2026-03-10T12:55:00Z",
    routes: {
      ...straightRoutes(),
      "/api/search/reverse": {
        features: [
          {
            geometry: { type: "Point", coordinates: park },
            properties: {
              name: "Market Garage",
              osm_type: "W",
              osm_id: 1,
              osm_key: "amenity",
              osm_value: "parking",
              extra: { access: "yes", charge: "2 EUR/hour", opening_hours: "24/7" },
            },
          },
        ],
      },
      "/api/places/v1/parking": {
        sites: [{ id: "rdw:1", source: "rdw", name: "Market Garage", lngLat: park, free: 7 }],
      },
      "/api/places/v1/parking/typical": {
        id: "rdw:1",
        week: Array.from({ length: 7 }, (_, d) =>
          Array.from({ length: 24 }, (_, h) => (d === 1 && h === 14 ? 81 : null)),
        ),
      },
      "/api/route/sources_to_targets": async (req: Request) => ({
        sources_to_targets: [[{ time: (await bodyOf(req)).costing === "auto" ? 625 : 265 }]],
      }),
    },
  });
const near = () => screen.findByRole("button", { name: "Park near destination" });

test("compare only on demand, drive to parking, then walk from the actual pin to the original destination", async () => {
  const app = await open();
  await near();
  expect(await askedRouter(app, "sources_to_targets")).toHaveLength(0);
  await click(button("Park near destination"));
  const choose = await screen.findByRole("button", { name: "Drive here" });
  const row = app.$("dialog[open] article")?.textContent;
  expect(row).toContain("14 min · 10 min drive + 4 min walk");
  expect(row).toContain("7 spaces free");
  expect(row).toContain("usually 81% full");
  expect(row).toContain("2 EUR/hour");
  expect((await askedRouter(app, "sources_to_targets")).map((r) => r.costing)).toEqual([
    "auto",
    "pedestrian",
  ]);
  await click(choose);
  await screen.findByText("Then walk 4 min to Museum");
  await click(button("Start"));
  const actual: LngLat = [7, 50.94797];
  await app.device.move(actual, { speed: 0, accuracy: 3 });
  await waitFor(() => expect(app.$(".nav-main")?.textContent).toContain("arrived"));
  await click(button("Walk"));
  await waitFor(async () => {
    const walk = (await askedRouter(app)).find(
      (r) => r.costing === "pedestrian" && stopsOf(r)[0]?.[1] === actual[1],
    );
    expect(walk && stopsOf(walk)).toEqual([actual, end]);
  });
  expect(location.search).not.toContain("50.94797");
  expect(JSON.parse(localStorage.getItem("owm:parking") ?? "null").lngLat).toEqual(actual);
});

test("close the parking list when driving resumes and offer it on arrival", async () => {
  const app = await open();
  await click(await screen.findByRole("button", { name: "Start" }));
  await app.device.move(start, { speed: 0, accuracy: 3 });
  await click(await near());
  await screen.findByRole("button", { name: "Drive here" });
  await app.device.move([7, 50.941], { speed: 8, accuracy: 3 });
  expect(app.$("dialog[open]")).toBeNull();
  await app.device.move(end, { speed: 0, accuracy: 3 });
  await waitFor(() => expect(app.$(".nav-main")?.textContent).toContain("arrived"));
  await click(await near());
  await click(await screen.findByRole("button", { name: "Drive here" }));
  await screen.findByText("Then walk 4 min to Museum");
});
