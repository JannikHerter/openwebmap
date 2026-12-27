import { readFileSync } from "node:fs";
import { BUILT_IN_REGION } from "@openwebmap/shared/served-region";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eeaSites } from "../../../scripts/data/eea-stations.ts";
import { EeaStore, eeaRequest } from "../src/air/eea.ts";
import { eeaReadings } from "../src/air/eea-readings.ts";
import { EEA_COUNTRIES, type EeaSite } from "../src/air/eea-stations.ts";
import { setRegion } from "../src/region.ts";
import { createApp } from "../src/server.ts";

// EEA Air Quality Download Service, E2a, 27 Dec 2026, CC BY 4.0. Two stations,
// without FkObservationLog, re-encoded as Snappy Parquet (docs/data-sources/weather.md).
const zip = readFileSync(new URL("./fixtures/eea-e2a.zip", import.meta.url));
const now = Date.parse("2026-07-01T10:30:00Z");
const hour = 3600_000;
const site: EeaSite = [
  "LU001",
  "Station",
  6,
  50,
  [
    ["LU/test", "O3", "2020-03-01"],
    ["LU/second", "NO2", "2020-03-01"],
  ],
];
const reading = {
  Samplingpoint: "LU/test",
  Pollutant: 7,
  Value: 61.23,
  Unit: "ug.m-3",
  Validity: 1,
  Verification: 3,
  AggType: "hour",
  Start: new Date("2026-07-01T10:00:00Z"),
  End: new Date("2026-07-01T11:00:00Z"),
};

describe("EEA observations", () => {
  it("uses fixed UTC+1 even in July, takes one complete hour per station and one value per pollutant", () => {
    expect(eeaRequest(["LU"], now)).toMatchObject({
      dataset: 1,
      countries: ["LU"],
      aggregationType: "hour",
      dateTimeStart: "2026-07-01T06:00:00.000Z",
      dateTimeEnd: "2026-07-01T11:00:00.000Z",
    });
    const other = {
      ...reading,
      Samplingpoint: "LU/second",
      Pollutant: 8,
      Value: 98,
      Verification: 2,
    };
    const older = { ...other, Start: new Date(+reading.Start - hour), End: reading.Start };
    const stations = eeaReadings([site], [older, reading, reading, older, other], now);
    expect(stations).toMatchObject([
      {
        id: "eea:LU001",
        measuredAt: "2026-07-01T10:00:00.000Z",
        index: 3,
        components: [
          { code: "O3", value: 61.2, unit: "µg/m³" },
          { code: "NO2", value: 98 },
        ],
      },
    ]);
    expect(eeaReadings([site], [older, reading], now)[0]?.components).toHaveLength(1);
    expect(eeaReadings([site], [reading], Date.parse("2026-07-01T14:00:00Z"))).toHaveLength(1);
  });

  it("counts ozone measured with the new cross-section (validity 4) in the index", () => {
    const ozone = { ...reading, Validity: 4 };
    expect(eeaReadings([site], [ozone], now)).toMatchObject([
      { index: 1, components: [{ code: "O3", value: 61.2 }] },
    ]);
  });

  it("rejects unknown, mismatched, invalid, stale, future and partial measurements", () => {
    const bad = [
      { Samplingpoint: "BE/test" },
      { Pollutant: 8 },
      { Validity: -1 },
      { Validity: 2 },
      { Validity: 3 },
      { Validity: 4, Samplingpoint: "LU/second", Pollutant: 8 },
      { Verification: 0 },
      { Value: -9999 },
      { Value: null },
      { Value: NaN },
      { Value: Infinity },
      { Unit: "mg.m-3" },
      { AggType: "day" },
      { Start: reading.End },
      { End: null },
      { Start: new Date(+reading.Start + hour), End: new Date(+reading.End + hour) },
    ];
    expect(
      eeaReadings(
        [site],
        bad.map((x) => ({ ...reading, ...x })),
        now,
      ),
    ).toEqual([]);
    expect(eeaReadings([site], [reading], now + 4 * hour)).toEqual([]);
    expect(
      eeaReadings([["LU001", "Station", 6, 50, [["LU/test", "O3", "2026-07-02"]]]], [reading], now),
    ).toEqual([]);
  });

  it("only keeps dated, fixed, unambiguous station locations inside Europe", () => {
    const header =
      "Year,Air Quality Station EoI Code,Air Quality Station Name,Longitude,Latitude,Sampling Point Id,Air Pollutant,Operational Activity Begin,Operational Activity End,Mobile";
    const row = "2024,LU001,Station,6,50,LU/test,O3,01/03/2020 00:00:00,,0";
    const sites = (...rows: string[]) => eeaSites([header, ...rows].join("\n"));
    expect(sites(row, row)).toEqual([
      ["LU001", "Station", 6, 50, [["LU/test", "O3", "2020-03-01"]]],
    ]);
    expect(sites(row, row.replace(",6,", ",7,"))).toEqual([]);
    expect(sites(row, row.replace("LU001", "LU002"))).toEqual([]);
    expect(
      sites(
        row.replace(",,0", ",01/04/2025,0"),
        row.replace(",,0", ",,1"),
        row.replace("2020", "oops"),
        row.replace(",6,", ",,"),
        row.replace(",50,", ",-20,"),
        row.replace("LU001", "DE001"),
      ),
    ).toEqual([]);
  });
});

afterEach(() => setRegion(BUILT_IN_REGION));

describe("EEA hourly poll", () => {
  it("joins real E2a Parquet to the register off the request path, keeps the last good poll only until expiry", async () => {
    let clock = Date.parse("2026-12-27T07:54:32Z");
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new Uint8Array(zip)))
      .mockResolvedValueOnce(new Response("", { status: 206 }))
      .mockResolvedValueOnce(new Response("not a zip"))
      .mockResolvedValueOnce(new Response("", { headers: { "content-length": "9000000" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array(zip)));
    const store = new EeaStore("test", request, () => clock);
    await store.refresh();
    const body = JSON.parse(String(request.mock.calls[0]?.[1]?.body));
    expect(body.countries).toEqual(EEA_COUNTRIES.map((c) => c.toUpperCase()));
    expect(body.countries).not.toContain("DE");
    expect(body.countries).not.toContain("BE");
    expect(store.feeds()[0]?.status).toMatchObject({
      itemCount: 1,
      dataAt: "2026-12-27T06:00:00.000Z",
    });
    const app = createApp({
      images: {} as never,
      userAgent: "test",
      secret: "s",
      publicPrefix: "",
      eea: store,
    });
    const near = "/v1/air?lat=49.50504&lon=5.97694";
    expect(await (await app.request(near)).json()).toEqual({});
    expect(await (await app.request("/v1/air/stations")).json()).toEqual({ stations: [] });
    expect(await (await app.request(`${near}&eea=1`)).json()).toMatchObject({
      air: {
        station: "Esch/Alzette",
        distanceM: 0,
        index: 1,
        source: "EEA",
        provisional: true,
        license: "CC BY 4.0",
      },
    });
    expect(await (await app.request("/v1/air/stations?eea=1")).json()).toMatchObject({
      stations: [
        {
          id: "eea:LU0102A",
          measuredAt: "2026-12-27T06:00:00.000Z",
          components: expect.arrayContaining([{ code: "PM2.5", value: 3.3, unit: "µg/m³" }]),
        },
      ],
    });
    expect(store.at(5, 50)).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
    for (const error of [/206/, /zip/, /large/]) {
      await expect(store.refresh()).rejects.toThrow(error);
      expect(store.feeds()[0]?.status.lastError).toMatch(error);
      expect(store.recent()).toHaveLength(1);
    }
    clock = Date.parse("2026-12-27T10:00:00.001Z");
    expect(store.recent()).toEqual([]);
    expect(store.at(5.97694, 49.50504)).toBeUndefined();
    await expect(store.refresh()).rejects.toThrow(/no current/);
  }, 60_000);

  it("does not ask for all countries on a server with no EEA coverage", async () => {
    setRegion({ ...BUILT_IN_REGION, countries: ["be", "de", "gb"] });
    const request = vi.fn<typeof fetch>();
    const store = new EeaStore("test", request);
    await store.refresh();
    expect(request).not.toHaveBeenCalled();
    expect(store.feeds()).toEqual([]);
  });
});
