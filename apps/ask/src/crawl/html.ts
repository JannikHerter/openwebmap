import { Parser } from "htmlparser2";

/** What we read from a page: its visible text in lines, links, metas and JSON-LD. Pure. */
export interface Page {
  title: string;
  lang?: string;
  text: string;
  links: Array<{ href: string; text: string; rel: string }>;
  metas: Array<{ name: string; content: string }>;
  jsonLd: string[];
}

const HIDDEN = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "head",
  "title",
  "select",
  "iframe",
]);
const BLOCK = new Set(
  "address article aside blockquote br dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol option p pre section table tbody td tfoot th thead tr ul".split(
    " ",
  ),
);
/** Never closed, so they can't be tracked as a hidden part of the page. */
const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

/**
 * Text only a person who looks for it finds: not what the page says, and a place for tricks. And
 * what the page asks not to be quoted (`data-nosnippet`).
 */
const hiddenStyle = (a: Record<string, string>) =>
  "hidden" in a ||
  "data-nosnippet" in a ||
  a["aria-hidden"] === "true" ||
  /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d])|opacity\s*:\s*0(?![.\d])/i.test(
    a.style ?? "",
  );

export function parsePage(html: string): Page {
  const page: Page = { title: "", text: "", links: [], metas: [], jsonLd: [] };
  const out: string[] = [];
  /** Open elements inside (and with) a hidden one. */
  const hidden: string[] = [];
  let inTitle = false;
  let ld: string | undefined;
  let link: { href: string; text: string; rel: string } | undefined;
  const parser = new Parser(
    {
      onopentag(name, a) {
        if (name === "html" && a.lang) page.lang = a.lang.slice(0, 2).toLowerCase();
        if (name === "meta")
          page.metas.push({
            name: (a.name ?? a.property ?? "").toLowerCase(),
            content: a.content ?? "",
          });
        if (name === "title") inTitle = true;
        if (name === "script" && /ld\+json/i.test(a.type ?? "")) ld = "";
        if (name === "a" && a.href) {
          link = { href: a.href, text: "", rel: a.rel ?? "" };
          page.links.push(link);
        }
        if (name === "img" && a.alt && link) link.text += ` ${a.alt}`;
        if (VOID.has(name)) {
          if (BLOCK.has(name) && !hidden.length) out.push("\n");
          return;
        }
        if (hidden.length || HIDDEN.has(name) || hiddenStyle(a)) hidden.push(name);
        else if (BLOCK.has(name)) out.push("\n");
      },
      ontext(text) {
        if (inTitle) page.title += text;
        if (ld !== undefined) ld += text;
        if (link) link.text += text;
        if (!hidden.length) out.push(text);
      },
      onclosetag(name) {
        if (name === "title") inTitle = false;
        if (name === "script" && ld !== undefined) {
          page.jsonLd.push(ld);
          ld = undefined;
        }
        if (name === "a") link = undefined;
        const at = hidden.lastIndexOf(name);
        if (at >= 0) hidden.length = at;
        else if (!hidden.length && BLOCK.has(name)) out.push("\n");
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );
  parser.write(html);
  parser.end();
  page.text = tidy(out.join(""));
  page.title = page.title.replace(/\s+/g, " ").trim();
  return page;
}

/** One line per block, without the invisible characters used to break up or hide words. */
export function tidy(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]|[\u{e0000}-\u{e007f}]/gu, "")
    .split(/\n|\f/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/** The page's bytes as text, by the header's charset, else the one in the page, else UTF-8. */
export function decode(body: Uint8Array, contentType: string | null): string {
  const head = new TextDecoder("latin1").decode(body.subarray(0, 2048));
  const name =
    /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1] ??
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  if (!name) {
    const text = new TextDecoder().decode(body);
    const count = (what: RegExp) => text.match(what)?.length ?? 0;
    // an old page that doesn't say how it is written (one broken letter makes it none)
    return count(/\uFFFD/g) > count(/[\u0080-\uFFFC]/g)
      ? new TextDecoder("windows-1252").decode(body)
      : text;
  }
  try {
    return new TextDecoder(name).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}
