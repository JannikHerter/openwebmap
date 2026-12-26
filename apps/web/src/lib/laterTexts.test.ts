import { beforeEach, expect, test, vi } from "vitest";

// The production build in small: English without the texts that load later, and German without keys
vi.mock("./locales/en.json", () => ({
  default: { search: "Search", stops_one: "{n} stop", stops_other: "{n} stops" },
}));
let germanArrives: (() => void) | undefined;
const german = async () => {
  await new Promise<void>((resolve) => {
    germanArrives = resolve;
  });
  return {
    default: { search: "Suche", stops_one: "{n} Halt", stops_other: "{n} Halte" },
    later: ["Zone", 0],
  };
};
const LATER = { zone: "Area", newText: "New" };

let i18n: typeof import("./i18n.ts");
const load = async (language: string) => {
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(language) });
  i18n = await import("./i18n.ts");
};
// biome-ignore lint/suspicious/noExplicitAny: keys of the small dictionary above
const t = (key: string) => i18n.t(key as any);

beforeEach(() => {
  vi.resetModules();
  // (anew for each test: the module's texts are filled in place)
  germanArrives = undefined;
  vi.doMock("./locales/de.json", german);
  return () => vi.unstubAllGlobals();
});

test("English: the texts of later views are there once their file has run", async () => {
  await load("en");
  expect(t("search")).toBe("Search");
  i18n.addTexts(LATER);
  expect(t("zone")).toBe("Area");
});

test.each(["before", "after"])(
  "another language: its own texts, English where it has none, with the file %s the language",
  async (order) => {
    await load("de");
    await vi.waitFor(() => expect(germanArrives).toBeDefined());
    if (order === "before") i18n.addTexts(LATER);
    germanArrives?.();
    await i18n.languageReady;
    if (order === "after") i18n.addTexts(LATER);
    expect(["search", "zone", "newText"].map(t)).toEqual(["Suche", "Zone", "New"]);
  },
);
