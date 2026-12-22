import { expect, test } from "./fixtures.ts";

test("pasting a driving request after cycling searches only for its destination", async ({
  page,
}) => {
  await page.goto("/?view=directions");
  await page.locator('[data-mode="bicycle"]').click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  const queries: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/search/api") queries.push(url.searchParams.get("q") ?? "");
  });
  await page.locator(".search-bar input").evaluate((input) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "google.navigation:q=Nuremberg&mode=d");
    input.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
    );
  });
  await expect(page.locator('[data-mode="auto"]')).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("combobox", { name: "Destination" })).toHaveValue("Nuremberg");
  await page
    .getByRole("option", { name: /Nuremberg|Nürnberg/ })
    .first()
    .click();
  expect(queries).toContain("Nuremberg");
  expect(queries.every((query) => !query.includes("google.navigation"))).toBe(true);
  await expect(page).toHaveURL(/mode=auto/);
});

test("a shared walking request uses walking directions for a labelled pin", async ({ page }) => {
  const uri = "google.navigation:q=52.5163,13.3777(Brandenburg+Gate)&mode=w";
  await page.goto(`/#share_text=${encodeURIComponent(uri)}`);
  await expect(page.locator('[data-mode="pedestrian"]')).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("combobox", { name: "Destination" })).toHaveValue("Brandenburg Gate");
  await expect(page).not.toHaveURL(/share_text|google\.navigation/);
  const route = page.waitForRequest(
    (request) => request.url().endsWith("/api/route/route") && !!request.postDataJSON()?.alternates,
  );
  await page.getByRole("option", { name: "Your location" }).click();
  expect((await route).postDataJSON().costing).toBe("pedestrian");
  await expect(page.locator(".route-summary")).toBeVisible({ timeout: 20_000 });
});
