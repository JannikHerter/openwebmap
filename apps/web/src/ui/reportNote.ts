import type { Report } from "../state.tsx";

/** A menu link as typed or pasted: an http(s) address, else undefined. */
export function parseMenuLink(input: string): string | undefined {
  const value = input.trim();
  if (!value || value.length > 600 || /\s/.test(value)) return undefined;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}`);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    // a host with a dot: "speisekarte" alone is a word, not an address
    if (!url.hostname.includes(".")) return undefined;
    // umlauts in the path grow as %C3%A4: the note must still fit (the server takes 1000)
    if (url.href.length > 600) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/**
 * The text of the OpenStreetMap note. A menu link names the tag and the object, so a mapper
 * can add it without searching (`website:menu`, the wiki's documented key); `menuNote` is
 * "link to the menu" in the user's language, like the rest of what they write.
 */
export function reportNoteText(report: Report, input: string, menuNote: string): string {
  const text = input.trim();
  if (report.kind === "menu") {
    const link = parseMenuLink(text) ?? text;
    const object = report.osm
      ? ` https://www.openstreetmap.org/${report.osm.type}/${report.osm.id}`
      : "";
    const prefix = report.name ? `${report.name}: ` : "";
    return `${prefix}${menuNote}: ${link}\n(website:menu=*${object})`;
  }
  // a place the map has from Overture Maps: a mapper should know there's nothing in OSM to fix,
  // only perhaps the place to add (or, closed, a disused one: that drops it from the map)
  const suffix =
    report.overture === undefined
      ? ""
      : `\n(Overture Maps place, not in OSM${report.overture ? `: ${report.overture}` : ""})`;
  if (!report.name) return text + suffix;
  // the dialog takes 900 characters: a long name gives way, so that the note fits the server's
  const room = NOTE_LIMIT - text.length - suffix.length - 2;
  if (room < 1) return text + suffix;
  const name = report.name.length > room ? `${report.name.slice(0, room - 1)}…` : report.name;
  return `${name}: ${text}${suffix}`;
}

/** The longest note the places service takes (apps/places/src/notes.ts). */
const NOTE_LIMIT = 1000;
