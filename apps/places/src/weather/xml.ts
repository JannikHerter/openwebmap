/**
 * A small XML reader for the warning feeds (Atom, CAP): elements by local name (prefixes
 * dropped), their attributes and text. No DTD, so no entities of a document's own.
 */
export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const NAMED: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

function decode(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, name) => {
    if (name) return NAMED[name] ?? all;
    const code = dec ? Number(dec) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

const TOKEN =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)(?:[\w.-]+:)?([\w.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;

/** The document's elements under one nameless root; throws when tags don't match. */
export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: "", attrs: {}, children: [], text: "" };
  const stack = [root];
  let at = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  TOKEN.lastIndex = at;
  for (let m = TOKEN.exec(xml); m && m.index === at; m = TOKEN.exec(xml)) {
    at = TOKEN.lastIndex;
    const top = stack[stack.length - 1] as XmlNode;
    const [, cdata, close, name, attrs, empty, text] = m;
    if (cdata !== undefined) top.text += cdata;
    else if (text !== undefined) top.text += decode(text);
    else if (name && close) {
      if (top.name !== name || stack.length === 1) throw new Error(`XML: unexpected </${name}>`);
      stack.pop();
    } else if (name) {
      const node: XmlNode = { name, attrs: {}, children: [], text: "" };
      for (const a of (attrs ?? "").matchAll(/([\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
        node.attrs[a[1] as string] = decode(a[2] ?? a[3] ?? "");
      top.children.push(node);
      if (!empty) stack.push(node);
    }
  }
  if (at !== xml.length || stack.length !== 1) throw new Error("XML: not well-formed");
  return root;
}

export const childrenOf = (node: XmlNode, name: string) =>
  node.children.filter((c) => c.name === name);

/** The trimmed text of the first child element with that name; undefined when empty. */
export const textOf = (node: XmlNode, name: string): string | undefined =>
  node.children.find((c) => c.name === name)?.text.trim() || undefined;
