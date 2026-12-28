import { useEffect, useRef, useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { namesInBothScripts } from "../lib/latin.ts";
import { LiveShareSection, useViewingLive } from "../live/LiveShare.tsx";
import { parkHere } from "../parking/parked.ts";
import { reverseGeocode } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";
import { Icon } from "./Icon.tsx";
import { ShareSpotButton } from "./ShareSpotButton.tsx";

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
        <Snapshot at={at} onClose={onClose} />
      )}
      <LiveShareSection />
    </dialog>
  );
}

function Snapshot({ at, onClose }: { at: LngLat; onClose: () => void }) {
  const dispatch = useDispatch();
  const [address, setAddress] = useState<string>();
  const [loading, setLoading] = useState(false);
  const viewingLive = useViewingLive();
  const [lon, lat] = at.map((n) => n.toFixed(6));

  async function lookup() {
    setLoading(true);
    const place = await reverseGeocode(at).catch(() => undefined);
    // The address omits the result's own name. Include a street name but never a POI.
    const street = place?.kind === "street" && place.name !== "?" ? place.name : undefined;
    const text = [street, place?.address].filter(Boolean).join(", ");
    setAddress(namesInBothScripts(text, [], place?.country));
    setLoading(false);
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
      <ShareSpotButton
        at={at}
        className="action primary"
        labels={[t("shareLocationOnce"), t("copyLocationLink")]}
      />
      {/* (not the watcher of somebody else's location: their page is only that) */}
      {viewingLive ? null : (
        <button
          type="button"
          className="action"
          onClick={() => {
            onClose();
            dispatch({ type: "showPlace", place: parkHere(at) });
          }}
        >
          <Icon name="parking" size={18} />
          {t("parkedHere")}
        </button>
      )}
    </>
  );
}
