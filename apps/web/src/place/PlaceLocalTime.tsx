import { zoneOfSquare } from "@openwebmap/shared/zone";
import { useEffect, useState } from "react";
import { formatDuration, formatTime, minutesAhead } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";

/** "14:05 local time · 1 h behind you", only where the clocks show another time than the device's. */
export function PlaceLocalTime({ at }: { at: LngLat }) {
  const zone = useZoneAt()(at);
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  // outside Europe the zone is only a guess: good enough to reckon with, not to show
  const ahead = zoneOfSquare(at) ? minutesAhead(now, zone) : 0;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!ahead) return;
    // drawn again when the next minute begins
    const timer = setTimeout(() => tick(now), now + 60_000 - Date.now());
    return () => clearTimeout(timer);
  }, [ahead, now]);

  if (!ahead) return null;
  return (
    <p className="muted">
      {t("localTime", { time: formatTime(now, zone) })}
      {" · "}
      {t(ahead > 0 ? "aheadOfYou" : "behindYou", { span: formatDuration(Math.abs(ahead) * 60) })}
    </p>
  );
}
