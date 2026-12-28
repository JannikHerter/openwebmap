import { useEffect, useState } from "react";
import { speechLanguage, speechLocale } from "../lib/i18n.ts";
import { latin } from "../lib/latin.ts";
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

/**
 * Firefox on Linux marks the system's voices (Speech Dispatcher, a service on the device) as
 * not local: it passes "is its name 'default'" where the flag belongs. Chrome calls them local.
 * Neither browser tells a page if someone has set up an online module in that service.
 */
const onDevice = (v: SpeechSynthesisVoice) =>
  v.localService || v.voiceURI.startsWith("urn:moz-tts:speechd:");

/**
 * The first voice is the automatic choice. Never leave speech to an unknown browser
 * default, even while the list loads: an online voice could send street names away.
 */
export function localVoices(voices: SpeechSynthesisVoice[], locale: string) {
  const lang = locale.toLowerCase();
  const base = lang.split("-")[0] ?? lang;
  const score = (v: SpeechSynthesisVoice) => {
    const l = v.lang.toLowerCase().replace("_", "-");
    return (l === lang ? 4 : l.split("-")[0] === base ? 2 : 0) + (v.default ? 1 : 0);
  };
  return voices
    .filter((v) => onDevice(v) && score(v) >= 2)
    .sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
}

export function voiceId(voice: SpeechSynthesisVoice) {
  return JSON.stringify([voice.voiceURI, voice.lang, voice.name]);
}

function availableVoices(locale: string) {
  if (typeof speechSynthesis === "undefined") return [];
  return localVoices(speechSynthesis.getVoices(), locale);
}

/** The voices on the device for a language, best first; some browsers list them late. */
export function useLocalVoices(locale: string) {
  const [voices, setVoices] = useState(() => availableVoices(locale));
  useEffect(() => {
    if (typeof speechSynthesis === "undefined") return;
    const update = () => setVoices(availableVoices(locale));
    speechSynthesis.addEventListener("voiceschanged", update);
    window.addEventListener("focus", update);
    update();
    return () => {
      speechSynthesis.removeEventListener("voiceschanged", update);
      window.removeEventListener("focus", update);
    };
  }, [locale]);
  return voices;
}

/** The voice for spoken directions: the one chosen in Settings, else the automatic one. */
export function useVoice() {
  const [preferred, setPreferred] = useStored(`guidanceVoice:${speechLanguage}`, "");
  const voices = useLocalVoices(speechLocale);
  const selected = voices.find((v) => voiceId(v) === preferred);
  return { voices, voice: selected ?? voices[0], selected, preferred, setPreferred };
}

export function speak(
  text: string | undefined,
  { mode, voice }: { mode: VoiceMode["id"]; voice: SpeechSynthesisVoice | undefined },
  /** `interrupt` false: after what is being said (a notice must not cut a turn short). */
  {
    alert = false,
    interrupt = true,
    onError,
  }: { alert?: boolean; interrupt?: boolean; onError?: () => void } = {},
) {
  if (mode === "muted" || (mode === "alerts" && !alert)) return;
  if (!text || !voice) return;
  // A voice can disappear before the browser delivers voiceschanged.
  const current = availableVoices(speechLocale).find((v) => voiceId(v) === voiceId(voice));
  if (!current) return onError?.();
  // (a landmark or a stop may have a name in letters the voice doesn't read)
  const utterance = new SpeechSynthesisUtterance(latin(text));
  utterance.lang = current.lang;
  utterance.voice = current;
  utterance.onerror = (event) => {
    if (event.error !== "interrupted" && event.error !== "canceled") onError?.();
  };
  if (interrupt) speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}
