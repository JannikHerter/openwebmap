// @vitest-environment page
import { expect, test, vi } from "vitest";
import { click, openApp, screen, tick, waitFor, within } from "../test/app.tsx";

const LUXEMBOURG: [number, number] = [6.131898, 49.6116];
const REVERSE = "/api/search/reverse";

test("after a blocked location request, explain how to allow it and wait for another tap", async () => {
  const { device } = await openApp("/", { position: "denied" });
  const locate = screen.getByRole("button", { name: "Show my location" });
  expect(device.watching()).toBe(0);
  await click(locate);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Allow location access for this site in your browser");
  await click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("alert")).toBeNull();
  await click(locate);
  await screen.findByRole("alert");
  await device.move(LUXEMBOURG);
  expect(device.watching()).toBe(0);
  await click(locate);
  await screen.findByRole("button", { name: "Your location" });
  expect(screen.queryByRole("alert")).toBeNull();
});

/** The dialog behind the blue dot, after the position got vaguer than the one tapped. */
async function tapDot(mobile: boolean) {
  const app = await openApp("/#map=15/49.6116/6.1319", {
    mobile,
    now: "2026-03-10T12:00:00Z",
    position: LUXEMBOURG,
    routes: {
      [REVERSE]: {
        features: [
          {
            geometry: { coordinates: [6.132, 49.6118] },
            properties: { type: "street", name: "Rue du Marché-aux-Herbes", city: "Luxembourg" },
          },
        ],
      },
    },
  });
  /** Address lookups (radius 3: the start screen's card asks for the town in view). */
  const lookups = () => app.asked(REVERSE).filter((u) => u.searchParams.get("radius") !== "3");
  await click(screen.getByRole("button", { name: "Show my location" }));
  await click(await screen.findByRole("button", { name: "Your location" }));
  const dialog = screen.getByRole("dialog", { name: "Your location" });
  const inside = within(dialog);
  expect(dialog.textContent).toContain("49.611600, 6.131898");
  await app.device.move([6.99, 50.94], { accuracy: 3_000 });
  expect(app.$(".location-accuracy")?.textContent).toBe("±3 km");
  const press = (name: string) => click(inside.getByRole("button", { name }));
  return { ...app, dialog, inside, lookups, press };
}

test("the blue dot shares only the fix at the tap, separately from live sharing", async () => {
  const copied: string[] = [];
  Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  const { $, dialog, inside, lookups, press } = await tapDot(false);
  // the address only when asked for, of the fix that was tapped
  expect(lookups()).toEqual([]);
  await press("Look up address on the server");
  await waitFor(() => expect(dialog.textContent).toContain("Rue du Marché-aux-Herbes, Luxembourg"));
  expect(lookups().map((u) => [u.searchParams.get("lon"), u.searchParams.get("lat")])).toEqual([
    ["6.131898", "49.611600"],
  ]);
  await press("Copy link to this location");
  expect(inside.getByText("Link copied")).toBeTruthy();
  const url = `${location.origin}/?place=6.131898,49.611600`;
  expect(copied).toEqual([url]);
  await press("Live location");
  expect(inside.getByRole("button", { name: "Start sharing" })).toBeTruthy();
  await press("Close");
  // the position stays out of the page's address and history
  expect($(".place-card")).toBeNull();
  expect(location.search).not.toContain("place=");
  // a browser may send no position while the device stands still: a later tap asks for one
  await tick(61_000);
  await click(screen.getByRole("button", { name: "Your location" }));
  await waitFor(() =>
    expect(screen.getByRole("dialog", { name: "Your location" }).textContent).toContain(
      "50.940000, 6.990000",
    ),
  );
});

test("cancelling the phone's share sheet puts no location on the clipboard", async () => {
  const shared: ShareData[] = [];
  const writeText = vi.fn();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  Object.defineProperty(navigator, "share", {
    configurable: true,
    value: async (data: ShareData) => {
      shared.push(data);
      throw new DOMException("Cancelled", "AbortError");
    },
  });
  const { press } = await tapDot(true);
  await press("Share this location once");
  expect(shared).toEqual([{ url: `${location.origin}/?place=6.131898,49.611600` }]);
  expect(writeText).not.toHaveBeenCalled();
});
