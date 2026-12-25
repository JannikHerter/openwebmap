import { useEffect, useRef } from "react";
import { language, locale, t } from "../lib/i18n.ts";
import { Icon } from "./Icon.tsx";
import "./hoursPicker.css";
import {
  type Block,
  blocksOf,
  HOLIDAYS,
  pickedHours,
  readHours,
  WEEKDAYS,
  withBlock,
  withBreak,
  withDays,
  withoutBreak,
} from "./pickedHours.ts";
import type { NoteHours } from "./reportNote.ts";

/** "Mon" or "Monday" (0), in the app's language. */
const dayName = (day: number, weekday: "short" | "long") =>
  new Intl.DateTimeFormat(locale, { weekday, timeZone: "UTC" }).format(Date.UTC(2024, 0, 1 + day));

/** The weekdays as calendars show them where the user is: a British one starts on Monday. */
function calendarWeek(): number[] {
  const own = navigator.languages.find((l) => l.toLowerCase().startsWith(`${language}-`));
  // (not in Firefox and TypeScript's types yet: Monday then)
  const info = new Intl.Locale(own ?? locale) as { getWeekInfo?: () => { firstDay: number } };
  const first = (info.getWeekInfo?.().firstDay ?? 1) - 1;
  return WEEKDAYS.map((d) => (d + first) % 7);
}

/** What the blocks say, for the note: undefined when the picker is closed or says nothing new. */
export function noteHours(
  blocks: Block[] | undefined,
  before?: string,
): { hours?: NoteHours; problem?: "incomplete" | "overlap" } {
  if (!blocks) return {};
  const { value, unknown, problem } = pickedHours(blocks, before);
  if (problem) return { problem };
  // too detailed to be picked: the words say what changed, the note names the old value
  if (!value && !(before && !readHours(before))) return {};
  return { hours: { value, before, unknown: unknown.map((d) => dayName(d, "short")).join(", ") } };
}

/** "08:00", what a time field takes. */
const fieldTime = (minutes: number | undefined) =>
  minutes === undefined
    ? ""
    : `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

function fieldMinutes(value: string): number | undefined {
  const [h, m] = value.split(":").map(Number);
  return h === undefined || m === undefined ? undefined : h * 60 + m;
}

/**
 * Opening hours by tapping, for "Report a problem" and "Add a missing place" (ADR 0006): days
 * with the same hours are picked together, and the note gets the `opening_hours` tag. The time
 * fields are the browser's: its clock or wheel on a phone, 12 or 24 hours as it's used to.
 */
export function HoursPicker({
  blocks,
  before,
  onChange,
}: {
  /** Undefined: closed, a button opens it. */
  blocks: Block[] | undefined;
  /** The `opening_hours` the map has. */
  before?: string | undefined;
  onChange: (blocks: Block[] | undefined) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  /** What gets the focus after the next change: the button that was used may be gone. */
  const focusNext = useRef<string>(undefined);
  useEffect(() => {
    if (focusNext.current) root.current?.querySelector<HTMLElement>(focusNext.current)?.focus();
    focusNext.current = undefined;
  });
  const change = (next: Block[] | undefined, focus?: string) => {
    focusNext.current = focus;
    onChange(next);
  };

  if (!blocks)
    return (
      <div ref={root}>
        <button
          type="button"
          className="chip-button hours-open"
          onClick={() => change(blocksOf(before), ".hours-days button, .hours-detailed")}
        >
          <Icon name="clock" size={16} /> {t("hoursPick")}
        </button>
      </div>
    );
  if (before && !readHours(before))
    return (
      <div ref={root}>
        <p className="hours-detailed" tabIndex={-1}>
          {t("hoursDetailed")}
          <br />
          <bdi dir="ltr">{before}</bdi>
        </p>
      </div>
    );

  const week = calendarWeek();
  const { hours, problem } = noteHours(blocks, before);
  const edit = (id: number, part: Partial<Block>) =>
    change(blocks.map((b) => (b.id === id ? { ...b, ...part } : b)));
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: catches Enter of the time fields inside
    <div
      ref={root}
      // the note is public: Enter in a time field doesn't send it
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault();
      }}
    >
      {blocks.map((block, i) => (
        <fieldset key={block.id} className="hours-block" data-block={block.id}>
          <legend className="visually-hidden">{`${t("openingHours")} ${i + 1}`}</legend>
          {i === 0 ? (
            <div className="hours-row">
              {[
                {
                  days: WEEKDAYS.slice(0, 5),
                  text: `${dayName(0, "short")}–${dayName(4, "short")}`,
                },
                { days: WEEKDAYS, text: t("hoursEveryDay") },
              ].map(({ days, text }) => (
                <button
                  key={text}
                  type="button"
                  className="chip-button"
                  onClick={() =>
                    // (public holidays stay as they are)
                    change(
                      withDays(blocks, block.id, [
                        ...days,
                        ...block.days.filter((d) => d === HOLIDAYS),
                      ]),
                    )
                  }
                >
                  {text}
                </button>
              ))}
            </div>
          ) : null}
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset in a fieldset */}
          <div className="hours-days" role="group" aria-label={t("hoursDays")}>
            {[...week, HOLIDAYS].map((d) => {
              const on = block.days.includes(d);
              const holiday = d === HOLIDAYS;
              return (
                <button
                  key={d}
                  type="button"
                  className={on ? "chip-button active" : "chip-button"}
                  aria-pressed={on}
                  aria-label={holiday ? undefined : dayName(d, "long")}
                  onClick={() =>
                    change(
                      withDays(
                        blocks,
                        block.id,
                        on ? block.days.filter((x) => x !== d) : [...block.days, d],
                      ),
                    )
                  }
                >
                  {holiday ? t("hoursHolidays") : dayName(d, "short")}
                </button>
              );
            })}
          </div>
          <div className="hours-row">
            {(
              [
                ["open", t("hoursOpen")],
                ["closed", t("closedNow")],
                ["always", t("hoursAlways")],
              ] as const
            ).map(([kind, text]) => (
              <button
                key={kind}
                type="button"
                className={block.kind === kind ? "chip-button active" : "chip-button"}
                aria-pressed={block.kind === kind}
                onClick={() => edit(block.id, { kind })}
              >
                {text}
              </button>
            ))}
          </div>
          {block.kind === "open" ? (
            <>
              {block.spans.map(([from, to], k) => {
                const field = (label: string, value: number | undefined, end: 0 | 1) => (
                  <label>
                    {label}
                    <input
                      type="time"
                      value={fieldTime(value)}
                      onChange={(e) => {
                        const time = fieldMinutes(e.target.value);
                        edit(block.id, {
                          spans: block.spans.map((span, n) =>
                            n !== k ? span : end ? [span[0], time] : [time, span[1]],
                          ),
                        });
                      }}
                    />
                  </label>
                );
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the hours of a day have no id
                  <div key={k} className="hours-times">
                    {field(t("hoursFrom"), from, 0)}
                    {field(t("hoursTo"), to, 1)}
                    {from !== undefined && to && to < from ? (
                      <span className="muted small">{t("hoursNextDay")}</span>
                    ) : null}
                    {k ? (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={t("hoursNoBreak")}
                        title={t("hoursNoBreak")}
                        onClick={() =>
                          change(
                            blocks.map((b) =>
                              b === block ? { ...b, spans: withoutBreak(b.spans, k) } : b,
                            ),
                            `[data-block="${block.id}"] .hours-break`,
                          )
                        }
                      >
                        <Icon name="close" size={18} />
                      </button>
                    ) : null}
                  </div>
                );
              })}
              <button
                type="button"
                className="link-button hours-break"
                onClick={() => edit(block.id, { spans: withBreak(block.spans) })}
              >
                {t("hoursBreak")}
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="link-button hours-remove"
            onClick={() => {
              const left = blocks.filter((b) => b !== block);
              change(left.length ? left : undefined, left.length ? ".hours-other" : ".hours-open");
            }}
          >
            {t("hoursRemove")}
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        className="chip-button hours-other"
        onClick={() => {
          const next = withBlock(blocks);
          change(next, `[data-block="${next.at(-1)?.id}"] .hours-days button`);
        }}
      >
        <Icon name="plus" size={16} /> {t("hoursOther")}
      </button>
      <div className="hours-result small" aria-live="polite">
        {problem ? (
          <p className="muted">{t(problem === "overlap" ? "hoursOverlap" : "hoursIncomplete")}</p>
        ) : hours ? (
          <>
            <p>
              {t("hoursTag")} <bdi dir="ltr">{hours.value}</bdi>
            </p>
            {hours.unknown ? (
              <p className="muted">
                {t("hoursUnknown")}: {hours.unknown}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
