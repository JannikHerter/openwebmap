import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseChargy, parseDotNl } from "../src/charging/parse.ts";
import { ChargingStore } from "../src/charging/store.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

describe("charging feeds (real, trimmed samples)", () => {
  it("parses NDW DOT-NL locations with live availability per plug", () => {
    const locations = parseDotNl(JSON.parse(fixture("dotnl-locations.geojson")));
    expect(locations.length).toBe(4);
    const fast = locations.find((l) => l.connectors.some((c) => c.plug === "ccs"));
    expect(fast?.connectors.find((c) => c.plug === "ccs")).toMatchObject({ dc: true });
    for (const l of locations) {
      expect(l.id).toMatch(/^ndw:/);
      for (const c of l.connectors) {
        expect(c.total).toBeGreaterThan(0);
        expect(c.available).toBeLessThanOrEqual(c.total);
        expect(c.powerKw).toBeGreaterThan(0);
      }
    }
  });

  it("parses Chargy (LU) connectors and counts only AVAILABLE ones as free", () => {
    const locations = parseChargy(fixture("chargy.kml"));
    expect(locations.length).toBe(3);
    const ac = locations[0];
    expect(ac?.name).toContain("Esch-sur-Alzette");
    expect(ac?.connectors[0]).toMatchObject({ plug: "type2", powerKw: 22.1, dc: false, total: 4 });
    const superchargy = locations.find((l) => l.name?.startsWith("SuperChargy"));
    expect(superchargy?.connectors[0]).toMatchObject({ plug: "ccs", dc: true });
  });

  it("finds locations by bbox", () => {
    const store = new ChargingStore("test");
    store.set("chargy", parseChargy(fixture("chargy.kml")));
    const [lon, lat] = parseChargy(fixture("chargy.kml"))[0]?.lngLat ?? [0, 0];
    const res = store.inBbox(lon - 0.001, lat - 0.001, lon + 0.001, lat + 0.001);
    expect(res.locations).toHaveLength(1);
    expect(res.fetched.chargy).toBeDefined();
  });
});
