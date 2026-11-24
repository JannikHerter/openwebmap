import { describe, expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { readTransfer, transferLink } from "./transfer.ts";

const places: Place[] = [
  { id: "n1", name: "Kölner Dom", lngLat: [6.958, 50.941], osm: { type: "node", id: 1 } },
  { id: "pin:6.9,50.9", name: "Home & garden <3", lngLat: [6.9, 50.9] },
];

describe("place transfer links", () => {
  it("round-trips saved places through the link", async () => {
    const link = await transferLink(places, "https://owm.test");
    expect(link.startsWith("https://owm.test/#import=")).toBe(true);
    const back = await readTransfer(link.split("#import=")[1] ?? "");
    expect(back.map((p) => p.name)).toEqual(["Kölner Dom", "Home & garden <3"]);
    expect(back[0]?.lngLat).toEqual([6.958, 50.941]);
  });

  it("stays short enough for a QR code for a typical list", async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      id: `n${i}`,
      name: `Place ${i}`,
      lngLat: [6.9 + i / 100, 50.9] as [number, number],
    }));
    expect((await transferLink(many, "https://owm.test")).length).toBeLessThan(1800);
  });

  it("ignores broken input", async () => {
    expect(await readTransfer("not base64!")).toEqual([]);
    expect(await readTransfer("AAAAAAAAAAAAAAAA")).toEqual([]);
  });
});
