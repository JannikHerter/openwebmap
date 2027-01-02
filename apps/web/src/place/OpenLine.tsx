import { t } from "../lib/i18n.ts";
import { nextChangeText, type OpenState } from "./openingHours.ts";

/** "Open now · closes at 18:00" under a place in a list; nothing while unknown. */
export function OpenLine({ state }: { state: OpenState | undefined }) {
  if (!state || state.state === "unknown") return null;
  const change = nextChangeText(state);
  return (
    <span className={`result-open ${state.state}`}>
      {state.state === "open" ? t("openNow") : t("closedNow")}
      {change ? ` · ${change}` : ""}
    </span>
  );
}
