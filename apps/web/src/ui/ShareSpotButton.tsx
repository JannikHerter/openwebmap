import { useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { Icon } from "./Icon.tsx";

/**
 * Shares one spot as a link, with the device's share sheet or by copying it. The link starts
 * with just the origin: a route, map hash or live viewer key must never travel with it.
 */
export function ShareSpotButton({
  at,
  name,
  className,
  labels,
}: {
  at: LngLat;
  name?: string;
  className: string;
  /** With a share sheet, and without one. */
  labels: [share: string, copy: string];
}) {
  const [copied, setCopied] = useState(false);
  const nativeShare = typeof navigator.share === "function";
  const [lon, lat] = at.map((n) => n.toFixed(6));
  const url = `${location.origin}/?place=${lon},${lat}${name ? `&name=${encodeURIComponent(name)}` : ""}`;

  async function share() {
    if (nativeShare) {
      try {
        await navigator.share({ url });
        return;
      } catch (error) {
        // Cancelling the sheet must not put a private location on the clipboard.
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    } else {
      try {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        return;
      } catch {
        // Clipboard access may be blocked.
      }
    }
    window.prompt(t("copyThisLink"), url);
  }

  return (
    <button type="button" className={className} onClick={share}>
      <Icon name={nativeShare ? "share" : "copy"} size={18} />
      <span>{copied ? t("linkCopied") : labels[nativeShare ? 0 : 1]}</span>
    </button>
  );
}
