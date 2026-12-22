import { useEffect, useState } from "react";
import { useStored } from "../lib/storage.ts";

export const voiceModes = [
  { id: "full", label: "voiceFull", icon: "volume" },
  { id: "alerts", label: "voiceAlertsOnly", icon: "alert" },
  { id: "muted", label: "voiceMuted", icon: "volume-off" },
] as const;

type VoiceMode = (typeof voiceModes)[number];

export function useVoiceMode(): [VoiceMode, (id: string) => void] {
  const [id, setId] = useStored("voiceMode", "full");
  return [voiceModes.find((mode) => mode.id === id) ?? voiceModes[0], setId];
}

type Voice = Pick<SpeechSynthesisVoice, "lang" | "localService" | "default" | "name">;

/**
 * A voice that runs on the device for this language. Online voices (Chrome's "Google …",
 * Edge's "… Online") send every instruction, street names included, to their maker, so they
 * are never used. `null`: the browser has voices, but none on the device for this language.
 * `undefined`: the browser doesn't list its voices; its default is used.
 */
export function pickVoice<V extends Voice>(voices: V[], locale: string): V | null | undefined {
  if (!voices.length) return undefined;
  const lang = locale.toLowerCase();
  const base = lang.split("-")[0] ?? lang;
  const local = voices.filter((v) => v.localService);
  const score = (v: V) => {
    const l = v.lang.toLowerCase().replace("_", "-");
    return (l === lang ? 4 : l.split("-")[0] === base ? 2 : 0) + (v.default ? 1 : 0);
  };
  const best = local
    .filter((v) => score(v) >= 2)
    .sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name))[0];
  return best ?? null;
}

/** The voice for spoken directions (see `pickVoice`); voices load late in some browsers. */
export function useVoice(locale: string): SpeechSynthesisVoice | null | undefined {
  const [voice, setVoice] = useState<SpeechSynthesisVoice | null | undefined>();
  useEffect(() => {
    if (typeof speechSynthesis === "undefined") return;
    const update = () => setVoice(pickVoice(speechSynthesis.getVoices(), locale));
    update();
    speechSynthesis.addEventListener("voiceschanged", update);
    return () => speechSynthesis.removeEventListener("voiceschanged", update);
  }, [locale]);
  return voice;
}
