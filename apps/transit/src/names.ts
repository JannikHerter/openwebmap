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
  routeShortName?: string;
  tripShortName?: string;
  agencyName?: string;
  /** a leg's first stop */
  from?: { stopId?: string };
  /** a departure's stop */
  place?: { stopId?: string };
}

/**
 * A train's number as its line's name, from a file that has it nowhere else (Sweden's, for the
 * long-distance trains of every operator). DELFI's lines are numbers too ("43"), but there the trains
 * have their own beside it.
 */
const NUMBER_AS_LINE = /^[1-9]\d*$/;

/**
 * The same with the class in front: Slovenia's "EC 115" and "LP 3164". With one digit it may be a line
 * ("IC 1"), of a regional train with two ("RE 20"). `departures` also counts a file's trains by it.
 */
const TRAIN_AS_LINE = /^[A-Z]{2,4} [1-9]\d+$/;
const REGIONAL_AS_LINE = /^[A-Z]{2,4} [1-9]\d{2,}$/;
const REGIONAL = new Set(["REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "SUBURBAN"]);

/** Bare classes on station boards ("EC" in DELFI). Other short names can be lines. */
const BOARD_TRAIN = /^(?:EC|ECE|IC|ICE|RJ|RJX|NJ|EN|TGV)(?: ([1-9]\d*))?$/i;

/** The name of this particular train, not a numbered line like "IC 21" for train 663. */
export function trainName(row: Named): string | undefined {
  // Don't pass on a class inferred below from a line code.
  if (LINE_CODE.test(row.routeShortName ?? "")) return;
  const number = row.displayName?.match(BOARD_TRAIN)?.[1];
  if (number && number === row.tripShortName?.replace(/^0+/, "")) return row.displayName;
}

/**
 * "TGV 6607" instead of "601A": what stands on the ticket and on the station's boards. The train is
 * known by its number, as the apps show "ICE 104" for DELFI's. Here and not in the apps, so that
 * released Android apps have it too. MOTIS names a trip after its line, whatever file it is from.
 *
 * And "SJ 385" instead of "385": the apps put a class of their own before a bare number ("ICE 385").
 * The number also goes where the other files have it, for `departures` to know the train by.
 */
export function nameTrains(rows: Iterable<Named>): void {
  for (const row of rows) {
    const line = row.displayName ?? "";
    if (CLASS[row.mode] && !row.tripShortName && row.agencyName && NUMBER_AS_LINE.test(line)) {
      row.tripShortName = line;
      row.displayName = `${row.agencyName} ${line}`;
      continue;
    }
    const named = CLASS[row.mode]
      ? TRAIN_AS_LINE
      : REGIONAL.has(row.mode)
        ? REGIONAL_AS_LINE
        : undefined;
    if (!row.tripShortName && named?.test(line)) row.tripShortName = line;
    // A board's line filter groups "EC 114" with "EC 115" only when the number is separate.
    const number = row.tripShortName?.match(/^0*([1-9]\d*)$/)?.[1];
    const train = row.place && CLASS[row.mode] && line.match(BOARD_TRAIN);
    if (train) {
      if (train[1] && row.tripShortName === line) row.tripShortName = train[1];
      if (!train[1] && number) row.displayName = `${line} ${number}`;
    }
    const stopId = (row.from ?? row.place)?.stopId;
    const product = stopId?.match(PRODUCT)?.[1]?.replace("Train", "OUIGO");
    const cls = CLASS[row.mode] && (product ?? CLASS[row.mode]);
    if (cls && number && LINE_CODE.test(row.displayName ?? ""))
      row.displayName = `${cls} ${number}`;
  }
}
