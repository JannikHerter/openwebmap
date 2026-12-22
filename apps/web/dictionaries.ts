import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { Plugin } from "vite";

type Texts = Record<string, string>;

/**
 * A language's texts in the order of English's keys, and apart from them the texts under keys
 * English doesn't have (plural forms such as `_few`).
 */
export function compactDictionary(en: Texts, texts: Texts): { values: string[]; more: Texts } {
  const values = Object.keys(en).map((key) => {
    const text = texts[key];
    if (text === undefined) throw new Error(`no text for "${key}"`);
    return text;
  });
  const more = Object.fromEntries(Object.entries(texts).filter(([key]) => !(key in en)));
  return { values, more };
}

/** The module a dictionary is built into: the keys come from English's, always loaded already. */
export function dictionaryModule(en: Texts, texts: Texts, enFile: string): string {
  const { values, more } = compactDictionary(en, texts);
  // a string to parse, like Vite's `json.stringify`: faster than a literal of this size
  const parsed = `JSON.parse(${JSON.stringify(JSON.stringify(values))})`;
  return `import en from ${JSON.stringify(enFile)};
const values = ${parsed};
const texts = ${JSON.stringify(more)};
Object.keys(en).forEach((key, i) => { texts[key] = values[i]; });
export default texts;`;
}

const DICTIONARY = /[\\/]lib[\\/]locales[\\/](?!en\.)\w+\.json$/;
const PREFIX = "\0owm-dictionary:";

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
      const file = `${id.slice(PREFIX.length)}.json`;
      const enFile = file.replace(basename(file), "en.json");
      const read = async (path: string) => JSON.parse(await readFile(path, "utf8")) as Texts;
      return dictionaryModule(await read(enFile), await read(file), enFile);
    },
  };
}
