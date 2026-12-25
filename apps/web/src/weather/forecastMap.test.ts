import { describe, expect, it } from "vitest";
import fixture from "../../../../packages/shared/src/fixtures/forecast-map.json" with {
  type: "json",
};
import type { LngLat } from "../lib/geo.ts";
import {
  arrow,
  type ForecastField,
  type HourValues,
  hourOf,
  readValues,
  valueAt,
  valuesIn,
} from "./forecastMap.ts";

const png = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const bounds = fixture.bounds as HourValues["bounds"];

async function hourWith(field: ForecastField): Promise<HourValues> {
  return {
    field,
    bounds,
    values: await readValues(png(fixture[field])),
    ...(field === "wind" ? { direction: await readValues(png(fixture.direction)) } : {}),
  };
}

describe("the forecast's pictures", () => {
  it("hold their values", async () => {
    const { width, height, indices } = await readValues(png(fixture.temperature));
    expect([width, height, indices.length]).toEqual([16, 12, 192]);
    expect([...indices.slice(0, 3), indices.at(-1)]).toEqual([0, 91, 92, 127]);
  });

  it("are refused when they are another kind of file, or end early", async () => {
    const whole = png(fixture.wind);
    await expect(readValues(new TextEncoder().encode("<html>".repeat(20)))).rejects.toThrow();
    const photo = whole.slice();
    photo[25] = 6;
    await expect(readValues(photo)).rejects.toThrow("not a picture of values");
    await expect(readValues(whole, async () => new Uint8Array(20))).rejects.toThrow("ends early");
  });

  it.each(fixture.inView)("write numbers on a view at zoom $zoom ($field)", async (view) => {
    const found = valuesIn(
      await hourWith(view.field as ForecastField),
      view.view as HourValues["bounds"],
      view.zoom,
    );
    const sorted = (list: Array<{ at: number[] }>) =>
      list
        .map((f) => ({ ...f, at: f.at.map((v) => Number(v.toFixed(5))) }))
        .sort(
          (a, b) =>
            (b.at[1] as number) - (a.at[1] as number) || (a.at[0] as number) - (b.at[0] as number),
        );
    expect(sorted(found)).toEqual(sorted(view.expected));
  });

  it("say the value at a place, or that there is none", async () => {
    for (const { field, at, expected } of fixture.at)
      expect(valueAt(await hourWith(field as ForecastField), at as LngLat) ?? null).toEqual(
        expected,
      );
  });
});

it("keeps the chosen hour when a newer run comes, and starts anew when it has passed", () => {
  const hours = ["12", "15", "18"].map((h) => ({ id: `b-${h}`, time: `2026-12-25T${h}:00:00Z` }));
  expect(hourOf(hours, "2026-12-25T15:00:00Z")?.id).toBe("b-15");
  expect(hourOf(hours, "2026-12-25T09:00:00Z")?.id).toBe("b-12");
  expect(hourOf([], undefined)).toBeUndefined();
});

it("draws an arrow to the north, dark with a white edge", () => {
  const { width, data } = arrow(40);
  const at = (x: number, y: number) => [
    ...data.slice((y * width + x) * 4, (y * width + x) * 4 + 4),
  ];
  expect(at(20, 20)).toEqual([31, 31, 31, 255]);
  expect(at(16, 25)).toEqual([255, 255, 255, 255]);
  expect(at(2, 2)[3]).toBe(0);
  // the head is at the top
  expect(at(14, 12)[0]).toBeLessThan(80);
  expect(at(14, 30)[3]).toBe(0);
});
