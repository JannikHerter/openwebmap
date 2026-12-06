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
    return url.href;
  } catch {
    return undefined;
  }
}

/**
 * The text of the OpenStreetMap note. A menu link names the tag and the object, so a mapper
 * can add it without searching (`website:menu`, the wiki's documented key).
 */
export function reportNoteText(report: Report, input: string): string {
  const text = input.trim();
  if (report.kind === "menu") {
    const link = parseMenuLink(text) ?? text;
    const object = report.osm
      ? ` https://www.openstreetmap.org/${report.osm.type}/${report.osm.id}`
      : "";
    return `${report.name ?? ""}: link to the menu: ${link}\n(website:menu=*${object})`.replace(
      /^: /,
      "",
    );
  }
  return report.name ? `${report.name}: ${text}` : text;
}
