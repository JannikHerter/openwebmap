import { describe, expect, it } from "vitest";
import { MAX_SAVED } from "../place/saved.ts";
import type { Place } from "../search/photon.ts";
import { readTransfer, transferLink } from "./transfer.ts";

const places: Place[] = [
  { id: "n1", name: "Kölner Dom", lngLat: [6.958, 50.941], osm: { type: "node", id: 1 } },
  { id: "pin:6.9,50.9", name: "Home & garden <3", lngLat: [6.9, 50.9] },
];

describe("place transfer links", () => {
  it("round-trips saved places through the link", async () => {
    const trips = ["dir=6.9%2C50.9%3B7%2C51&mode=auto&title=My+way+to+work"];
    const link = (await transferLink(places, trips, [], "https://owm.test")) ?? "";
    expect(link.startsWith("https://owm.test/#import=")).toBe(true);
    const back = await readTransfer(link.split("#import=")[1] ?? "");
    expect(back.trips).toEqual(trips);
    expect(back.places.map((p) => p.name)).toEqual(["Kölner Dom", "Home & garden <3"]);
    expect(back.places[0]?.lngLat).toEqual([6.958, 50.941]);
  });

  it("stays short enough for a QR code for a typical list", async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      id: `n${i}`,
      name: `Place ${i}`,
      lngLat: [6.9 + i / 100, 50.9] as [number, number],
    }));
    expect((await transferLink(many, [], [], "https://owm.test"))?.length).toBeLessThan(1800);
  });

  it("makes no link of more places than one can carry", async () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `w${i}`,
        name: `Place ${(i * 7919) % 10007}`,
        lngLat: [6 + ((i * 7919) % 10007) / 1e4, 50 + ((i * 6007) % 9973) / 1e4] as [
          number,
          number,
        ],
        osm: { type: "way" as const, id: (i * 104729) % 1e9 },
      }));
    const link = (await transferLink(many(1000), [], [], "https://owm.test")) ?? "";
    const { places } = await readTransfer(link.split("#import=")[1] ?? "");
    expect(places).toHaveLength(1000);
    // (few bytes packed, but more than a reader unpacks)
    const notes = many(MAX_SAVED).map((p) => ({ ...p, note: "x".repeat(1000) }));
    expect(await transferLink(notes, [], [], "https://owm.test")).toBeUndefined();
  });

  it("ignores broken input", async () => {
    expect(await readTransfer("not base64!")).toEqual({ places: [], trips: [], connections: [] });
    expect(await readTransfer("AAAAAAAAAAAAAAAA")).toEqual({
      places: [],
      trips: [],
      connections: [],
    });
  });
});
