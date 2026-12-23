import { useEffect, useRef, useState } from "react";
import { formatTime } from "../lib/format.ts";
import { locale, t } from "../lib/i18n.ts";
import { placeHours, placeNow } from "../place/openingHours.ts";

export function NearbyHoursDialog({
  timeZone,
  value,
  onChange,
  onClose,
}: {
  /** Of the area searched: its hours are offered. */
  timeZone: string;
  value: boolean | number;
  onChange: (value: number | false) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [days] = useState(() => placeHours(timeZone));
  const [hour, setHour] = useState(() =>
    placeNow(typeof value === "number" ? value : Date.now(), timeZone).getHours(),
  );
  const [day, setDay] = useState(() =>
    Math.max(
      0,
      days.findIndex((hours) => hours.get(hour) === value),
    ),
  );
  const date = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "short",
  });
  const options = days[day];
  // Switching to the spring clock-change day while 02:00 was selected.
  const selected = options?.has(hour) ? hour : hour + 1;
  const at = options?.get(selected);
  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog ref={ref} className="report-dialog" aria-label={t("openingHours")} onClose={onClose}>
      <h2>{t("openingHours")}</h2>
      <p className="dialog-note">{t("openAtHint")}</p>
      <label className="select-row">
        {t("openDay")}
        <select value={day} onChange={(e) => setDay(Number(e.target.value))}>
          {days.map((hours, i) => {
            const [first] = hours.values();
            return (
              <option key={first} value={i}>
                {date.format(first)}
              </option>
            );
          })}
        </select>
      </label>
      <label className="select-row">
        {t("openHour")}
        <select value={selected} onChange={(e) => setHour(Number(e.target.value))}>
          {Array.from(options ?? [], ([h, ms]) => (
            <option key={h} value={h}>
              {formatTime(ms, timeZone)}
            </option>
          ))}
        </select>
      </label>
      <div className="report-actions">
        {value !== false ? (
          <button type="button" className="link-button" onClick={() => onChange(false)}>
            {t("clearHours")}
          </button>
        ) : null}
        <button type="button" className="link-button" onClick={() => ref.current?.close()}>
          {t("cancel")}
        </button>
        <button
          type="button"
          className="action primary"
          disabled={at === undefined}
          onClick={() => at !== undefined && onChange(at)}
        >
          {t("done")}
        </button>
      </div>
    </dialog>
  );
}
