// @vitest-environment page
import { expect, test, vi } from "vitest";
import { act, click, openApp, screen, tick, waitFor } from "../test/app.tsx";
import { askedRouter, straightRoutes } from "../test/router.ts";

// Two half-hour legs with 15 minutes at the shop.
const TRIP = "/?dir=10,50;10.42,50;10.84,50&names=Home|Shop|Friends&mode=auto&stay=1-15";
const NOW = { now: "2026-12-29T12:11:30Z", timeZone: "Europe/Berlin" };

async function resume(utc: string) {
  vi.setSystemTime(new Date(`2026-12-29T${utc}:00Z`));
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
}

test("Leave now advances while comparing, without moving or re-requesting the later trips", async () => {
  const app = await openApp(TRIP, { ...NOW, routes: straightRoutes() });
  const compare = await screen.findByText("Compare departure times");
  const summary = () => app.$(".route-summary-text")?.textContent;
  const shop = () => app.$(".stop-time-clock")?.textContent;
  const rows = () => app.$$(".departure-comparison dt").map((el) => el.textContent);
  expect(summary()).toContain("arrive 2:26 PM");
  await tick(100_000); // 1:13, ten seconds into the minute
  await click(compare);
  await waitFor(() => expect(rows().at(-1)).toBe("3:13 PM – 4:28 PM"));
  const asked = (await askedRouter(app)).length;
  expect(summary()).toContain("arrive 2:28 PM");
  expect(shop()).toBe("1:43 PM – 1:58 PM");
  expect(rows()[0]).toBe("1:13 PM – 2:28 PM");

  await tick(3 * 60_000);
  expect(summary()).toContain("arrive 2:31 PM");
  expect(rows()[0]).toBe("1:16 PM – 2:31 PM");
  await resume("12:32");
  expect(summary()).toContain("arrive 2:47 PM");
  expect(shop()).toBe("2:02 PM – 2:17 PM");
  expect(rows()).toEqual([
    "1:32 PM – 2:47 PM",
    "1:43 PM – 2:58 PM",
    "2:13 PM – 3:28 PM",
    "3:13 PM – 4:28 PM",
  ]);
  // Once the first later trip is due, a new comparison takes a deliberate click.
  await resume("12:43");
  expect(app.$<HTMLDetailsElement>(".departure-comparison")?.open).toBe(false);
  expect((await askedRouter(app)).length).toBe(asked);
  await click(compare);
  await waitFor(() => expect(rows().at(-1)).toBe("3:43 PM – 4:58 PM"));
  expect((await askedRouter(app)).length).toBe(asked + 3);
});

test.each(["&at=2026-12-29T14:00Z", "&at=2026-12-29T15:15Z&arrive=1"])(
  "a scheduled trip keeps its times after returning (%s)",
  async (schedule) => {
    const app = await openApp(TRIP + schedule, { ...NOW, routes: straightRoutes() });
    await click(await screen.findByText("Compare departure times"));
    await waitFor(() =>
      expect(app.$(".departure-comparison div:last-child dt")?.textContent).toContain(" – "),
    );
    const times = () =>
      app
        .$$(".route-summary-text, .stop-time-clock, .departure-comparison dt")
        .map((el) => el.textContent);
    const before = times();
    const asked = (await askedRouter(app)).length;
    await resume("16:00");
    expect(times()).toEqual(before);
    expect((await askedRouter(app)).length).toBe(asked);
    expect(app.$<HTMLDetailsElement>(".departure-comparison")?.open).toBe(true);
  },
);
