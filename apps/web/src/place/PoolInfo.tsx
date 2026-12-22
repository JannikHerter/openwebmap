import type { PoolOccupancy } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { formatAgo } from "../lib/format.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, t } from "../lib/i18n.ts";
import { OccupancyChart } from "../parking/UsualOccupancy.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { poolForCard } from "./zurichPools.ts";

/** The gateway returns all six pools together. Only the browser selects the venue. */
export function PoolInfo({ id, hours }: { id: string; hours: string | undefined }) {
  const [pool, setPool] = useState<PoolOccupancy>();
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch("/api/places/v1/zurich-pools", {
          signal: withTimeout(controller.signal),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const snapshot: Record<string, PoolOccupancy> = await res.json();
        setPool(snapshot[id]);
      } catch {
        // Keep the chart on a failed refresh, but recheck the age of the live reading.
        if (!controller.signal.aborted) setPool((last) => last && { ...last });
      }
    };
    void load();
    const timer = setInterval(load, 120_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
      controller.abort();
    };
  }, [id]);

  const card = pool && poolForCard(pool, hours, Date.now());
  if (!card) return null;
  const { live, chart, liveCount } = card;
  return (
    <section className="charging-info" aria-label={t("poolBusyness")}>
      <h3>{t("poolBusyness")}</h3>
      {live ? (
        <>
          <strong>
            {t("poolLevel", { level: live.level, count: live.count.toLocaleString(locale) })}
          </strong>
          <p className="muted small">{t("chargingReported", { ago: formatAgo(live.updated) })}</p>
        </>
      ) : null}
      <p className="muted small">
        <LicensedText text={t("poolSource")} />
      </p>
      {chart ? <OccupancyChart typical={chart} liveCount={liveCount} /> : null}
    </section>
  );
}
