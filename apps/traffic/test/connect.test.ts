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
  expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(ATTEMPT_MS);
});
