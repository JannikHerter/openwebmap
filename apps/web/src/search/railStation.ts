const RAIL_STATION =
  /^(?:railway|rail|train) station,? (?:(?:in|near) )?|,? (?:railway|rail|train) station$/i;

/** "Varna railway station" or "train station in Varna" can be called just "Varna". */
export function railStationName(query: string) {
  if (!/station/i.test(query)) return;
  const text = query.trim().replace(/\s+/g, " ");
  const name = text.replace(RAIL_STATION, "");
  return name !== text ? name : undefined;
}
