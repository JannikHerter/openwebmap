import { REGION_CODES } from "@openwebmap/shared/region";
import { describe, expect, it } from "vitest";
import { enabledSources } from "../src/enabled.ts";
import type { TrafficSource } from "../src/sources/types.ts";

const source = (id: string, country: string, optIn?: true) =>
  ({ info: { id, country }, ...(optIn ? { optIn } : {}) }) as unknown as TrafficSource;
const all = [
  source("autobahn", "DE"),
  source("cita", "LU"),
  source("dgt", "ES"),
  source("bison-fute", "FR"),
  source("unlicensed", "DE", true),
];
const ids = (wanted: string, countries: readonly string[]) =>
  enabledSources(all, wanted, countries).map((s) => s.info.id);

describe("enabledSources", () => {
  it("runs the sources of the region's countries only", () => {
    expect(ids("all", REGION_CODES)).toEqual(["autobahn", "cita"]);
    expect(ids("all", ["es", " FR "])).toEqual(["dgt", "bison-fute"]);
  });

  it("runs what is named, whatever the region is", () => {
    expect(ids("dgt, cita", REGION_CODES)).toEqual(["cita", "dgt"]);
  });

  it("runs an opt-in source only by name", () => {
    expect(ids("all,unlicensed", REGION_CODES)).toEqual(["autobahn", "cita", "unlicensed"]);
    expect(ids("unlicensed", REGION_CODES)).toEqual(["unlicensed"]);
  });
});
