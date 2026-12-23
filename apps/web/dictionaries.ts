import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { Plugin } from "vite";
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
  const values = Object.keys(en).map((key) => {
    const text = usable[key];
    if (text === undefined && !following) throw new Error(`${lang}: no text for "${key}"`);
    return text ?? 0;
  });
  const more = Object.fromEntries(Object.entries(usable).filter(([key]) => !(key in en)));
  return { values, more };
}

/** The module a dictionary is built into: the keys come from English's, always loaded already. */
export function dictionaryModule(en: Texts, texts: Texts, enFile: string, lang: string): string {
  const { values, more } = compactDictionary(en, texts, lang);
  // a string to parse, like Vite's `json.stringify`: faster than a literal of this size
  const parsed = `JSON.parse(${JSON.stringify(JSON.stringify(values))})`;
  return `import en from ${JSON.stringify(enFile)};
const values = ${parsed};
const texts = ${JSON.stringify(more)};
Object.keys(en).forEach((key, i) => { if (values[i]) texts[key] = values[i]; });
export default texts;`;
}

const DICTIONARY = /[\\/]lib[\\/]locales[\\/](?!en\.)\w+\.json$/;
const PREFIX = "\0owm-dictionary:";

/** The language a built chunk is the dictionary of, from its module's id. */
export const dictionaryLanguage = (moduleId: string | null | undefined): string | undefined =>
  moduleId?.startsWith(PREFIX) ? basename(moduleId) : undefined;

/**
 * Builds the languages other than English without their keys: the same thousand in every file,
 * a third of its compressed size. The dev server and the tests use the JSON files as they are.
 */
export function compactDictionaries(): Plugin {
  return {
    name: "owm-compact-dictionaries",
    apply: "build",
    enforce: "pre",
    async resolveId(source, importer) {
      if (!source.endsWith(".json")) return;
      const file = (await this.resolve(source, importer, { skipSelf: true }))?.id;
      // not named .json, or Vite would parse the module as JSON
      if (file && DICTIONARY.test(file)) return PREFIX + file.replace(/\.json$/, "");
    },
    async load(id) {
      if (!id.startsWith(PREFIX)) return;
      const lang = basename(id);
      const file = `${id.slice(PREFIX.length)}.json`;
      const enFile = file.replace(basename(file), "en.json");
      const read = async (path: string) => JSON.parse(await readFile(path, "utf8")) as Texts;
      return dictionaryModule(await read(enFile), await read(file), enFile, lang);
    },
  };
}
