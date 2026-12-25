import { download, toGeoJSON } from "../lib/exchange.ts";
import { t } from "../lib/i18n.ts";
import { Icon } from "../ui/Icon.tsx";
import { MAX_SAVED } from "./saved.ts";
import { closeSavedNotice, readSaved, useSavedNotice } from "./savedStore.ts";

/** Saves all saved places as a file: the backup, which can be imported again. */
export function downloadBackup() {
  const date = new Date().toISOString().slice(0, 10);
  download(`openwebmap-places-${date}.geojson`, toGeoJSON(readSaved()), "application/geo+json");
}

/** A place that couldn't be saved, or saved places this browser may delete (savedStore.ts). */
export function SavedNotice() {
  const notice = useSavedNotice();
  if (!notice) return null;
  // (only iPhones and iPads have it, whatever its value)
  const homeScreen = "standalone" in navigator;
  return (
    <div className="saved-notice" role={notice === "expires" ? "status" : "alert"}>
      <div>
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
      </div>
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
