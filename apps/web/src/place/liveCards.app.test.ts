// @vitest-environment page
import type { ChargingResponse, FuelResponse, ParkingResponse } from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import { act, button, click, fill, later, openApp, screen, tick, waitFor } from "../test/app.tsx";

const NOW = "2026-12-20T09:40:00Z";
const MINUTE = 60_000;
const lngLat: [number, number] = [4.8955, 52.3741];

async function openCard(category: string, feed: string, initial: object) {
  const path = `/api/places/v1/${feed}`;
  let reply = () => initial;
  const { $, asked } = await openApp(`/?place=${lngLat}&name=Dam&cat=amenity=${category}`, {
    now: NOW,
    routes: { [path]: () => reply() },
  });
  const text = () => $(".charging-info")?.textContent ?? "";
  await waitFor(() => expect(text()).toContain("just now"));
  const first = asked(path).length;
  const visibility = vi.spyOn(document, "hidden", "get");
  return {
    $,
    asked,
    text,
    refreshes: () => asked(path).length - first,
    respond: (next: () => object) => {
      reply = next;
    },
    hidden: (hide: boolean) =>
      act(async () => {
        visibility.mockReturnValue(hide);
        document.dispatchEvent(new Event("visibilitychange"));
      }),
  };
}

test("a quiet charger is still available until a check is missed, then updates on return", async () => {
  const answer = (available: number, checked: string): ChargingResponse => ({
    locations: [
      {
        id: "1",
        name: "Dam",
        lngLat,
        source: "ocpdb",
        // The last change on a quiet AC charger can be days before the last check.
        updated: available ? "2026-12-17T09:40:00Z" : checked,
        connectors: [{ plug: "type2", powerKw: 11, dc: false, total: 3, available }],
      },
    ],
    fetched: { ocpdb: checked },
  });
  const { $, text, refreshes, respond, hidden } = await openCard(
    "charging_station",
    "charging",
    answer(2, NOW),
  );
  expect(text()).toContain("reported 3 days ago");
  expect($(".charging-info .free")?.textContent).toBe("2 of 3 free");
  const slow = later();
  respond(() => slow.promise);
  await tick(MINUTE);
  expect(refreshes()).toBe(1);
  expect(text()).toContain("checked 1 min ago");
  expect($(".charging-info .free")).not.toBeNull();
  await hidden(true);
  await tick(30 * MINUTE);
  expect(refreshes()).toBe(1);
  const resumed = later();
  respond(() => resumed.promise);
  await hidden(false);
  expect(refreshes()).toBe(2);
  expect(text()).toContain("Last known availability");
  expect(text()).toContain("checked 31 min ago");
  expect($(".charging-info .free")).toBeNull();
  await resumed.resolve(answer(0, new Date().toISOString()));
  await waitFor(() => expect(text()).toContain("none of 3 free"));
  await slow.resolve(answer(1, NOW));
  expect(text()).toContain("checked just now");
  expect($(".charging-info .busy")?.textContent).toBe("none of 3 free");
  await hidden(true);
  await hidden(false);
  expect(refreshes()).toBe(2);
});

test("a failed car park refresh ages the last count and an empty answer withdraws it", async () => {
  const site = {
    id: "rdw:1",
    name: "Dam",
    lngLat,
    capacity: 20,
    free: 12,
    open: false,
    source: "rdw",
    updated: NOW,
  } as const;
  const { $, text, refreshes, respond, hidden } = await openCard("parking", "parking", {
    sites: [site],
  } satisfies ParkingResponse);
  expect(text()).toContain("Free spaces now");
  expect(text()).toContain("12 of 20 spaces free · Closed");
  respond(() => new Response("", { status: 503 }));
  await tick(MINUTE);
  expect(text()).toContain("reported 1 min ago");
  expect(refreshes()).toBe(0);
  await tick(MINUTE);
  expect(text()).toContain("Last known availability");
  expect(text()).toContain("12 of 20 spaces free · Closed");
  expect(text()).toContain("Source: RDW");
  expect(text()).not.toContain("Free spaces now");
  respond(() => {
    throw new TypeError("offline");
  });
  await tick(4 * MINUTE);
  expect(refreshes()).toBe(3);
  expect(text()).toContain("reported 6 min ago");
  await hidden(true);
  await tick(31 * MINUTE);
  respond(() => ({ sites: [{ ...site, open: true, free: 0, updated: new Date().toISOString() }] }));
  await hidden(false);
  await waitFor(() => expect(text()).toContain("Full"));
  expect(text()).toContain("Free spaces now");
  respond(() => ({ sites: [] }));
  await tick(2 * MINUTE);
  expect($(".parking-info")).toBeNull();
});

test("the fuel card ages offline, keeps a draft and refreshes the price on return", async () => {
  const station = {
    id: "mtsk:1",
    name: "Dam",
    lngLat,
    source: "example",
    prices: { e10: 1.729 },
    updated: NOW,
  };
  const { asked, text, refreshes, respond, hidden } = await openCard("fuel", "fuel", {
    stations: [station],
    max: [],
  } satisfies FuelResponse);
  await click(button("Report wrong data"));
  const field = screen.getByLabelText<HTMLInputElement>("Price at the pump (€/l)");
  await fill(field, "1.909");
  respond(() => {
    throw new TypeError("offline");
  });
  await tick(4 * MINUTE);
  expect(refreshes()).toBe(2);
  expect(text()).toContain("Last known prices");
  expect(text()).toContain("reported 4 min ago");
  expect(text()).toContain("1.729 €");
  expect(field.value).toBe("1.909");
  await hidden(true);
  await tick(31 * MINUTE);
  respond(() => ({
    stations: [{ ...station, prices: { e10: 1.829 }, updated: new Date().toISOString() }],
    max: [],
  }));
  await hidden(false);
  await waitFor(() => expect(text()).toContain("1.829 €"));
  expect(text()).toContain("reported just now");
  expect(screen.getByLabelText<HTMLInputElement>("Price at the pump (€/l)").value).toBe("1.909");
  expect(asked("/api/places/v1/fuel/complaints")).toHaveLength(0);
});
