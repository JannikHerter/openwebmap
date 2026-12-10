import { formatTime } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import type { OpenState } from "./openingHours.ts";

/** "Open now · closes at 18:00" under a place in a list; nothing while unknown. */
export function OpenLine({ state }: { state: OpenState | undefined }) {
  if (!state || state.state === "unknown") return null;
  const open = state.state === "open";
  return (
    <span className={`result-open ${state.state}`}>
      {open ? t("openNow") : t("closedNow")}
      {state.nextChange
        ? ` · ${t(open ? "closesAt" : "opensAt", { time: formatTime(state.nextChange) })}`
        : ""}
    </span>
  );
}
