import { useEffect, useState, useSyncExternalStore } from "react";
import { t } from "../lib/i18n.ts";
import { readStored, useStored } from "../lib/storage.ts";
import { areasKey, type OfflineArea, unfinishedKey } from "./offline.ts";
import { showsSavedMap, subscribeSavedMap } from "./savedMap.ts";
import { removeLeftovers, supportsUpdates, updatesKey, watchUpdates } from "./updates.ts";

/** Keep watching saved maps when the notice moves between the map and the sheet. */
export function useOfflineNotice() {
  const [updates] = useStored<false | "fixed" | "unknown">(updatesKey, false);
  const [areas] = useStored<OfflineArea[]>(areasKey, []);
  // not which areas: a running update goes on when one is saved or deleted
  const updating = !!updates && areas.length > 0;
  useEffect(() => {
    if (!supportsUpdates()) return;
    void removeLeftovers();
    return updating ? watchUpdates() : undefined;
  }, [updating]);
  // only if there is one: nobody else needs that code at the start
  useEffect(() => {
    if (readStored(unfinishedKey, null))
      import("./unfinished.ts").then((m) => m.watchUnfinished()).catch(() => {});
  }, []);
  const [online, setOnline] = useState(() => navigator.onLine);
  const saved = useSyncExternalStore(subscribeSavedMap, showsSavedMap);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  if (online && !saved) return null;
  return (
    <div className="offline-notice" role="status">
      {t(online ? "savedMapNotice" : "offlineNotice")}
    </div>
  );
}
