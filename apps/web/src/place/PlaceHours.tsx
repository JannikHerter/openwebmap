import { useEffect, useState } from "react";
import { formatTime } from "../lib/format.ts";
import { locale, t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { hoursChecked } from "./cardFacts.ts";
import { evaluateOpeningHours, type OpeningInfo } from "./openingHours.ts";

/** The card's opening hours, the kitchen's where they are others, and when somebody checked them. */
export function PlaceHours({ place }: { place: Place }) {
  const tags = place.tags ?? {};
  const hours = tags.opening_hours;
  const kitchen = tags["opening_hours:kitchen"];
  const checked = hours && hoursChecked(tags);
  return (
    <>
      {hours ? (
        <li>
          <Icon name="clock" />
          <div>
            <Hours value={hours} place={place} />
            {checked ? (
              <div className="muted small">
                {t("hoursChecked", {
                  date: checked.toLocaleDateString(locale, {
                    timeZone: "UTC",
                    month: "long",
                    year: "numeric",
                  }),
                })}
              </div>
            ) : null}
          </div>
        </li>
      ) : null}
      {kitchen && kitchen !== hours ? (
        <li>
          <Icon name="food" />
          <div>
            {t("kitchen")}: <Hours value={kitchen} place={place} />
          </div>
        </li>
      ) : null}
    </>
  );
}

/** "Open now · closes 18:00" and the week, on a tap. The tag's own text until it is worked out. */
function Hours({ value, place }: { value: string; place: Place }) {
  const [opening, setOpening] = useState<OpeningInfo | undefined>();
  const { lngLat, country, state } = place;

  useEffect(() => {
    setOpening(undefined);
    let cancelled = false;
    evaluateOpeningHours(value, lngLat, {
      ...(country ? { country } : {}),
      ...(state ? { state } : {}),
    })
      .then((info) => {
        if (!cancelled) setOpening(info);
      })
      // The parser is a lazily loaded chunk; after a deploy an open tab may not find its old
      // chunk any more. Then we simply keep showing the raw opening_hours text.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [value, lngLat, country, state]);

  if (!opening) return <span>{value}</span>;
  return (
    <>
      <span className={`oh-state ${opening.state}`}>
        {opening.state === "open"
          ? t("openNow")
          : opening.state === "closed"
            ? t("closedNow")
            : t("openingHours")}
      </span>
      {opening.nextChange && opening.state !== "unknown" ? (
        <span className="muted">
          {" · "}
          {t(opening.state === "open" ? "closesAt" : "opensAt", {
            time: formatTime(opening.nextChange),
          })}
        </span>
      ) : null}
      <details className="oh-week">
        <summary>{t("openingHours")}</summary>
        <table>
          <tbody>
            {opening.week.map((d) => (
              <tr key={d.label} className={d.today ? "today" : undefined}>
                <th>{d.label}</th>
                <td>{d.ranges}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}
