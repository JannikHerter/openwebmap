import { googleItem, isMapsLink } from "./google.ts";
import { type Contents, type ImportItem, makeItem, noteFrom, number, validLngLat } from "./item.ts";

/** The rows of a CSV file. A quoted cell can have line breaks, separators and `""` in it. */
export function readRows(csv: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  while (at < csv.length) {
    let cell = "";
    if (csv[at] === '"') {
      for (;;) {
        const end = csv.indexOf('"', at + 1);
        cell += csv.slice(at + 1, end < 0 ? undefined : end);
        at = end < 0 ? csv.length : end + 1;
        if (csv[at] !== '"') break;
        cell += '"';
      }
    }
    const start = at;
    while (at < csv.length && csv[at] !== separator && csv[at] !== "\n" && csv[at] !== "\r") at++;
    row.push((cell + csv.slice(start, at)).trim());
    if (csv[at] === separator) {
      at++;
      // (a separator at the very end has an empty cell after it)
      if (at === csv.length) row.push("");
      continue;
    }
    if (csv[at] === "\r" && csv[at + 1] === "\n") at++;
    at++;
    rows.push(row);
    row = [];
  }
  if (row.length) rows.push(row);
  return rows;
}

/** What a column is called, in English and the languages of the apps. */
const COLUMNS = {
  lat: /^(?:(?:gps|geo)[ _]?)?(?:lat|latitud|latitude|latitudine|breite|breitengrad|breedtegraad|enlem|y)$/i,
  lon: /^(?:(?:gps|geo)[ _]?)?(?:lon|lng|long|longitud|longitude|longitudine|länge|längengrad|lengtegraad|boylam|x)$/i,
  /** Both in one: "50.94, 6.96", or Google My Maps' "POINT (6.96 50.94)". */
  both: /^(?:wkt|coord|koord|coörd|latlng|lat, ?lon|gps)/i,
  link: /^url$/i,
  name: /^(?:name|title|titel|titre|naam|nom|label|bezeichnung|isim|ad)$/i,
  address: /^(?:address|adress|adres|anschrift)/i,
  note: /^(?:note|notiz|notit|description|beschr|omschr|comment|kommentar|açıklama)/i,
  // (not the number of a list, or of a property's listing)
  list: /^(?!listing|.*id$)(?:list|folder|ordner|group|gruppe|collection|map$|dossier)/i,
};
type Column = keyof typeof COLUMNS;

/** The rows below the header, and where its columns are. */
interface Table {
  rows: string[][];
  columns: Partial<Record<Column, number>>;
}

/** So many lines may stand above the header: Google writes a list's description there. */
const MAX_HEADER_LINE = 200;

function findTable(csv: string): Table | undefined {
  const lines = csv.split(/\r\n|\n|\r/, MAX_HEADER_LINE);
  let from = 0;
  for (const line of lines) {
    // "WKT;Name" also matches as one WKT column. Try separators in header order,
    // ignoring quoted cells and hints like "(lat, lon)". Keep single-column files.
    const separators = line.replace(/"[^"]*"|\([^()]*\)/g, "").replace(/[^,;\t]+/g, "");
    for (const separator of new Set(separators || ",")) {
      const header = readRows(line, separator)[0] ?? [];
      const columns: Table["columns"] = {};
      for (const [i, cell] of header.entries())
        for (const key of Object.keys(COLUMNS) as Column[])
          if (COLUMNS[key].test(cell)) columns[key] ??= i;
      const { lat, lon, both, link, name } = columns;
      const located = (lat !== undefined && lon !== undefined) || both !== undefined;
      if (located || (link !== undefined && name !== undefined))
        return { rows: readRows(csv.slice(from), separator).slice(1), columns };
    }
    from += line.length;
    from += csv[from] === "\r" && csv[from + 1] === "\n" ? 2 : 1;
  }
  return linkTable(csv);
}

/** Takeout's columns under a header in a language not known here: found by the links in them. */
function linkTable(csv: string): Table | undefined {
  const rows = readRows(csv, ",");
  const first = rows.findIndex((row) => row.some(isMapsLink));
  const link = rows[first]?.findIndex(isMapsLink) ?? -1;
  return link > 0
    ? { rows: rows.slice(first), columns: { name: 0, link, ...(link > 1 ? { note: 1 } : {}) } }
    : undefined;
}

/** "50.94", and "50,94" as a spreadsheet writes it in most of Europe. */
const coordinate = (cell: string) =>
  number(/^[^.,]*,[^.,]*$/.test(cell) ? cell.replace(",", ".") : cell);

function coordinates(cell: string) {
  const wkt = /^POINT ?Z? ?\(\s*(\S+)\s+([^\s)]+)/i.exec(cell);
  if (wkt) return validLngLat(number(wkt[1]), number(wkt[2]));
  const [lat, lon, more] = cell.split(cell.includes(";") ? ";" : /, |,|\s+/);
  return more === undefined ? validLngLat(coordinate(lon ?? ""), coordinate(lat ?? "")) : undefined;
}

/** Whether text begins like a table of places (`readCsv` reads it). */
export const isPlacesCsv = (head: string) => findTable(head) !== undefined;

/**
 * A CSV file: a list of Google Takeout (title, note and a link), or a table with coordinates.
 * `title`: the list its places go on, unless it has a column for that.
 */
export function readCsv(csv: string, title: string): Contents {
  const table = findTable(csv);
  const items: ImportItem[] = [];
  let shapes = false;
  for (const row of table?.rows ?? []) {
    const cell = (key: Column) => row[table?.columns[key] ?? -1] ?? "";
    const { lat, both } = table?.columns ?? {};
    const link = cell("link");
    // (every column named like a note: Google has "Note", "Tags" and "Comment")
    const known = new Set(Object.values(table?.columns ?? {}));
    if (lat === undefined && both === undefined) {
      // films, products and web pages are saved on the same lists
      if (!isMapsLink(link)) continue;
      const rest = row.filter((_, i) => i > (table?.columns.link ?? 0) && !known.has(i));
      const item = googleItem({
        link,
        name: cell("name"),
        note: noteFrom(cell("note"), ...rest.map((r) => r.replace(/;/g, ", "))),
        list: title,
      });
      if (item) items.push(item);
      continue;
    }
    if (/^(?:LINESTRING|POLYGON|MULTI)/i.test(cell("both"))) {
      shapes = true;
      continue;
    }
    const item = makeItem({
      name: cell("name"),
      lngLat:
        validLngLat(coordinate(cell("lon")), coordinate(cell("lat"))) ?? coordinates(cell("both")),
      address: cell("address"),
      note: cell("note"),
      lists: [cell("list") || title],
    });
    if (item) items.push(item);
  }
  return { items, shapes };
}
