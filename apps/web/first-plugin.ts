/**
 * Puts the start map (src/first) into index.html: its code, its style and its data. The gateway's
 * Content-Security-Policy only runs inline scripts whose hash it knows, so the build also writes
 * them to first-csp.txt, which infra/caddy/Caddyfile reads.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build, type Plugin, runnerImport } from "vite";
import { LANGUAGES } from "./src/lib/languages.ts";

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Behind the data: draws it. */
const GIVE = `window.__owmFirstData?.(document.getElementById("first-data").textContent)`;

const TEXTS = ["searchPlaceholder", "settings", "directions"];

/**
 * A character for each byte: base64 hides from Brotli what repeats, and costs 8 kB. HTML doesn't
 * keep three of them as they are (NUL, carriage return, `<`). `first.ts` drops the 256 again.
 */
export const asText = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => String.fromCharCode([0, 13, 60].includes(b) ? b + 256 : b)).join("");

export async function firstScript(): Promise<string> {
  // not `import`: that would make the app's style a part of vite.config.ts
  const {
    module: { firstStyle },
  } = await runnerImport<typeof import("./src/first/style.ts")>(local("src/first/style.ts"));
  const texts = await Promise.all(
    LANGUAGES.map(async ({ id }) => {
      const all = JSON.parse(await readFile(local(`src/lib/locales/${id}.json`), "utf8"));
      return [id, Object.fromEntries(TEXTS.map((key) => [key, all[key]]))];
    }),
  );
  const result = await build({
    configFile: false,
    logLevel: "warn",
    define: {
      FIRST_STYLE: JSON.stringify({ light: firstStyle(false), dark: firstStyle(true) }),
      FIRST_TEXTS: JSON.stringify(Object.fromEntries(texts)),
    },
    build: {
      write: false,
      target: "es2022",
      rolldownOptions: {
        input: local("src/first/first.ts"),
        output: { format: "iife" },
      },
    },
  });
  const { output } = (Array.isArray(result) ? result[0] : result) as {
    output: Array<{ code: string }>;
  };
  return (output[0]?.code ?? "").trim().replaceAll("</script", "<\\/script");
}

export function firstMap(): Plugin {
  let hashes = "";
  let script: Promise<string> | undefined;
  return {
    name: "owm-first-map",
    transformIndexHtml: {
      order: "post",
      async handler(html, ctx) {
        if (!ctx.path.endsWith("/index.html")) return;
        script ??= firstScript();
        const code = await script;
        const data = asText(await readFile(local("src/first/overview.mvt")));
        hashes = [code, GIVE]
          .map((s) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`)
          .join(" ");
        const css = await readFile(local("src/first/first.css"), "utf8");
        const small = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
        // The app's styles behind it: a script waits for those before it
        const styles: string[] = [];
        return html
          .replace(/\s*<link rel="stylesheet"[^>]*>/g, (link) => {
            styles.push(link.trim());
            return "";
          })
          .replace("</head>", () => `<style>${small}</style></head>`)
          .replace(
            "<!--first-map-->",
            () =>
              `<script>${code}</script>` +
              `<script type="text/plain" id="first-data">${data}</script><script>${GIVE}</script>` +
              styles.join(""),
          );
      },
    },
    generateBundle: {
      order: "post",
      handler() {
        this.emitFile({ type: "asset", fileName: "first-csp.txt", source: hashes });
      },
    },
  };
}
