// @vitest-environment page
import { expect, test, vi } from "vitest";
import { act, button, click, openApp, screen, waitFor } from "../test/app.tsx";
import { DRIVE, driveRoutes, recorded } from "../test/drive.ts";
import connections from "../transit/fixtures/plan-koeln-duesseldorf.json" with { type: "json" };

const PLAN = "/api/transit/v6/plan";
const TRANSIT = "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit";

function network(initial: boolean) {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(initial);
  return (connected: boolean) =>
    act(() => {
      online.mockReturnValue(connected);
      window.dispatchEvent(new Event(connected ? "online" : "offline"));
    });
}

test.each([
  [DRIVE, "/api/route/route", { trip: recorded.trip }, /Routing is not available/, ".start-button"],
  [TRANSIT, PLAN, connections, /Public transport planning is not available/, ".itinerary-option"],
] as const)(
  "reconnecting updates %s without retrying until asked",
  async (url, path, result, message, ready) => {
    const connect = network(false);
    const { $, asked } = await openApp(url, {
      routes: {
        ...driveRoutes,
        [path]: () => (navigator.onLine ? result : Promise.reject(new TypeError("offline"))),
      },
    });
    await screen.findByText(/You're offline: directions/);
    const requests = asked(path).length;
    connect(true);
    expect($(".offline-notice")).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(message);
    expect(asked(path)).toHaveLength(requests);
    await click(button("Try again"));
    await waitFor(() => expect($(ready)).not.toBeNull());
  },
);

test.each([
  ["Later connections", /Couldn’t load more connections/],
  ["Rent a bike or scooter", /Routing is not available/],
] as const)("reconnecting updates a failed %s request", async (action, message) => {
  const connect = network(true);
  const { $, asked } = await openApp(TRANSIT, {
    routes: {
      ...driveRoutes,
      [PLAN]: () => (navigator.onLine ? connections : Promise.reject(new TypeError("offline"))),
    },
  });
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  connect(false);
  await click(button(action));
  await screen.findByText(/You're offline: directions/);
  const requests = asked(PLAN).length;
  connect(true);
  expect(screen.getByRole("alert").textContent).toMatch(message);
  expect(asked(PLAN)).toHaveLength(requests);
});
