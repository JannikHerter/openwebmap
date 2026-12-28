import type { AirQuality, AirQualityResponse } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatTimeAt } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { LicensedText } from "../ui/LicensedText.tsx";
import { AIR_LEVELS, airCredit } from "./air.ts";

/** "Air quality: Good" from the nearest measuring station. */
export function AirQualityInfo({ lngLat }: { lngLat: LngLat }) {
  const { formatDistance } = useDistances();
  const zoneAt = useZoneAt();
  const [air, setAir] = useState<AirQuality>();
  const key = `${lngLat[0].toFixed(3)},${lngLat[1].toFixed(3)}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the position
  useEffect(() => {
    setAir(undefined);
    const controller = new AbortController();
    fetch(
      `/api/places/v1/air?lat=${lngLat[1].toFixed(5)}&lon=${lngLat[0].toFixed(5)}&eea=1&national=1`,
      {
        signal: withTimeout(controller.signal),
      },
    )
      .then((r) => (r.ok ? (r.json() as Promise<AirQualityResponse>) : undefined))
      .then((d) => d?.air && setAir(d.air))
      .catch(() => {});
    return () => controller.abort();
  }, [key]);

  if (!air) return null;
  const level = AIR_LEVELS[air.index] ?? "airModerate";
  return (
    <details className="air-quality">
      <summary>
        <span className={`air-dot air-${air.index}`} aria-hidden />
        {t("airQuality")}: <strong>{t(level)}</strong>
        <span className="muted"> · {formatTimeAt(Date.parse(air.measuredAt), zoneAt(lngLat))}</span>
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
