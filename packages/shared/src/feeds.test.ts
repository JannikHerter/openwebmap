import { describe, expect, it } from "vitest";
import { Feed } from "./feeds.ts";

const INFO = {
  id: "x",
  name: "X",
  country: "DE",
  publisher: "X",
  license: "CC0",
  attribution: "X",
  homepage: "https://example.org",
  provides: ["parking"],
  pollIntervalS: 300,
};
const T = Date.parse("2026-12-24T12:00:00Z");

describe("Feed", () => {
  it("keeps the last success and its items while the feed fails, and drops the error after", async () => {
    const feed = new Feed(INFO);
    expect(feed.status).toEqual({ ...INFO, itemCount: 0 });
    feed.ok(3, { at: T });
    const down = new Error("fetch failed", { cause: { code: "ECONNREFUSED" } });
    await expect(feed.watch(() => Promise.reject(down))).rejects.toBe(down);
    expect(feed.status).toMatchObject({
      itemCount: 3,
      lastSuccessAt: "2026-12-24T12:00:00.000Z",
      lastError: "fetch failed (ECONNREFUSED)",
    });
    expect(feed.attemptedAt).toBeGreaterThan(T);
    feed.ok(4);
    expect(feed.status).not.toHaveProperty("lastError");
  });

  it("keeps the newest time of the data, never one ahead of our clock", () => {
    const feed = new Feed(INFO);
    feed.ok(1, { at: T, dataAt: T - 60_000 });
    feed.ok(1, { at: T, dataAt: T - 120_000 });
    expect(feed.status.dataAt).toBe("2026-12-24T11:59:00.000Z");
    feed.ok(1, { at: T, dataAt: Number.NaN });
    feed.ok(1, { at: T, dataAt: T + 3600_000 });
    expect(feed.status.dataAt).toBe("2026-12-24T12:00:00.000Z");
  });
});
