/**
 * What a sign says about the speed, from its OSM `traffic_sign` value. The same red ring means the
 * same everywhere here; the countries only number it differently.
 */
export interface SpeedSign {
  kph: number;
  /** The start of a zone (it holds until the zone's end, not until the next junction). */
  zone: boolean;
}

const LIMITS: Array<{ code: RegExp; zone: boolean; kph?: number }> = [
  { code: /^NL:A0?1\[(\d+)\]$/, zone: false },
  { code: /^NL:A0?1ZB?\[(\d+)\]$/, zone: true },
  { code: /^FR:B14\[(\d+)\]$/, zone: false },
  { code: /^FR:B30$/, zone: true, kph: 30 },
  { code: /^BE:C43\[(\d+)\]$/, zone: false },
  { code: /^BE:(?:F4a|ZC43)(?:\[(\d+)\])?$/, zone: true, kph: 30 },
  { code: /^DE:274\[(\d+)\]$/, zone: false },
  { code: /^DE:274\.1(?:\[(\d+)\])?$/, zone: true, kph: 30 },
];

/**
 * The limit a sign sets for everybody. None for other signs, and none if a sub-sign narrows it
 * down (lorries, hours, "when wet"): that needs a person.
 */
export function speedSign(code: string): SpeedSign | undefined {
  const [main = "", ...subSigns] = code.split(";");
  if (subSigns.length) return undefined;
  for (const { code: pattern, zone, kph } of LIMITS) {
    const match = pattern.exec(main);
    if (!match) continue;
    const value = match[1] ? Number(match[1]) : kph;
    if (value && value >= 10 && value <= 130 && value % 5 === 0) return { kph: value, zone };
  }
  return undefined;
}
