import { expect, it } from "vitest";
import { testWorkers } from "./test-workers.ts";

const gib = (total: number, free: number, platform: NodeJS.Platform = "linux") =>
  testWorkers({ total: total * 1024 ** 3, free: free * 1024 ** 3, platform });

it("gives a run as many workers as the machine's memory holds", () => {
  expect(gib(15.3, 9)).toBe(4);
  expect(gib(15.3, 5)).toBe(4);
  expect(gib(62, 50)).toBe(17);
});

it("takes fewer when other jobs use the memory, but always one", () => {
  expect(gib(15.3, 4.2)).toBe(3);
  expect(gib(15.3, 3)).toBe(2);
  expect(gib(15.3, 1.9)).toBe(1);
  expect(gib(15.3, 0.2)).toBe(1);
  expect(gib(62, 6)).toBe(5);
});

it("ignores a Mac's free memory, which is low on an idle one too", () => {
  expect(gib(32, 0.3, "darwin")).toBe(9);
});
