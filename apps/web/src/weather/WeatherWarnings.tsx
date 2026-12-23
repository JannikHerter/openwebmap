import type { WarningsResponse, WeatherWarning } from "@openwebmap/shared";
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
};

const SEVERITY: Record<WeatherWarning["severity"], MessageKey> = {
  moderate: "wxModerate",
  severe: "wxSevere",
  extreme: "wxExtreme",
};

export async function fetchWarnings(
  points: LngLat[],
  signal: AbortSignal,
): Promise<WeatherWarning[]> {
  const q = points.map(([x, y]) => `${x.toFixed(4)},${y.toFixed(4)}`).join(";");
  // (the publishers this app can credit: the service leaves out the others)
  const sources = Object.keys(SOURCES).join(",");
  const res = await fetch(`/api/places/v1/warnings?points=${q}&sources=${sources}`, {
    signal: withTimeout(signal),
  });
  if (!res.ok) return [];
  return ((await res.json()) as WarningsResponse).warnings;
}

const SOURCES: Record<WeatherWarning["source"], MessageKey> = {
  dwd: "wxSource",
  knmi: "wxSourceKnmi",
  geosphere: "wxSourceGeosphere",
  meteolux: "wxSourceMeteolux",
};

/** "Source: KNMI (CC BY 4.0)": the publisher and its licence ("" for one this app doesn't know). */
export const warningSource = (w: WeatherWarning) => {
  const key = SOURCES[w.source] as MessageKey | undefined;
  return key ? t(key) : "";
};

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
 * the Netherlands (KNMI), Austria (GeoSphere) and Luxembourg (MeteoLux). The publisher's texts
 * are shown when they are in the UI language (DWD: German; KNMI: Dutch and English; MeteoLux:
 * French, German and English; GeoSphere sends none); otherwise only the translated type.
 */
export function WeatherWarnings({ points }: { points: LngLat[] }) {
  const [warnings, setWarnings] = useState<WeatherWarning[]>([]);
  const key = points.map((p) => p.join(",")).join(";");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the points
  useEffect(() => {
    setWarnings([]);
    if (!points.length) return;
    const controller = new AbortController();
    fetchWarnings(points, controller.signal)
      .then(setWarnings)
      .catch(() => {});
    return () => controller.abort();
  }, [key]);
  const zoneAt = useZoneAt();
  if (!warnings.length) return null;
  // a warning doesn't say where along the route it is: with several zones, the device's clock
  const zones = new Set(points.map(zoneAt));
  const timeZone = zones.size === 1 ? [...zones][0] : undefined;
  return (
    <section className="weather-warnings" aria-label={t("wxWarnings")}>
      {warnings.slice(0, 3).map((w) => (
        <details key={w.id} className={`weather-warning ${w.severity}`}>
          <summary>
            <Icon name="warning" size={16} />
            <span>
              <strong>{warningLabel(w)}</strong>
              {warningTime(w, timeZone) ? (
                <span className="muted"> · {warningTime(w, timeZone)}</span>
              ) : null}
            </span>
          </summary>
          <WarningText warning={w} />
          {warningSource(w) ? (
            <p className="muted small">
              <LicensedText text={warningSource(w)} />
            </p>
          ) : null}
        </details>
      ))}
    </section>
  );
}

export function WarningText({ warning: w }: { warning: WeatherWarning }) {
  const own = (w.lang ?? "de") === language;
  const text = own ? w : w.translations?.[language];
  if (!text?.headline) return null;
  return (
    <>
      <p>{text.headline}</p>
      {text.description ? <p>{text.description}</p> : null}
      {own && w.instruction ? <p className="muted">{w.instruction}</p> : null}
    </>
  );
}
