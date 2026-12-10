import { appendFile } from "node:fs/promises";
import type { FuelComplaint, FuelComplaintType, FuelStation } from "@openwebmap/shared";

const PRICE_TYPES = new Set<FuelComplaintType>([
  "wrongPriceE5",
  "wrongPriceE10",
  "wrongPriceDiesel",
]);
const TEXT_TYPES = new Set<FuelComplaintType>([
  "wrongPetrolStationName",
  "wrongPetrolStationBrand",
  "wrongPetrolStationStreet",
  "wrongPetrolStationHouseNumber",
  "wrongPetrolStationPostcode",
  "wrongPetrolStationPlace",
]);

/**
 * A "wrong data" report as sent by the app, or why it is refused. Only stations we show
 * prices for (`known`), and only what MTS-K's complaint model can carry.
 */
export function validateComplaint(
  body: unknown,
  known: (station: string) => boolean,
): FuelComplaint | string {
  if (!body || typeof body !== "object") return "JSON object expected";
  const { station, type, price, text } = body as Record<string, unknown>;
  if (typeof station !== "string" || !known(station)) return "unknown station";
  if (typeof type !== "string") return "type expected";
  const kind = type as FuelComplaintType;
  if (PRICE_TYPES.has(kind)) {
    if (typeof price !== "number" || !(price >= 0.2 && price <= 5)) return "price in €/l expected";
    return { station, type: kind, price: Math.round(price * 1000) / 1000 };
  }
  if (TEXT_TYPES.has(kind)) {
    const value = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
    if (!value || value.length > 120) return "text of 1–120 characters expected";
    return { station, type: kind, text: value };
  }
  return "unknown type";
}

/**
 * The complaints office's inbox (§ 7 MTSKraftV): one JSON line per report, with the time it
 * came in. MTS-K wants them every Monday for the week before, through Mobilithek; that upload
 * comes with the approval (docs/data-sources/fuel.md).
 */
export class ComplaintLog {
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  /** `source` "example": about the development example, never to be sent to MTS-K. */
  async add(
    complaint: FuelComplaint,
    source: FuelStation["source"],
    now = new Date(),
  ): Promise<void> {
    const line = { time: now.toISOString(), source, ...complaint };
    await appendFile(this.file, `${JSON.stringify(line)}\n`);
  }
}
