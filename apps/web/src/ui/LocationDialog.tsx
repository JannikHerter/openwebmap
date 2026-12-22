import { useEffect, useRef, useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { LiveShareSection, useViewingLive } from "../live/LiveShare.tsx";
import { reverseGeocode } from "../search/photon.ts";
import { Icon } from "./Icon.tsx";

/** Keep the fix out of the page URL, place history and automatic place-card requests. */
export function LocationDialog({
  at,
  onClose,
}: {
  at: LngLat | "locating" | "stale";
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} className="location-dialog" aria-label={t("myLocation")} onClose={onClose}>
      <header>
        <h2>{t("myLocation")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("close")}
          onClick={() => ref.current?.close()}
        >
          <Icon name="close" />
        </button>
      </header>
      {typeof at === "string" ? (
        <p role="status">{t(at === "stale" ? "locationStale" : "loading")}</p>
      ) : (
        <Snapshot at={at} />
      )}
      <LiveShareSection />
    </dialog>
  );
}

function Snapshot({ at }: { at: LngLat }) {
  const [address, setAddress] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const viewingLive = useViewingLive();
  const [lon, lat] = at.map((n) => n.toFixed(6));
  // Start with just the origin. A route, map hash or live viewer key must never travel with it.
  const url = `${location.origin}/?place=${lon},${lat}`;
  const nativeShare = typeof navigator.share === "function";

  async function lookup() {
    setLoading(true);
    const place = await reverseGeocode(at).catch(() => undefined);
    // The address omits the result's own name. Include a street name but never a POI.
    const street = place?.kind === "street" && place.name !== "?" ? place.name : undefined;
    setAddress([street, place?.address].filter(Boolean).join(", "));
    setLoading(false);
  }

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
    <>
      <bdi dir="ltr">
        {lat}, {lon}
      </bdi>
      <div className="location-address" aria-live="polite">
        {address ? (
          <>
            <span className="muted">{t("nearbyAddress")}</span>
            <br />
            {address}
          </>
        ) : !viewingLive && navigator.onLine ? (
          <>
            {address === "" && !loading ? <p>{t("noNearbyAddress")}</p> : null}
            <button type="button" className="link-button" disabled={loading} onClick={lookup}>
              {loading ? t("loading") : t("lookupLocationAddress")}
            </button>
          </>
        ) : null}
      </div>
      <button type="button" className="action primary" onClick={share}>
        <Icon name={nativeShare ? "share" : "copy"} size={18} />
        {copied ? t("linkCopied") : nativeShare ? t("shareLocationOnce") : t("copyLocationLink")}
      </button>
    </>
  );
}
