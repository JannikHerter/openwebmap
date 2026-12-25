/** Tides near a place on the coast (apps/places `/v1/tides`). */

export interface TideEvent {
  /** ISO 8601, UTC. */
  time: string;
  high: boolean;
  /** Metres above `Tides.datum`. */
  heightM?: number;
}

export interface Tides {
  /** The next highs and lows in turn, as the publisher predicts them: at least a day of them. */
  events: TideEvent[];
  /** The station's name, as the publisher writes it. */
  station: string;
  /** How far the station is; missing where the publisher doesn't say where it stands. */
  distanceM?: number;
  /** The publisher worked the times and heights out for this very place from the station's. */
  adjusted?: boolean;
  /**
   * What the heights are measured from: `CD` (chart datum) and `LAT` (lowest astronomical tide)
   * have words of their own in the apps, any other is the name of a national datum ("NAP").
   */
  datum: string;
  /** Whom to credit, with the licence's name if it has one: "Rijkswaterstaat". */
  source: string;
}

export interface TidesResponse {
  tides?: Tides;
}

/**
 * The kinds of place (`osm_key=osm_value`) whose card asks for tides: where people go into the
 * water or onto a boat. Whether there is a tide is the service's to say. Ported to the Android
 * app (core/place/Tides.kt).
 */
export const isTidePlace = (category: string | undefined): boolean =>
  /^(natural=(beach|shoal|mud)|leisure=(beach_resort|marina|slipway|bathing_place)|amenity=ferry_terminal|landuse=harbour|harbour=.+|seamark:type=harbour|man_made=pier)$/.test(
    category ?? "",
  );
