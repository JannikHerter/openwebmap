import { useEffect, useState } from "react";
import { formatTime } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { evaluateOpeningHours, type OpeningInfo } from "../place/openingHours.ts";
import type { Place } from "../search/photon.ts";

/** "Open now · closes 22:00" and the week, for the operator's limited hours (`ChargeLocation.hours`). */
export function OperatorHours({ value, place: { lngLat } }: { value: string; place: Place }) {
  const [info, setInfo] = useState<OpeningInfo>();
  useEffect(() => {
    let current = true;
    evaluateOpeningHours(value, lngLat)
      .then((found) => current && setInfo(found))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [value, lngLat]);
  if (!info) return null;
  const open = info.state === "open";
  return (
    <div className="charging-price">
      <span className={`oh-state ${info.state}`}>{t(open ? "openNow" : "closedNow")}</span>
      {info.nextChange
        ? ` · ${t(open ? "closesAt" : "opensAt", { time: formatTime(info.nextChange) })}`
        : ""}
      <details className="oh-week">
        <summary>{t("operatorHours")}</summary>
        <table>
          <tbody>
            {info.week.map((day) => (
              <tr key={day.label} className={day.today ? "today" : undefined}>
                <th>{day.label}</th>
                <td>{day.ranges}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
