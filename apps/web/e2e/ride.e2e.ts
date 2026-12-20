import { expect, test } from "./fixtures.ts";

test("a ride hands off only the previewed endpoints, even if the device moves", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["geolocation", "clipboard-read", "clipboard-write"]);
  await context.setGeolocation({ longitude: 11.557, latitude: 48.14 });
  await page.goto("/?dir=;11.5563,48.1768&names=|BMW%20Welt");
  const sent = await page.evaluateHandle(() => {
    const calls: string[] = [];
    window.open = (url, _, features) => {
      calls.push(String(url), String(features));
      return null;
    };
    navigator.share = async (data) => {
      calls.push(JSON.stringify(data));
    };
    return calls;
  });
  const ride = page.getByRole("button", { name: "Get a ride" });
  await expect(ride).toHaveCount(0);
  await page.getByRole("option", { name: "Your location" }).click();
  await expect(ride).toBeVisible();
  await context.setGeolocation({ longitude: 11.5581, latitude: 48.1402 });
  await ride.click();
  const dialog = page.getByRole("dialog", { name: "Get a ride" });
  await expect(dialog).toContainText("48.14020, 11.55810");
  await expect(dialog).toContainText("BMW Welt");
  await expect(dialog).toContainText("48.17680, 11.55630");
  expect(await sent.jsonValue()).toEqual([]);
  await context.setGeolocation({ longitude: 11.559, latitude: 48.141 });
  await dialog.getByRole("button", { name: "Open Uber" }).click();
  const [url, features] = await sent.jsonValue();
  const link = new URL(url ?? "");
  expect(link.origin + link.pathname).toBe("https://m.uber.com/looking");
  expect(link.search).toContain("BMW%20Welt");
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
  await dialog.getByRole("button", { name: "Share ride request" }).click();
  const text =
    "Could you give me a ride?\n\nPickup · 48.14020, 11.55810\n\nDestination · BMW Welt\n48.17680, 11.55630";
  expect((await sent.jsonValue())[2]).toBe(JSON.stringify({ text }));
  await dialog.getByRole("button", { name: "Copy ride request" }).click();
  await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
});

test("a ride cannot reuse an old location after access is denied or omit a stop", async ({
  page,
}) => {
  await page.goto("/?dir=;11.5563,48.1768&names=|BMW%20Welt");
  await page.getByRole("option", { name: "Your location" }).click();
  const ride = page.getByRole("button", { name: "Get a ride" });
  await expect(ride).toBeVisible();
  await page.getByRole("button", { name: "Swap start and destination" }).click();
  await page.evaluate(() => {
    navigator.geolocation.watchPosition = (_, error) => {
      error?.({ code: 1 } as GeolocationPositionError);
      return 1;
    };
  });
  await ride.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Your location isn't available");
  await expect(dialog.getByRole("button")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Add stop" }).click();
  await expect(ride).toHaveCount(0);
});
