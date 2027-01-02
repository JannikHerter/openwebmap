import { useEffect, useRef, useState } from "react";
import { mergePlaces } from "../lib/exchange.ts";
import { t, tn } from "../lib/i18n.ts";
import { readTransfer, TRANSFER_PARAM } from "../lib/transfer.ts";
import { MAX_SAVED } from "../place/saved.ts";
import { useSaved } from "../place/savedStore.ts";
import type { Place } from "../search/photon.ts";

/** Take a "send to another device" link out of the current history entry. */
function takeTransfer() {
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
}

const initial = takeTransfer();

/** Asks before adding places from a transfer link to the saved ones. */
export function TransferImport() {
  const [places, setPlaces] = useState<Place[]>([]);
  const [saved, setSaved] = useSaved();
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    // A newer link or StrictMode's second mount supersedes a pending read.
    let latest = 0;
    const open = (value: string) => {
      const request = ++latest;
      void readTransfer(value).then((read) => {
        if (request === latest) setPlaces(read);
      });
    };
    if (initial) open(initial);
    // Pasting a link into an open map tab only changes the fragment.
    const onHash = () => {
      const value = takeTransfer();
      if (!value) return;
      setPlaces([]);
      open(value);
    };
    window.addEventListener("hashchange", onHash);
    return () => {
      latest++;
      window.removeEventListener("hashchange", onHash);
    };
  }, []);

  useEffect(() => {
    if (places.length && ref.current && !ref.current.open) ref.current.showModal();
  }, [places]);

  if (!places.length) return null;
  // what doesn't fit into the saved places stays out
  const { added, updated, skipped } = mergePlaces(saved, places);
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
          disabled={added === 0 && updated === 0 && skipped > 0}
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
