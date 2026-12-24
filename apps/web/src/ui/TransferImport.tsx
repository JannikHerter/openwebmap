import { useEffect, useRef, useState } from "react";
import { mergePlaces } from "../lib/exchange.ts";
import { t, tn } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { readTransfer, TRANSFER_PARAM } from "../lib/transfer.ts";
import { MAX_SAVED } from "../place/saved.ts";
import type { Place } from "../search/photon.ts";

/** `#import=…` from a "send to another device" link, taken out of the URL at startup. */
const incoming = (() => {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const value = hash.get(TRANSFER_PARAM);
  if (!value) return undefined;
  hash.delete(TRANSFER_PARAM);
  const rest = hash.toString();
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.origin}${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ""}`,
  );
  return value;
})();

/** Asks before adding places from a transfer link to the saved ones. */
export function TransferImport() {
  const [places, setPlaces] = useState<Place[]>([]);
  const [saved, setSaved] = useStored<Place[]>("saved", []);
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!incoming) return;
    // in development StrictMode reads twice: a late answer must not ask again
    let cancelled = false;
    void readTransfer(incoming).then((read) => {
      if (!cancelled) setPlaces(read);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (places.length && ref.current && !ref.current.open) ref.current.showModal();
  }, [places]);

  if (!places.length) return null;
  // what doesn't fit into the saved places stays out (the next save would drop it again)
  const { added, skipped } = mergePlaces(saved, places);
  const close = () => {
    ref.current?.close();
    setPlaces([]);
  };
  return (
    <dialog
      ref={ref}
      className="qr-dialog"
      aria-label={t("transferTitle")}
      onClose={() => setPlaces([])}
    >
      <h2>{t("transferTitle")}</h2>
      <p>{tn("transferAsk", places.length)}</p>
      {skipped > 0 ? <p>{t("transferFull", { skipped, max: MAX_SAVED })}</p> : null}
      <ul className="transfer-list">
        {places.slice(0, 5).map((p) => (
          <li key={p.id}>{p.name}</li>
        ))}
        {places.length > 5 ? <li className="muted">…</li> : null}
      </ul>
      <div className="settings-actions">
        <button
          type="button"
          className="action primary"
          disabled={added === 0 && skipped > 0}
          onClick={() => {
            setSaved((prev) => mergePlaces(prev, places).saved);
            close();
          }}
        >
          {t("transferAdd")}
        </button>
        <button type="button" className="action" onClick={close}>
          {t("cancel")}
        </button>
      </div>
    </dialog>
  );
}
