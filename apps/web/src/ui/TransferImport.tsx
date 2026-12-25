import { useEffect, useRef, useState } from "react";
import { changePinned, usePinned } from "../directions/PinnedRoutes.tsx";
import { mergePins } from "../directions/pins.ts";
import { mergePlaces } from "../lib/exchange.ts";
import { t, tn } from "../lib/i18n.ts";
import { readTransfer, TRANSFER_PARAM, type Transfer } from "../lib/transfer.ts";
import { MAX_SAVED } from "../place/saved.ts";
import { useSaved } from "../place/savedStore.ts";
import { changeConnections, mergeConnections, useConnections } from "../transit/connections.ts";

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

const NOTHING: Transfer = { places: [], trips: [], connections: [] };

/** Asks before adding places and pinned trips from a transfer link to the saved ones. */
export function TransferImport() {
  const [read, setRead] = useState(NOTHING);
  const { places, trips, connections } = read;
  const pins = usePinned();
  const kept = useConnections();
  const [failed, setFailed] = useState<"routePinFailed" | "connectionsFailed">();
  const [saved, setSaved] = useSaved();
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!incoming) return;
    // in development StrictMode reads twice: a late answer must not ask again
    let cancelled = false;
    void readTransfer(incoming).then((next) => {
      if (!cancelled) setRead(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (read !== NOTHING && ref.current && !ref.current.open) ref.current.showModal();
  }, [read]);

  if (!places.length && !trips.length && !connections.length) return null;
  // what doesn't fit into the saved places stays out
  const { added, updated, skipped } = mergePlaces(saved, places);
  const close = () => {
    ref.current?.close();
    setRead(NOTHING);
  };
  return (
    <dialog
      ref={ref}
      className="qr-dialog"
      aria-label={t("transferTitle")}
      onClose={() => setRead(NOTHING)}
    >
      <h2>{t("transferTitle")}</h2>
      {places.length ? <p>{tn("transferAsk", places.length)}</p> : null}
      {skipped > 0 ? <p>{t("transferFull", { skipped, max: MAX_SAVED })}</p> : null}
      <ul className="transfer-list">
        {places.slice(0, 5).map((p) => (
          <li key={p.id}>{p.name}</li>
        ))}
        {places.length > 5 ? <li className="muted">…</li> : null}
        {trips.length ? <li>{t("pinnedRoutesN", { n: trips.length })}</li> : null}
        {connections.length ? <li>{t("savedConnectionsN", { n: connections.length })}</li> : null}
      </ul>
      {failed ? (
        <p role="alert" className="error">
          {t(failed)}
        </p>
      ) : null}
      <div className="settings-actions">
        <button
          type="button"
          className="action primary"
          disabled={
            added === 0 &&
            updated === 0 &&
            skipped > 0 &&
            !mergePins(pins, trips).changed &&
            !mergeConnections(kept, connections).changed
          }
          onClick={() => {
            setSaved((prev) => mergePlaces(prev, places).saved);
            if (trips.length && !changePinned((prev) => mergePins(prev, trips).pins))
              setFailed("routePinFailed");
            else if (
              connections.length &&
              !changeConnections((prev) => mergeConnections(prev, connections).connections)
            )
              setFailed("connectionsFailed");
            else close();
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
