import { useEffect, useRef, useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { HoursPicker, noteHours } from "./HoursPicker.tsx";
import type { Block } from "./pickedHours.ts";
import { NOTE_LIMIT, parseMenuLink, reportNoteText } from "./reportNote.ts";

type Status =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "sent"; url: string }
  | { kind: "error"; message: string };

/**
 * "Report a problem": the text becomes a public, anonymous OpenStreetMap note at this spot,
 * which local mappers read and fix. Sent through our places service (ADR 0006). Kind "menu"
 * asks only for the link to a place's menu, which a mapper then adds as `website:menu`. For a
 * place with hours they can be picked instead of described (HoursPicker.tsx).
 */
export function ReportDialog() {
  const { report } = useAppState();
  const dispatch = useDispatch();
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const [blocks, setBlocks] = useState<Block[]>();
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  if (!report) return null;
  const close = () => ref.current?.close();
  const menu = report.kind === "menu";
  const { hours, problem } = noteHours(blocks, report.hours);
  const labels = {
    hours: t("openingHours"),
    before: t("hoursBefore"),
    unknown: t("hoursUnknown"),
    tags: t("addPlaceNoteTags"),
  };
  const note = reportNoteText(report, text, t("menuNote"), hours && { ...hours, labels });
  // picked hours say it all, without a word
  const enough = menu
    ? parseMenuLink(text) !== undefined
    : !!hours?.value || text.trim().length >= 10;
  const tooLong = !menu && note.length > NOTE_LIMIT;
  const valid = enough && !problem && !tooLong;

  const send = async () => {
    setStatus({ kind: "sending" });
    try {
      const res = await fetch("/api/places/v1/notes", {
        method: "POST",
        signal: withTimeout(),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          lat: report.lngLat[1],
          lon: report.lngLat[0],
          text: note,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string };
      if (res.ok && data.url) setStatus({ kind: "sent", url: data.url });
      else
        setStatus({
          kind: "error",
          message: res.status === 429 ? t("reportTooMany") : t("reportFailed"),
        });
    } catch {
      setStatus({ kind: "error", message: t("reportFailed") });
    }
  };

  return (
    <dialog
      ref={ref}
      className="report-dialog"
      aria-label={menu ? t("menuAddTitle") : t("reportProblem")}
      onClose={() => dispatch({ type: "closeReport" })}
    >
      <h2>{menu ? t("menuAddTitle") : t("reportProblem")}</h2>
      {report.name ? <p className="muted">{report.name}</p> : null}
      {status.kind === "sent" ? (
        <>
          <p role="status">{t("reportSent")}</p>
          <p>
            <a href={status.url} target="_blank" rel="noopener noreferrer">
              {t("reportView")}
            </a>
          </p>
          <button type="button" className="action primary" onClick={close}>
            {t("close")}
          </button>
        </>
      ) : (
        <form
          method="dialog"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          {menu ? (
            <label className="report-text">
              {t("menuAddLabel")}
              {/* text, not type="url": the browser's check would refuse "example.com/menu" */}
              <input
                type="text"
                inputMode="url"
                // a web address reads left to right, also in an Arabic UI
                dir="ltr"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={text}
                required
                placeholder="https://"
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          ) : (
            <label className="report-text">
              {t("reportWhat")}
              <textarea
                value={text}
                minLength={hours?.value ? undefined : 10}
                maxLength={900}
                rows={4}
                required={!hours?.value}
                placeholder={t("reportPlaceholder")}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          )}
          {report.hours !== undefined ? (
            <HoursPicker blocks={blocks} before={report.hours} onChange={setBlocks} />
          ) : null}
          <p className="dialog-note">{menu ? t("menuAddHint") : t("reportHint")}</p>
          {(text.trim().length > 0 && !enough) || tooLong ? (
            <p className="muted small" aria-live="polite">
              {tooLong ? t("noteTooLong") : menu ? t("menuAddInvalid") : t("reportTooShort")}
            </p>
          ) : null}
          {status.kind === "error" ? <p className="status error">{status.message}</p> : null}
          <div className="report-actions">
            <button type="button" className="link-button" onClick={close}>
              {t("cancel")}
            </button>
            <button
              type="submit"
              className="action primary"
              disabled={status.kind === "sending" || !valid}
            >
              {status.kind === "sending" ? t("reportSending") : t("reportSend")}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
