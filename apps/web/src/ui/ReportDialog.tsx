import { useEffect, useRef, useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { useAppState, useDispatch } from "../state.tsx";

type Status =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "sent"; url: string }
  | { kind: "error"; message: string };

/**
 * "Report a problem": the text becomes a public, anonymous OpenStreetMap note at this spot,
 * which local mappers read and fix. Sent through our places service (ADR 0006).
 */
export function ReportDialog() {
  const { report } = useAppState();
  const dispatch = useDispatch();
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  if (!report) return null;
  const close = () => ref.current?.close();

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
          text: report.name ? `${report.name}: ${text.trim()}` : text.trim(),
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
      aria-label={t("reportProblem")}
      onClose={() => dispatch({ type: "closeReport" })}
    >
      <h2>{t("reportProblem")}</h2>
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
          <label className="report-text">
            {t("reportWhat")}
            <textarea
              value={text}
              minLength={10}
              maxLength={900}
              rows={4}
              required
              placeholder={t("reportPlaceholder")}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <p className="dialog-note">{t("reportHint")}</p>
          {text.trim().length > 0 && text.trim().length < 10 ? (
            <p className="muted small" aria-live="polite">
              {t("reportTooShort")}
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
              disabled={status.kind === "sending" || text.trim().length < 10}
            >
              {status.kind === "sending" ? t("reportSending") : t("reportSend")}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
