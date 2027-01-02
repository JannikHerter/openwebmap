// @vitest-environment page
import { expect, test } from "vitest";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { box, button, click, fill, openApp, option, screen, waitFor } from "../test/app.tsx";
import { askedRouter, straightRoutes } from "../test/router.ts";

const NOW = "2027-01-12T06:00:00Z";
/** 08:00 in Berlin. */
const AT = "2027-01-12T07:00:00Z";
const LISBON: LngLat = [-9.14, 38.72];
const COIMBRA: LngLat = [-8.42, 40.21];
const MADRID: LngLat = [-3.7, 40.42];
const BERLIN: LngLat = [13.39, 52.52];
const POTSDAM: LngLat = [13.06, 52.4];
const TRAVEMUENDE: LngLat = [10.87, 53.96];
const HELSINKI: LngLat = [24.94, 60.17];
const TAMPERE: LngLat = [23.76, 61.5];
const TALLINN: LngLat = [24.75, 59.44];

/** Opens a drive on a device in Berlin: every `date_time` it asked with, and the times it shows. */
async function drive(from: LngLat, to: LngLat, when = "") {
  const app = await openApp(`/?dir=${from};${to}&names=A|B&mode=auto${when}`, {
    now: NOW,
    // German: 24-hour times
    stored: { language: "de" },
    timeZone: "Europe/Berlin",
    routes: straightRoutes(),
  });
  const summary = () => app.$(".route-summary-text")?.textContent ?? "";
  await waitFor(() => expect(summary()).toMatch(/\d\d:\d\d/));
  const asked = (await askedRouter(app)).filter((body) => body.costing === "auto");
  expect(asked.length).toBeGreaterThan(0);
  return { app, summary, sent: new Set(asked.map((body) => JSON.stringify(body.date_time))) };
}
const only = (type: number, value: string) => new Set([JSON.stringify({ type, value })]);
/** When the straight drive arrives, in UTC. */
const arrival = (from: LngLat, to: LngLat, hours = 0) =>
  new Date(Date.parse(AT) + distanceM(from, to) * 60 + hours * 3_600_000)
    .toISOString()
    .slice(11, 16);
const field = () => screen.getByLabelText<HTMLInputElement>("Datum und Uhrzeit");

test.each([
  ["Lisbon", LISBON, COIMBRA, "2027-01-12T07:00"],
  ["Berlin", BERLIN, POTSDAM, "2027-01-12T08:00"],
  ["Helsinki", HELSINKI, TAMPERE, "2027-01-12T09:00"],
])("a drive at 07:00 UTC from %s leaves on the clock there", async (_, from, to, value) => {
  const { sent } = await drive(from, to, `&at=${AT}`);
  expect(sent).toEqual(only(1, value));
});

test("a drive that must arrive by a time sends the clock of the destination", async () => {
  const north = await drive(BERLIN, HELSINKI, `&at=${AT}&arrive=1`);
  expect(north.sent).toEqual(only(2, "2027-01-12T09:00"));
  const west = await drive(MADRID, LISBON, `&at=${AT}&arrive=1`);
  expect(west.sent).toEqual(only(2, "2027-01-12T07:00"));
});

test("a drive abroad is planned and shown on the clock there", async () => {
  const { summary, app } = await drive(TALLINN, HELSINKI, `&at=${AT}`);
  expect(summary()).toContain(`09:00–${arrival(TALLINN, HELSINKI, 2)} Ortszeit`);
  expect(field().value).toBe("2027-01-12T09:00");
  expect(field().nextElementSibling?.textContent).toBe("Ortszeit");
  // what is typed is the time there too
  await fill(field(), "2027-01-12T11:30");
  await waitFor(async () =>
    expect((await askedRouter(app)).map((body) => body.date_time?.value)).toContain(
      "2027-01-12T11:30",
    ),
  );
  await waitFor(() => expect(location.search).toContain("2027-01-12T09%3A30"));
});

test("from Germany to Finland: leaves on one clock, arrives on the other", async () => {
  const { summary } = await drive(TRAVEMUENDE, HELSINKI, `&at=${AT}`);
  expect(summary()).toMatch(/Di.*08:00 – Mi.*03:11 Ortszeit/);
});

test("the arrival while driving is on the clock of the destination", async () => {
  const open = async (from: LngLat, to: LngLat) => {
    const app = await openApp(`/?dir=;${to}&names=|B&mode=auto`, {
      now: NOW,
      stored: { language: "de", voiceMode: "muted" },
      timeZone: "Europe/Berlin",
      position: from,
      routes: straightRoutes(),
    });
    await click(box("Start"));
    await click(await option("Mein Standort"));
    await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
    await app.device.move(from, { accuracy: 3 });
    await click(button("Starten"));
    await waitFor(() => expect(app.$(".nav-eta strong")?.textContent).toMatch(/^\d\d:\d\d/));
    return app.$(".nav-eta strong")?.textContent;
  };
  // 07:00 here and 08:00 there, after 40 min and more on the road
  expect(await open(BERLIN, POTSDAM)).toMatch(/^07:\d\d$/);
  expect(await open(TAMPERE, [23.3, 61.3])).toMatch(/^08:\d\d Ortszeit$/);
});

test("within the seven countries nothing changes", async () => {
  const [amsterdam, zurich]: LngLat[] = [
    [4.9, 52.37],
    [8.54, 47.37],
  ] as [LngLat, LngLat];
  const { summary, sent } = await drive(amsterdam as LngLat, zurich as LngLat, `&at=${AT}`);
  expect(sent).toEqual(only(1, "2027-01-12T08:00"));
  expect(summary()).toContain(`08:00–${arrival(amsterdam as LngLat, zurich as LngLat, 1)}`);
  expect(field().value).toBe("2027-01-12T08:00");
  expect(document.body.textContent).not.toContain("Ortszeit");
});

test("the arrival day of a long drive is visible even without a stay", async () => {
  // 56 hours on the road, from Tuesday in Lisbon to Thursday in Helsinki.
  const planned = await drive(LISBON, HELSINKI, `&at=${AT}`);
  expect(planned.summary()).toMatch(/Di.*07:00.*Do.*17:00 Ortszeit/);
  const now = await drive(LISBON, HELSINKI);
  expect(now.summary()).toMatch(/Do.*16:00 Ortszeit/);
});
