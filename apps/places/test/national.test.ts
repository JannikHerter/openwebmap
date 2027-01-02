import { BUILT_IN_REGION } from "@openwebmap/shared/served-region";
import { afterEach, describe, expect, it, vi } from "vitest";
import { frenchPoints } from "../../../scripts/data/air-france.ts";
import { bosnia, serbia } from "../src/air/balkans.ts";
import { france } from "../src/air/france.ts";
import { NationalAir, NETWORKS } from "../src/air/national.ts";
import { czechia, emiliaRomagna, madrid, slovenia } from "../src/air/networks.ts";
import { finland, norway, sweden } from "../src/air/nordic.ts";
import { type Add, localHour, observations } from "../src/air/observations.ts";
import { setRegion } from "../src/region.ts";
import { createApp } from "../src/server.ts";

const now = Date.parse("2026-12-27T09:19Z");
const parse = (country: string, read: (add: Add) => void | Promise<void>) => {
  const n = NETWORKS.find((s) => s.country === country);
  if (!n) throw new Error(country);
  return observations(`air-${country.toLowerCase()}`, n.publisher, n.license, n.bounds, now, read);
};

// Trimmed examples of the publishers' wire formats, with synthetic mutations.
const no = {
  eoi: "NO0059A",
  station: "Danmarks plass",
  latitude: 60.37408,
  longitude: 5.34042,
  component: "NO2",
  unit: "µg/m³",
  isValid: true,
  value: 8.06,
  timestep: 3600,
  fromTime: "2026-12-27T08:00:00+01:00",
  toTime: "2026-12-27T09:00:00+01:00",
};

describe("hourly network readings", () => {
  it("uses explicit offsets, checks validity, coordinates, interval and units and keeps one hour per station", async () => {
    const older = {
      ...no,
      component: "PM10",
      fromTime: "2026-12-27T06:00:00Z",
      toTime: "2026-12-27T07:00:00Z",
    };
    const changes = [
      { timestep: 600 },
      { isValid: false },
      { unit: "mg/m³" },
      { latitude: 51 },
      { eoi: "" },
      { value: -1 },
      { value: null },
      { fromTime: no.toTime },
      { fromTime: "2026-12-27T10:00:00Z", toTime: "2026-12-27T11:00:00Z" },
    ];
    const s = await parse("NO", (add) =>
      norway(
        JSON.stringify([...changes.map((x) => ({ ...no, value: 99, ...x })), older, no, no, older]),
        add,
      ),
    );
    expect(s).toMatchObject([
      {
        id: "air-no:NO0059A",
        measuredAt: "2026-12-27T08:00:00.000Z",
        components: [{ code: "NO2", value: 8.1 }],
        provisional: true,
      },
    ]);
  });

  it("uses the hour ending in Ljubljana, skips detection limits and ambiguous local hours", async () => {
    const xml =
      '<arsopodatki verzija="1.5"><postaja sifra="E420" wgs84_dolzina="14.85" wgs84_sirina="45.56"><merilno_mesto>Iskrba</merilno_mesto><datum_od>2026-12-27 08:00</datum_od><datum_do>2026-12-27 09:00</datum_do><pm10>2</pm10><no2>&lt;1</no2><pm2.5>&lt;2</pm2.5><o3/></postaja></arsopodatki>';
    expect(await parse("SI", (add) => slovenia(xml, add))).toMatchObject([
      { measuredAt: "2026-12-27T08:00:00.000Z", components: [{ code: "PM10", value: 2 }] },
    ]);
    const hour = localHour("Europe/Ljubljana");
    expect(hour("2026-07-01 24:00")).toBe(Date.parse("2026-07-01T22:00Z"));
    expect(hour("2026-03-29 02:00")).toBeNaN();
    expect(hour("2026-10-25 02:00")).toBeNaN();
  });

  it("joins FMI by position and field order, dropping NaN without shifting the next tuple", async () => {
    const xml = `<gml:Point gml:id="point-100662" srsName="http://www.opengis.net/def/crs/EPSG/0/4258"><gml:name>Kallio</gml:name><gml:pos>60.18739 24.95060</gml:pos></gml:Point>
      <gmlcov:MultiPointCoverage><gmlcov:SimpleMultiPoint srsName="http://xml.fmi.fi/gml/crs/compoundCRS.php?crs=4258&amp;time=unixtime" srsDimension="3">
      <gmlcov:positions>65 25 1798358400 60.18739 24.95060 1798358400</gmlcov:positions></gmlcov:SimpleMultiPoint>
      <gml:doubleOrNilReasonTupleList>12 55 5 NaN 40 2.4</gml:doubleOrNilReasonTupleList>
      <swe:field name="NO2_PT1H_avg"/><swe:field name="AQINDEX_PT1H_avg"/><swe:field name="PM25_PT1H_avg"/></gmlcov:MultiPointCoverage>`;
    expect(await parse("FI", (add) => finland(xml, add))).toMatchObject([
      { id: "air-fi:100662", lat: 60.18739, components: [{ code: "PM2.5", value: 2.4 }] },
    ]);
    await expect(parse("FI", (add) => finland(xml.replace("NaN ", ""), add))).rejects.toThrow(
      /dimensions/,
    );
  });

  it("joins only authorized hourly Czech registrations and excludes substituted concentrations", async () => {
    const m = {
      IdRegistration: 12,
      ComponentCode: "PM2_5",
      IsAuthorized: "Ano",
      HasRealTimeData: "Ano",
      UnitAsASCII: "ug/m^3",
      Interval: "1h",
      DateFrom: "2025-01-01T00:00:00Z",
      DateTo: null,
    };
    const metadata = {
      data: {
        Localities: [
          {
            Active: true,
            Name: "Praha",
            LocalityCode: "ARIE",
            Localization: { LonAsNumber: 14.44, LatAsNumber: 50.08 },
            MeasuringPrograms: [
              { Measurements: [m, { ...m, IdRegistration: 13, Interval: "24h" }] },
            ],
          },
        ],
      },
    };
    const csv =
      "idRegistration, startTime, idValueType, value\n13, 2026-12-27T08:00:00Z, 8, 41\n12, 2026-12-27T08:00:00Z, 10, 0.1\n12, 2026-12-27T07:00:00Z, 8, 3.2";
    expect(await parse("CZ", (add) => czechia(JSON.stringify(metadata), csv, add))).toMatchObject([
      { measuredAt: "2026-12-27T08:00:00.000Z", components: [{ code: "PM2.5", value: 3.2 }] },
    ]);
  });

  it("reads only valid Madrid hour columns at a known sampling site", async () => {
    const columns = Array.from({ length: 24 }, (_, i) => String(i + 1).padStart(2, "0"))
      .map((h) => `H${h};V${h}`)
      .join(";");
    const csv =
      "PROVINCIA;MUNICIPIO;ESTACION;MAGNITUD;PUNTO_MUESTREO;ANO;MES;DIA;" +
      columns +
      "\n28;079;08;8;28079008_8_8;2026;12;27;" +
      "0;N;".repeat(8) +
      "30;V;0;N";
    expect(
      await parse("ES", (add) =>
        madrid("CODIGO;ESTACION;LONGITUD;LATITUD\n28079008;Escuelas;-3.68;40.42", csv, add),
      ),
    ).toMatchObject([
      { measuredAt: "2026-12-27T08:00:00.000Z", components: [{ code: "NO2", value: 30 }] },
    ]);
  });

  it("joins Emilia-Romagna to the fixed register, omitting mobile and daily series", async () => {
    const station = {
      station_id: 1108,
      eu_code: "IT2097A",
      attiva: "SI",
      data_fine: null,
      data_inizio: "2011-06-20",
      geo_point_3d: { lat: 44.14, lon: 10.91 },
    };
    const r = {
      station_id: "1108",
      station_name: "Castelluccio",
      reftime: "2026-12-27T08:00:00+01:00",
      parameter_name: "O3",
      series_name: "O3",
      parameter_unit: "µg/m³",
      validity: "Non validato",
      visibility_code: 2,
      value: 2.81,
    };
    expect(
      await parse("IT", (add) =>
        emiliaRomagna(
          JSON.stringify([station, { ...station, station_id: 1, eu_code: null }]),
          JSON.stringify({
            _items: [
              { ...r, station_id: "1" },
              { ...r, series_name: "PM10", parameter_name: "PM10" },
              r,
            ],
          }),
          add,
        ),
      ),
    ).toMatchObject([{ id: "air-it:IT2097A", components: [{ code: "O3", value: 2.8 }] }]);
  });

  it("groups Swedish hourly series by EoI rather than instrument and omits minute readings", async () => {
    const r = {
      primaryData: "hour",
      uom: "µg/m3",
      lastValue: { timestamp: 1798358400000, value: 3.858 },
      parameters: {
        procedure: { label: "SPP-SE156417_06001_100_100" },
        phenomenon: { id: "6001" },
      },
      station: {
        id: "111",
        properties: { label: "Stockholm" },
        geometry: { type: "Point", coordinates: [18, 59] },
      },
    };
    expect(
      await parse("SE", (add) =>
        sweden(
          JSON.stringify([
            { ...r, primaryData: "minute", lastValue: { timestamp: 1798358400000, value: 22 } },
            r,
            { ...r, station: { ...r.station, id: "112" } },
          ]),
          "6001",
          add,
        ),
      ),
    ).toMatchObject([{ id: "air-se:SE156417", components: [{ value: 3.9 }] }]);
  });

  it("keeps one unambiguous active fixed point per French station and pollutant", () => {
    const header =
      "Broader,ObservedProperty,AssessmentType,OperationalActivityBegin,OperationalActivityEnd,ObservingBegin,ObservingEnd,SRSName,Longitude,Latitude";
    const row =
      "AQ/STA-FR12345,aq/7,assessmenttype/fixed,2021-01-01,,2024-01-01,,urn:ogc:def:crs:EPSG::4326,2.4,48.9";
    const duplicate = row.replace("/7,", "/8,");
    expect(
      frenchPoints(
        [
          header,
          row,
          row,
          duplicate,
          duplicate.replace("2.4,", "3.2,"),
          row.replace("/7,", "/5,").replace("/fixed", "/model"),
          row.replace("FR12345", "FR01234").replace("48.9", "-21.1"),
          row.replace("FR12345", "FR12346").replace("2024-01-01,,", "2024-01-01,2025-01-01,"),
        ].join("\n"),
      ),
    ).toEqual([["FR12345", "O3", 2.4, 48.9, "2024-01-01T00:00:00.000Z"]]);
  });

  it("joins mainland Geod’air by site and pollutant, excluding objective estimates and invalid ozone", async () => {
    const row =
      "2026/12/27 06:00:00;2026/12/27 07:00:00;;;;FR01011;Metz;;O3;;;;mesures fixes;;moyenne horaire brute;;33.71;µg-m3;;;;A;4";
    const text = [
      ";;;;;code site;;;Polluant;;;;;;;;valeur brute;;;;;;validité",
      row.replace("FR01011", "FR00000"),
      row.replace("mesures fixes", "estimation objective").replace("33.71", "99"),
      row.replace(";4", ";-1").replace("33.71", "81"),
      row,
    ].join("\n");
    expect(
      await parse("FR", (add) =>
        france(
          new Response(text, { headers: { "last-modified": "Sun, 27 Dec 2026 08:30:03 GMT" } }),
          add,
        ),
      ),
    ).toMatchObject([
      {
        id: "air-fr:FR01011",
        measuredAt: "2026-12-27T07:00:00.000Z",
        components: [{ code: "O3", value: 33.7 }],
      },
    ]);
  });
  it("uses yesterday's last hours before today's French file exists, even at New Year", async () => {
    const csv =
      ";;;;;code site;;;Polluant;;;;;;;;valeur brute;;;;;;validité\n2026/12/31 22:00:00;2026/12/31 23:00:00;;;;FR01011;Metz;;O3;;;;mesures fixes;;moyenne horaire brute;;33.71;µg-m3;;;;A;4";
    const request = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("2026/FR_E2_2026-12-31.csv")
        ? new Response(csv, { headers: { "last-modified": "Fri, 01 Jan 2027 00:30:03 GMT" } })
        : new Response("", { status: 404 }),
    );
    const national = new NationalAir({ recent: () => [] }, "test", request, () =>
      Date.parse("2027-01-01T01:00Z"),
    );
    await national.refresh("FR");
    expect(request).toHaveBeenCalledTimes(2);
    expect(national.recent()).toMatchObject([
      { source: "LCSQA / Geod’air · 2027-01-01", measuredAt: "2026-12-31T23:00:00.000Z" },
    ]);
  });
});

it("validates the Serbian publication clock against local time, failing closed if UTC labels become accurate", async () => {
  const station = {
    station_id: "48",
    station_name: "Beograd Krnjača",
    station_code: "RS3012A",
    station_type: null,
    end_date: null,
    active: true,
    latitude: 44.86,
    longitude: 20.48,
  };
  const data = [
    {
      station_id: "48",
      parameter_code: "NO2",
      unit: "ug.m-3",
      value: 17.3085,
      time_start_utc: "2026-12-27T08:00:00Z",
      time_end_utc: "2026-12-27T09:00:00Z",
      aggregation_type: "hourly_mean",
      data_status: "preliminary",
    },
  ];
  const sample = (generated_at_utc: string) =>
    parse("RS", (add) =>
      serbia(
        JSON.stringify([
          station,
          {
            ...station,
            station_id: "49",
            station_code: "RS9999A",
            station_name: "Mobilna stanica",
          },
        ]),
        JSON.stringify({
          data: [...data, { ...data[0], station_id: "49" }],
          meta: { count: 2, generated_at_utc },
        }),
        now,
        add,
      ),
    );
  expect(await sample("2026-12-27T10:10:17Z")).toMatchObject([
    {
      id: "air-rs:RS3012A",
      measuredAt: "2026-12-27T08:00:00.000Z",
      components: [{ code: "NO2", value: 17.3 }],
    },
  ]);
  await expect(sample("2026-12-27T09:10:17Z")).rejects.toThrow(/clock/);
});

it("paces FHMZ queries and uses only raw hourly data flagged Valid at fixed sites", async () => {
  const calls: string[] = [];
  const get = async (url: string) => {
    calls.push(url);
    if (url.endsWith("type1"))
      return JSON.stringify({
        data: [
          [7, 379, 0],
          [12, 379, 0],
          [12, 287, 0],
          [12, 499, 0],
          [34, 287, 0],
          [34, 379, 0],
          [34, 379, 4],
          [34, 1, 0],
        ],
      });
    if (url.endsWith("detail/7")) throw new Error("offline");
    if (url.includes("station=12&")) throw new Error("station offline");
    if (url.includes("pollutant=287")) return "{}";
    if (url.endsWith("detail/12"))
      return JSON.stringify({
        id: 12,
        stationId: "STA-BA0012A",
        mobile: false,
        pollutants: [{ id: 379 }, { id: 287 }, { id: 499 }],
      });
    if (url.endsWith("detail/34"))
      return JSON.stringify({
        id: 34,
        stationId: "STA-BA0071A",
        mobile: false,
        name: "Saraj Polje",
        latitude: 43.837,
        longitude: 18.342,
        beginPosition: "2025-01-01",
        pollutants: [{ id: 379 }, { id: 287 }],
      });
    return JSON.stringify([
      { time: "2026-12-27T10:00:00", validity: "Invalid", value: 90 },
      { time: "2026-12-27T09:00:00", validity: "Valid", value: 43.1686 },
    ]);
  };
  expect(
    await parse("BA", (add) =>
      bosnia(get, now, add, async () => {
        calls.push("pace");
      }),
    ),
  ).toMatchObject([
    {
      id: "air-ba:BA0071A",
      measuredAt: "2026-12-27T08:00:00.000Z",
      components: [{ code: "PM2.5", value: 43.2 }],
    },
  ]);
  expect(calls).toEqual([
    expect.stringContaining("type1"),
    "pace",
    expect.stringContaining("detail/7"),
    "pace",
    expect.stringContaining("detail/12"),
    "pace",
    expect.stringContaining("station=12&pollutant=379"),
    "pace",
    expect.stringContaining("station=12&pollutant=287"),
    "pace",
    expect.stringContaining("station=12&pollutant=499"),
    "pace",
    expect.stringContaining("detail/34"),
    "pace",
    expect.stringContaining("station=34&pollutant=287"),
    "pace",
    expect.stringContaining("station=34&pollutant=379&aqdata_type=0"),
  ]);
});

afterEach(() => setRegion(BUILT_IN_REGION));

it("requires client support, replaces an EEA duplicate in both views and keeps a failed refresh only until expiry", async () => {
  let clock = now;
  const [site] = await parse("NO", (add) => norway(JSON.stringify([no]), add));
  if (!site) throw new Error("no test site");
  const fallback = { ...site, id: "eea:NO0059A", source: "EEA" };
  const eea = {
    recent: () => (clock - Date.parse(fallback.measuredAt) <= 4 * 3600_000 ? [fallback] : []),
    at: () => undefined,
  };
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify([no])))
    .mockResolvedValueOnce(new Response("", { status: 206 }));
  const national = new NationalAir(eea, "test", request, () => clock);
  await national.refresh("NO");
  const app = createApp({
    images: {} as never,
    userAgent: "test",
    secret: "s",
    publicPrefix: "",
    eea,
    national,
  });
  const get = async (url: string) => (await app.request(`/v1/air${url}`)).json();
  expect(await get("/stations")).toEqual({ stations: [] });
  expect(await get("/stations?eea=1")).toMatchObject({ stations: [{ source: "EEA" }] });
  expect(await get("/stations?eea=1&national=1")).toMatchObject({
    stations: [{ source: "Miljødirektoratet" }],
  });
  expect(await get("?lat=60.37408&lon=5.34042&eea=1&national=1")).toMatchObject({
    air: { source: "Miljødirektoratet", distanceM: 0 },
  });
  expect(national.at(5.34042, 60.52)).toBeUndefined();
  // A tie with a missing pollutant can give a misleadingly good index.
  fallback.components = [...site.components, { code: "O3", unit: "µg/m³", value: 150 }];
  fallback.index = 3;
  expect(national.at(5.34042, 60.37408)).toMatchObject({ source: "EEA", index: 3 });
  fallback.components = site.components;
  fallback.index = site.index;
  await expect(national.refresh("NO")).rejects.toThrow(/206/);
  expect(national.feeds().find((f) => f.status.country === "NO")?.status.lastError).toContain(
    "206",
  );
  clock = Date.parse("2026-12-27T12:00Z");
  expect(national.recent()[0]?.source).toBe("Miljødirektoratet");
  clock++;
  expect(national.recent()).toEqual([]);
  fallback.measuredAt = "2026-12-27T11:00:00.000Z";
  expect(national.recent()[0]?.source).toBe("EEA");
  setRegion({ ...BUILT_IN_REGION, countries: ["cz"] });
  await national.refresh("NO");
  expect(national.feeds().map((f) => f.status.country)).toEqual(["CZ"]);
  expect(request).toHaveBeenCalledTimes(2);
});

it("takes only DLI's documented stations and components and keeps the combined licence distinct from each station's", async () => {
  const station = {
    name_en: "Nicosia",
    latitude: "35.15192",
    longitude: "33.34792",
    pollutants: {
      date_time: "2026-12-27 09:00:00",
      pollutant_5: { code: "5", value: "26.14" },
      pollutant_7: { code: "7", value: "47.27" },
      pollutant_8: { code: "38", value: "55.2" },
    },
  };
  let clock = now;
  const data = { station_1: station, station_12: station };
  const eea = {
    recent: () => [
      {
        id: "eea:CY0004A",
        name: "Nicosia",
        lat: 35.15194,
        lon: 33.34778,
        measuredAt: new Date(clock - 3600_000).toISOString(),
        components: [],
        source: "EEA",
        license: "CC BY 4.0",
        index: 0,
      },
    ],
  };
  const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data })));
  const national = new NationalAir(eea, "test", request, () => clock);
  await national.refresh("CY");
  const app = createApp({
    images: {} as never,
    userAgent: "test",
    secret: "s",
    publicPrefix: "",
    national,
  });
  const response = await app.request("/v1/air/stations?eea=1&national=1");
  expect(await response.json()).toMatchObject({
    databaseLicense: "CC BY-SA 4.0",
    stations: [
      {
        id: "air-cy:1",
        measuredAt: "2026-12-27T07:00:00.000Z",
        license: "CC BY-SA 4.0",
        components: [
          { code: "PM10", value: 26.1 },
          { code: "O3", value: 47.3 },
        ],
      },
    ],
  });

  // Nicosia Traffic, matched to CY0004A at 07:00 UTC in the July E2a export.
  clock = Date.parse("2026-07-14T07:30Z");
  station.pollutants.date_time = "2026-07-14 10:00:00";
  station.pollutants.pollutant_5.value = "39.95364000";
  station.pollutants.pollutant_7.value = "106.22940000";
  await national.refresh("CY");
  expect(request).toHaveBeenCalledTimes(2);
  expect(national.feeds().some((f) => f.status.country === "CY")).toBe(true);
  expect(national.recent()).toMatchObject([
    {
      id: "air-cy:1",
      measuredAt: "2026-07-14T07:00:00.000Z",
      components: [
        { code: "PM10", value: 40 },
        { code: "O3", value: 106.2 },
      ],
    },
  ]);

  for (const date of ["2026-10-25", "2027-03-28"]) {
    clock = Date.parse(`${date}T02:30Z`);
    station.pollutants.date_time = `${date} 03:00:00`;
    await expect(national.refresh("CY")).rejects.toThrow("no current observations");
    expect(national.recent()).toEqual(eea.recent());
  }
});

it("reads valid Upper Austrian hourly ends, converts mg and ignores half-hour, invalid and unknown data", async () => {
  const request = vi.fn<typeof fetch>(async (url) => {
    if (String(url).endsWith("stationen/json"))
      return Response.json({
        stationen: [
          { code: "S416", langname: "Linz-Neue Welt", geoLaenge: 14.31481, geoBreite: 48.2733 },
        ],
      });
    return new Response(
      [
        ">04S416NO2       01HMW     mg/m3",
        "202612271000130.3",
        ">04S416NO2       01MW1     mg/m3",
        "202612271000130.010329",
        ">04S416O3        01MW1     ug/m3",
        "2026122710001345.94",
        ">04S416PM10kont  01MW1     mg/m3",
        "202612271000120.2",
        ">04S416PM25kont  01MW1     mg/m3",
        "202612271000140.3",
        ">04S417PM10kont  01MW1     mg/m3",
        "202612271000130.2",
      ].join("\r\n"),
    );
  });
  const network = new NationalAir({ recent: () => [] }, "test", request, () => now);
  await network.refresh("AT");
  expect(network.recent()).toMatchObject([
    {
      id: "air-at:AT4S416",
      measuredAt: "2026-12-27T09:00:00.000Z",
      source: "Datenquelle: Land Oberösterreich - data.ooe.gv.at",
      components: [
        { code: "NO2", value: 10.3 },
        { code: "O3", value: 45.9 },
      ],
    },
  ]);
  expect(request.mock.calls[1]?.[0]).toContain(
    "datvon=2026-12-27%2006:00&datbis=2026-12-27%2011:00",
  );
});

it("checks Basel dataset rights, uses the UTC field and replaces only the matching EEA site", async () => {
  const dataset = {
    dataset_id: "100049",
    title: "Luftqualität Station St. Johannplatz",
    publisher: "Amt für Umwelt und Energie",
    license: "CC BY 4.0",
  };
  const request = vi.fn<typeof fetch>(async (url) => {
    if (String(url).includes("datasets?"))
      return Response.json({
        results: [
          dataset,
          { ...dataset, dataset_id: "100050", license: "CC BY-ND 4.0" },
          { ...dataset, dataset_id: "100048", publisher: "Other" },
          { ...dataset, dataset_id: "100051" },
        ],
      });
    return Response.json({
      results: [
        {
          datum_zeit: "2026-12-27T08:00:00+00:00",
          timestamp_text: "2026-12-27 09:00:00",
          geo_point_2d: { lat: 47.56594, lon: 7.58192 },
          no2_stundenmittelwerte_ug_m3: 3.91,
          o3_stundenmittelwerte_ug_m3: 63.676,
          pm10_stundenmittelwerte_ug_m3: null,
        },
      ],
    });
  });
  const station = {
    id: "eea:CH0017A",
    name: "Basel-St-Johann",
    lat: 47.5659,
    lon: 7.58208,
    measuredAt: "2026-12-27T07:00:00.000Z",
    components: [],
    source: "EEA",
    license: "CC BY 4.0",
    index: 0,
  };
  const network = new NationalAir(
    { recent: () => [station, { ...station, id: "eea:CH0029A" }] },
    "test",
    request,
    () => now,
  );
  await network.refresh("CH");
  expect(network.recent()).toMatchObject([
    {
      id: "air-ch:CH0017A",
      name: "St. Johannplatz",
      measuredAt: "2026-12-27T08:00:00.000Z",
      components: [
        { code: "NO2", value: 3.9 },
        { code: "O3", value: 63.7 },
      ],
    },
    { id: "eea:CH0029A" },
  ]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]?.[0]).toContain("/100049/records?");
});
