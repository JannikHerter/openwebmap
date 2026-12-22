import { describe, expect, it } from "vitest";
import { localVoices } from "./voice.ts";

const v = (name: string, lang: string, localService: boolean, isDefault = false) => ({
  name,
  voiceURI: name,
  lang,
  localService,
  default: isDefault,
});

describe("localVoices", () => {
  it("never offers online voices", () => {
    const voices = [v("Google Deutsch", "de-DE", false, true), v("Anna", "de-DE", true)];
    expect(localVoices(voices, "de-DE")).toEqual([voices[1]]);
  });
  it("offers the system's voices that Firefox on Linux marks as not local", () => {
    const system = { ...v("German", "de", false), voiceURI: "urn:moz-tts:speechd:German?de" };
    expect(localVoices([v("Google Deutsch", "de-DE", false), system], "de-DE")).toEqual([system]);
  });
  it("prefers the exact locale, then the language", () => {
    const voices = [v("Ellen", "nl-BE", true), v("Xander", "nl_NL", true), v("Tom", "en-US", true)];
    expect(localVoices(voices, "nl-NL")).toEqual([voices[1], voices[0]]);
    expect(localVoices(voices, "nl")[0]?.name).toBe("Ellen");
    expect(localVoices(voices, "de-DE")).toEqual([]);
  });
});
