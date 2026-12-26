import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

type Texts = Record<string, string>;

/** Static imports and re-exports: `import … from "x"`, `import "x"`, `export … from "x"`. */
const STATIC_IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^;"']*?\sfrom\s+)?["']([^"']+)["']/gm;

/** A key put together from parts: nobody could tell which text it asks for. */
const BUILT_KEY = /\b(?:t|tn|tSpeech)\(\s*`[^`]*\$\{/;

/** The source files that load at the start: the entries and all they import, except `import()`. */
export async function firstFiles(
  entries: string[],
  shared: string,
  read = (file: string) => readFile(file, "utf8"),
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const visit = async (file: string): Promise<void> => {
    if (files.has(file) || !/\.tsx?$/.test(file)) return;
    files.set(file, "");
    const code = await read(file);
    files.set(file, code);
    const imports = [...code.matchAll(STATIC_IMPORT)].flatMap(([, source = ""]) => {
      if (source.startsWith(".")) return join(dirname(file), source);
      const [, name] = /^@openwebmap\/shared(?:\/(.+))?$/.exec(source) ?? [];
      return source.startsWith("@openwebmap/shared") ? join(shared, `${name ?? "index"}.ts`) : [];
    });
    await Promise.all(imports.map(visit));
  };
  await Promise.all(entries.map(visit));
  return files;
}

/**
 * English in two parts: the texts whose key a file of the first load mentions (in a comment
 * counts too), and all others, which only views that load later can ask for.
 */
export function splitEnglish(
  en: Texts,
  files: Map<string, string>,
): { first: Texts; later: Texts } {
  const words = new Set<string>();
  for (const [file, code] of files) {
    if (BUILT_KEY.test(code))
      throw new Error(`${file}: write the keys of t() out, the file is part of the first load`);
    for (const [word] of code.matchAll(/\w+/g)) words.add(word);
  }
  const isFirst = (key: string) => words.has(key) || words.has(key.replace(/_[a-z]+$/, ""));
  const part = (first: boolean) =>
    Object.fromEntries(Object.entries(en).filter(([key]) => isFirst(key) === first));
  return { first: part(true), later: part(false) };
}
