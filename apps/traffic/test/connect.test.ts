import {
  getDefaultAutoSelectFamilyAttemptTimeout,
  setDefaultAutoSelectFamilyAttemptTimeout,
} from "node:net";
import { expect, it, onTestFinished } from "vitest";
import { ATTEMPT_MS, waitForSlowHosts } from "../src/connect.ts";

it("gives every address of a host longer than Node's 250 ms to connect", () => {
  const before = getDefaultAutoSelectFamilyAttemptTimeout();
  onTestFinished(() => setDefaultAutoSelectFamilyAttemptTimeout(before));
  waitForSlowHosts();
  // enough for gencat.cat's 1.4 s, and a second address still fits into undici's 10 s
  expect(ATTEMPT_MS).toBeGreaterThan(1400);
  expect(ATTEMPT_MS).toBeLessThan(5000);
  expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(ATTEMPT_MS);
});
