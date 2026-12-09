import { describe, expect, it } from "vitest";
import { foreignLanguageName } from "./textLanguage.ts";

describe("foreignLanguageName", () => {
  it("names another language in the UI language", () => {
    expect(foreignLanguageName("de", "en")).toBe("German");
    expect(foreignLanguageName("en", "de")).toBe("Englisch");
    expect(foreignLanguageName("de", "nl")).toBe("Duits");
    expect(foreignLanguageName("nl", "fr")).toBe("néerlandais");
    expect(foreignLanguageName("gsw", "de")).toBe("Schweizerdeutsch");
  });

  it("says nothing for the UI language or an unknown one", () => {
    expect(foreignLanguageName("de", "de")).toBeUndefined();
    expect(foreignLanguageName("en-GB", "en")).toBeUndefined();
    expect(foreignLanguageName(undefined, "en")).toBeUndefined();
    expect(foreignLanguageName("qaa", "en")).toBe("qaa");
    expect(foreignLanguageName("not a tag!", "en")).toBe("not a tag!");
  });
});
