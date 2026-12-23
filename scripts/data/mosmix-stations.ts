/**
 * The DWD MOSMIX forecast stations in and around the region, for the places service's point
 * forecasts (apps/places/src/weather/mosmix.ts). The catalogue gives positions in degrees and
 * minutes ("50.52" = 50°52') and heights in metres; the service prefers a station at about a
 * place's own height. Rerun when DWD adds or drops stations (rare):
 *   node scripts/data/mosmix-stations.ts > apps/places/src/weather/mosmix-stations.json
 */
const CATALOGUE =
  "https://www.dwd.de/DE/leistungen/met_verfahren_mosmix/mosmix_stationskatalog.cfg?view=nasPublication&nn=16102";
// the region's countries with ~50 km around (a place near the border may be nearest to a station
// abroad)
const BBOX = { west: -6.2, south: 40.7, east: 19.7, north: 58.5 };

const dm = (text: string) => {
  const v = Number(text);
  const deg = Math.trunc(v);
  return Math.round((deg + ((v - deg) * 100) / 60) * 1e4) / 1e4;
};

const res = await fetch(CATALOGUE);
if (!res.ok) throw new Error(`catalogue: HTTP ${res.status}`);
const out: Array<[id: string, name: string, lon: number, lat: number, elevationM: number]> = [];
// The catalogue is Latin-1 (Ü is one byte 0xDC), although the server says charset=UTF-8:
// res.text() would turn every umlaut into U+FFFD.
const text = new TextDecoder("latin1").decode(await res.arrayBuffer());
for (const line of text.split("\n")) {
  // ID (5) ICAO (4) NAME (20) LAT LON ELEV, fixed columns
  const m = /^(.{5}) (.{4}) (.{20}) +(-?\d+\.\d+) +(-?\d+\.\d+) +(-?\d+)/.exec(line);
  if (!m?.[1] || !m[3] || !m[4] || !m[5] || !m[6]) continue;
  const lat = dm(m[4]);
  const lon = dm(m[5]);
  if (lon < BBOX.west || lon > BBOX.east || lat < BBOX.south || lat > BBOX.north) continue;
  out.push([m[1].trim(), m[3].trim(), lon, lat, Number(m[6])]);
}
process.stdout.write(`${JSON.stringify(out)}\n`);
console.error(`${out.length} stations`);
