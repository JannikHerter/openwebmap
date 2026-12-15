import { expect, test } from "./fixtures.ts";

test.use({ permissions: [] });

test("removing an empty stop cancels the map click meant for it", async ({ page, isMobile }) => {
  // Keep both clicks over the Müggelsee, away from POIs. A route after removal would move the map.
  await page.route("**/api/route/route", (route) => route.abort());
  await page.goto(
    "/?dir=13.38,52.51;;13.41,52.54&names=Origin||Destination#map=16/52.4395/13.6460",
  );
  const stop = page.getByRole("combobox", { name: "Stop" });
  const destination = page.getByRole("combobox", { name: "Destination" });
  const map = page.getByRole("application", { name: "Map" });
  const position = isMobile ? { x: 120, y: 145 } : { x: 930, y: 330 };
  await expect(stop).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Click on the map to choose", pressed: false }),
  ).toHaveCount(3);

  const reverse = "**/api/search/reverse?*";
  await page.route(
    reverse,
    async (route) => {
      await page.getByRole("button", { name: "Remove stop" }).nth(1).click();
      await expect(stop).toHaveCount(0);
      await expect(destination).toHaveValue("Destination");
      await route.continue();
    },
    { times: 1 },
  );
  const reply = page.waitForResponse(reverse);
  await map.click({ position });
  await (await reply).finished();
  // Let React paint the result before checking that the destination stayed put.
  await page.evaluate(
    () => new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame))),
  );
  await expect(destination).toHaveValue("Destination");

  await page.getByRole("button", { name: "Add stop" }).click();
  await expect(stop).toHaveValue("");
  await map.click({ position });
  await expect(stop).not.toHaveValue("");
  await expect(destination).toHaveValue("Destination");
});
