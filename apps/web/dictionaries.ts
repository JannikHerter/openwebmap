import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { firstFiles, splitEnglish } from "./first-texts.ts";
import { englishFor, fitsEnglish, isFollowing } from "./src/lib/languages.ts";

type Texts = Record<string, string>;

/**
 * A language that may miss texts (languages.ts) without those that no longer fit the English one:
 * the app then shows English. A branch that changes a text needn't touch these languages.
 */
export function usableTexts(en: Texts, texts: Texts): Texts {
  return Object.fromEntries(
    Object.entries(texts).filter(
      // (not in English: a label of a place type, which has no placeholders)
      ([key, text]) => englishFor(en, key) === undefined || fitsEnglish(en, key, text),
    ),
  );
}

/**
 * A language's texts in the order of English's keys (0: no text), and apart from them the texts
 * under keys English doesn't have (plural forms such as `_few`, place types).
 */
function compactDictionary(en: Texts, texts: Texts, lang: string) {
  const following = isFollowing(lang);
  const usable = following ? usableTexts(en, texts) : texts;
  const value = (key: string) => {
    const text = usable[key];
    if (text === undefined && !following) throw new Error(`${lang}: no text for "${key}"`);
    return text ?? 0;
  };
  const more = Object.fromEntries(Object.entries(usable).filter(([key]) => !(key in en)));
  return { value, more };
}

/** A string to parse, like Vite's `json.stringify`: faster than a literal of this size. */
const parsed = (value: unknown) => `JSON.parse(${JSON.stringify(JSON.stringify(value))})`;

/**
 * The module a dictionary is built into: the keys come from English's. Those of the first load are
 * there already, those of `later` come with the first view that needs them (`addTexts` in i18n.ts).
 */
export function dictionaryModule(
  { first, later }: { first: Texts; later: Texts },
  texts: Texts,
  enFile: string,
  lang: string,
): string {
  const { value, more } = compactDictionary({ ...first, ...later }, texts, lang);
  return `import en from ${JSON.stringify(enFile)};
const values = ${parsed([...Object.keys(first), ...Object.keys(later)].map(value))};
const texts = ${JSON.stringify(more)};
Object.keys(en).forEach((key, i) => { if (values[i]) texts[key] = values[i]; });
export default texts;
export const later = values.slice(${Object.keys(first).length});`;
}

const DICTIONARY = /[\\/]lib[\\/]locales[\\/]\w+\.json$/;
const PREFIX = "\0owm-dictionary:";

/** The language a built chunk is the dictionary of, from its module's id. */
export const dictionaryLanguage = (moduleId: string | null | undefined): string | undefined =>
  moduleId?.startsWith(PREFIX) ? basename(moduleId) : undefined;

const SRC = fileURLToPath(new URL("./src/", import.meta.url));
const SHARED = fileURLToPath(new URL("../../packages/shared/src/", import.meta.url));
const ENTRIES = [join(SRC, "main.tsx"), join(SRC, "embed/main.ts")];
const I18N = join(SRC, "lib/i18n.ts");
const LATER = "\0owm-later-texts";

/**
 * Builds the dictionaries smaller. The dev server and the tests use the JSON files as they are.
 *
 * - English without the texts that nothing in the first load asks for (first-texts.ts). They are a
 *   file of their own, which every module that loads later and shows texts imports: a view's code
 *   never runs before its texts are there.
 * - The other languages without their keys: the same thousand in every file, a third of its
 *   compressed size.
 */
export function compactDictionaries(): Plugin {
  let files = new Map<string, string>();
  let english: { first: Texts; later: Texts } = { first: {}, later: {} };
  let laterKeys = new Set<string>();
  const readJson = async (path: string) => JSON.parse(await readFile(path, "utf8")) as Texts;
  return {
    name: "owm-compact-dictionaries",
    apply: "build",
    enforce: "pre",
    async buildStart() {
      files = await firstFiles(ENTRIES, SHARED);
      english = splitEnglish(await readJson(join(SRC, "lib/locales/en.json")), files);
      laterKeys = new Set(
        Object.keys(english.later).flatMap((key) => [key, key.replace(/_[a-z]+$/, "")]),
      );
    },
    async resolveId(source, importer) {
      if (source === LATER) return LATER;
      if (!source.endsWith(".json")) return;
      const file = (await this.resolve(source, importer, { skipSelf: true }))?.id;
      // not named .json, or Vite would parse the module as JSON
      if (file && DICTIONARY.test(file)) return PREFIX + file.replace(/\.json$/, "");
    },
    async load(id) {
      if (id === LATER)
        return `import { addTexts } from ${JSON.stringify(I18N)};
addTexts(${parsed(english.later)});`;
      if (!id.startsWith(PREFIX)) return;
      const lang = basename(id);
      if (lang === "en") return `export default ${parsed(english.first)};`;
      const file = `${id.slice(PREFIX.length)}.json`;
      const enFile = file.replace(basename(file), "en.json");
      return dictionaryModule(english, await readJson(file), enFile, lang);
    },
    transform(code, id) {
      const file = id.split("?")[0] ?? id;
      if (!/\.tsx?$/.test(file) || file.includes("node_modules") || files.has(file)) return;
      if (!(file.startsWith(SRC) || file.startsWith(SHARED))) return;
      const words = code.match(/\w+/g) ?? [];
      if (!code.includes('/i18n.ts"') && !words.some((word) => laterKeys.has(word))) return;
      // (on the first line: the line numbers stay)
      return { code: `import ${JSON.stringify(LATER)};${code}`, map: null };
    },
    /** firstFiles reads the imports with a pattern: checked against what the bundler found. */
    buildEnd(error) {
      if (error) return;
      if (!this.getModuleInfo(LATER)) this.error("no module loads the texts of the later views");
      const seen = new Set<string>();
      const visit = (id: string) => {
        if (seen.has(id)) return;
        seen.add(id);
        this.getModuleInfo(id)?.importedIds.forEach(visit);
      };
      ENTRIES.forEach(visit);
      const missed = [...seen].filter(
        (id) => id === LATER || (/\.tsx?$/.test(id) && id.startsWith(SRC) && !files.has(id)),
      );
      if (seen.size < files.size / 2 || missed.length)
        this.error(`first-texts.ts missed a file of the first load: ${missed.join(", ")}`);
    },
  };
}
