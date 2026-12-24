// Gets the JavaScript out of pages and server templates for census.ts, with the line numbers kept:
// everything that isn't script becomes blanks. The server's own code (PHP, ERB, Twig, Razor, …)
// becomes `__S` where it prints a value and blanks where it only controls the flow.

export type Lang = "js" | "jsx" | "ts" | "tsx";
export interface Script {
  text: string;
  lang: Lang;
}

const TEMPLATE =
  /\.(html?|xhtml|php\d?|phtml|inc|module|install|twig|erb|cshtml|vbhtml|jsp|jspf|jspx|tag|ejs|hbs|handlebars|mustache|haml|pug|jade|aspx|ascx|master|tpl|latte|ftl|liquid|astro|svelte|vue|j2|jinja2?|tmpl|gohtml|njk|razor|gsp|cfm|slim|ctp|dust|marko)$/i;
export const isTemplate = (path: string): boolean => TEMPLATE.test(path);

const blank = (s: string): string => s.replace(/[^\n]/g, " ");
/** Puts `code` where `original` was, with the same number of line breaks. */
function fit(code: string, original: string): string {
  const lines = original.split("\n").length - code.split("\n").length;
  return code + "\n".repeat(Math.max(0, lines));
}

/** Server-side tags out: a printed value becomes the identifier `__S`, the rest blanks. */
export function stripServer(text: string, path: string): string {
  let out = text;
  const prints =
    /^\s*(echo|print|printf|esc_\w+|the_\w+|_e|_ex|e|json_encode|wp_json_encode|get_\w+)\b/;
  if (/\.(php\d?|phtml|inc|module|tpl|ctp|html?|latte)$/i.test(path)) {
    out = out.replace(/<\?(php|=)?([\s\S]*?)(\?>|$)/gi, (all, kind: string, body: string) => {
      if (kind === undefined && /^xml/i.test(body)) return blank(all);
      return kind === "=" || prints.test(body) ? fit("__S", all) : blank(all);
    });
  }
  out = out.replace(/<%(--[\s\S]*?--|[=\-:#@!]?)([\s\S]*?)%>/g, (all, kind: string) =>
    ["=", "-", ":", "#"].includes(kind) ? fit("__S", all) : blank(all),
  );
  if (/\.(cshtml|vbhtml|razor)$/i.test(path)) {
    out = out.replace(/@\*[\s\S]*?\*@/g, blank);
    out = out.replace(/^(\s*)@(if|foreach|for|while|using|model|section|else)\b.*$/gm, blank);
    out = out.replace(
      /@(\((?:[^()\n]|\([^()\n]*\))*\)|[A-Za-z_][\w.]*(?:\((?:[^()\n]|\([^()\n]*\))*\))?(?:\.\w+(?:\([^()\n]*\))?)*)/g,
      (all) => (/^@(media|import|keyframes)/.test(all) ? all : "__S"),
    );
  }
  if (/\.(php|twig|hbs|handlebars|mustache|html?|liquid|j2|jinja2?|njk|tpl|latte)$/i.test(path)) {
    if (/\.blade\.php$/i.test(path)) {
      out = out.replace(/\{\{--[\s\S]*?--\}\}/g, blank);
      out = out.replace(/\{!![\s\S]*?!!\}/g, (all) => fit("__S", all));
      out = out.replace(
        /^\s*@(if|elseif|else|endif|foreach|endforeach|for|endfor|php|endphp|section|endsection|push|endpush|isset|endisset|empty|endempty|auth|endauth|include|csrf)\b.*$/gm,
        blank,
      );
      out = out.replace(/@json\((?:[^()]|\([^()]*\))*\)/g, "__S");
    }
    out = out.replace(/\{#[\s\S]*?#\}/g, blank);
    out = out.replace(/\{%[\s\S]*?%\}/g, blank);
    out = out.replace(/\{\{([#/^!>])?[\s\S]*?\}\}\}?/g, (all, control?: string) =>
      control ? blank(all) : fit("__S", all),
    );
  }
  if (/\.(jspx?|jspf|tag|ftl|gsp)$/i.test(path)) {
    out = out.replace(/<\/?(c|fmt|spring|s|g|fn|jsp):[^>]*>/g, blank);
    out = out.replace(/<\/?[#@]\w[^>]*>/g, blank);
    out = out.replace(/\$\{[^}\n]*\}/g, "__S");
  }
  if (/\.tpl$/i.test(path)) {
    out = out.replace(/\{literal\}|\{\/literal\}/g, blank);
    out = out.replace(/\{\$[^}\n]*\}/g, "__S");
    out = out.replace(
      /\{\/?(if|else|elseif|foreach|foreachelse|section|include)\b[^}\n]*\}/g,
      blank,
    );
  }
  return out;
}

/** The <script> elements of an HTML text; comments around them count as "not there". */
export function inlineScripts(html: string): Script {
  const out: string[] = [];
  let lang: Lang = "js";
  const token = /<!--|<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let at = 0;
  for (let m = token.exec(html); m; m = token.exec(html)) {
    out.push(blank(html.slice(at, m.index)));
    if (m[0] === "<!--") {
      const end = html.indexOf("-->", m.index + 4);
      at = end < 0 ? html.length : end + 3;
      out.push(blank(html.slice(m.index, at)));
      token.lastIndex = at;
      if (end < 0) break;
      continue;
    }
    const from = m.index + m[0].length;
    const close = /<\/script\s*>/gi;
    close.lastIndex = from;
    const end = close.exec(html);
    const to = end ? end.index : html.length;
    const attributes = m[1] ?? "";
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1]?.toLowerCase();
    const isScript = !type || /javascript|ecmascript|module|babel|jsx|coffee/.test(type);
    if (/\blang\s*=\s*["']?tsx?/i.test(attributes)) lang = "ts";
    out.push(blank(m[0]));
    const body = html.slice(from, to);
    out.push(
      isScript
        ? // Each element is a program of its own: a syntax error in one must not reach the next.
          body.replace(/^\s*<!--.*$/gm, blank).replace(/<!\[CDATA\[|\]\]>/g, blank)
        : blank(body),
      isScript ? ";" : "",
    );
    at = end ? to + end[0].length : html.length;
    token.lastIndex = at;
  }
  out.push(blank(html.slice(at)));
  return { text: out.join(""), lang };
}

/** haml's `:javascript`, pug's `script.`, slim's `javascript:`: the block is the deeper indented part. */
function indentedScripts(text: string): string {
  let inside = -1;
  return text
    .split("\n")
    .map((line) => {
      const depth = line.length - line.trimStart().length;
      if (inside >= 0 && line.trim() && depth <= inside) inside = -1;
      if (inside >= 0) return line.replace(/#\{[^}]*\}/g, "__S").replace(/^\s*\|/, " ");
      if (/^\s*(:javascript|javascript:|script\b[^\n]*\.)\s*$/.test(line)) inside = depth;
      return "";
    })
    .join("\n");
}

/**
 * JavaScript that PHP code builds in strings (`echo "var map = new google.maps…"`): the strings of the
 * PHP parts in a row, `__S` for the expressions between them.
 */
export function scriptsInPhpStrings(text: string): string {
  const out: string[] = [];
  const tags = /<\?(?:php|=)?([\s\S]*?)(?:\?>|$)/gi;
  let at = 0;
  for (let m = tags.exec(text); m; m = tags.exec(text)) {
    if (!m[0]) break;
    out.push(blank(text.slice(at, m.index)));
    at = m.index + m[0].length;
    const php = m[0];
    const part =
      /\/\*[\s\S]*?\*\/|(?:\/\/|#(?!\[))[^\n]*|'((?:[^'\\]|\\[\s\S])*)'|"((?:[^"\\]|\\[\s\S])*)"|<<<\s*["']?(\w+)["']?\n([\s\S]*?)\n\s*\3\b|;|[^\s'"/#<;]+|[\s\S]/g;
    let joined = false;
    let pendingValue = false;
    for (let p = part.exec(php); p; p = part.exec(php)) {
      const s = p[1] ?? p[2] ?? p[4];
      if (s === undefined) {
        if (p[0] === ";") {
          joined = false;
          pendingValue = false;
        } else if (/\n/.test(p[0])) out.push(p[0].replace(/[^\n]/g, ""));
        else if (joined && /[$\w]/.test(p[0]) && !p[0].startsWith("//")) pendingValue = true;
        continue;
      }
      if (joined && pendingValue) out.push("__S");
      pendingValue = false;
      joined = true;
      const interpolates = p[1] === undefined;
      let js = s.replace(/\\(["'$])/g, "$1");
      if (interpolates) {
        js = js
          .replace(/\\n/g, " ")
          .replace(/\\t/g, " ")
          .replace(/\{\$[^}]*\}|\$\{[^}]*\}|\$[a-z_]\w*(\[[^\]\n]*\]|->\w+)?/gi, (v) =>
            /^\$[a-z_]\w*$/i.test(v) || v.length > 2 ? "__S" : v,
          );
      }
      out.push(js);
    }
  }
  const all = out.join("");
  return /<script\b/i.test(all) ? inlineScripts(all).text : all;
}

/** All client code of a page or template. */
export function clientScript(path: string, raw: string): Script {
  if (/\.(haml|pug|jade|slim)$/i.test(path)) return { text: indentedScripts(raw), lang: "js" };
  if (/\.astro$/i.test(path)) return inlineScripts(raw.replace(/^---[\s\S]*?\n---/, blank));
  const script = inlineScripts(stripServer(raw, path));
  if (/\.(php\d?|phtml|inc|module)$/i.test(path)) {
    const uses = (t: string) => (t.match(/google\s*\.\s*maps/g) ?? []).length;
    if (uses(raw) > uses(script.text)) {
      const strings = scriptsInPhpStrings(raw);
      if (uses(strings) > 0) return { text: `${script.text}\n;${strings}`, lang: "js" };
    }
  }
  return script;
}
