import { type ReactNode, useEffect, useState } from "react";
import { readPinned } from "../directions/PinnedRoutes.tsx";
import { download, toGeoJSON } from "../lib/exchange.ts";
import { t } from "../lib/i18n.ts";
import { readConnections } from "../transit/connections.ts";
import { Icon } from "../ui/Icon.tsx";
import { MAX_SAVED } from "./saved.ts";
import { closeSavedNotice, readSaved, type Undoable, useSavedNotice } from "./savedStore.ts";

/** Saves all saved places, pinned trips and connections as a file: the backup, which can be imported again. */
export function downloadBackup() {
  const date = new Date().toISOString().slice(0, 10);
  download(
    `openwebmap-places-${date}.geojson`,
    toGeoJSON(readSaved(), readPinned(), readConnections()),
    "application/geo+json",
  );
}

/** So long "Undo" is offered, unless the pointer or the focus is on it. */
const UNDO_MS = 10_000;

function UndoNotice({ text, undo }: Undoable) {
  const [held, setHeld] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the next one starts anew
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(closeSavedNotice, UNDO_MS);
    return () => clearTimeout(timer);
  }, [held, undo]);
  return (
    <Notice role="status" onHold={setHeld}>
      <p>{text}</p>
      <button type="button" className="link-button" onClick={undo}>
        {t("undo")}
      </button>
    </Notice>
  );
}

function Notice({
  role,
  onHold,
  children,
}: {
  role: "status" | "alert";
  onHold?: (held: boolean) => void;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only waits while someone is on it
    <div
      className="saved-notice"
      role={role}
      onPointerEnter={() => onHold?.(true)}
      onPointerLeave={() => onHold?.(false)}
      onFocus={() => onHold?.(true)}
      onBlur={() => onHold?.(false)}
    >
      <div>{children}</div>
      <button
        type="button"
        className="icon-button small"
        aria-label={t("close")}
        title={t("close")}
        onClick={closeSavedNotice}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

/**
 * A place that couldn't be saved, saved places this browser may delete, or what was just deleted
 * (savedStore.ts).
 */
export function SavedNotice() {
  const notice = useSavedNotice();
  if (!notice) return null;
  if (typeof notice === "object") return <UndoNotice {...notice} />;
  // (only iPhones and iPads have it, whatever its value)
  const homeScreen = "standalone" in navigator;
  return (
    <Notice role={notice === "expires" ? "status" : "alert"}>
      <p>
        {notice === "full"
          ? t("savedFull", { max: MAX_SAVED })
          : t(notice === "failed" ? "savedFailed" : "savedExpires")}
        {notice === "expires" && homeScreen ? ` ${t("savedExpiresHomeScreen")}` : null}
      </p>
      {notice === "expires" ? (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            downloadBackup();
            closeSavedNotice();
          }}
        >
          {t("exportGeoJSON")}
        </button>
      ) : null}
    </Notice>
  );
}
