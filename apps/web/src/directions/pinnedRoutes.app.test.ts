// @vitest-environment page
import { expect, test } from "vitest";
import { box, button, click, openApp, option, screen, waitFor } from "../test/app.tsx";
import { bodyOf, driveRoutes } from "../test/drive.ts";

const PIN = "Pin route";
const unpin = () => screen.findByRole("button", { name: "Unpin route" });

test("a bar in the start of an old pin leaves the station as its destination", async () => {
  const start = "Zahnarztpraxis Spektrum | Berlin Mitte";
  const end = "Berlin Hauptbahnhof";
  const pin = new URLSearchParams({
    dir: "13.394147,52.509537;13.369661,52.524945",
    names: `${start}|${end}`,
    mode: "auto",
  }).toString();
  await openApp("/", { stored: { "pinned-routes": [pin] }, routes: driveRoutes });
  const row = `${end} Car · ${start}`;
  await click(button(row));
  expect(box("Start").value).toBe(start);
  expect(box("Destination").value).toBe(end);
  await click(await unpin());
  expect(localStorage.getItem("owm:pinned-routes")).toBe("[]");
  await click(button(PIN));
  await click(button("Back"));
  await click(button(row));
  await unpin();
});

test("a pinned drive keeps its fixed start and can be removed from home", async () => {
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  await openApp(
    `/?dir=13.3694,52.52508;13.413,52.521&names=Berlin%20Hauptbahnhof|Alexanderplatz&mode=auto&at=${tomorrow}&arrive=1`,
    { routes: driveRoutes },
  );
  await click(await screen.findByRole("button", { name: PIN }));
  await unpin();
  await click(button("Back"));
  const name = "Alexanderplatz Car · Berlin Hauptbahnhof";
  await click(button(name));
  expect(box("Start").value).toBe("Berlin Hauptbahnhof");
  await waitFor(() => expect(location.search).toContain("dir="));
  expect(location.search).not.toMatch(/[?&](at|arrive)=/);
  await click(button("Back"));
  await click(button("Remove Alexanderplatz"));
  expect(screen.queryByRole("button", { name })).toBeNull();
});

test("a pinned bike route reopens from the phone's new location after a reload", async () => {
  await openApp(
    "/?dir=;13.401,52.521;13.413,52.521&names=|Museum|Alexanderplatz&mode=bicycle&simulate=1",
    { position: [13.3694, 52.52508], routes: driveRoutes },
  );
  await click(box("Start"));
  await click(await option("Your location"));
  await click(await screen.findByRole("button", { name: PIN }));
  await unpin();
  const stored = localStorage.getItem("owm:pinned-routes");
  expect(stored).toContain("Alexanderplatz");
  expect(stored).not.toMatch(/13\.3694|52\.52508|simulate|#map/);

  const { requests, $ } = await openApp("/", {
    keepStorage: true,
    position: [13.3842, 52.517],
    routes: driveRoutes,
  });
  const name = "Alexanderplatz Bike · Your location";
  await click(button(name));
  const ride = await waitFor(async () => {
    for (const request of requests.filter((r) => r.url.endsWith("/api/route/route"))) {
      const body = await bodyOf(request);
      if (body.costing === "bicycle") return body;
    }
    throw new Error("no bike route asked for");
  });
  expect(ride.locations).toMatchObject([
    { lon: 13.3842, lat: 52.517 },
    { lon: 13.401, lat: 52.521 },
    { lon: 13.413, lat: 52.521 },
  ]);
  expect(box("Start").value).toBe("Your location");
  await click(await unpin());
  await click(button("Back"));
  expect($(".home-panel")).not.toBeNull();
  expect(screen.queryByRole("button", { name })).toBeNull();
});
