import { expect, type Page, test } from "./fixtures.ts";

/** Hold the browser's GPS replies until after the next user action. */
async function holdLocation(page: Page) {
  const pending = await page.evaluateHandle(() => {
    const replies: ((allowed: boolean) => void)[] = [];
    navigator.geolocation.getCurrentPosition = (success, error) => {
      replies.push((allowed) => {
        if (allowed)
          success({
            timestamp: Date.now(),
            coords: { longitude: 13.405, latitude: 52.52, accuracy: 5 },
          } as GeolocationPosition);
        else error?.({ code: 1 } as GeolocationPositionError);
      });
    };
    navigator.geolocation.watchPosition = (success, error) => {
      navigator.geolocation.getCurrentPosition(success, error);
      return replies.length;
    };
    navigator.geolocation.clearWatch = () => {};
    return replies;
  });
  return (result: "allow" | "deny") =>
    pending.evaluate(async (replies, allowed) => {
      const reply = replies.shift();
      if (!reply) throw new Error("No pending location request");
      reply(allowed);
      // Give React a chance to paint the reply before checking that nothing changed.
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }, result === "allow");
}

async function chooseStart(page: Page, path = "/?view=directions") {
  await page.goto(path);
  const reply = await holdLocation(page);
  await page.getByRole("option", { name: "Your location" }).click();
  return reply;
}

const TO_BERLIN = "/?dir=;13.405,52.52&names=|Berlin";

test("a late fix cannot reopen Directions after Back", async ({ page }) => {
  const reply = await chooseStart(page);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator(".home-panel")).toBeVisible();
  await reply("allow");
  await expect(page.locator(".home-panel")).toBeVisible();
});

test("a late denial cannot take focus back from the next stop", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "owm:recent",
      JSON.stringify([{ id: "berlin", name: "Berlin", lngLat: [13.405, 52.52] }]),
    );
  });
  const reply = await chooseStart(page);
  await page.getByRole("combobox", { name: "Start" }).click();
  await page.getByRole("option", { name: "Berlin" }).click();
  const destination = page.getByRole("combobox", { name: "Destination" });
  await expect(destination).toBeFocused();
  await reply("deny");
  await expect(destination).toBeFocused();
  await expect(page.locator(".place-input-error")).toHaveCount(0);
});

test("a late fix cannot replace a waypoint moved into the field", async ({ page }) => {
  const reply = await chooseStart(page, TO_BERLIN);
  await page.getByRole("button", { name: "Swap start and destination" }).click();
  const start = page.getByRole("combobox", { name: "Start" });
  await expect(start).toHaveValue("Berlin");
  await reply("allow");
  await expect(start).toHaveValue("Berlin");
});

test("removing Start invalidates its fix even when the new Start is empty too", async ({
  page,
}) => {
  const reply = await chooseStart(page, "/?dir=;;");
  await page.getByRole("button", { name: "Remove stop" }).first().click();
  await reply("allow");
  await expect(page.getByRole("combobox", { name: "Start" })).toHaveValue("");
});

test("a Start fix skips a filled Destination after the empty stop is removed", async ({ page }) => {
  await page.clock.install();
  const reply = await chooseStart(page, "/?dir=;;13.405,52.52&names=||Berlin");
  await page.getByRole("button", { name: "Remove stop" }).nth(1).click();
  await reply("allow");
  await expect(page.getByRole("combobox", { name: "Start" })).toHaveValue("Your location");
  await page.clock.fastForward(250);
  await expect(page.getByRole("combobox", { name: "Destination" })).not.toBeFocused();
});

test("adding a stop and switching map pickers leave a Start fix valid", async ({ page }) => {
  await page.goto(TO_BERLIN);
  const reply = await holdLocation(page);
  const pins = page.getByRole("button", { name: "Click on the map to choose" });
  await pins.first().click();
  await page.getByRole("combobox", { name: "Start" }).click();
  await page.getByRole("option", { name: "Your location" }).click();
  await page.getByRole("button", { name: "Add stop" }).click();
  await pins.last().click();
  await reply("allow");
  await expect(page.getByRole("combobox", { name: "Start" })).toHaveValue("Your location");
  await expect(pins.last()).toHaveAttribute("aria-pressed", "true");
});

test("only the latest location choice can fill the field or show an error", async ({ page }) => {
  const reply = await chooseStart(page, TO_BERLIN);
  const start = page.getByRole("combobox", { name: "Start" });
  await start.click();
  await page.getByRole("option", { name: "Your location" }).click();
  await reply("allow");
  await expect(start).toHaveValue("");
  await reply("deny");
  await expect(page.locator(".place-input-error")).toBeVisible();
  await expect(start).toBeFocused();
  await page.getByRole("button", { name: "Swap start and destination" }).click();
  await expect(start).toHaveValue("Berlin");
  await expect(page.locator(".place-input-error")).toHaveCount(0);
});

for (const result of ["allow", "deny"] as const) {
  test(`GPS for Start leaves typing in Destination alone (${result})`, async ({ page }) => {
    await page.clock.install();
    // With an empty stop in between, a fix would normally move focus there.
    const reply = await chooseStart(page, "/?dir=;;");
    const destination = page.getByRole("combobox", { name: "Destination" });
    await destination.fill("Ber");
    await reply(result);
    if (result === "allow")
      await expect(page.getByRole("combobox", { name: "Start" })).toHaveValue("Your location");
    else await expect(page.locator(".place-input-error")).toBeVisible();
    await page.clock.fastForward(250); // past the delayed focus on the next empty stop
    await expect(destination).toBeFocused();
    await expect(destination).toHaveValue("Ber");
  });
}

async function pizzaNearMe(page: Page) {
  const reply = await holdLocation(page);
  await page.getByRole("combobox", { name: "Search places and addresses" }).fill("pizza near me");
  await page.getByRole("option", { name: /Pizza.*Nearby/ }).click();
  return reply;
}

test("a new search supersedes a pending near me search while typing", async ({ page }) => {
  await page.goto("/");
  const reply = await pizzaNearMe(page);
  const search = page.getByRole("combobox", { name: "Search places and addresses" });
  await search.fill("Ber");
  await reply("allow");
  await expect(page.locator(".home-panel")).toBeVisible();
  await expect(search).toHaveValue("Ber");
});

test("a denied near me search cannot replace Settings", async ({ page }) => {
  await page.goto("/");
  const reply = await pizzaNearMe(page);
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("heading", { name: "Settings" });
  await expect(settings).toBeVisible();
  await reply("deny");
  await expect(settings).toBeVisible();
});

test("a new category selection supersedes near me on the same page", async ({ page }) => {
  await page.goto("/#map=14/52.517/13.39");
  await page.getByRole("button", { name: "Cafés", exact: true }).click();
  const reply = await pizzaNearMe(page);
  const sights = page.getByRole("button", { name: "Things to do" });
  await sights.click();
  await reply("allow");
  await expect(sights).toHaveAttribute("aria-pressed", "true");
});
