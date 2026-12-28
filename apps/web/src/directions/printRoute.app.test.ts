// @vitest-environment page
import type { ImagerySourcesResponse } from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import { act, button, click, openApp, type Routes, waitFor } from "../test/app.tsx";
import { DRIVE, driveRoutes } from "../test/drive.ts";

/** The printout's picture of the map, and the credits under it. */

const SOURCES = "/api/places/v1/imagery/sources";
const SATELLITE = { "map-layers": { base: "satellite" } };
const OSM = '© <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>';

async function print(routes: Routes, stored = {}) {
  const app = await openApp(DRIVE, { routes: { ...driveRoutes, ...routes }, stored });
  const { map } = app; // a late frame can come after the test, when the app has no map any more
  await waitFor(() => button("Print"));
  // MapLibre's credit, which the stub map doesn't write
  const credit = document.createElement("div");
  credit.className = "maplibregl-ctrl-attrib-inner";
  credit.innerHTML = `<a href="https://protomaps.com">Protomaps</a> ${OSM} | ${OSM}, more`;
  map.getContainer().append(credit);
  map.getCanvas().toDataURL = () => "data:image/png;base64,AA==";
  // a drawn frame, as the picture waits for one
  map.triggerRepaint = () => queueMicrotask(() => map.fire("render"));
  // MapLibre is idle some time after a move, the stub map already during it
  map.on("moveend", () => queueMicrotask(() => map.fire("idle")));
  const printed = vi.fn();
  window.print = printed;
  // somewhere else than the route
  await act(async () => void map.jumpTo({ center: [4.9, 52.4], zoom: 15 }));
  await click(button("Print"));
  await waitFor(() => expect(printed).toHaveBeenCalledOnce());
  return app;
}

test("the printed picture names the map's sources, their addresses written out once", async () => {
  const { $, asked } = await print({});
  expect($("figure.print-figure img")).not.toBeNull();
  expect($("figure.print-figure figcaption")?.textContent).toBe(
    "Protomaps [protomaps.com/] © OpenStreetMap [openstreetmap.org/copyright] | © OpenStreetMap, more",
  );
  expect(asked(SOURCES)).toEqual([]);
});

test("a printed aerial photo names the publishers in the picture, not those on the screen", async () => {
  const { $ } = await print(
    {
      [SOURCES]: (_, url) => {
        const [w = 0, s = 0, e = 0, n = 0] = (url.searchParams.get("bbox") ?? "")
          .split(",")
          .map(Number);
        // the whole drive
        const route = w <= 9.21 && s <= 48.23 && e >= 9.4 && n >= 48.49;
        const lines = route ? ["LGL-BW (2026) dl-de/by-2-0", "© GDI-Th (CC BY 4.0)"] : ["PDOK"];
        return {
          minZoom: 5,
          maxZoom: 19,
          sources: lines.map((attribution) => ({
            id: attribution,
            name: "",
            attribution,
            license: "",
            url: "",
          })),
        } satisfies ImagerySourcesResponse;
      },
    },
    SATELLITE,
  );
  const caption = $("figure.print-figure figcaption")?.textContent;
  expect(caption).toContain("openstreetmap.org/copyright");
  expect(caption).toContain(
    "Imagery: LGL-BW (2026) dl-de/by-2-0 [www.govdata.de/dl-de/by-2-0] · © GDI-Th (CC BY 4.0 [creativecommons.org/licenses/by/4.0/])",
  );
  expect(caption).not.toContain("PDOK");
});

test("without the publishers' names the route prints without its aerial photo", async () => {
  const { $ } = await print(
    { [SOURCES]: () => Promise.reject(new TypeError("offline")) },
    SATELLITE,
  );
  expect($("figure.print-figure")).toBeNull();
});
