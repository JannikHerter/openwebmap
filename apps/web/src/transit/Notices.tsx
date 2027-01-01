import { formatCount, formatDateTime } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { Icon } from "../ui/Icon.tsx";
import type { TransitNotice } from "./motis.ts";
import "./notices.css";

type At = { at: LngLat };

/** When it applies, on the clock of the stop. */
function Period({ notice: { from, until }, at }: { notice: TransitNotice } & At) {
  const zone = useZoneAt()(at);
  const time = (ms: number) => formatDateTime(ms, undefined, zone);
  if (from === undefined && until === undefined) return null;
  return (
    <p className="muted">
      {until === undefined
        ? t("noticeSince", { time: time(from ?? 0) })
        : from === undefined
          ? t("noticeUntil", { time: time(until) })
          : `${time(from)} – ${time(until)}`}
    </p>
  );
}

/** A service notice in two lines at most; a tap shows the whole text and when it applies. */
function Notice({ notice, at }: { notice: TransitNotice } & At) {
  return (
    <details className={notice.general ? "notice" : "notice own"}>
      <summary>
        <Icon name={notice.general ? "info" : "warning"} size={14} />
        <span dir="auto">
          {notice.title}
          {notice.text ? <span className="notice-preview"> {notice.text}</span> : null}
        </span>
      </summary>
      <div className="notice-body">
        {notice.text ? <p dir="auto">{notice.text}</p> : null}
        <Period notice={notice} at={at} />
      </div>
    </details>
  );
}

/** The notices of a ride or a stop, each on its own. */
export function Notices({ notices, at }: { notices: TransitNotice[] | undefined } & At) {
  return notices?.map((n) => <Notice key={n.title + n.text} notice={n} at={at} />);
}

/** Each once: at a change both rides have what is about the stop. */
const distinct = (notices: TransitNotice[]) => [
  ...new Map(notices.map((n) => [n.title + n.text, n])).values(),
];

/** What concerns many lines (a holiday timetable), once for all of them and out of the way. */
export function GeneralNotices({ notices, at }: { notices: TransitNotice[] } & At) {
  const once = distinct(notices.filter((n) => n.general));
  if (once.length < 2) return <Notices notices={once} at={at} />;
  return (
    <details className="notice">
      <summary>
        <Icon name="info" size={14} />
        <span>{t("generalNotices", { n: formatCount(once.length) })}</span>
      </summary>
      <div className="notice-body">
        <Notices notices={once} at={at} />
      </div>
    </details>
  );
}

/** One line for a row of a list: the notice about it that matters most, and how many more. */
export function NoticeLine({ notices = [] }: { notices: TransitNotice[] | undefined }) {
  const [first, ...more] = distinct(notices.filter((n) => !n.general));
  if (!first) return null;
  return (
    <span className="notice-line">
      <Icon name="warning" size={14} />
      <span dir="auto">
        {first.title} {first.text}
      </span>
      {more.length ? <span>+{formatCount(more.length)}</span> : null}
    </span>
  );
}
