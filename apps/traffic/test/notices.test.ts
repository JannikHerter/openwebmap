import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { LineIndex } from "../src/along.ts";
import { createSources } from "../src/sources/all.ts";
import { parseCopenhagen, parsePch } from "../src/sources/datex-notices.ts";
import { instant, midnight, xml } from "../src/sources/notices.ts";
import { parseMadrid, parseWales } from "../src/sources/timed-works.ts";
import { parseVegvesen } from "../src/sources/vegvesen.ts";
import { TrafficState } from "../src/state.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const time = "2026-12-27T09:12:00Z";
const now = Date.parse(time);
const fixture = (file: string) =>
  readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8");
const sources = createSources().filter((s) => s.timedNotices);

afterEach(() => vi.unstubAllGlobals());

async function poll(id: string) {
  const source = sources.find((s) => s.info.id === id);
  if (!source) throw new Error(id);
  const { ctx } = pollContext(time);
  ctx.matcher.place = vi.fn().mockResolvedValue(undefined);
  const snapshot = await source.poll(ctx);
  expect(snapshot.edgeSpeeds.size).toBe(0);
  for (const event of snapshot.events) {
    expect(event.blocking || event.routable || event.penalized).toBeFalsy();
    expect(event.id.startsWith(`${id}:`)).toBe(true);
  }
  return { source, snapshot };
}

it("groups Copenhagen by situation, preserving lane restrictions even with no operational lanes", async () => {
  stubFetch(() => new Response(fixture("copenhagen.xml")));
  const {
    snapshot: { events },
  } = await poll("copenhagen");
  expect(events).toMatchObject([
    { kind: "closure", measure: "roadClosed", active: true },
    { kind: "roadworks", measure: "laneClosures" },
  ]);
  expect(events[0]?.geometry.coordinates[0]).toEqual([12.511244850236752, 55.710117232669894]);
  const suspended = fixture("copenhagen.xml").replaceAll("definedByValidityTimeSpec", "suspended");
  expect(parseCopenhagen(await xml(Buffer.from(suspended), "payload"), now).notices).toEqual([]);
});

it("PCH draws a point without a road match, keeps the bus exception and deduplicates the two publications", async () => {
  stubFetch(() => new Response(fixture("pch.xml")));
  const {
    snapshot: { events },
  } = await poll("pch");
  expect(events).toMatchObject([
    {
      kind: "closure",
      road: "CR129",
      description: ["C,2. Except bus scolaire."],
      geometry: { type: "Point" },
    },
  ]);
  const altered = async (from: string, to: string) =>
    parsePch(
      await xml(Buffer.from(fixture("pch.xml").replaceAll(from, to)), "payloadPublication"),
      now,
    ).notices;
  expect(await altered("roadBlocked", "lanesBlocked")).toMatchObject([{ kind: "roadworks" }]);
  expect(await altered("CR129", "A1")).toHaveLength(0);
  expect(await altered("<validPeriod>", "<exceptionPeriod/><validPeriod>")).toHaveLength(0);
});

it("keeps a single Norwegian report with the untranslated message and does not close for a length limit", async () => {
  stubFetch(() => new Response(fixture("vegvesen.json")));
  const {
    snapshot: { events },
  } = await poll("vegvesen");
  expect(events).toMatchObject([
    {
      kind: "closure",
      road: "F2704",
      description: expect.arrayContaining(["Vegarbeid, vegen er stengt."]),
    },
  ]);
  const data = JSON.parse(fixture("vegvesen.json"));
  for (const f of data.features) f.properties.NUM_PERIODS = 2;
  expect(parseVegvesen(data).notices).toEqual([]);
  for (const f of data.features)
    Object.assign(f.properties, { NUM_PERIODS: 0, PROBABILITY: "riskOf" });
  expect(parseVegvesen(data).notices).toEqual([]);
  data.features.pop();
  expect(() => parseVegvesen(data)).toThrow(/incomplete/);
});

it("refuses a frozen Norwegian publication", async () => {
  stubFetch(() => new Response(fixture("vegvesen.json").replaceAll("1798362524", "1798262524")));
  await expect(poll("vegvesen")).rejects.toThrow(/stale/);
});

function explore(name: string) {
  stubFetch((url) => {
    const rows = JSON.parse(fixture(`${name}.json`));
    const result = name === "dortmund" ? [rows[url.includes("geplant") ? 1 : 0]] : rows;
    return Response.json(
      url.endsWith("/exports/json")
        ? result
        : { metas: { default: { records_count: result.length, data_processed: time } } },
    );
  });
}

it("shows a Paris one-way ramp closure separately from works, with the update date", async () => {
  explore("paris");
  const { source, snapshot } = await poll("paris");
  const state = new TrafficState();
  state.register(source);
  state.update(source.info.id, snapshot, now);
  const nearby = new LineIndex(
    [
      [2.2548, 48.8469],
      [2.2545, 48.8475],
    ],
    40,
  );
  expect(state.eventsAlong(nearby).features).toHaveLength(0);
  expect(state.events(undefined, { plannedAt: now }).features).toHaveLength(0);
  expect(state.events().features.map((f) => f.properties)).toMatchObject([
    {
      kind: "closure",
      road: "SI A13 bretelle 6",
      description: [
        "Un seul sens concerné",
        expect.any(String),
        "Ville de Paris · 2026-12-27T09:12:00.000Z",
      ],
    },
    { kind: "roadworks" },
  ]);
});

it("uses Dortmund's two point tables and includes the last local day, even across a clock change", async () => {
  explore("dortmund");
  const {
    snapshot: { events },
  } = await poll("dortmund");
  expect(events).toMatchObject([
    { active: true, endsAt: "2027-01-15T23:00:00.000Z" },
    { active: false, startsAt: "2027-01-13T23:00:00.000Z" },
  ]);
  expect(midnight("2027-03-28", true) - midnight("2027-03-28")).toBe(23 * 3600000);
  expect(midnight("2026-02-29")).toBeNaN();
  expect(instant("2026-12-27T01:00:00")).toBeNaN();
});

it("doesn't show open-ended Bologna works", async () => {
  explore("bologna");
  expect((await poll("bologna")).snapshot.events).toMatchObject([
    { id: "bologna:3739", road: "VIA DELLA MANIFATTURA" },
  ]);
});

it("prefers the Salzburg permit's line to the repeated intersection and rejects swapped coordinates", async () => {
  stubFetch(() => new Response(fixture("salzburg.json")));
  expect((await poll("salzburg")).snapshot.events).toMatchObject([
    { id: "salzburg:195606", geometry: { type: "LineString" } },
  ]);
  const data = JSON.parse(fixture("salzburg.json"));
  for (const f of data.features) f.geometry = { type: "Point", coordinates: [47.8, 13.04] };
  stubFetch(() => Response.json(data));
  expect((await poll("salzburg")).snapshot.events).toHaveLength(0);
});

it("marks a Zürich construction area with a point, without closing it for every night of the project", async () => {
  stubFetch(() => new Response(fixture("zurich.json")));
  expect((await poll("zurich")).snapshot.events).toMatchObject([
    { kind: "roadworks", road: "Ostring", geometry: { type: "Point" } },
  ]);
});

it("checks the licence on the individual South Tyrol announcement", async () => {
  const data = JSON.parse(fixture("south-tyrol.json"));
  stubFetch(() => Response.json(data));
  expect((await poll("south-tyrol")).snapshot.events).toHaveLength(1);
  data.Items[0].LicenseInfo.ClosedData = true;
  expect((await poll("south-tyrol")).snapshot.events).toHaveLength(0);
});

it("Madrid shows only the next overnight window and expires it between polls", async () => {
  const bytes = Buffer.from(fixture("madrid-works.xml"));
  const doc = await xml(bytes, "Document");
  const morning = Date.parse("2026-12-28T05:00Z");
  expect(parseMadrid(doc, morning)[0]?.start).toBe(Date.parse("2026-12-28T21:00Z"));
  const start = Date.parse("2026-12-27T21:00Z");
  const state = new TrafficState();
  stubFetch(
    () =>
      new Response(new Uint8Array(bytes), {
        headers: { "last-modified": new Date(now).toUTCString() },
      }),
  );
  const { source, snapshot } = await poll("madrid-works");
  expect(snapshot.events).toMatchObject([
    {
      active: false,
      startsAt: new Date(start).toISOString(),
      endsAt: new Date(morning).toISOString(),
    },
  ]);
  state.register(source);
  state.update(source.info.id, snapshot, start - 1000);
  // A fresh poll of the morning file still expires by publication time.
  expect(state.expire(start)).toEqual([source.info.id]);
  state.update(source.info.id, { ...snapshot, dataAt: start - 1000 }, start - 1000);
  state.expire(start);
  expect(state.events(undefined, { activeOnly: true }).features).toHaveLength(1);
  state.update(source.info.id, { ...snapshot, dataAt: morning - 1000 }, morning - 1000);
  state.expire(morning);
  expect(state.events().features).toHaveLength(0);
});

it("Traffic Wales uses UK local time across the autumn clock change", async () => {
  const doc = await xml(Buffer.from(fixture("wales.xml")), "channel");
  const result = parseWales(doc, Date.parse("2026-10-25T02:00:00Z"));
  expect(result).toMatchObject([
    {
      start: Date.parse("2026-10-24T19:00Z"),
      end: Date.parse("2026-10-25T06:00Z"),
      line: [[-2.64214, 51.610458]],
    },
  ]);
});
