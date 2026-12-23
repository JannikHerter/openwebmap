import { useCallback, useEffect, useRef, useState } from "react";
import { language, t } from "../lib/i18n.ts";
import { useLocalVoices } from "../nav/voice.ts";
import { Icon } from "../ui/Icon.tsx";
import { languageName } from "./textLanguage.ts";

type Words = { locale: string; name: string; address: string | undefined };

export function Pronunciation(words: Words) {
  const [open, setOpen] = useState(false);
  const title = t("placePronunciation", {
    language: languageName(words.locale.slice(0, 2), language),
  });
  return (
    <>
      <button
        type="button"
        className="icon-button muted"
        aria-label={title}
        title={title}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Icon name="volume" size={18} />
      </button>
      {open ? <Playback {...words} title={title} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function Playback({
  locale,
  name,
  address,
  title,
  onClose,
}: Words & { title: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const voice = useLocalVoices(locale)[0];
  const activeSpeech = useRef<SpeechSynthesisUtterance | null>(null);
  const [playing, setPlaying] = useState("");
  const [failed, setFailed] = useState(false);

  const stop = useCallback(() => {
    // The browser's queue is shared with navigation. Only cancel speech we started.
    if (!activeSpeech.current) return;
    activeSpeech.current = null;
    speechSynthesis.cancel();
    setPlaying("");
  }, []);

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    const hide = () => {
      if (document.hidden) {
        stop();
        node?.close();
      }
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      stop();
    };
  }, [stop]);

  function toggle(text: string) {
    stop();
    // Even when the voice list is empty, never fall back to an unknown browser default.
    if (playing === text || !voice) return;
    setFailed(false);
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = voice.lang;
    utterance.voice = voice;
    activeSpeech.current = utterance;
    setPlaying(text);
    function finish(error: boolean) {
      if (activeSpeech.current !== utterance) return;
      activeSpeech.current = null;
      setPlaying("");
      setFailed(error);
    }
    utterance.onend = () => finish(false);
    utterance.onerror = () => finish(true);
    speechSynthesis.speak(utterance);
  }

  function row(text: string, label: string) {
    const active = playing === text;
    return (
      <button
        type="button"
        className="list-item"
        disabled={!voice && !active}
        onClick={() => toggle(text)}
      >
        <Icon name={active ? "volume-off" : "play"} />
        <span>
          <strong>{active ? t("stopPronunciation") : label}</strong>
          <bdi lang={locale}>{text}</bdi>
        </span>
      </button>
    );
  }

  return (
    <dialog ref={dialog} className="pronunciation-dialog" aria-label={title} onClose={onClose}>
      <h2>{title}</h2>
      {row(name, t("playPlaceName"))}
      {address ? row(address, t("playPlaceAddress")) : null}
      {!voice || failed ? (
        <p role="status" className="dialog-note">
          {t("placeVoiceError")}
        </p>
      ) : null}
      <button type="button" className="action" onClick={() => dialog.current?.close()}>
        {t("close")}
      </button>
    </dialog>
  );
}
