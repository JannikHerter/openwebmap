// @vitest-environment page
import { decodePolyline } from "@openwebmap/shared/polyline";
import { expect, test, vi } from "vitest";
import { act, box, button, click, openApp, option, screen, tick, waitFor } from "../test/app.tsx";
import { bodyOf, DRIVE, DRIVE_FROM_HERE, driveRoutes, recorded, START } from "../test/drive.ts";

/** Driving at that speed with the first position, and no further one yet. */
async function oneFix(speed: number) {
  const app = await openApp(DRIVE, {
    now: "2026-03-10T12:00:00Z",
    position: null,
    routes: driveRoutes,
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await app.device.move(START, { speed });
  await waitFor(() => expect(app.$(".nav-distance")).not.toBeNull());
  return app;
}

const waiting = () => document.querySelector(".nav-gps")?.textContent;
const WAITING = expect.stringContaining("Waiting for a GPS signal");

test("standing still at a red light is no lost GPS signal for two minutes", async () => {
  await oneFix(0);
  await tick(110_000);
  expect(waiting()).toBeUndefined();
  // the car may have driven off unseen
  await tick(15_000);
  expect(waiting()).toEqual(WAITING);
});

test("no position while driving (a tunnel) is told after 15 s, and over with the next one", async () => {
  const { $, device } = await oneFix(14);
  await tick(9_000);
  expect(waiting()).toBeUndefined();
  expect($(".speedometer")?.textContent).toBe("50km/h");
  await tick(11_000);
  expect(waiting()).toEqual(WAITING);
  expect($(".speedometer")).toBeNull();
  await device.move(START, { speed: 0 });
  expect(waiting()).toBeUndefined();
  expect($(".speedometer")?.textContent).toBe("0km/h");
});

test.each(["denied", "unavailable"] as const)(
  "when location is %s, retrying doesn't bring back the old speed",
  async (error) => {
    const { $, device } = await oneFix(10);
    expect($(".speedometer")?.textContent).toBe("36km/h");
    await device.move(error);
    expect($(".speedometer")).toBeNull();
    await device.move(null);
    await click(button("Try again"));
    expect(waiting()).toEqual(WAITING);
    expect($(".speedometer")).toBeNull();
    await device.move(START, { speed: 5 });
    expect($(".speedometer")?.textContent).toBe("18km/h");
  },
);

test("time in the background is no lost GPS signal", async () => {
  await oneFix(14);
  const hidden = vi.spyOn(document, "hidden", "get");
  const show = (on: boolean) =>
    act(async () => {
      hidden.mockReturnValue(!on);
      document.dispatchEvent(new Event("visibilitychange"));
    });
  await show(false);
  await tick(60_000);
  await show(true);
  await tick(6_000); // the check runs every 5 s
  expect(waiting()).toBeUndefined();
  // from coming back on, a gap is one again
  await tick(14_000);
  expect(waiting()).toEqual(WAITING);
});

const COARSE = { accuracy: 3_000 };

test("Your location waits for a better route start than the first coarse position", async () => {
  const app = await openApp(DRIVE_FROM_HERE, { position: null, routes: driveRoutes });
  await click(box("Start"));
  await click(await option("Your location"));
  await app.device.move([9.45, 48.24], COARSE);
  await screen.findByText("Waiting for a GPS signal…");
  expect(app.asked("/api/route/route")).toEqual([]);
  await app.device.move(START);
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  const asked = app.requests.filter((r) => r.url.endsWith("/api/route/route"));
  for (const request of asked)
    expect((await bodyOf(request)).locations[0]).toMatchObject({ lon: START[0], lat: START[1] });
});

test("guidance ignores coarse positions and follows real turns through arrival", async () => {
  const { $, device } = await openApp(DRIVE, { position: null, routes: driveRoutes });
  await click(await screen.findByRole("button", { name: "Start" }));
  await device.move([9.45, 48.24], COARSE);
  expect(waiting()).toEqual(WAITING);
  // not on the map at a place it may be kilometres from
  expect($(".nav-position")).toBeNull();

  await device.move(START, { speed: 5 });
  expect($(".speedometer")?.textContent).toBe("18km/h");
  expect($(".nav-distance")).not.toBeNull();
  expect($(".nav-main")?.textContent).toContain("Im Brünnle");
  await device.move([9.45, 48.24], COARSE);
  expect(waiting()).toEqual(WAITING);
  // the turn stays, as the last one known, without a distance
  expect($(".nav-main")?.textContent).toContain("Im Brünnle");
  expect($(".nav-distance")).toBeNull();
  expect($(".speedometer")).toBeNull();

  await device.move([9.40328, 48.234245]);
  expect(waiting()).toBeUndefined();
  expect($(".nav-distance")).not.toBeNull();
  expect($(".nav-main")?.textContent).toContain("Maueräcker");

  // The last instruction previews arrival while the destination is still ahead.
  const shape = decodePolyline(recorded.trip.legs[0]?.shape ?? "", 6);
  await device.move(shape.at(-3));
  expect($(".nav-main")?.textContent).toContain("destination");
  expect($(".nav-eta strong")).not.toBeNull();
  await device.move(shape.at(-1), { speed: 0 });
  expect($(".nav-main")?.textContent).toBe("You have arrived");
  expect($(".nav-eta")).toBeNull();

  // Walking back along the street doesn't bring the estimate back.
  await device.move(shape.at(-3), { speed: 1 });
  expect($(".nav-main")?.textContent).toBe("You have arrived");
  expect($(".nav-eta")).toBeNull();
});
