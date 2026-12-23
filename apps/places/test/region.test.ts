import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILT_IN_REGION } from "@openwebmap/shared/served-region";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateNote } from "../src/notes.ts";
import { region, regionWithMargin, setRegion, watchRegion } from "../src/region.ts";
import { ReviewMirror } from "../src/reviews.ts";
import { inRegion } from "../src/street-tiles.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-region-"));
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  setRegion(BUILT_IN_REGION);
  rmSync(dir, { recursive: true, force: true });
});

const more = {
  format: 1,
  version: "20270101",
  countries: ["de", "fr", "es"],
  bounds: [-9.4, 35.9, 15.1, 55.1],
  roadLimitM: 2_600_000,
};
const madrid = { lat: 40.4168, lon: -3.7038, text: "The entrance is on the other side." };

describe("the region from the tiles' region.json", () => {
  it("is the one the service was built with until there is a file, then the file's", () => {
    const file = join(dir, "region.json");
    const log = vi.fn();
    watchRegion(file, log);
    expect(Object.values(region())).toEqual([...BUILT_IN_REGION.bounds]);
    expect(validateNote(madrid)).toBe("outside the region");
    expect(inRegion(12, 2005, 1543)).toBe(false);

    writeFileSync(file, JSON.stringify(more));
    vi.advanceTimersByTime(600_000);
    expect(Object.values(region())).toEqual(more.bounds);
    expect(validateNote(madrid)).toMatchObject({ lat: 40.4168 });
    expect(inRegion(12, 2005, 1543)).toBe(true);
    expect(log).toHaveBeenCalledTimes(1);

    // half a file: what we know stays
    writeFileSync(file, '{"format":1');
    vi.advanceTimersByTime(600_000);
    expect(Object.values(region())).toEqual(more.bounds);
  });

  it("loads the reviews of a region that has grown, and says so only then", async () => {
    const boxes: (string | null)[] = [];
    const mirror = new ReviewMirror("test", async (url) => {
      boxes.push(new URL(url).searchParams.get("bbox"));
      return { reviews: [] };
    });
    const box = () => Object.values(regionWithMargin(0.2)).join(",");
    const small = box();
    mirror.start(() => {}, 60);
    await vi.advanceTimersByTimeAsync(0);
    setRegion({ ...BUILT_IN_REGION, bounds: [-9.4, 35.9, 15.1, 55.1] });
    // "no reviews" would be wrong before we have asked for Spain's
    expect(mirror.covers(madrid.lat, madrid.lon)).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mirror.covers(madrid.lat, madrid.lon)).toBe(true);
    expect(boxes).toEqual([small, box()]);
  });
});
