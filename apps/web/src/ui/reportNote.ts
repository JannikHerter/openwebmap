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

/** Opening hours for a note: the new value as a tag, and what to say about it. */
export interface NoteHours {
  /** `opening_hours` as picked (ui/pickedHours.ts); "" when they are only described in words. */
  value: string;
  /** What the map has so far, if it has any: a mapper compares the two. */
  before?: string | undefined;
  /** The names of the days nobody said anything about ("Sat, Sun"). */
  unknown: string;
}

/** The words around the hours, in the user's language. */
export interface HoursLabels {
  /** "Opening hours" */
  hours: string;
  /** "Opening hours on the map so far" */
  before: string;
  /** "Opening hours not known for" */
  unknown: string;
  /** "Suggested tags" */
  tags: string;
}

/**
 * The report's words with the picked hours: old and new value, what isn't known, the object,
 * and the tag on a line of its own, to be pasted as it is.
 */
function withHours(report: Report, text: string, hours: NoteHours, labels: HoursLabels): string {
  const { value, before, unknown } = hours;
  return [
    text || labels.hours,
    before ? `${labels.before}: ${before.replace(/\s+/g, " ").trim()}` : undefined,
    unknown ? `${labels.unknown}: ${unknown}` : undefined,
    report.osm ? `https://www.openstreetmap.org/${report.osm.type}/${report.osm.id}` : undefined,
    value ? `\n${labels.tags}:\nopening_hours=${value}` : undefined,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The text of the OpenStreetMap note. A menu link names the tag and the object, so a mapper
 * can add it without searching (`website:menu`, the wiki's documented key); `menuNote` is
 * "link to the menu" in the user's language, like the rest of what they write.
 */
export function reportNoteText(
  report: Report,
  input: string,
  menuNote: string,
  hours?: NoteHours & { labels: HoursLabels },
): string {
  const words = input.trim();
  const text = hours ? withHours(report, words, hours, hours.labels) : words;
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
export const NOTE_LIMIT = 1000;
