import type { Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { describe, expect, it } from "vitest";
import { type PlacedSign, placeSigns } from "../src/place.ts";
import { type Photo, sightings } from "../src/sightings.ts";

const RAD = Math.PI / 180;
const M_PER_DEG = 111_195;
const ORIGIN: Position = [9.47, 48.15];
const at = (east: number, north: number): Position => [
  ORIGIN[0] + east / (M_PER_DEG * Math.cos(ORIGIN[1] * RAD)),
  ORIGIN[1] + north / M_PER_DEG,
];

/** What a camera at `from` sees of a round sign at `sign` that looks towards `facing`. */
function photo(
  id: string,
  from: [number, number],
  sign: { at: [number, number]; facing: number; code?: string; sizeM?: number },
  camera: { azimuth: number; fieldOfView: number; run?: string },
): Photo {
  const width = camera.fieldOfView === 360 ? 8000 : 4000;
  const height = camera.fieldOfView === 360 ? 4000 : 3000;
  const dx = sign.at[0] - from[0];
  const dy = sign.at[1] - from[1];
  const distance = Math.hypot(dx, dy);
  const side = ((Math.atan2(dx, dy) / RAD - camera.azimuth + 540) % 360) - 180;
  const angular = (sign.sizeM ?? 0.6) / distance;
  const narrow = Math.max(Math.abs(Math.cos(Math.atan2(-dx, -dy) - sign.facing * RAD)), 0.05);
  let x: number;
  let w: number;
  let h: number;
  if (camera.fieldOfView === 360) {
    const perPixel = (2 * Math.PI) / width;
    x = width / 2 + (side * RAD) / perPixel;
    h = angular / perPixel;
    w = h * narrow;
  } else {
    const focal = width / 2 / Math.tan((camera.fieldOfView * RAD) / 2);
    x = width / 2 + focal * Math.tan(side * RAD);
    h = (angular * focal) / Math.cos(side * RAD);
    w = ((angular * focal) / Math.cos(side * RAD) ** 2) * narrow;
  }
  return {
    id,
    run: camera.run ?? "run",
    credit: "",
    lngLat: at(...from),
    takenAt: "2026-05-01T10:00:00.000Z",
    azimuth: camera.azimuth,
    fieldOfView: camera.fieldOfView,
    width,
    height,
    signs: [
      { code: sign.code ?? "FR:B14[30]", box: [x - w / 2, 1000 - h / 2, x + w / 2, 1000 + h / 2] },
    ],
  };
}

const place = (photos: Photo[]) => placeSigns(photos.flatMap(sightings));
const only = (photos: Photo[]): PlacedSign => {
  const [sign, ...others] = place(photos);
  if (!sign || others.length) throw new Error(`${others.length + 1} signs instead of one`);
  return sign;
};
const northbound = { azimuth: 0, fieldOfView: 80 };

describe("placeSigns", () => {
  it("finds where a sign stands and where it looks, from a drive past it", () => {
    const sign = { at: [4, 40] as [number, number], facing: 180 };
    const photos = [0, 8, 16, 24].map((y, i) => photo(`p${i}`, [0, y], sign, northbound));
    const placed = only(photos);
    expect(distanceM(placed.lngLat, at(4, 40))).toBeLessThan(0.5);
    expect(Math.abs(placed.facing - 180)).toBeLessThanOrEqual(15);
    expect(placed.sizeM).toBeCloseTo(0.6, 1);
    expect(placed.photos).toBe(4);
    expect(placed.seen[0]?.sighting.photo).toBe("p3");
  });

  it("reads the same place from a panorama and from a flat photo", () => {
    const sign = { at: [5, 30] as [number, number], facing: 180 };
    const flat = only([0, 10, 18].map((y, i) => photo(`f${i}`, [0, y], sign, northbound)));
    const round = only(
      [0, 10, 18].map((y, i) => photo(`r${i}`, [0, y], sign, { azimuth: 250, fieldOfView: 360 })),
    );
    expect(distanceM(flat.lngLat, round.lngLat)).toBeLessThan(0.5);
  });

  it("keeps two signs apart that stand on both sides of the road", () => {
    const left = { at: [-5, 40] as [number, number], facing: 180 };
    const right = { at: [5, 40] as [number, number], facing: 180 };
    const photos = [5, 15, 25].flatMap((y, i) => [
      photo(`l${i}`, [0, y], left, northbound),
      photo(`r${i}`, [0, y], right, northbound),
    ]);
    expect(place(photos)).toHaveLength(2);
  });

  it("does not mix signs of different values", () => {
    const thirty = { at: [4, 40] as [number, number], facing: 180 };
    const fifty = { ...thirty, code: "FR:B14[50]" };
    const placed = place([
      photo("a", [0, 10], thirty, northbound),
      photo("b", [0, 25], fifty, northbound),
    ]);
    expect(placed).toEqual([]);
  });

  it("places nothing from one spot: there is no crossing", () => {
    const sign = { at: [4, 30] as [number, number], facing: 180 };
    expect(place([photo("a", [0, 0], sign, northbound)])).toEqual([]);
  });

  it("throws no line away for a camera that was some metres off", () => {
    const sign = { at: [4, 40] as [number, number], facing: 180 };
    const photos = [0, 8, 16, 24].map((y, i) => photo(`p${i}`, [0, y], sign, northbound));
    const shifted = photos.map((p) => ({
      ...p,
      lngLat: [p.lngLat[0] + 4e-5, p.lngLat[1]] as Position,
    }));
    const placed = only(shifted);
    // the whole run is off by 3 m, and so is the sign
    expect(distanceM(placed.lngLat, at(7, 40))).toBeLessThan(0.7);
  });
});

describe("sightings", () => {
  it("skips a photo that doesn't say where it looked", () => {
    const p = photo("a", [0, 0], { at: [0, 10], facing: 180 }, northbound);
    expect(sightings({ ...p, azimuth: Number.NaN })).toEqual([]);
    expect(sightings({ ...p, fieldOfView: 0 })).toEqual([]);
  });
});

describe("sightings", () => {
  const limit = {
    code: "FR:B14[30]",
    box: [100, 200, 140, 240] as [number, number, number, number],
  };
  const seen = (code: string, box: [number, number, number, number]) =>
    sightings({
      ...photo("a", [0, 0], { at: [0, 20], facing: 180 }, { azimuth: 0, fieldOfView: 92 }),
      signs: [limit, { code, box }],
    })[0]?.roadworks;

  it.each([
    ["right above it", "FR:AK5", [95, 150, 145, 195], true],
    ["above it, the boxes overlapping a little", "NL:J16", [95, 160, 145, 210], true],
    ["on another post", "FR:AK5", [160, 150, 210, 195], false],
    ["far above it", "FR:AK5", [95, 100, 145, 145], false],
    ["below it", "FR:AK5", [95, 245, 145, 290], false],
    ["and of another kind", "FR:A13a", [95, 150, 145, 195], false],
  ] as const)("knows a limit at roadworks by the sign: %s", (_, code, box, roadworks) => {
    expect(seen(code, [...box])).toBe(roadworks);
  });
});
