// @vitest-environment happy-dom
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { type AppOptions, click, openApp, screen, waitFor, within } from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";

const ROUTER = "/api/route/route";

async function openGate(position: AppOptions["position"]) {
  const shape = encodePolyline(
    [
      [13.3694, 52.5251],
      [13.3777, 52.51627],
    ],
    6,
  );
  const app = await openApp("/?place=13.3777,52.51627&name=Brandenburg%20Gate", {
    position,
    routes: { [ROUTER]: { trip: { summary: { time: 565.554, length: 4.34 }, legs: [{ shape }] } } },
  });
  const drives = () => app.requests.filter((r) => new URL(r.url).pathname === ROUTER);
  return { ...app, drives };
}

const ASK = "Time from my location · Car";

test("place time asks for one drive on demand and clears it when the user moves", async () => {
  const { $, device, drives } = await openGate([13.3694, 52.5251]);
  const ask = await screen.findByRole("button", { name: ASK });
  expect(drives()).toHaveLength(0);
  await click(ask);
  const card = within($(".place-header") as HTMLElement);
  await waitFor(() => expect(card.getByRole("status").textContent).toBe("Car · 9 min"));
  expect(await bodyOf(drives()[0] as Request)).toMatchObject({
    locations: [
      { lon: 13.3694, lat: 52.5251 },
      { lon: 13.3777, lat: 52.51627 },
    ],
    costing: "auto",
    date_time: { type: 0 },
    directions_type: "none",
  });
  // a few steps keep it, a real move clears it
  await device.move([13.3695, 52.5251]);
  expect(card.getByRole("status").textContent).toBe("Car · 9 min");
  await device.move([13.38, 52.52]);
  await screen.findByRole("button", { name: ASK });
  expect(drives()).toHaveLength(1);
});

test("place time keeps Directions available without a location", async () => {
  const { $, drives } = await openGate("denied");
  await click(await screen.findByRole("button", { name: ASK }));
  await waitFor(() =>
    expect($(".place-time")?.textContent).toContain("Your position can't be found right now."),
  );
  expect(drives()).toHaveLength(0);
  const card = within($(".place-card") as HTMLElement);
  await click(card.getByRole("button", { name: "Directions" }));
  await waitFor(() => expect($(".waypoint")).not.toBeNull());
});
