import { formatDate } from "../lib/format.ts";
import { formatSpan } from "../lib/formatSpan.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useCountryAt } from "../lib/region.ts";
import { useZoneAt } from "../lib/zone.ts";
import { countryName } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import {
  outsideTransitCoverage,
  partialTransitCoverage,
  TRANSIT_GAP_TEXTS,
} from "../transit/coverage.ts";
import { TransitAttribution } from "../transit/TransitAttribution.tsx";
import { fromLocalInput, toLocalInput } from "../transit/time.ts";
import type { TransitArea } from "./transitArea.ts";

const HOUR_MS = 3_600_000;

/** When one leaves, and what the area by public transport does and doesn't say. */
export function TransitReach({
  at,
  time,
  area,
}: {
  at: LngLat;
  time: number;
  area: TransitArea | undefined;
}) {
  const { options } = useAppState();
  const dispatch = useDispatch();
  const zone = useZoneAt()(at);
  const countryAt = useCountryAt(true);
  const outside = countryAt && outsideTransitCoverage([at], countryAt);
  const partly = countryAt && !outside ? partialTransitCoverage([at], countryAt) : undefined;
  const country = outside ?? partly?.country;
  const named = { country: (country && countryName(country)) ?? country ?? "" };
  const { none, timetable } = area ?? {};
  return (
    <>
      <label>
        {t("departAt")}{" "}
        <input
          type="datetime-local"
          value={toLocalInput(time, zone)}
          onChange={(e) => {
            const chosen = fromLocalInput(e.target.value, zone);
            if (chosen !== undefined)
              dispatch({ type: "setTransitTime", time: { arriveBy: false, time: chosen } });
          }}
        />
      </label>
      {none === "no-modes" ? (
        <p className="status">{t("reachNoModes")}</p>
      ) : none === "no-stops" ? (
        <p className="status">{outside ? t("transitNotIn", named) : t("reachNoStops")}</p>
      ) : none === "no-departures" ? (
        <p className="status">{t("reachNoDepartures")}</p>
      ) : none && timetable ? (
        <p className="status">
          {t("reachNoTimetable", {
            // (whole days, given in UTC)
            from: formatDate(timetable.from, "UTC"),
            until: formatDate(timetable.until - HOUR_MS, "UTC"),
          })}
        </p>
      ) : null}
      {area && partly ? <p className="hint">{t(TRANSIT_GAP_TEXTS[partly.gap], named)}</p> : null}
      {none ? null : (
        <p className="hint">
          {t("reachHintTransit", {
            hour: formatSpan([time, zone], [time + HOUR_MS, zone], "–", true),
          })}
        </p>
      )}
      {!none && options.regionalOnly ? <p className="hint">{t("transitRegional")}</p> : null}
      {!none && options.wheelchair ? <p className="hint">{t("reachSteps")}</p> : null}
      {area?.features.length ? <TransitAttribution /> : null}
    </>
  );
}
