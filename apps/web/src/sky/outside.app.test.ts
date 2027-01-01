// @vitest-environment page
import { afterEach, expect, test, vi } from "vitest";
import { openApp, waitFor } from "../test/app.tsx";
import { SKY, serveStreets } from "../test/sky.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test.each([
  [0, /Sun outside if it's clear: about 9:00.AM – 6:30.PM/],
  [1, /No direct sun outside for the rest of today/],
  [2, /Sun outside if it's clear: only through trees for the rest of today/],
])("the card says when the sun reaches the street outside (kind %i)", async (kind, text) => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-20T08:00:00Z") });
  serveStreets([
    {
      line: [
        [7.61, 51.95],
        [7.625, 51.95],
      ],
      kind,
    },
  ]);
  const app = await openApp("/?place=7.62,51.95&name=Caf%C3%A9", {
    routes: { "/tiles/sky.json": SKY },
  });
  await waitFor(() => expect(app.$(".panel")?.textContent).toMatch(text));
  expect(app.$(".sun-outside")?.textContent).toMatch(/Heights: Geobasis NRW \(dl-de\/zero-2-0\)$/);
});
