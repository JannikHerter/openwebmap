import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeDetails, ocpiDetails, type SiteDetails, weekHours } from "../src/charging/details.ts";
import { frenchHours } from "../src/charging/irve.ts";
import { NDW_OCPI_URL, NdwDetails, NdwDetailsParser } from "../src/charging/ndw-details.ts";
import { digitrafficLocation, ocpiStation } from "../src/charging/ocpi.ts";
import { parseBnetza } from "../src/charging/parse.ts";
import { SiteCollector } from "../src/charging/site-collector.ts";
import { ChargingStore } from "../src/charging/store.ts";

const bytes = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name));
const daily = (from: string, to: string, days = [0, 1, 2, 3, 4, 5, 6]) =>
  days.map((day) => ({ day, from, to }));

describe("weekly hours", () => {
  it("writes them as an opening_hours value, days with the same times together", () => {
    expect(weekHours(daily("7:30", "20:00"))).toBe("Mo-Su 07:30-20:00");
    expect(
      weekHours([...daily("08:00", "12:00", [0, 1, 2, 4]), ...daily("14:00:00", "18:00:00", [0])]),
    ).toBe("Mo 08:00-12:00,14:00-18:00; Tu-We 08:00-12:00; Fr 08:00-12:00");
  });

  it("gives the hours after midnight to the day they are on", () => {
    expect(weekHours(daily("16:00", "07:00"))).toBe("Mo-Su 00:00-07:00,16:00-24:00");
    expect(weekHours(daily("18:00", "02:00", [6]))).toBe("Mo 00:00-02:00; Su 18:00-24:00");
  });

  it("says nothing about a site that is always open, however that is written", () => {
    for (const [from, to] of [
      ["00:00", "24:00"],
      ["00:00", "23:59"],
      ["00:00", "23:57"],
      ["00:00", "00:00"],
      ["00:01", "23:59"],
    ] as const)
      expect(weekHours(daily(from, to)), `${from}-${to}`).toBeUndefined();
    // all day on weekdays is limited
    expect(weekHours(daily("00:00", "23:59", [0, 1, 2, 3, 4]))).toBe("Mo-Fr 00:00-24:00");
  });

  it("says nothing when a time can't be read or believed", () => {
    expect(weekHours([])).toBeUndefined();
    expect(weekHours([...daily("08:00", "18:00"), { day: 0, from: "", to: "" }])).toBeUndefined();
    expect(weekHours([{ day: -1, from: "08:00", to: "18:00" }])).toBeUndefined();
    expect(weekHours(daily("08:00", "25:00"))).toBeUndefined();
    expect(weekHours(daily("09:00", "09:00"))).toBeUndefined();
    expect(weekHours(daily("23:00", "00:00", [6]))).toBeUndefined();
    expect(weekHours(daily("00:00", "00:01"))).toBeUndefined();
  });
});

describe("an operator's payment, access and hours", () => {
  const evse = (capabilities: string[], restrictions: string[] = [], status = "AVAILABLE") => ({
    capabilities,
    parking_restrictions: restrictions,
    status,
  });

  it("tells a card reader from a card that maybe only pays online, and never says no", () => {
    expect(ocpiDetails({ evses: [evse(["RFID_READER"])] })).toEqual({});
    expect(ocpiDetails({ evses: [evse(["RFID_READER", "CREDIT_CARD_PAYABLE"])] })).toEqual({
      card: "yes",
    });
    expect(
      ocpiDetails({ evses: [evse(["DEBIT_CARD_PAYABLE"]), evse(["CONTACTLESS_CARD_SUPPORT"])] }),
    ).toEqual({ card: "reader" });
    expect(ocpiDetails({ evses: [evse(["PED_TERMINAL"], [], "PLANNED")] })).toEqual({});
  });

  it("calls a site customers' only when all its charge points are", () => {
    expect(ocpiDetails({ evses: [evse([], ["CUSTOMERS"]), evse([], ["CUSTOMERS"])] })).toEqual({
      customers: true,
    });
    expect(ocpiDetails({ evses: [evse([], ["CUSTOMERS"]), evse([], ["EV_ONLY"])] })).toEqual({});
  });

  it("doesn't pass on 24/7", () => {
    expect(ocpiDetails({ opening_times: { twentyfourseven: true }, evses: [] })).toEqual({});
  });

  it("keeps for a site of several stations what is true of all of it", () => {
    const merged = (a: SiteDetails, b: SiteDetails) => {
      mergeDetails(a, b);
      return a;
    };
    const hours = "Mo-Su 06:00-22:00";
    expect(merged({ card: "yes", customers: true, hours }, { card: "reader", hours })).toEqual({
      card: "reader",
      hours,
    });
    expect(merged({ hours }, {})).toEqual({});
    expect(merged({}, { card: "yes", customers: true, hours })).toEqual({ card: "yes" });
    expect(merged({ card: "reader" }, { card: "yes" })).toEqual({ card: "reader" });
  });

  it("reaches the sites through the collector", () => {
    const collector = new SiteCollector("vialietuva", "lt");
    const station = (id: string, details: SiteDetails) => ({
      owner: "A",
      lngLat: [25.28, 54.687] as [number, number],
      points: [{ id, plugs: [{ plug: "ccs" as const, powerKw: 50, dc: true }] }],
      ...details,
    });
    collector.add(station("1", { card: "yes", customers: true }));
    collector.add(station("2", { card: "reader", customers: true }));
    const sites = collector.finish();
    expect(JSON.parse(sites.json(0))).toMatchObject({ card: "reader", customers: true });
  });

  it("reads Digitraffic's hours", () => {
    // a real, trimmed record (Fintraffic, CC BY 4.0): a day nursery's chargers in Hyvinkää
    const loc = digitrafficLocation({
      geometry: { coordinates: [24.866705, 60.638334] },
      properties: {
        name: "Kenttäkadun päiväkoti",
        openingTimes: {
          twentyFourSeven: false,
          regularHours: [
            "MONDAY",
            "TUESDAY",
            "WEDNESDAY",
            "THURSDAY",
            "FRIDAY",
            "SATURDAY",
            "SUNDAY",
          ].map((weekday) => ({ weekday, periodBegin: "16:00", periodEnd: "07:00" })),
        },
        evses: [
          {
            id: "FI*PLG*E23041",
            capabilities: ["CHIP_CARD_SUPPORT", "RFID_READER"],
            connectors: [{ powerType: "AC_3_PHASE", standard: "IEC_62196_T2" }],
          },
        ],
      },
    });
    expect(ocpiStation(loc, (e) => e.evse_id ?? "", new Map())).toMatchObject({
      card: "reader",
      hours: "Mo-Su 00:00-07:00,16:00-24:00",
    });
  });
});

describe("France's horaires", () => {
  it.each([
    ["Mo-Fr 08:00-12:00,Mo-Fr 14:00-18:00", "Mo-Fr 08:00-12:00,14:00-18:00"],
    ["Mo-Fr 08:00-12:00,14:00-18:00", "Mo-Fr 08:00-12:00,14:00-18:00"],
    ["We,Tu,Mo,Fr,Th,Sa  09:00-20:00,Su  09:00-12:00", "Mo-Sa 09:00-20:00; Su 09:00-12:00"],
    ["Ma 08:30-20:00; Lu 08:30-12:15; Me-Di 08:30-20:00", "Mo 08:30-12:15; Tu-Su 08:30-20:00"],
    ["1: 06:30-22:59, 2: 06:30-22:59", "Mo-Tu 06:30-22:59"],
    ["Mo 8:30-12:00,Tu-Fr14:00-18:00", "Mo 08:30-12:00; Tu-Fr 14:00-18:00"],
    ["Mo-Su 00:00-23:57", undefined],
    ["Mo-Fr 07:00-19:00, Su 00:00-00:00", undefined],
    [" 24/7", undefined],
    ["Mo-Fr 08:00-18:00 sauf jours fériés", undefined],
    ["Selon ouverture du magasin", undefined],
    ["08:00-18:00", undefined],
    ["", undefined],
  ])("reads %j", (text, hours) => {
    expect(frenchHours(text)).toBe(hours);
  });
});

describe("the German register", () => {
  const row = (id: number, rest: string[]) =>
    [
      ...[id, "Stadtwerke", "", "In Betrieb", "", "", "", "", "Am Berg", "1", ""],
      ...["72535", "Heroldstatt", "", "", "48,44", "9,65", "", ...rest, "AC Typ 2 Steckdose", "22"],
    ]
      .map((cell) => `"${cell}"`)
      .join(";");
  const weekdays = "Montag; Dienstag; Mittwoch; Donnerstag; Freitag";
  const shop = [
    "Nur für Kunden/Besucher",
    "Kreditkarte (NFC);Onlinezahlungsverfahren",
    "Eingeschränkt",
    `${weekdays}; Samstag`,
    `${"08:00-20:00; ".repeat(5)}08:00-14:00`,
  ];

  it("reads who may park, card readers and limited hours", () => {
    expect(parseBnetza(row(1, shop))).toMatchObject([
      { card: "reader", customers: true, hours: "Mo-Fr 08:00-20:00; Sa 08:00-14:00" },
    ]);
  });

  it("doesn't take a website, a charging card or a list that doesn't add up for more", () => {
    const [site] = parseBnetza(
      row(1, [
        "Keine Beschränkung",
        "Onlinezahlungsverfahren;RFID-Karte",
        "Eingeschränkt",
        weekdays,
        "08:00-20:00",
      ]),
    );
    expect(site?.id).toBe("bnetza:1");
    for (const key of ["card", "customers", "hours"]) expect(site).not.toHaveProperty(key);
  });

  it("merges the rows of one site", () => {
    const open = ["Keine Beschränkung", "RFID-Karte", "247", "", ""];
    const [site, ...others] = parseBnetza(`${row(1, shop)}\n${row(2, open)}`);
    expect(others).toEqual([]);
    expect(site?.connectors[0]?.total).toBe(2);
    expect(site?.card).toBe("reader");
    expect(site).not.toHaveProperty("customers");
    expect(site).not.toHaveProperty("hours");
  });
});

describe("NDW's OCPI file", () => {
  const LIDL = {
    card: "yes",
    customers: true,
    hours: "Mo-Sa 07:00-21:00; Su 08:00-20:00",
  };
  const ENECO = "ndw:NL-ENE-8BC17FF3-6B4F-441E-ADD6-2E12066F52C4";
  const file = bytes("dotnl-ocpi-locations.json");
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "owm-ndw-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("is read in pieces, wherever they are cut", () => {
    for (const size of [1, 1000, file.length]) {
      const found = new Map<string, SiteDetails>();
      const parser = new NdwDetailsParser((id, details) => found.set(id, details));
      for (let i = 0; i < file.length; i += size) parser.push(file.subarray(i, i + size));
      parser.end();
      expect(parser.read).toBe(4);
      expect(found.get("ndw:NL-LDL-96434706-7963-4303-9439-1840047e6b08")).toEqual(LIDL);
      expect(found.get(ENECO)).toEqual({ card: "yes" });
      expect(found.has("ndw:NL-TCB-592A2216-A08E-4C93-8523-B7A9D1783F54")).toBe(false);
    }
  });

  it("adds to the sites of the live file, also after a restart", async () => {
    const answers: Record<string, () => Response> = {
      [NDW_OCPI_URL]: () => new Response(new Uint8Array(gzipSync(file))),
    };
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const answer = answers[String(url)];
      return answer?.() ?? new Response(new Uint8Array(gzipSync(bytes("dotnl-locations.geojson"))));
    }) as unknown as typeof fetch;
    const sites = async (details: NdwDetails) => {
      const store = new ChargingStore("test", fetchImpl, dir, details);
      const { FEEDS } = await import("../src/charging/store.ts");
      const ndw = FEEDS.find((f) => f.source === "ndw");
      if (!ndw) throw new Error("no ndw");
      await store.refresh(ndw);
      return new Map(store.inBbox(3, 50, 8, 54).locations.map((l) => [l.id, l]));
    };
    const details = new NdwDetails("test", fetchImpl, dir);
    expect((await sites(details)).get(ENECO)).not.toHaveProperty("card");
    await details.refresh();
    expect((await sites(details)).get(ENECO)).toMatchObject({ card: "yes" });

    const restarted = new NdwDetails("test", fetchImpl, dir);
    expect(restarted.loadCached()).toBe(true);
    expect((await sites(restarted)).get(ENECO)).toMatchObject({ card: "yes" });

    // a file cut off or without anything keeps the last details
    answers[NDW_OCPI_URL] = () => new Response(new Uint8Array(gzipSync(file.subarray(0, 5000))));
    await expect(details.refresh()).rejects.toThrow(/incomplete/);
    answers[NDW_OCPI_URL] = () => new Response(new Uint8Array(gzipSync("[]")));
    await expect(details.refresh()).rejects.toThrow(/nothing in 0/);
    expect((await sites(details)).get(ENECO)).toMatchObject({ card: "yes" });
  });
});
