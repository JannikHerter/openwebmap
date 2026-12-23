import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createA22Source,
  type OdhAnnouncement,
  parseA22,
  wktPositions,
} from "../src/sources/a22.ts";

const { Items } = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "a22-announcements.json"), "utf8"),
) as { Items: OdhAnnouncement[] };

/** The report whose text matches, `minutes` after it started (nothing new since then). */
function report(text: RegExp, minutes = 1, change: Partial<OdhAnnouncement> = {}) {
  const found = Items.find((a) => text.test(a.Detail?.it?.BaseText?.replace(/\s+/g, " ") ?? ""));
  if (!found) throw new Error(`no report ${text}`);
  const now = Date.parse(found.StartTime ?? "") + minutes * 60_000;
  return parseA22({ ...found, LastChange: found.StartTime, ...change }, now);
}

describe("A22 reports", () => {
  it("turns the line round for the carriageway to the Brenner", () => {
    // the feed's lines run southwards, for both
    const south = report(/Carpi e allacciamento A1/);
    expect(south?.stretch).toMatchObject({
      from: [10.8498, 44.6861],
      to: [10.8431, 44.6689],
      compassDeg: 180,
      both: false,
      road: "A22",
      lengthM: expect.closeTo(2100, 0),
    });
    expect(south?.event.direction).toBe("Modena");
    const north = report(/tra Vipiteno e Brennero carreggiata nord/);
    expect(north?.stretch).toMatchObject({
      from: [11.4352, 46.885],
      to: [11.5081, 47.0049],
      compassDeg: 0,
    });
    // the points in between are turned round too: ever further north
    const lats = north?.stretch?.via?.map((p) => p[1]) ?? [];
    expect(lats.length).toBeGreaterThan(1);
    expect(lats).toEqual(lats.toSorted((a, b) => a - b));
    expect(north?.event.direction).toBe("Brennero");
  });

  it("slows a queue, less when it fills only a part of the section", () => {
    const queue = report(/Carpi e allacciamento A1/);
    expect(queue?.jamKph).toBe(21); // 2 of 2.1 km
    expect(queue?.event).toMatchObject({
      kind: "jam",
      measure: "AbnormalTraffic",
      title: "A22 – Coda",
      description: [
        "code per traffico intenso tra Carpi e allacciamento A1 carreggiata sud di 2 km",
      ],
      active: true,
      blocking: false,
    });
    expect(report(/tra Vipiteno e Brennero carreggiata nord di 2 km/)?.jamKph).toBe(70); // of 15.9
  });

  it("doesn't slow the road for a queue nobody has reported on for hours", () => {
    expect(report(/Carpi e allacciamento A1/, 5 * 60, { EndTime: undefined })?.jamKph).toBe(21);
    expect(report(/Carpi e allacciamento A1/, 7 * 60, { EndTime: undefined })?.jamKph).toBe(
      undefined,
    );
  });

  it("only shows lorry queues, slow traffic, snow and works", () => {
    for (const [text, kind] of [
      [/coda di mezzi pesanti/, "hazard"],
      [/traffico rallentato/, "slow-traffic"],
      [/neve/, "hazard"],
      [/scambio di carreggiata/, "roadworks"],
    ] as const) {
      const item = report(text);
      expect(item?.event.kind).toBe(kind);
      expect(item?.stretch).toBeDefined();
      expect([item?.jamKph, item?.closure, item?.closesLater]).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
    }
  });

  it("closes a closed section while it is closed, and announces it before", () => {
    const night = /chiusura tratto stradale tra Ala\/Avio/;
    expect(report(night)).toMatchObject({ closure: "hard", event: { kind: "closure" } });
    const before = report(night, -120);
    expect(before?.closure).toBeUndefined();
    expect(before).toMatchObject({ closesLater: true, event: { active: false } });
    expect(report(night, 24 * 60)).toBeUndefined(); // over
    expect(report(/chiusura tratto.*carreggiate$/)?.stretch?.both).toBe(true);
  });

  it("doesn't close a section without a planned end or for certain hours only", () => {
    const night = /chiusura tratto stradale tra Ala\/Avio/;
    expect(report(night, 1, { EndTime: undefined })?.closure).toBeUndefined();
    const daily = report(/^Dalle ore \S+ alle ore \S+ dal/);
    expect(daily?.closure).toBeUndefined();
    expect(daily?.event.description[0]).toMatch(/^Dalle ore 22:00 alle ore 05:00 dal 23\/04/);
  });

  it("doesn't close a section for days, for lorries, or without a start", () => {
    const night = /chiusura tratto stradale tra Ala\/Avio/;
    const start = Date.parse(report(night)?.event.startsAt ?? "");
    const after = (hours: number) => ({
      EndTime: new Date(start + hours * 3600_000).toISOString(),
    });
    const saying = (BaseText: string) => ({ Detail: { it: { BaseText } } });
    const section = "chiusura tratto stradale tra Ala/Avio e Rovereto Sud carreggiata nord";
    expect(report(night, 1, { ...after(9), ...saying(section) })?.closure).toBe("hard");
    expect(report(night, 1, after(25))?.closure).toBeUndefined();
    expect(report(night, 1, { StartTime: undefined })?.closure).toBeUndefined();
    expect(
      report(night, 1, saying(`nella fascia oraria 22:00 - 05:00 ${section}`))?.closure,
    ).toBeUndefined();
    for (const lorries of [
      "mezzi pesanti",
      "transito > 7,5 t",
      "autocarri",
      "veicoli superiori a 7,5 tonnellate",
      "veicoli pesanti",
      "TIR",
    ])
      expect(report(night, 1, saying(`${section} per ${lorries}`))?.closure).toBeUndefined();
    // announced for later it isn't one either
    expect(report(night, -60, after(25))?.closesLater).toBeUndefined();
  });

  it("only shows an exit everyone has to take, a closed junction and a ban", () => {
    for (const [BaseText, kind] of [
      ["uscita obbligatoria a Vipiteno carreggiata nord", "closure"],
      ["allacciamento chiuso A4 carreggiata sud", "closure"],
      ["divieto di transito tra Vipiteno e Brennero carreggiata nord", "hazard"],
    ] as const) {
      const item = report(/Carpi e allacciamento A1/, 1, { Detail: { it: { BaseText } } });
      expect(item?.event.kind).toBe(kind);
      expect([item?.closure, item?.jamKph]).toEqual([undefined, undefined]);
    }
  });

  it("shows a closed ramp and blocked traffic as a point", () => {
    const ramp = report(/chiusura svincolo/);
    expect(ramp?.stretch).toBeUndefined();
    expect(ramp?.event).toMatchObject({ rampOnly: true, geometry: { type: "Point" } });
    const blocked = report(/traffico bloccato/);
    expect(blocked?.stretch).toBeUndefined();
    expect(blocked?.event).toMatchObject({ kind: "jam", cause: "accident" });
  });

  it("leaves out service areas, and what has no text or was forgotten", () => {
    expect(report(/area di servizio Paganella/)).toBeUndefined();
    expect(report(/Colonnine SOS/)).toBeUndefined();
    const open = { EndTime: undefined };
    expect(report(/neve/, 59 * 24 * 60, open)).toBeDefined();
    expect(report(/neve/, 61 * 24 * 60, open)).toBeUndefined();
    expect(report(/neve/, 1, { Detail: { it: {} } })).toBeUndefined();
  });

  it("reads words that run together", () => {
    const BaseText =
      "delle 17:48 - codeper traffico intensotra Carpi e allacciamento A1carreggiata sud di 2 km";
    expect(report(/Carpi e allacciamento A1/, 1, { Detail: { it: { BaseText } } })?.jamKph).toBe(
      21,
    );
  });

  it("reads lines and points", () => {
    expect(wktPositions("LINESTRING (11.5 47, 11.45 46.9, 11.4 46.8)")).toEqual([
      [11.5, 47],
      [11.45, 46.9],
      [11.4, 46.8],
    ]);
    expect(wktPositions("POINT (11.5 47)")).toEqual([[11.5, 47]]);
    expect(wktPositions("POINT EMPTY")).toEqual([]);
  });

  it("belongs to Italy", () => {
    expect(createA22Source().info.country).toBe("IT");
  });
});
