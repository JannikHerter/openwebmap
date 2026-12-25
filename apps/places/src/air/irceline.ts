import type { SosNetwork } from "./sos.ts";

/**
 * Air quality in Belgium from IRCEL-CELINE (Belgian Interregional Environment Agency), CC BY 4.0
 * ("All data … is published via open data endpoints under the Creative Commons Attribution 4.0
 * license", irceline.be/en/documentation/open-data).
 */
export const IRCEL: SosNetwork = {
  id: "ircel",
  api: "https://geo.irceline.be/sos/api/v1",
  pollMs: 60 * 60_000,
  station: (s) => {
    const id = s.station?.properties?.id;
    if (id === undefined) return undefined;
    const [lon, lat] = (s.station?.geometry?.coordinates ?? []).map(Number);
    return {
      id: String(id),
      // "42R842 - Mechelen (Hendrik Speecqvest)" → "Mechelen (Hendrik Speecqvest)"
      name: String(s.station?.properties?.label ?? id).replace(/^[0-9A-Z]{4,8}\s+-\s+/, ""),
      at: [lon as number, lat as number],
    };
  },
  source: () => "IRCEL-CELINE",
  license: "CC BY 4.0",
};
