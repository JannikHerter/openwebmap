import type { Credit } from "./transit-attribution.ts";

/** /api/transit/v1/sharing. Current view only, never save (even in a place's history). */
export interface SharingProvider {
  id: string;
  name: string;
  operator?: string;
  credit: Credit;
}

export type SharingKind = "bike" | "car" | "scooter" | "vehicle";
export interface SharingPoint {
  provider: string;
  lat: number;
  lon: number;
  kind: SharingKind;
  /** Present even for unnamed stations. Absent for a free vehicle. */
  station?: string;
  available?: number;
  docks?: number;
  /** Time of the status file in ms, capped at the time we got it. */
  at?: number;
}

/** Approximate areas in the view. Uncoloured areas say nothing about permission. */
export type SharingZone = [
  west: number,
  south: number,
  east: number,
  north: number,
  rule: "ride" | "park" | "both",
];
export interface SharingMap {
  providers: SharingProvider[];
  points: SharingPoint[];
  /** Only for the selected provider. Missing when rules aren't known. */
  zones?: SharingZone[];
}
