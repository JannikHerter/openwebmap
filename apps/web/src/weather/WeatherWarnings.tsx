import type { WarningsResponse, WeatherWarning } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { formatDateTime } from "../lib/format.ts";
import { cumulative, type LngLat, pointAlong } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { language, type MessageKey, t } from "../lib/i18n.ts";
import { Icon } from "../ui/Icon.tsx";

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

async function fetchWarnings(points: LngLat[], signal: AbortSignal): Promise<WeatherWarning[]> {
  const q = points.map(([x, y]) => `${x.toFixed(4)},${y.toFixed(4)}`).join(";");
  const res = await fetch(`/api/places/v1/warnings?points=${q}`, { signal: withTimeout(signal) });
  if (!res.ok) return [];
  return ((await res.json()) as WarningsResponse).warnings;
}

/** Up to `n` evenly spaced points of a route (for "warnings along the route"). */
export function samplesAlong(shape: LngLat[], n = 60): LngLat[] {
  const cum = cumulative(shape);
  const total = cum[cum.length - 1] ?? 0;
  if (shape.length <= n || total === 0) return shape.slice(0, n);
  return Array.from({ length: n }, (_, i) => pointAlong(shape, cum, (total * i) / (n - 1)).point);
}

/**
 * Official weather warnings (Germany: Deutscher Wetterdienst) at a place or along a route.
 * DWD's own texts are German; they are shown in the German UI, the others get the type only.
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
  if (!warnings.length) return null;
  return (
    <section className="weather-warnings" aria-label={t("wxWarnings")}>
      {warnings.slice(0, 3).map((w) => (
        <details key={w.id} className={`weather-warning ${w.severity}`}>
          <summary>
            <Icon name="warning" size={16} />
            <span>
              <strong>
                {t(SEVERITY[w.severity])}: {t(GROUPS[w.group] ?? "wxOther")}
              </strong>
              {w.expires ? (
                <span className="muted">
                  {" "}
                  · {t("wxUntil", { time: formatDateTime(w.expires) })}
                </span>
              ) : null}
            </span>
          </summary>
          {language === "de" ? (
            <>
              <p>{w.headline}</p>
              {w.description ? <p>{w.description}</p> : null}
              {w.instruction ? <p className="muted">{w.instruction}</p> : null}
            </>
          ) : null}
          <p className="muted small">{t("wxSource")}</p>
        </details>
      ))}
    </section>
  );
}
