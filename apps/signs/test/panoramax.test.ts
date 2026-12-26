import { describe, expect, it } from "vitest";
import { type DumpRow, photoFromDump } from "../src/panoramax.ts";

const outline = (x0: number, y0: number, x1: number, y1: number) =>
  JSON.stringify({
    type: "Polygon",
    coordinates: [
      [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
        [x0, y0],
      ],
    ],
  });
const tag = (value: string, on: string | null, line = outline(10, 20, 40, 50)) => ({
  key: "osm|traffic_sign",
  value,
  on,
  outline: line,
});
const row = (over: Partial<DumpRow> = {}): DumpRow => ({
  id: "13d343d9-2d02-43de-b53e-df6da0f10079",
  collection: "06c75d2c-6b51-4cdd-bb67-05dcbb5a128d",
  lon: 6.13,
  lat: 49.6,
  datetime: "2026-04-15 08:30:01.5",
  license: "CC-BY-SA-4.0",
  author: "geonerd97",
  instance: "osm-fr",
  azimuth: 0,
  field_of_view: 92,
  size: [4000, 3000],
  tags: [tag("maxspeed", "a"), tag("FR:B14[30]", "a")],
  ...over,
});

describe("photoFromDump", () => {
  it("takes the country's code of a box that has several values", () => {
    expect(photoFromDump(row())).toMatchObject({
      run: "06c75d2c-6b51-4cdd-bb67-05dcbb5a128d",
      takenAt: "2026-04-15T08:30:01.500Z",
      credit: "geonerd97 (CC BY-SA 4.0)",
      azimuth: 0,
      signs: [{ code: "FR:B14[30]", box: [10, 20, 40, 50] }],
    });
  });

  it("names the server where nobody is named, and the licence as people know it", () => {
    const photo = photoFromDump(row({ author: null, instance: "ign", license: "etalab-2.0" }));
    expect(photo?.credit).toBe("ign (Licence Ouverte 2.0)");
  });

  it("keeps two boxes with the same sign apart", () => {
    const photo = photoFromDump(
      row({ tags: [tag("FR:B1", "a"), tag("FR:B1", "b", outline(90, 20, 99, 30))] }),
    );
    expect(photo?.signs).toHaveLength(2);
  });

  it.each([
    ["a licence that forbids commercial use", { license: "CC-BY-NC-SA-4.0" }],
    ["no licence", { license: null }],
    ["no direction", { azimuth: null }],
    ["no field of view", { field_of_view: null }],
    ["no size", { size: null }],
    ["no date", { datetime: null }],
    ["only an unread sign", { tags: [tag("yes", "a")] }],
    ["a tag of the whole photo", { tags: [tag("FR:B1", null)] }],
    ["a broken outline", { tags: [tag("FR:B1", "a", "{")] }],
  ])("skips a photo with %s", (_, over) => {
    expect(photoFromDump(row(over as Partial<DumpRow>))).toBeUndefined();
  });
});
