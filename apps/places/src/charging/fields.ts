import type { PlugType } from "@openwebmap/shared";

export const OCPI_PLUGS: Record<string, PlugType> = {
  IEC_62196_T2: "type2",
  IEC_62196_T2_COMBO: "ccs",
  CHADEMO: "chademo",
  IEC_62196_T1: "type1",
  IEC_62196_T1_COMBO: "ccs",
};

export const clean = (v: unknown, max = 200) =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined;
