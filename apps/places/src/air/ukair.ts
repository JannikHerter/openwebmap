import type { SosNetwork } from "./sos.ts";

/**
 * Air quality in the United Kingdom from Defra's UK-AIR: the national network (AURN) in England,
 * Scotland, Wales and Northern Ireland, funded by the four governments. The service states its
 * licence itself ("Published under the OGL version-3", GetCapabilities, AccessConstraints).
 * docs/data-sources/weather.md#united-kingdom
 */
export const UK_AIR: SosNetwork = {
  id: "uk-air",
  api: "https://uk-air.defra.gov.uk/sos-ukair/api/v1",
  // a new hour is there about half an hour after it ended
  pollMs: 30 * 60_000,
  station: (s) => {
    // Every pollutant is a "station" of its own ("Liverpool Speke-Ozone (air)"): joined by name.
    // Some newer ones have no position, and many of those no name either. The measuring
    // procedure has the name if anything does: "10621 - Brighton Preston Park-Particulate …".
    const name = /^\d+ - (.+)-(?:Nitrogen|Ozone|Particulate)\b/.exec(
      s.parameters?.procedure?.label ?? "",
    )?.[1];
    if (!name) return undefined;
    const position = s.station?.geometry?.coordinates;
    // (this service writes the latitude first)
    return { id: name, name, at: position && [Number(position[1]), Number(position[0])] };
  },
  time: ukAirTime,
  source: (now) =>
    `© Crown ${new Date(now).getUTCFullYear()} copyright Defra via uk-air.defra.gov.uk`,
  license: "OGL 3.0",
};

const londonHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  hourCycle: "h23",
});

/**
 * The end of the hour a value was measured in. UK-AIR keeps its times in GMT all year, but the
 * service reads them as British local time: during summer time every timestamp is an hour early
 * (compared with the London Air Quality Network's values of the same stations; on 29 March 2026
 * 01:00 UTC comes twice, on 25 October 00:00 UTC is missing). Never a time in the future, which a
 * repaired service would give: how to notice that is in docs/data-sources/weather.md.
 */
export function ukAirTime(timestamp: number, now: number): number {
  const summer = Number(londonHour.format(timestamp)) !== new Date(timestamp).getUTCHours();
  const corrected = summer ? timestamp + 3600_000 : timestamp;
  return corrected > now ? timestamp : corrected;
}
