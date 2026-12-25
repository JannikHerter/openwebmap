import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GribError, type GribField, readGrib } from "../src/weather/grib.ts";

/**
 * DWD's files (CC BY 4.0) of the run of 2026-12-25 12:00, cut to their first cells: the values
 * expected here are ecCodes' for the same files.
 */
const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, "fixtures/icon-eu", `${name}.grib2`));
const at = (f: GribField, cell: number) => f.base + (f.packed[cell] as number) * f.step;
const mean = (f: GribField) =>
  f.packed.reduce((sum, _, cell) => sum + at(f, cell), 0) / f.packed.length;

describe("readGrib", () => {
  it("reads a temperature field, its run and its hour", () => {
    const t = readGrib(fixture("T_2M"));
    expect(t.parameter).toBe("0.0.0");
    expect(new Date(t.run).toISOString()).toBe("2026-12-25T12:00:00.000Z");
    expect(t.aheadMinutes).toBe(24 * 60);
    expect(t.packed).toHaveLength(8192);
    expect([0, 1, 4095, 4096, 8191].map((c) => at(t, c))).toEqual([
      276.8438415527344, 276.8262634277344, 289.1260681152344, 289.1309509277344, 292.5918884277344,
    ]);
    expect(mean(t)).toBeCloseTo(280.7277157306671, 9);
  });

  it("reads negative values, and the coordinates of the same grid", () => {
    const [u, lon] = [readGrib(fixture("U_10M")), readGrib(fixture("CLON"))];
    expect(at(u, 8191)).toBeCloseTo(-0.9487810134887695, 12);
    expect(at(lon, 0)).toBeCloseTo(36.095808029174805, 12);
    expect(lon.grid).toBe(u.grid);
  });

  it("reads the short ways to write long stretches of the same value (snow)", () => {
    const snow = readGrib(fixture("SNOW_GSP"));
    expect(snow.packed).toHaveLength(40_000);
    expect([0, 4096, 39_999].map((c) => at(snow, c))).toEqual([0, 0, 1.908203125]);
    expect(mean(snow)).toBeCloseTo(0.72360439453125, 9);
  });

  it("refuses what isn't a whole file, and what it can't read", () => {
    const whole = fixture("T_2M");
    expect(() => readGrib(whole.subarray(0, 9000))).toThrow(GribError);
    expect(() => readGrib(Buffer.from("<html>502 Bad Gateway</html>"))).toThrow(GribError);
    const changed = (find: string, offset: number, value: number) => {
      const copy = Buffer.from(whole);
      copy[copy.indexOf(Buffer.from(find, "hex")) + offset] = value;
      return copy;
    };
    // another packing (simple, 5.0), then a stream that ends early for the cells it promises
    expect(() => readGrib(changed("002a437f", 1, 0))).toThrow("not packed with CCSDS");
    const more = Buffer.from(whole);
    for (const section of ["0000002303", "0000001905"]) {
      const start = more.indexOf(Buffer.from(section, "hex"));
      more.writeUInt32BE(100_000, start + (section.endsWith("3") ? 6 : 5));
    }
    expect(() => readGrib(more)).toThrow("data ends early");
  });
});
