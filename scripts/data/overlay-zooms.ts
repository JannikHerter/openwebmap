/**
 * Adds tippecanoe zoom ranges to route features (GeoJSONSeq on stdin → stdout), so long
 * routes appear zoomed out and local loops only when zoomed in. Used by build-overlays.sh.
 */
import { createInterface } from "node:readline";

const MIN_ZOOM: Record<string, number> = { iwn: 5, icn: 5, nwn: 6, ncn: 6, rwn: 8, rcn: 8 };

const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  if (!line.trim()) continue;
  // GeoJSONSeq may start records with the RS character (RFC 8142)
  const text = line.startsWith(String.fromCharCode(0x1e)) ? line.slice(1) : line;
  const f = JSON.parse(text) as {
    properties: Record<string, unknown>;
    tippecanoe?: { minzoom: number };
  };
  const network = String(f.properties.network ?? "");
  f.tippecanoe = { minzoom: MIN_ZOOM[network] ?? 10 };
  // only what the map draws and the popup shows
  const { name, route, network: net, ref, colour, osm_id } = f.properties;
  f.properties = Object.fromEntries(
    Object.entries({ name, route, network: net, ref, colour, id: osm_id }).filter(
      ([, v]) => v !== null && v !== undefined && v !== "",
    ),
  );
  process.stdout.write(`${JSON.stringify(f)}\n`);
}
