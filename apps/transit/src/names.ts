/**
 * SNCF's names for the lines of its long-distance trains: "601A", in Switzerland's file "IC190A" too,
 * and "INCONNU" (unknown) for some night trains.
 */
const LINE_CODE = /^(?:(?:IC)?\d{3}[A-Z]|INCONNU)$/;
const CLASS: Record<string, string> = {
  HIGHSPEED_RAIL: "TGV",
  LONG_DISTANCE: "IC",
  NIGHT_RAIL: "IC",
};
/**
 * SNCF's stop ids name the product: these aren't TGVs or Intercités for passengers. "Train" is Ouigo's
 * slower one (Paris to Nantes, Rennes, Bordeaux and Brussels).
 */
const PRODUCT = /StopPoint:OCE(ICE|OUIGO|Train)-/;

export interface Named {
  mode: string;
  displayName?: string;
  tripShortName?: string;
  /** a leg's first stop */
  from?: { stopId?: string };
  /** a departure's stop */
  place?: { stopId?: string };
}

/**
 * "TGV 6607" instead of "601A": what stands on the ticket and on the station's boards. The train is
 * known by its number, as the apps show "ICE 104" for DELFI's. Here and not in the apps, so that
 * released Android apps have it too. MOTIS names a trip after its line, whatever file it is from.
 */
export function nameTrains(rows: Iterable<Named>): void {
  for (const row of rows) {
    const number = row.tripShortName?.match(/^0*([1-9]\d*)$/)?.[1];
    const stopId = (row.from ?? row.place)?.stopId;
    const product = stopId?.match(PRODUCT)?.[1]?.replace("Train", "OUIGO");
    const cls = CLASS[row.mode] && (product ?? CLASS[row.mode]);
    if (cls && number && LINE_CODE.test(row.displayName ?? ""))
      row.displayName = `${cls} ${number}`;
  }
}
