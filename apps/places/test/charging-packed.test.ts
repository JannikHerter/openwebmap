import { describe, expect, it, vi } from "vitest";
import { PackedLocations } from "../src/charging/packed.ts";
import type { FeedLocation } from "../src/charging/parse.ts";
import { ChargingStore } from "../src/charging/store.ts";

describe("PackedLocations", () => {
  it("gives back each location as it came, whatever its texts contain", () => {
    const texts = [
      'a "quoted" \\ name',
      '","operator":"', // what the texts are shortened by, as a name
      "\u0001\u0002\u0003 control characters",
      "Straße 5, 東京 ⚡",
      "x".repeat(700_000), // three of them reach over the pieces of 1 MB
    ];
    const locations = Array.from({ length: 15 }, (_, i): FeedLocation => {
      const text = texts[i % texts.length] as string;
      return {
        id: `ndw:${i}`,
        lngLat: [5 + i / 100, 52],
        connectors: [
          { plug: "ccs", powerKw: 22.1, dc: true, total: 2, available: 0 },
          { plug: "other", powerKw: 0, dc: false, total: 1, price: { currency: "CHF", kWh: 1 } },
        ],
        source: "ndw",
        operator: text,
        name: text,
        ...(i % 2 ? { evseIds: `DEABC${i},DEABD${i}` } : {}),
      };
    });
    const packed = PackedLocations.of(locations);
    locations.forEach(({ evseIds, ...shown }, i) => {
      expect(JSON.parse(packed.json(i))).toStrictEqual(shown);
      expect(packed.evseIdsOf(i)?.join()).toBe(evseIds);
    });
  });
});

describe("ChargingStore.start", () => {
  it("downloads one feed after the other, and goes on after a failed one", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const open: Array<{ url: string; answer: (r: Response) => void }> = [];
      const slow = ((url: string) =>
        new Promise<Response>((answer) => open.push({ url, answer }))) as unknown as typeof fetch;
      const feed = (source: "ndw" | "chargy") => ({
        source,
        url: source,
        parse: () => [{ id: "a", lngLat: [5, 52], connectors: [], source } as FeedLocation],
        everyS: 300,
      });
      const store = new ChargingStore("test", slow);
      store.start([feed("ndw"), feed("chargy")]);
      await vi.waitFor(() => expect(open).toHaveLength(1), { timeout: 30_000 });
      // the server is still busy with it when the next turn comes: no second request waits
      vi.advanceTimersByTime(600_000);
      open[0]?.answer(new Response("", { status: 503 }));
      await vi.waitFor(() => expect(open.map((o) => o.url)).toEqual(["ndw", "chargy"]), {
        timeout: 30_000,
      });
      open[1]?.answer(new Response("x"));
      await vi.waitFor(() => expect(store.inBbox(4, 51, 6, 53).locations).toHaveLength(1), {
        timeout: 30_000,
      });
      expect(open).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  }, 60_000);
});
