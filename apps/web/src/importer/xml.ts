/*
 * Reads XML tag by tag, for files of other apps (gpx.ts, kml.ts). Not the browser's DOMParser: it
 * refuses a whole file for one unescaped "&", builds a tree of every track point, and the Android
 * app has to read the same files the same way. Nothing in a file is ever fetched or expanded: a
 * DOCTYPE and its entities are skipped.
 */

export interface XmlReader {
  /** An element starts. `attr` gives an attribute's text. */
  open?(name: string, attr: (name: string) => string | undefined, parent: string): void;
  /** An element ends. `text` is what stands directly in it. */
  close?(name: string, text: string, parent: string): void;
}

/** Deeper than any real file: a crafted one can't make us search an endless pile of open tags. */
const MAX_DEPTH = 100;

/** The name without its namespace's prefix: "gpx:wpt" → "wpt". */
export const localName = (name: string) => name.slice(name.indexOf(":") + 1);

/** Returns whether the file is whole: one that ends in the middle leaves tags open. */
export function readXml(xml: string, reader: XmlReader): boolean {
  const open: Array<{ name: string; text: string }> = [];
  const close = () => {
    const done = open.pop();
    if (done) reader.close?.(done.name, done.text.trim(), open.at(-1)?.name ?? "");
  };
  let at = 0;
  while (at < xml.length) {
    const tag = xml.indexOf("<", at);
    if (tag < 0) break;
    const top = open.at(-1);
    if (top && tag > at) top.text += unescapeXml(xml.slice(at, tag));
    if (xml.startsWith("<![CDATA[", tag)) {
      const end = xml.indexOf("]]>", tag);
      if (top) top.text += xml.slice(tag + 9, end < 0 ? undefined : end);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const comment = xml.startsWith("<!--", tag);
    const end = comment ? xml.indexOf("-->", tag) : tagEnd(xml, tag + 1);
    if (end < 0) break;
    if (comment) {
      at = end + 3;
      continue;
    }
    at = end + 1;
    const body = xml.slice(tag + 1, end);
    if (body.startsWith("!") || body.startsWith("?")) continue;
    if (body.startsWith("/")) {
      const name = body.slice(1).trim();
      // (a tag that was never closed ends with the one around it)
      if (open.some((o) => o.name === name)) {
        while (open.at(-1)?.name !== name) close();
        close();
      }
      continue;
    }
    const name = /^[^\s/]+/.exec(body)?.[0];
    if (!name) continue;
    if (open.length >= MAX_DEPTH) throw new Error("XML: too deep");
    reader.open?.(name, (attribute) => attributeOf(body, attribute), top?.name ?? "");
    open.push({ name, text: "" });
    if (body.endsWith("/")) close();
  }
  return !open.length;
}

/** The ">" that ends a tag: not one in an attribute. */
function tagEnd(xml: string, from: number): number {
  let quote = "";
  for (let i = from; i < xml.length; i++) {
    const c = xml[i] as string;
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === ">") return i;
    else if (c === '"' || c === "'") quote = c;
  }
  return -1;
}

function attributeOf(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  const value = m?.[1] ?? m?.[2];
  return value === undefined ? undefined : unescapeXml(value);
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

/** `&amp;`, `&#252;` and `&#xfc;` as the characters they stand for; what isn't one stays. */
export function unescapeXml(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{1,8}));/gi, (all, dec, hex, name) => {
    if (name) return name.toLowerCase() === "nbsp" ? " " : (ENTITIES[name.toLowerCase()] ?? all);
    const code = dec ? Number(dec) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/** The text of HTML, as Google My Maps and others write descriptions. */
export function plainText(html: string): string {
  if (!/[<&]/.test(html)) return html;
  const lines = html
    .replace(/<(script|style)\b[\s\S]*?(?:<\/\1>|$)/gi, "")
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h\d)\b[^<>]*>/gi, "\n")
    .replace(/<\/?[a-z][^<>]*>/gi, "");
  return unescapeXml(lines)
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
