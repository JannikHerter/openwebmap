/**
 * Where satellites see heat all year: factories, gas flares, volcanoes. The map marks a hotspot
 * there as such (docs/data-sources/fires.md#factories-and-volcanoes). From NASA's yearly files of
 * VIIRS hotspots per country, whose last column says what each was, as judged afterwards:
 * 0 burning plants, 1 volcano, 2 another fixed source on land, 3 at sea. Rerun once a year, when
 * the last year's files are complete (about March):
 *   node scripts/data/usual-heat.ts 2025 > apps/places/src/fires/usual-heat.json
 */
const YEAR = Number(process.argv[2]);
if (!(YEAR >= 2018)) throw new Error("which year? node scripts/data/usual-heat.ts 2025");

/** NASA's names of Europe's countries that have a file; more than we serve does no harm. */
const COUNTRIES =
  "Albania Austria Belarus Belgium Bosnia_and_Herzegovina Bulgaria Croatia Cyprus Czech_Republic Denmark Estonia Finland France Germany Greece Hungary Iceland Ireland Isle_of_Man Italy Kosovo Latvia Lithuania Luxembourg Malta Moldova Montenegro Netherlands Norway Poland Portugal Romania Serbia Slovakia Slovenia Spain Sweden Switzerland Turkey Ukraine United_Kingdom".split(
    " ",
  );
/** On so many days of the year: a single misjudged fire doesn't make a factory. */
const MIN_DAYS = 5;

const days = new Map<string, Set<string>>();
for (const country of COUNTRIES) {
  const url = `https://firms.modaps.eosdis.nasa.gov/data/country/viirs-jpss1/${YEAR}/viirs-jpss1_${YEAR}_${country}.csv`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const [head = "", ...lines] = (await res.text()).trim().split("\n");
  const names = head.trim().split(",");
  const [lat, lon, date, type] = ["latitude", "longitude", "acq_date", "type"].map((name) =>
    names.indexOf(name),
  ) as [number, number, number, number];
  if (Math.min(lat, lon, date, type) < 0) throw new Error(`${url}: not the columns we know`);
  for (const line of lines) {
    const row = line.trim().split(",");
    if (!["1", "2", "3"].includes(row[type] as string)) continue;
    // squares of 0.01°, as the service rounds (fires/effis.ts, cellOf)
    const cell = `${Math.round(Number(row[lon]) * 100)},${Math.round(Number(row[lat]) * 100)}`;
    const seen = days.get(cell) ?? new Set();
    days.set(cell, seen.add(row[date] as string));
  }
}
const cells = [...days]
  .filter(([, seen]) => seen.size >= MIN_DAYS)
  .map(([cell]) => cell.split(",").map(Number) as [number, number])
  .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
process.stdout.write(`${JSON.stringify(cells)}\n`);
console.error(`${cells.length} squares with heat on ${MIN_DAYS} or more days of ${YEAR}`);
