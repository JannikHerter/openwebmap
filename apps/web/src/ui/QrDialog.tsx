import encoderUrl from "uqr?url";
import { useEffect, useMemo, useRef, useState } from "react";
import { REQUEST_TIMEOUT_MS } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";

type Encoder = typeof import("uqr");
let attempt = 0;

/**
 * The browser shares pending and successful imports, but some also remember failures.
 * Only after failure, change the fragment to retry the same file without changing
 * the URL on the network or in the service worker's cache.
 */
function loadEncoder() {
  const url = `${encoderUrl}#${attempt}`;
  return new Promise<Encoder>((resolve, reject) => {
    const timer = setTimeout(reject, REQUEST_TIMEOUT_MS);
    import(/* @vite-ignore */ url).then(resolve, reject).finally(() => clearTimeout(timer));
  }).catch(() => {
    attempt++;
    return null;
  });
}

/** QR code as a single SVG path of all dark modules, without innerHTML. */
export function QrCode({ text, note }: { text: string; note?: string }) {
  const [encoder, setEncoder] = useState<Encoder | null>();
  useEffect(() => {
    if (encoder !== undefined) return;
    let active = true;
    void loadEncoder().then((loaded) => {
      if (active) setEncoder(loaded);
    });
    return () => {
      active = false;
    };
  }, [encoder]);
  const qr = useMemo(() => {
    if (!encoder) return;
    try {
      const code = encoder.encode(text, { border: 2 });
      let d = "";
      code.data.forEach((row, y) => {
        row.forEach((dark, x) => {
          if (dark) d += `M${x},${y}h1v1h-1z`;
        });
      });
      return { size: code.size, path: d };
    } catch {
      // The link doesn't fit in a QR code. Loading the encoder again wouldn't help.
      return;
    }
  }, [encoder, text]);
  if (encoder === undefined)
    return (
      <div className="qr-code" role="status">
        {t("loading")}
      </div>
    );
  if (!qr) {
    return (
      <p role="alert">
        {t("qrFailed")}{" "}
        {!encoder && (
          <button type="button" className="link-button" onClick={() => setEncoder(undefined)}>
            {t("tryAgain")}
          </button>
        )}
      </p>
    );
  }
  return (
    <>
      <svg
        viewBox={`0 0 ${qr.size} ${qr.size}`}
        className="qr-code"
        role="img"
        aria-label={t("qrCode")}
      >
        <rect width={qr.size} height={qr.size} fill="#fff" />
        <path d={qr.path} fill="#000" shapeRendering="crispEdges" />
      </svg>
      {note && <p className="dialog-note">{note}</p>}
    </>
  );
}

/** "Send to phone": the link as a QR code to scan (nothing goes through a server). */
export function QrDialog({
  url,
  note,
  onClose,
}: {
  url: string;
  /** Replaces the default "nothing goes through a server" note. */
  note?: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="qr-dialog"
      data-url={url}
      aria-label={t("sendToPhone")}
      onClose={onClose}
      onClick={(e) => {
        // click on the backdrop closes
        if (e.target === ref.current) ref.current?.close();
      }}
      onKeyDown={() => {}}
    >
      <h2>{t("sendToPhone")}</h2>
      <QrCode text={url} note={note ?? t("sendToPhoneHint")} />
      <button type="button" className="action" onClick={() => ref.current?.close()}>
        {t("close")}
      </button>
    </dialog>
  );
}
