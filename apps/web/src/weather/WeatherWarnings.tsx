import type { WarningAreasResponse, WarningsResponse, WeatherWarning } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { formatDateTimeAt } from "../lib/format.ts";
import { cumulative, type LngLat, pointAlong } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { language, type MessageKey, t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";

const GROUPS: Record<string, MessageKey> = {
  WIND: "wxWind",
  ROAD: "wxRoad",
  PEDESTRIAN: "wxPedestrian",
  DUST: "wxDust",
  MELT: "wxMelt",
  RAIN: "wxRain",
  SLIPPERINESS: "wxIce",
  FROST: "wxFrost",
  SNOWFALL: "wxSnow",
  SNOWDRIFT: "wxSnow",
  THUNDERSTORM: "wxThunderstorm",
  HAIL: "wxThunderstorm",
  FOG: "wxFog",
  HEAT: "wxHeat",
  UV: "wxHeat",
  THAW: "wxRain",
  // MeteoAlarm's own
  SNOW_ICE: "wxSnowIce",
  FLOOD: "wxFlood",
  COASTAL: "wxCoastal",
  MARINE: "wxMarine",
  AVALANCHE: "wxAvalanche",
  FIRE: "wxFire",
  DROUGHT: "wxDrought",
};

const SEVERITY: Record<WeatherWarning["severity"], MessageKey> = {
  moderate: "wxModerate",
  severe: "wxSevere",
  extreme: "wxExtreme",
};

/**
 * The service polls MeteoAlarm every four minutes and caches point answers for one.
 * Another four on screen keeps the total within MeteoAlarm's ten-minute limit.
 */
export const WARNINGS_REFRESH_MS = 4 * 60_000;

export async function fetchWarnings(
  points: LngLat[],
  signal: AbortSignal,
): Promise<WarningsResponse> {
  const q = points.map(([x, y]) => `${x.toFixed(4)},${y.toFixed(4)}`).join(";");
  const res = await fetch(`/api/places/v1/warnings?points=${q}&sources=${WARNING_SOURCES}`, {
    signal: withTimeout(signal),
  });
  if (!res.ok) throw new Error(`warnings: HTTP ${res.status}`);
  const answer = (await res.json()) as WarningsResponse;
  if (!Array.isArray(answer.warnings)) throw new Error("Missing warnings");
  return Array.isArray(answer.coverage) && answer.coverage.length === points.length
    ? answer
    : { warnings: answer.warnings };
}

/** Only a complete answer at every sample can confirm an empty list. */
export function warningNote({ coverage, warnings }: WarningsResponse): string | undefined {
  if (coverage?.includes("old")) return t("wxOutdated");
  if (!coverage?.length || coverage.every((c) => c === "none"))
    return t(warnings.length ? "wxIncomplete" : "wxUnavailable");
  if (coverage.some((c) => c !== "covered")) return t("wxIncomplete");
  if (!warnings.length) return t(coverage.length === 1 ? "wxNoneHere" : "wxNoneSampled");
  return undefined;
}

/** These warnings with their texts, and their areas as published (the map has simplified ones). */
export async function fetchWarningAreas(
  ids: string[],
  signal: AbortSignal,
): Promise<WarningAreasResponse> {
  // (the server takes at most 50)
  const q = ids.slice(0, 50).map((id) => `id=${encodeURIComponent(id)}`);
  const res = await fetch(`/api/places/v1/warnings/areas?${q.join("&")}`, {
    signal: withTimeout(signal),
  });
  if (!res.ok) throw new Error(`warning areas: HTTP ${res.status}`);
  return (await res.json()) as WarningAreasResponse;
}

const SOURCES: Record<WeatherWarning["source"], MessageKey> = {
  dwd: "wxSource",
  knmi: "wxSourceKnmi",
  geosphere: "wxSourceGeosphere",
  meteolux: "wxSourceMeteolux",
  meteoalarm: "wxSourceMeteoalarm",
  dhmz: "wxSourceDhmz",
  aemet: "wxSourceAemet",
  fmi: "wxSourceFmi",
  anm: "wxSourceAnm",
};

/** The publishers this app can credit, as the service takes them: it leaves out the others. */
export const WARNING_SOURCES = Object.keys(SOURCES).join(",");

/** "Source: KNMI (CC BY 4.0)": the publisher and its licence ("" for one this app doesn't know). */
const sourceLine = (source: WeatherWarning["source"]) => {
  const key = SOURCES[source] as MessageKey | undefined;
  return key ? t(key) : "";
};

/**
 * " · MeteoSwiss, issued Wed 12:31": MeteoAlarm's terms ask for the national service and the
 * time of issue wherever a warning of its is shown.
 */
export function WarningIssuer({
  warning: w,
  timeZone,
}: {
  warning: WeatherWarning;
  timeZone?: string | undefined;
}) {
  if (!w.issuer || !w.issued) return null;
  return (
    <span className="muted">
      {" · "}
      <bdi>{w.issuer}</bdi>, {t("wxIssued", { time: formatDateTimeAt(w.issued, timeZone) })}
    </span>
  );
}

/** MeteoAlarm's terms ask for exactly this sentence, so it isn't translated. */
const METEOALARM_DISCLAIMER =
  "Time delays between this website and the www.meteoalarm.org website are possible. For the most up-to-date awareness information as published by the participating National Meteorological and Hydrological Services, please refer to www.meteoalarm.org.";

/** The publishers of these warnings, each once, and MeteoAlarm's link and disclaimer (its terms). */
export const WarningCredits = ({ warnings }: { warnings: WeatherWarning[] }) => (
  <SourceCredits sources={warnings.map((w) => w.source)} />
);

/** `note`: what to add to a publisher's line. */
export function SourceCredits({
  sources,
  note = () => "",
}: {
  sources: WeatherWarning["source"][];
  note?: (source: WeatherWarning["source"]) => string;
}) {
  const known = [...new Set(sources)].filter(sourceLine);
  const lines = known.map((source) => sourceLine(source) + note(source));
  if (known.includes("meteoalarm") || known.includes("dhmz")) lines.push(METEOALARM_DISCLAIMER);
  return lines.map((line) => (
    <p
      key={line}
      className="muted small"
      dir="auto"
      lang={line === METEOALARM_DISCLAIMER ? "en" : undefined}
    >
      <LicensedText text={line} />
    </p>
  ));
}

/** "Severe weather warning: icy roads", in the UI language. */
export const warningLabel = (w: WeatherWarning) =>
  `${t(SEVERITY[w.severity])}: ${t(GROUPS[w.group] ?? "wxOther")}`;

/** Up to `n` evenly spaced points of a route (for "warnings along the route"). */
export function samplesAlong(shape: LngLat[], n = 60): LngLat[] {
  const cum = cumulative(shape);
  const total = cum[cum.length - 1] ?? 0;
  if (shape.length <= n || total === 0) return shape.slice(0, n);
  return Array.from({ length: n }, (_, i) => pointAlong(shape, cum, (total * i) / (n - 1)).point);
}

/** "from Wed 14:00 until Wed 20:00" for one ahead, "until 20:00" for one in force. */
export function warningTime(w: WeatherWarning, timeZone?: string): string {
  const parts: string[] = [];
  if (w.onset && Date.parse(w.onset) > Date.now())
    parts.push(t("wxFrom", { time: formatDateTimeAt(w.onset, timeZone) }));
  if (w.expires) parts.push(t("wxUntil", { time: formatDateTimeAt(w.expires, timeZone) }));
  return parts.join(" ");
}

/**
 * Official weather warnings at a place or along a route, from Germany (Deutscher Wetterdienst),
 * the Netherlands (KNMI), Austria (GeoSphere) and Luxembourg (MeteoLux), elsewhere from the
 * national services through MeteoAlarm. The publisher's texts are shown when they are in the UI
 * language (DWD: German; KNMI: Dutch and English; MeteoLux: French, German and English;
 * GeoSphere sends none; MeteoAlarm: always, see WarningText); otherwise only the translated type.
 */
export function WeatherWarnings({ points }: { points: LngLat[] }) {
  const [result, setResult] = useState<{ key: string; answer: WarningsResponse }>();
  const key = points.map((p) => p.join(",")).join(";");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the points
  useEffect(() => {
    setResult(undefined);
    if (!points.length) return;
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let refreshAt = 0;
    let answer: WarningsResponse | undefined;
    // Wake at the next expiry or poll. Coming back to the tab checks both deadlines
    // without starting another request after a brief switch away.
    const update = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const now = Date.now();
      if (now >= refreshAt) {
        refreshAt = now + WARNINGS_REFRESH_MS;
        controller?.abort();
        controller = new AbortController();
        const { signal } = controller;
        const show = (found: WarningsResponse) => {
          if (signal.aborted) return;
          answer = found;
          update();
        };
        fetchWarnings(points, signal)
          .then(show)
          // A failed refresh loses coverage but does not cancel a warning.
          .catch(() => show({ warnings: answer?.warnings ?? [] }));
      }
      let next = refreshAt;
      if (answer) {
        const warnings = answer.warnings.filter(({ expires }) => {
          if (!expires) return true;
          const end = Date.parse(expires);
          if (end <= now) return false;
          if (end < next) next = end;
          return true;
        });
        setResult({ key, answer: { ...answer, warnings } });
      }
      timer = setTimeout(update, next - now);
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
      controller?.abort();
    };
  }, [key]);
  const zoneAt = useZoneAt();
  if (result?.key !== key) return null;
  const { warnings } = result.answer;
  const note = warningNote(result.answer);
  // a warning doesn't say where along the route it is: with several zones, the device's clock
  const zones = new Set(warnings.length ? points.map(zoneAt) : []);
  const timeZone = zones.size === 1 ? [...zones][0] : undefined;
  return (
    <section className="weather-warnings" aria-label={t("wxWarnings")}>
      {warnings.slice(0, 3).map((w) => (
        <WarningDetails key={w.id} warning={w} timeZone={timeZone} />
      ))}
      {note ? <span className="muted small">{note}</span> : null}
    </section>
  );
}

/** Where a warning's outline is from, and whether the map misses some of its areas. */
export function WarningNotes({ warning: w }: { warning: WeatherWarning }) {
  const notes = [
    ...(w.osmArea ? [t("wxOsmArea", { area: w.osmArea })] : []),
    ...(w.osmArea === undefined ? [] : [t("wxOsmOutline")]),
    ...(w.areasMissing ? [t("wxAreasMissing")] : []),
  ];
  return notes.length ? <p className="muted">{notes.join(" ")}</p> : null;
}

/** One warning: what, when and by whom, and opened its texts and source. */
export function WarningDetails({
  warning: w,
  timeZone,
}: {
  warning: WeatherWarning;
  timeZone?: string | undefined;
}) {
  return (
    <details className={`weather-warning ${w.severity}`}>
      <summary>
        <Icon name="warning" size={16} />
        <span>
          <strong>{warningLabel(w)}</strong>
          {warningTime(w, timeZone) ? (
            <span className="muted"> · {warningTime(w, timeZone)}</span>
          ) : null}
          <WarningIssuer warning={w} timeZone={timeZone} />
        </span>
      </summary>
      <WarningText warning={w} />
      <WarningNotes warning={w} />
      <WarningCredits warnings={[w]} />
    </details>
  );
}

export const showOriginal = (w: WeatherWarning) =>
  ["meteoalarm", "dhmz", "aemet", "fmi", "anm"].includes(w.source);

/**
 * The publisher's texts, in the UI language if it has them. MeteoAlarm's (whose terms ask for the
 * original next to our translated type) else in English, or in the service's own language.
 */
export function WarningText({ warning: w }: { warning: WeatherWarning }) {
  const own = w.lang ?? "de";
  const textIn = (lang: string) => (lang === own ? w : w.translations?.[lang]);
  const lang = showOriginal(w)
    ? ([language, "en"].find((l) => textIn(l)?.headline) ?? own)
    : language;
  const text = textIn(lang);
  if (!text?.headline) return null;
  return (
    <div lang={lang} dir="auto" className={w.source}>
      <p>{text.headline}</p>
      {text.description ? <p>{text.description}</p> : null}
      {text.instruction ? <p className="muted">{text.instruction}</p> : null}
    </div>
  );
}
