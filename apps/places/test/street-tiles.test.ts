import { describe, expect, it } from "vitest";
import { inRegion, StreetTiles } from "../src/street-tiles.ts";

describe("street photo tiles", () => {
  it("serves only our region and zooms", async () => {
    // z12 Cologne / Paris / Madrid
    expect(inRegion(12, 2124, 1372)).toBe(true);
    expect(inRegion(12, 2073, 1408)).toBe(false);
    expect(inRegion(12, 2003, 1551)).toBe(false);
    let calls = 0;
    const tiles = new StreetTiles("test", (async () => {
      calls++;
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }) as unknown as typeof fetch);
    expect((await tiles.get(12, 2073, 1408)).status).toBe("none");
    expect((await tiles.get(5, 16, 10)).status).toBe("none");
    expect((await tiles.get(12, 2124, 1372)).status).toBe("ok");
    expect((await tiles.get(12, 2124, 1372)).status).toBe("ok");
    expect(calls).toBe(1);
  });
});
