// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { button, click, openApp, option, screen, waitFor, within } from "../test/app.tsx";

const TO_BMW_WELT = "/?dir=;11.5563,48.1768&names=|BMW%20Welt";
const rideButton = () => screen.queryByRole("button", { name: "Get a ride" });

test("a ride hands off only the previewed endpoints, even if the device moves", async () => {
  const app = await openApp(TO_BMW_WELT, { position: [11.557, 48.14] });
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const share = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "share", { configurable: true, value: share });
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();

  expect(rideButton()).toBeNull();
  await click(await option("Your location"));
  await waitFor(() => expect(rideButton()).not.toBeNull());
  await app.device.move([11.5581, 48.1402]);
  await click(rideButton());
  const dialog = screen.getByRole("dialog", { name: "Get a ride" });
  await waitFor(() => expect(dialog.textContent).toContain("48.14020, 11.55810"));
  expect(dialog.textContent).toContain("BMW Welt");
  expect(dialog.textContent).toContain("48.17680, 11.55630");
  expect(open).not.toHaveBeenCalled();
  expect(share).not.toHaveBeenCalled();

  await app.device.move([11.559, 48.141]);
  await click(within(dialog).getByRole("button", { name: "Open Uber" }));
  const [url, , features] = open.mock.calls[0] ?? [];
  const link = new URL(String(url));
  expect(link.origin + link.pathname).toBe("https://m.uber.com/looking");
  expect(String(url)).toContain("BMW%20Welt");
  expect(features).toContain("noreferrer");
  expect([...link.searchParams.keys()]).toEqual(["pickup", "drop[0]"]);
  expect(JSON.parse(link.searchParams.get("pickup") ?? "")).toEqual({
    latitude: 48.1402,
    longitude: 11.5581,
    addressLine1: "48.14020, 11.55810",
  });
  expect(JSON.parse(link.searchParams.get("drop[0]") ?? "")).toEqual({
    latitude: 48.1768,
    longitude: 11.5563,
    addressLine1: "BMW Welt",
  });

  const text =
    "Could you give me a ride?\n\nPickup · 48.14020, 11.55810\n\nDestination · BMW Welt\n48.17680, 11.55630";
  await click(within(dialog).getByRole("button", { name: "Share ride request" }));
  expect(share).toHaveBeenCalledExactlyOnceWith({ text });
  await click(within(dialog).getByRole("button", { name: "Copy ride request" }));
  await within(dialog).findByRole("button", { name: "Copied" });
  expect(copied).toHaveBeenCalledExactlyOnceWith(text);
});

test("a ride cannot reuse an old location after access is denied or omit a stop", async () => {
  const app = await openApp(TO_BMW_WELT, { position: [11.557, 48.14] });
  await click(await option("Your location"));
  await waitFor(() => expect(rideButton()).not.toBeNull());
  await click(button("Swap start and destination"));
  await app.device.move("denied");
  await click(rideButton());
  const dialog = screen.getByRole("dialog");
  await waitFor(() => expect(dialog.textContent).toContain("Your location isn't available"));
  expect(within(dialog).getAllByRole("button")).toHaveLength(1);
  await click(within(dialog).getByRole("button", { name: "Close" }));
  await click(button("Add stop"));
  await waitFor(() => expect(rideButton()).toBeNull());
});
