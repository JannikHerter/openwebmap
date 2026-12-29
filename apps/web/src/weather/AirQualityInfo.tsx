import type { AirQuality, AirQualityResponse } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatDateTimeAt } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { LicensedText } from "../ui/LicensedText.tsx";
import { AIR_LEVELS, airCredit } from "./air.ts";

// Same cadence as the map. The publishers update hourly at different times.
const REFRESH_MS = 15 * 60_000;
// The service drops measurements older than four hours (places/air/hourly.ts).
const MAX_AGE_MS = 4 * 3_600_000;

type Reading = { url: string; air: AirQuality; expires: number };

function usePlaceAir([lon, lat]: LngLat) {
  const url = `/api/places/v1/air?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&eea=1&national=1`;
  const [reading, setReading] = useState<Reading>();
  useEffect(() => {
    let current: Reading | undefined;
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let refreshAt = 0;
    // Check both deadlines on return. A cached reply can expire before the next request.
    function update() {
      clearTimeout(timer);
      if (document.hidden) return;
      const now = Date.now();
      if (current && !(now < current.expires)) current = undefined;
      setReading(current);
      if (navigator.onLine && now >= refreshAt) {
        refreshAt = now + REFRESH_MS;
        controller?.abort();
        controller = new AbortController();
        const signal = withTimeout(controller.signal);
        fetch(url, { signal })
          .then((r) => (r.ok ? (r.json() as Promise<AirQualityResponse>) : undefined))
          .then((reply) => {
            if (signal.aborted || !reply) return;
            const air = reply.air;
            current = air && { url, air, expires: Date.parse(air.measuredAt) + MAX_AGE_MS + 1 };
            update();
          })
          // A failure leaves a still valid reading in place. An empty answer clears it.
          .catch(() => {});
      }
      const next = Math.min(current?.expires ?? Infinity, navigator.onLine ? refreshAt : Infinity);
      if (Number.isFinite(next)) timer = setTimeout(update, next - now);
    }
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("online", update);
    return () => {
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("online", update);
    };
  }, [url]);
  return reading?.url === url ? reading.air : undefined;
}

/** "Air quality: Good" from the nearest measuring station. */
export function AirQualityInfo({ lngLat }: { lngLat: LngLat }) {
  const { formatDistance } = useDistances();
  const zoneAt = useZoneAt();
  const air = usePlaceAir(lngLat);
  if (!air) return null;
  const level = AIR_LEVELS[air.index] ?? "airModerate";
  return (
    <details className="air-quality">
      <summary>
        <span className={`air-dot air-${air.index}`} aria-hidden />
        {t("airQuality")}: <strong>{t(level)}</strong>
        <span className="muted"> · {formatDateTimeAt(air.measuredAt, zoneAt(lngLat))}</span>
        {air.provisional && <span className="muted"> · {t("airProvisional")}</span>}
      </summary>
      <p className="muted">
        {air.components.map((c) => `${c.code} ${c.value} ${c.unit}`).join(" · ")}
      </p>
      <p className="muted">
        {t("airStation", { station: air.station, distance: formatDistance(air.distanceM) })} ·{" "}
        <LicensedText text={`${airCredit(air.source)} (${air.license})`} />
      </p>
    </details>
  );
}
