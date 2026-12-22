import { expect, test } from "./fixtures.ts";

test("offline saves require reported Wi-Fi unless the user allows other networks", async ({
  page,
}) => {
  // A browser reporting only an estimated speed cannot confirm Wi-Fi.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "connection", {
      value: Object.assign(new EventTarget(), { effectiveType: "4g" }),
    });
  });
  const report = (type: string, saveData = false) =>
    page.evaluate(
      (info) => {
        const connection = (navigator as Navigator & { connection: EventTarget }).connection;
        Object.assign(connection, info).dispatchEvent(new Event("change"));
      },
      { type, saveData },
    );
  await page.goto("/#map=16/50.9413/6.9583");
  const settings = page.getByRole("button", { name: "Settings" });
  const only = page.getByRole("checkbox", { name: /only on detected Wi-Fi/ });
  const save = page.getByRole("button", { name: /^Save this view/ });
  await settings.click();
  await expect(only).toBeChecked();
  await expect(page.getByText(/browser can’t identify Wi-Fi/)).toBeVisible();
  await expect(save).toBeDisabled();
  await only.uncheck();
  await page.reload();
  await settings.click();
  await expect(only).not.toBeChecked();
  await report("cellular");
  await expect(save).toBeEnabled();
  await only.check();
  await expect(save).toBeDisabled();
  await report("wifi", true);
  await expect(save).toBeDisabled();
  await report("wifi");
  await expect(save).toBeEnabled();

  // Hold the first archive request while the settings panel closes and Wi-Fi drops.
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      if (input !== "/tiles/basemap.pmtiles" || init?.cache !== "no-store")
        return fetch(input, init);
      document.body.dataset.saving = "true";
      return new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    };
  });
  await save.click();
  await expect(page.locator("body")).toHaveAttribute("data-saving", "true");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(only).toHaveCount(0);
  await report("cellular");
  await settings.click();
  await expect(page.getByText(/Saving stopped because/)).toBeVisible();
  await expect(save).toBeDisabled();
  expect(await page.evaluate(() => caches.keys())).not.toContainEqual(
    expect.stringMatching(/^owm-area-/),
  );
});
