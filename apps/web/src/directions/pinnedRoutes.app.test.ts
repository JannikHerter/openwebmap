// @vitest-environment page
import { expect, test, vi } from "vitest";
import {
  box,
  button,
  click,
  fill,
  openApp,
  option,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { bodyOf, DRIVE, driveRoutes } from "../test/drive.ts";

const PIN = "Pin route";
const unpin = () => screen.findByRole("button", { name: "Unpin route" });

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

test("a pinned route gets a name, which stays on the device and out of the address", async () => {
  // (as pinned before there were names)
  const old =
    "dir=9.402225%2C48.234986%3B9.211414%2C48.491951&names=Geisingen%7CReutlingen&mode=auto";
  await openApp("/", { stored: { "pinned-routes": [old] }, routes: driveRoutes });
  const name = async (label: string, text: string) => {
    await click(button(label));
    const dialog = screen.getByRole("dialog");
    await fill(within(dialog).getByRole("textbox", { name: "Name" }), text);
    await click(within(dialog).getByRole("button", { name: "Save" }));
  };
  await name("Rename Reutlingen", "My way to work");
  const row = "My way to work Car · Geisingen – Reutlingen";
  await click(button(row));
  // pinned already: it is the same trip, whatever it's called
  await unpin();
  expect(location.search).toContain("dir=");
  expect(location.href).not.toMatch(/work|title/);

  // renamed from the trip itself, and an empty name takes it away
  await name("Name route", "");
  await click(button("Back"));
  button("Reutlingen Car · Geisingen");
  expect(JSON.parse(localStorage.getItem("owm:pinned-routes") ?? "")).toEqual([old]);
});

test("a pin the browser can't store isn't shown as pinned", async () => {
  await openApp(DRIVE, { routes: driveRoutes });
  await screen.findByRole("button", { name: PIN });
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  await click(button(PIN));
  await screen.findByText(/Couldn’t update pinned routes/);
  button(PIN);
});
