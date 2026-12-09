import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type CitaSite,
  citaCarriageway,
  citaDetectors,
  MIN_FLOW_PER_H,
  parseCitaSite,
  plausibleSpeed,
  TUNNEL_SNAP_M,
} from "../src/sources/cita-flow.ts";
import { linkDetectors } from "../src/sources/detectors.ts";
import { streamRecords } from "../src/xml.ts";

async function sites(): Promise<CitaSite[]> {
  const out: CitaSite[] = [];
  async function* text() {
    yield readFileSync(join(import.meta.dirname, "fixtures", "cita-trafficstatus.xml"), "utf8");
  }
  await streamRecords(text(), "siteMeasurements", (n) => {
    const s = parseCitaSite(n);
    if (s) out.push(s);
  });
  return out;
}

describe("CITA detector speeds", () => {
  it("parses sites: id parts, position, speed, UTC time", async () => {
    const all = await sites();
    // A13.PS.3111 had no vehicles: without a speed the feed gives no position either
    expect(all).toHaveLength(17);
    expect(all.some((s) => s.id === "A13.PS.3111")).toBe(false);
    expect(all.find((s) => s.id === "A1.GT.9679")).toEqual({
      id: "A1.GT.9679",
      road: "A1",
      code: "GT",
      along: 9679,
      position: [6.1879134, 49.6397],
      speedKph: 108,
      measuredAt: "2026-12-06T08:48:00.000Z",
    });
  });

  it("puts tunnel tubes on their main carriageway", () => {
    expect(citaCarriageway("FTGRN")).toBe("FN"); // A7, Grouft tunnel
    expect(citaCarriageway("NTGRF")).toBe("NF");
    expect(citaCarriageway("GTHOT")).toBe("GT"); // A1, Howald tunnel
    expect(citaCarriageway("GT")).toBe("GT");
    // ramps and slip roads keep their own code (and have no reversed partner)
    expect(citaCarriageway("T9AN")).toBe("T9AN");
    expect(citaCarriageway("GMBB")).toBe("GMBB");
    expect(citaCarriageway("LR5S")).toBe("LR5S");
  });

  it("keeps the paired main carriageways and finds their direction from each other", async () => {
    const detectors = citaDetectors(await sites());
    // A1.T9AN (a ramp, 20 m from A1.GT.10810) is left out; the tunnel sites A1.GTHOT and
    // A7.FTGRN/NTGRF are on A1.GT and A7.FN/NF
    expect(detectors.map((d) => d.id).sort()).toEqual([
      "A1.GT.10810",
      "A1.GT.13100",
      "A1.GT.6130",
      "A1.GT.9679",
      "A1.GTHOT.1730",
      "A1.TG.10810",
      "A1.TG.13100",
      "A1.TG.9679",
      "A7.FN.5910",
      "A7.FN.9580",
      "A7.FTGRN.7423",
      "A7.FTGRN.8169",
      "A7.NF.5910",
      "A7.NF.9580",
      "A7.NTGRF.7423",
      "A7.NTGRF.8169",
    ]);
    expect(new Set(detectors.map((d) => d.chain))).toEqual(
      new Set(["A1.GT", "A1.TG", "A7.FN", "A7.NF"]),
    );
    // tunnel positions are less exact: their links may pass further away
    expect(detectors.find((d) => d.id === "A7.FTGRN.8169")?.maxSnapM).toBe(TUNNEL_SNAP_M);
    expect(detectors.find((d) => d.id === "A1.GTHOT.1730")?.maxSnapM).toBe(TUNNEL_SNAP_M);
    expect(detectors.find((d) => d.id === "A7.FN.9580")?.maxSnapM).toBeUndefined();
    // the Grouft tunnel runs north-west: NF drives that way (north), FN south-east, towards
    // falling kilometres
    const heading = (id: string) => detectors.find((d) => d.id === id)?.heading ?? [0, 0];
    expect(heading("A7.NTGRF.8169")[0]).toBeLessThan(-0.8);
    expect(heading("A7.NTGRF.8169")[1]).toBeGreaterThan(0.3);
    expect(heading("A7.FTGRN.8169")[0]).toBeGreaterThan(0.8);
    expect(heading("A7.FTGRN.8169")[1]).toBeLessThan(-0.3);
    // GT (Gasperich → Trier) drives towards growing kilometres, here east; TG west
    expect(detectors.find((d) => d.id === "A1.GT.10810")?.heading[0]).toBeGreaterThan(0.9);
    expect(detectors.find((d) => d.id === "A1.TG.10810")?.heading[0]).toBeLessThan(-0.9);
    // 4 km/h at 801 veh/h and 3 % occupancy can't be true together: no value, not a jam
    expect(detectors.find((d) => d.id === "A1.GT.6130")?.speedKph).toBeUndefined();
  });

  it("drops speeds that don't fit the flow and occupancy", () => {
    expect(plausibleSpeed(4, 801, 3)).toBe(false);
    expect(plausibleSpeed(20, 800, 25)).toBe(true); // a real jam: dense and slow
    expect(plausibleSpeed(111, 1363, 2)).toBe(true); // the busiest good reading of 2026-12-06
    expect(plausibleSpeed(4)).toBe(true); // nothing to compare with
    // one truck at night: too few vehicles to speak for the road
    expect(plausibleSpeed(80, MIN_FLOW_PER_H - 1)).toBe(false);
    expect(plausibleSpeed(80, MIN_FLOW_PER_H, 1)).toBe(true);
  });

  it("links the detectors downstream on each carriageway", async () => {
    const links = linkDetectors(citaDetectors(await sites())).map((l) => `${l.from.id}>${l.to.id}`);
    expect(links.sort()).toEqual([
      "A1.GT.10810>A1.GT.13100",
      "A1.GT.6130>A1.GT.9679",
      "A1.GT.9679>A1.GT.10810",
      "A1.GTHOT.1730>A1.GT.6130",
      "A1.TG.10810>A1.TG.9679",
      "A1.TG.13100>A1.TG.10810",
      // through the tunnel, from and to the open road
      "A7.FN.9580>A7.FTGRN.8169",
      "A7.FTGRN.7423>A7.FN.5910",
      "A7.FTGRN.8169>A7.FTGRN.7423",
      "A7.NF.5910>A7.NTGRF.7423",
      "A7.NTGRF.7423>A7.NTGRF.8169",
      "A7.NTGRF.8169>A7.NF.9580",
    ]);
  });
});
