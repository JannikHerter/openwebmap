// @vitest-environment page
import type { ParkingResponse, ParkingSite } from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import { act, button, click, later, openApp, tick, waitFor } from "../test/app.tsx";

const PARKING = "/api/places/v1/parking";
const garage: ParkingSite = {
  id: "vdl:4",
  name: "Knuedler",
  lngLat: [6.130014, 49.610291],
  source: "vdl",
  publisher: "Ville de Luxembourg (CC BY 4.0), modified",
  capacity: 606,
};

const osm = {
  geometry: { coordinates: [6.1301693, 49.6103677] },
  properties: {
    osm_type: "N",
    osm_id: 264646186,
    osm_key: "amenity",
    osm_value: "parking",
    name: garage.name,
  },
};

async function parkingList(
  load: () => ParkingResponse | Promise<ParkingResponse>,
  features: (typeof osm)[] = [],
) {
  const app = await openApp("/#map=16/49.610291/6.130014", {
    now: "2026-12-29T10:36:00Z",
    routes: { [PARKING]: load, "/api/search/reverse": { features } },
  });
  await click(button("Parking"));
  const badge = () => app.$(".category .charging-badge")?.textContent;
  await waitFor(() => expect(badge()).toBe("57 spaces free"));
  return { ...app, badge };
}

test("returning to Parking refreshes only the counts and starts a fresh two minutes", async () => {
  let sites: ParkingSite[] = [{ ...garage, free: 57 }];
  const { $, asked, badge } = await parkingList(() => ({ sites }), [osm]);
  const searches = asked("/api/search/reverse").length;
  const hidden = vi.spyOn(document, "hidden", "get");
  const show = (visible: boolean) =>
    act(async () => {
      hidden.mockReturnValue(!visible);
      document.dispatchEvent(new Event("visibilitychange"));
    });
  await show(false);
  sites = [{ ...garage, free: 0, full: true }];
  await tick(31 * 60_000);
  expect(asked(PARKING)).toHaveLength(1);
  await show(true);
  expect(badge()).toBe("Full");
  expect($(".parking-source")?.textContent).toContain("Ville de Luxembourg");

  await tick(90_000); // past the old timer's next turn
  expect(asked(PARKING)).toHaveLength(2);
  sites = []; // the operator's last reading expired
  await tick(30_000);
  expect(badge()).toBeUndefined();
  expect($(".parking-source")).toBeNull();
  expect($(".category .result-name")?.textContent).toBe("Knuedler");
  expect(asked("/api/search/reverse")).toHaveLength(searches);
});

test("a failed refresh takes the count away after a press, and the next one can restore it", async () => {
  const failure = later<void>();
  let offline = false;
  const { $, asked, badge } = await parkingList(async () => {
    if (offline) {
      await failure.promise;
      throw new TypeError("Failed to fetch");
    }
    return { sites: [{ ...garage, free: 57 }] };
  });
  offline = true;
  await tick(120_000);
  expect(asked(PARKING)).toHaveLength(2);
  const row = $(".category .list-item") as HTMLElement;
  const press = { bubbles: true, isPrimary: true, pointerId: 1, button: 0 };
  await act(async () => void row.dispatchEvent(new PointerEvent("pointerdown", press)));
  await failure.resolve();
  expect(badge()).toBe("57 spaces free");
  await act(async () => void row.dispatchEvent(new PointerEvent("pointercancel", press)));
  await waitFor(() => expect(badge()).toBeUndefined());
  // The feed supplied this garage itself. Keep its credit without claiming a live count.
  expect($(".parking-source")?.textContent).toContain("Parking · Source: Ville de Luxembourg");
  offline = false;
  await tick(120_000);
  expect(badge()).toBe("57 spaces free");
  await click(row);
  expect($(".parking-info p")?.textContent).toBe("57 of 606 spaces free");
  expect(asked(PARKING)).toHaveLength(3);
});
