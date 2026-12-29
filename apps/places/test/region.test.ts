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
  countries: ["de", "fr", "az"],
  bounds: [-5.2, 40, 50.6, 55.1],
  roadLimitM: 2_600_000,
};
const baku = { lat: 40.4, lon: 49.9, text: "The entrance is on the other side." };

describe("the region from the tiles' region.json", () => {
  it("is the one the service was built with until there is a file, then the file's", () => {
    const file = join(dir, "region.json");
    const log = vi.fn();
    watchRegion(file, log);
    expect(Object.values(region())).toEqual([...BUILT_IN_REGION.bounds]);
    expect(validateNote(baku)).toBe("outside the region");
    expect(inRegion(12, 2615, 1544)).toBe(false);

    writeFileSync(file, JSON.stringify(more));
    vi.advanceTimersByTime(600_000);
    expect(Object.values(region())).toEqual(more.bounds);
    expect(validateNote(baku)).toMatchObject({ lat: 40.4 });
    expect(inRegion(12, 2615, 1544)).toBe(true);
    expect(log).toHaveBeenCalledTimes(1);

    // half a file: what we know stays
    writeFileSync(file, '{"format":1');
    vi.advanceTimersByTime(600_000);
    expect(Object.values(region())).toEqual(more.bounds);
  });

  it("has the islands without the sea and the countries between them and the rest", () => {
    const at = (lat: number, lon: number) => validateNote({ lat, lon, text: baku.text });
    expect(at(28.47, -16.25)).toMatchObject({ lat: 28.47 }); // Santa Cruz de Tenerife
    expect(at(33.59, -7.62)).toBe("outside the region"); // Casablanca
    const file = join(dir, "region.json");
    // (a server's data from before the islands)
    writeFileSync(file, JSON.stringify({ ...BUILT_IN_REGION, islands: undefined }));
    watchRegion(file, () => {});
    expect(at(28.47, -16.25)).toBe("outside the region");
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
    setRegion({ ...BUILT_IN_REGION, bounds: [-5.2, 40, 50.6, 55.1] });
    // "no reviews" would be wrong before we have asked for Azerbaijan's
    expect(mirror.covers(baku.lat, baku.lon)).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mirror.covers(baku.lat, baku.lon)).toBe(true);
    expect(boxes).toEqual([small, box()]);
  });
});
