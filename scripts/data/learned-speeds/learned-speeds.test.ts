import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

/** The file the routing build reads stops the build when it is damaged (learned_speeds.h): better here. */
test("the learned speeds are what the routing build expects", () => {
  const file = readFileSync(new URL("../valhalla-build/learned-speeds.bin", import.meta.url));
  expect(file.toString("latin1", 0, 8)).toBe("OWMSPD1\0");
  const count = file.readUInt32LE(8);
  expect(count).toBeGreaterThan(100_000);
  expect(file.length).toBe(12 + 6 * count);
  let last = 0;
  let unsorted = 0;
  let odd = 0;
  for (let i = 0; i < count; i++) {
    const way = file.readUInt32LE(12 + 4 * i);
    if (way <= last) unsorted++;
    last = way;
    const speeds = [file[12 + 4 * count + i] ?? 0, file[12 + 5 * count + i] ?? 0];
    // 0: that direction isn't known, or nobody may drive there
    if (speeds.every((kph) => kph === 0) || speeds.some((kph) => kph > 130 || (kph > 0 && kph < 8)))
      odd++;
  }
  expect({ unsorted, odd }).toEqual({ unsorted: 0, odd: 0 });
});
