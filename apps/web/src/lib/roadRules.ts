/**
 * Where people drive on the left (ISO codes in lower case), and so go round a roundabout
 * clockwise. The whole world, not only the countries we serve: a new one must not be forgotten
 * here. Checked against OSM's country-coder. The Android port is core/geo/RoadRules.kt.
 */
const LEFT = new Set(
  (
    "ac ag ai au bb bd bm bn bs bt bw cc ck cx cy dm fj fk gb gd gg gs gy hk hm id ie im in jm " +
    "je jp ke ki kn ky lc lk ls mo ms mt mu mv mw my mz na nf np nr nu nz pg pk pn sb sc sg sh " +
    "sr sz ta tc th tk tl to tt tv tz ug vc vg vi ws za zm zw"
  ).split(" "),
);

export function drivesOnLeft(country: string | undefined): boolean {
  return country !== undefined && LEFT.has(country);
}

/** Where the signs say miles per hour: the whole world, checked like `LEFT`. */
const MPH = new Set(
  "ac ag ai as bs bz dm fk fm gb gd gg gs gu im je kn ky lc mh mp ms pr pw sh ta tc us vc vg vi".split(
    " ",
  ),
);

export function signsInMph(country: string | undefined): boolean {
  return country !== undefined && MPH.has(country);
}

/** The router's limits are whole km/h: 48 is a sign that says 30 mph. */
export const toMph = (kmh: number) => Math.round(kmh / 1.609344);
