import { useEffect, useState } from "react";
import { speechLanguage, speechLocale } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";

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
    .filter((v) => v.localService && score(v) >= 2)
    .sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
}

export function voiceId(voice: SpeechSynthesisVoice) {
  return JSON.stringify([voice.voiceURI, voice.lang, voice.name]);
}

function availableVoices() {
  if (typeof speechSynthesis === "undefined" || typeof SpeechSynthesisUtterance === "undefined")
    return [];
  return localVoices(speechSynthesis.getVoices(), speechLocale);
}

export function useVoice() {
  const [preferred, setPreferred] = useStored(`guidanceVoice:${speechLanguage}`, "");
  const [voices, setVoices] = useState(availableVoices);
  useEffect(() => {
    if (typeof speechSynthesis === "undefined") return;
    const update = () => setVoices(availableVoices());
    speechSynthesis.addEventListener("voiceschanged", update);
    window.addEventListener("focus", update);
    update();
    return () => {
      speechSynthesis.removeEventListener("voiceschanged", update);
      window.removeEventListener("focus", update);
    };
  }, []);
  const selected = voices.find((v) => voiceId(v) === preferred);
  return { voices, voice: selected ?? voices[0], selected, preferred, setPreferred };
}

export function speak(
  text: string | undefined,
  muted: boolean,
  voice: SpeechSynthesisVoice | undefined,
  /** Queue notices behind the current turn instead of cutting it short. */
  interrupt = true,
  onError?: () => void,
) {
  if (!text || muted || !voice) return;
  // A voice can disappear before the browser delivers voiceschanged.
  const current = availableVoices().find((v) => voiceId(v) === voiceId(voice));
  if (!current) return onError?.();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = current.lang;
  utterance.voice = current;
  utterance.onerror = (event) => {
    if (event.error !== "interrupted" && event.error !== "canceled") onError?.();
  };
  if (interrupt) speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}
