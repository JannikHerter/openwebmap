/**
 * The languages that may miss texts (apps/web/src/lib/languages.ts, FOLLOWING_LANGUAGES): lists
 * what is missing and writes translations into the web and the Android app.
 * docs/i18n.md#languages-that-may-miss-texts
 *
 *   pnpm translations                    what is missing, per language
 *   pnpm translations todo <lang> <dir>  the texts to translate, as <dir>/{web,labels,android}.json:
 *                                        key → {en, de, fr, now?} (now: the outdated translation)
 *   pnpm translations apply <lang> <dir> <dir>/{web,labels,android}.json, key → text, into both apps
 *   pnpm translations clean              drops translations that no longer fit the English text
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FOLLOWING_LANGUAGES,
  isFollowing,
  type LanguageId,
} from "../../apps/web/src/lib/languages.ts";
import {
  type AllTexts,
  applyTexts,
  neededTexts,
  PARTS,
  pluralForms,
  report,
  requiredTexts,
  sources,
  type Texts,
  translatedTexts,
} from "./texts.ts";

const root = join(import.meta.dirname, "../..");
const [command = "list", lang = "", dir = ""] = process.argv.slice(2);

function reports(id: string, english = requiredTexts(root, "en")) {
  const texts = translatedTexts(root, id);
  const source = sources(root, id);
  const forms = pluralForms(id);
  return PARTS.map((part) => {
    const needed = neededTexts(english[part], forms);
    return {
      part,
      needed,
      texts: texts[part],
      ...report(part, english[part], texts[part], source[part], needed),
    };
  });
}

function list(): void {
  const english = requiredTexts(root, "en");
  for (const { id, name } of FOLLOWING_LANGUAGES) {
    const parts = reports(id, english);
    const open = parts.reduce(
      (n, p) => n + p.missing.length + p.changed.length + p.broken.length,
      0,
    );
    console.log(`${name} (${id}): ${open ? `${open} texts to translate` : "complete"}`);
    for (const { part, ...found } of parts) {
      const kinds = [
        ["missing, shown in English", found.missing],
        ["English has changed since", found.changed],
        ["other placeholders than English", found.broken],
        ["no longer in the app", found.gone],
      ] as const;
      for (const [what, keys] of kinds)
        if (keys.length) {
          const more = keys.length > 12 ? " …" : "";
          console.log(`  ${part}, ${what} (${keys.length}): ${keys.slice(0, 12).join(" ")}${more}`);
        }
    }
  }
}

function todo(id: LanguageId): void {
  const others = {
    de: requiredTexts(root, "de"),
    fr: requiredTexts(root, "fr"),
  };
  mkdirSync(dir, { recursive: true });
  for (const { part, needed, texts, missing, changed, broken } of reports(id)) {
    const open = new Set([...missing, ...changed, ...broken]);
    const out = Object.fromEntries(
      Object.keys(needed)
        .filter((key) => open.has(key))
        .map((key) => [
          key,
          {
            en: needed[key],
            de: others.de[part][key],
            fr: others.fr[part][key],
            ...(texts[key] === undefined ? {} : { now: texts[key] }),
          },
        ]),
    );
    writeFileSync(join(dir, `${part}.json`), `${JSON.stringify(out, null, 2)}\n`);
    console.log(`${join(dir, `${part}.json`)}: ${open.size}`);
  }
}

function apply(id: LanguageId): void {
  const added: Partial<AllTexts> = {};
  for (const part of PARTS) {
    const path = join(dir, `${part}.json`);
    if (existsSync(path)) added[part] = JSON.parse(readFileSync(path, "utf8")) as Texts;
  }
  const refused = applyTexts(root, [{ id, added }]);
  if (refused.length) {
    console.error(`Left out, they don't fit the English text: ${refused.join(", ")}`);
    process.exitCode = 1;
  }
}

const needsLanguage = command === "todo" || command === "apply";
if (needsLanguage && (!isFollowing(lang) || !dir)) {
  console.error(
    `usage: pnpm translations ${command} <${FOLLOWING_LANGUAGES.map((l) => l.id).join("|")}> <dir>`,
  );
  process.exitCode = 2;
} else if (command === "todo") todo(lang as LanguageId);
else if (command === "apply") apply(lang as LanguageId);
else if (command === "clean") applyTexts(root, FOLLOWING_LANGUAGES);
else list();
