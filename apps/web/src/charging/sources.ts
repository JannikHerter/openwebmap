import type { ChargeLocation } from "@openwebmap/shared";

/**
 * The publishers this build credits (ChargingInfo.tsx `SOURCES`): the service sends only
 * theirs, so a publisher added later never shows up without its credit line.
 */
const CREDITED: Record<ChargeLocation["source"], true> = {
  ndw: true,
  chargy: true,
  ocpdb: true,
  bnetza: true,
  bfe: true,
  ecomovement: true,
  irve: true,
  fintraffic: true,
  vialietuva: true,
  tii: true,
  yme: true,
  hamburg: true,
  belib: true,
  letel: true,
  greenmobility: true,
  evolt: true,
  chargyuk: true,
  indigo: true,
};
export function isChargingSource(source: string): source is ChargeLocation["source"] {
  return Object.hasOwn(CREDITED, source);
}
/** For the service's `sources`. */
export const SOURCES_PARAM = Object.keys(CREDITED).join(",");
