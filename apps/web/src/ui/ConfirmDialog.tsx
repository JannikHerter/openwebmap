import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";

/**
 * Asks before something that can't be taken back. `run` does it and closes the dialog; when it
 * fails the dialog stays, with `failed`.
 */
export function ConfirmDialog({
  title,
  text,
  action,
  failed,
  run,
  onClose,
}: {
  title: string;
  text: string;
  action: string;
  failed?: string;
  run: () => void | Promise<void>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);

  return (
    <dialog ref={ref} className="report-dialog" aria-label={title} onClose={onClose}>
      <h2>{title}</h2>
      <p>{text}</p>
      {state === "failed" && failed ? (
        <p className="status error" role="alert">
          {failed}
        </p>
      ) : null}
      <div className="settings-actions">
        <button
          type="button"
          className="action primary"
          disabled={state === "busy"}
          onClick={async () => {
            setState("busy");
            try {
              await run();
              ref.current?.close();
            } catch {
              setState("failed");
            }
          }}
        >
          {action}
        </button>
        <button type="button" className="action" onClick={() => ref.current?.close()}>
          {t("cancel")}
        </button>
      </div>
    </dialog>
  );
}
