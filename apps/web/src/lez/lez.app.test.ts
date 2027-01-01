// @vitest-environment page
import type { LezFeature, LezProperties } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { change, click, openApp, screen, waitFor, within } from "../test/app.tsx";
import { DRIVE, driveRoutes } from "../test/drive.ts";

/** A zone around Reutlingen, where the recorded drive ends. */
const zone = (properties: LezProperties): LezFeature => ({
  type: "Feature",
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [9.19, 48.47],
        [9.23, 48.47],
        [9.23, 48.51],
        [9.19, 48.51],
        [9.19, 48.47],
      ],
    ],
  },
  properties,
});

test("a car route names the low-emission zones on it, a truck's the ones for goods vehicles too", async () => {
  const { $, asked } = await openApp(DRIVE, {
    routes: {
      ...driveRoutes,
      "/tiles/lez.geojson": {
        type: "FeatureCollection",
        features: [
          zone({
            name: "Umweltzone Reutlingen",
            kind: "environmental",
            vehicles: "all",
            sticker: "green",
            url: "https://example.org/umweltzone",
            source: "osm",
          }),
          zone({
            name: "LEZ Reutlingen",
            kind: "environmental",
            vehicles: "all",
            car: { diesel: 5, petrol: 2, edited: "2024-01-22" },
            source: "osm",
          }),
          zone({ name: "ZE Centrum", kind: "zero_emission", vehicles: "goods", source: "ndw" }),
        ],
      },
    },
  });
  const zones = async () =>
    within(await screen.findByRole("list", { name: "Low-emission zones" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent);
  expect(await zones()).toEqual([
    expect.stringMatching(/Umweltzone Reutlingen.*green sticker required/),
    expect.stringMatching(
      /LEZ Reutlingen.*at least Euro 5 \(diesel\) or Euro 2 \(petrol\).*OpenStreetMap, last edited Jan 22, 2024/,
    ),
  ]);
  expect(screen.getByRole("link", { name: "Rules" }).getAttribute("href")).toBe(
    "https://example.org/umweltzone",
  );

  await click($(".options-toggle"));
  await change(screen.getByLabelText("Vehicle"), "Truck / large camper");
  await waitFor(async () =>
    expect(await zones()).toEqual([
      expect.stringContaining("Umweltzone Reutlingen"),
      // the Euro classes are a car's
      expect.stringMatching(/LEZ Reutlingen.*check whether your vehicle may enter/),
      expect.stringMatching(/ZE Centrum.*zero-emission zone/),
    ]),
  );
  // the file is loaded once
  expect(asked("/tiles/lez.geojson")).toHaveLength(1);
});

test.each([
  ["HTTP 503", new Response(null, { status: 503 })],
  ["an invalid zone file", { features: {} }],
])("a vehicle change checks the zones again after %s", async (_, failure) => {
  const recovered = {
    type: "FeatureCollection",
    features: [
      zone({ name: "ZE Centrum", kind: "zero_emission", vehicles: "goods", source: "ndw" }),
    ],
  };
  let requests = 0;
  const { $ } = await openApp(DRIVE, {
    routes: {
      ...driveRoutes,
      "/tiles/lez.geojson": () => (++requests === 1 ? failure : recovered),
    },
  });
  await waitFor(() => expect(requests).toBe(1));
  await click($(".options-toggle"));
  expect(screen.queryByRole("list", { name: "Low-emission zones" })).toBeNull();
  await change(screen.getByLabelText("Vehicle"), "Truck / large camper");
  const notices = await screen.findByRole("list", { name: "Low-emission zones" });
  expect(notices.textContent).toContain("ZE Centrum");
  expect(requests).toBe(2);
});
