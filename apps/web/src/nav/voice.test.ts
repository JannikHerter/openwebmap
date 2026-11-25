import { describe, expect, it } from "vitest";
import { pickVoice } from "./voice.ts";

const v = (name: string, lang: string, localService: boolean, isDefault = false) => ({
  name,
  lang,
  localService,
  default: isDefault,
});

describe("pickVoice", () => {
  it("never picks an online voice", () => {
    const voices = [v("Google Deutsch", "de-DE", false, true), v("Anna", "de-DE", true)];
    expect(pickVoice(voices, "de-DE")?.name).toBe("Anna");
    expect(pickVoice([v("Google Deutsch", "de-DE", false)], "de-DE")).toBeNull();
  });
  it("prefers the exact locale, then the language", () => {
    const voices = [v("Ellen", "nl-BE", true), v("Xander", "nl-NL", true), v("Tom", "en-US", true)];
    expect(pickVoice(voices, "nl-NL")?.name).toBe("Xander");
    expect(pickVoice(voices, "nl")?.name).toBe("Ellen");
    expect(pickVoice(voices, "de-DE")).toBeNull();
  });
  it("leaves it to the browser when it lists no voices", () => {
    expect(pickVoice([], "en-GB")).toBeUndefined();
  });
});
