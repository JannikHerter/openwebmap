import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";

/** QR code as SVG rects (no innerHTML): one path of all dark modules. The encoder loads on use. */
export function QrCode({ text }: { text: string }) {
  const [qr, setQr] = useState<{ size: number; path: string }>();
  useEffect(() => {
    let cancelled = false;
    import("uqr").then(({ encode }) => {
      const code = encode(text, { border: 2 });
      let d = "";
      code.data.forEach((row, y) => {
        row.forEach((dark, x) => {
          if (dark) d += `M${x},${y}h1v1h-1z`;
        });
      });
      if (!cancelled) setQr({ size: code.size, path: d });
    });
    return () => {
      cancelled = true;
    };
  }, [text]);
  const size = qr?.size ?? 29;
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="qr-code" role="img" aria-label={t("qrCode")}>
      <rect width={size} height={size} fill="#fff" />
      {qr ? <path d={qr.path} fill="#000" shapeRendering="crispEdges" /> : null}
    </svg>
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
      <QrCode text={url} />
      <p className="dialog-note">{note ?? t("sendToPhoneHint")}</p>
      <button type="button" className="action" onClick={() => ref.current?.close()}>
        {t("close")}
      </button>
    </dialog>
  );
}
