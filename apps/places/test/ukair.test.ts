import { expect, it, vi } from "vitest";
import { NationalAir } from "../src/air/national.ts";
import { ukAirTime } from "../src/air/ukair.ts";

// Trimmed UK-AIR shapes, with synthetic mutations. © Crown 2026 copyright Defra via
// uk-air.defra.gov.uk, licenced under the Open Government Licence (OGL).
// https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/
const end = Date.parse("2026-12-28T13:00Z");
const point = [53.34633, -2.844333, "NaN"];
const series = (
  id: string,
  label: string,
  value: number,
  timestamp = end,
  coordinates = point,
) => ({
  uom: "ug.m-3",
  parameters: { phenomenon: { id } },
  station: { properties: { label }, geometry: { type: "Point", coordinates } },
  lastValue: { timestamp, value },
});

it("groups only located UK series for one hour, with Defra credit and the shared hourly scale", async () => {
  const nitrogen = "Liverpool Speke-Nitrogen dioxide (air)";
  const ozone = "Liverpool Speke-Ozone (air)";
  const rows: Record<string, unknown[]> = {
    "8": [
      series("8", nitrogen, 99, end - 3600_000),
      series("8", nitrogen, 31.12),
      series("8", "Other-Nitrogen dioxide (air)", 8),
      series("8", "Swapped-Nitrogen dioxide (air)", 5, end, [-2, 53]),
    ],
    "7": [
      series("7", "Other-Ozone (air)", 12, end, [53.34634, -2.844333]),
      series("7", ozone, -99),
      series("7", ozone, 241, end + 3600_000),
      { ...series("7", ozone, 245), uom: "mg.m-3" },
      series("8", ozone, 250),
      series("7", ozone, 64.66),
    ],
    "5": [
      series(
        "5",
        "Liverpool Speke-Particulate matter less than 10 micro m (aerosol)",
        41,
        end - 3600_000,
      ),
    ],
    "6001": [
      series(
        "6001",
        "Liverpool Speke-Particulate matter less than 2.5 micro m (aerosol)",
        34,
        end,
        [],
      ),
    ],
  };
  let clock = end + 1800_000;
  const request = vi.fn<typeof fetch>(async (url) => {
    const query = new URL(String(url)).searchParams;
    expect(query.get("expanded")).toBe("true");
    return Response.json(rows[query.get("phenomenon") ?? ""]);
  });
  const network = new NationalAir({ recent: () => [] }, "test", request, () => clock);
  await network.refresh("GB");
  expect(request).toHaveBeenCalledTimes(4);
  expect(network.recent()).toMatchObject([
    {
      id: "air-gb:Liverpool Speke",
      lon: -2.844333,
      lat: 53.34633,
      provisional: true,
      measuredAt: "2026-12-28T13:00:00.000Z",
      source: expect.stringContaining("© Crown 2026 copyright Defra via uk-air.defra.gov.uk"),
      license: "OGL 3.0",
      index: 2,
      components: [
        { code: "O3", value: 64.7, unit: "µg/m³" },
        { code: "NO2", value: 31.1, unit: "µg/m³" },
      ],
    },
  ]);
  clock = end + 4 * 3600_000;
  expect(network.at(-2.844333, 53.48)?.station).toBe("Liverpool Speke");
  expect(network.at(-2.844333, 53.482)).toBeUndefined();
  clock++;
  expect(network.at(-2.844333, 53.34633)).toBeUndefined();
  expect(network.recent()).toEqual([]);
});

it("recovers GMT hour ends and skips the timestamp shared by two spring readings", () => {
  const hour = (date: string) => ukAirTime(Date.parse(`2026-${date}:00Z`));
  expect(hour("02-14T01")).toBe(Date.parse("2026-02-14T01:00Z"));
  expect(hour("03-29T01")).toBeNaN();
  expect(hour("03-29T02")).toBe(Date.parse("2026-03-29T03:00Z"));
  expect(hour("07-14T00")).toBe(Date.parse("2026-07-14T01:00Z"));
  expect(hour("10-24T23")).toBe(Date.parse("2026-10-25T00:00Z"));
  expect(hour("10-25T01")).toBe(Date.parse("2026-10-25T01:00Z"));
});
