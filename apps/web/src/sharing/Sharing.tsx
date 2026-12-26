import type { SharingMap, SharingPoint, SharingProvider } from "@openwebmap/shared/sharing";
import { useEffect, useRef, useState } from "react";
import { formatAgo } from "../lib/format.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { LicensedText } from "../ui/LicensedText.tsx";

export function sharingUrl([lon, lat]: readonly number[], params: URLSearchParams) {
  return `/api/transit/v1/sharing?credits=1&lat=${lat}&lon=${lon}&${params}`;
}

export function stationUrl(place: Place) {
  const card =
    place.category === "amenity=bicycle_rental"
      ? "bike"
      : place.category === "amenity=car_sharing"
        ? "car"
        : undefined;
  if (!card) return;
  const q = new URLSearchParams({ card, name: place.localName || place.name });
  for (const key of ["brand", "network", "operator", "ref"]) {
    const value = place.tags?.[key];
    if (value) q.set(key, value);
  }
  return sharingUrl(place.lngLat, q);
}

// Only the current view, never a saved place, a hidden tab or an offline cache.
// Forget the answer after a minute even if the next request fails.
export function useSharing(url?: string) {
  const [result, setResult] = useState<{ url: string; data?: SharingMap; failed?: boolean }>();
  const reload = useRef<() => void>(undefined);
  useEffect(() => {
    setResult(undefined);
    if (!url) return;
    let active: AbortController | undefined;
    const load = async () => {
      active?.abort();
      setResult(undefined);
      if (document.hidden) return;
      const c = new AbortController();
      active = c;
      try {
        const res = await fetch(url, { cache: "no-store", signal: withTimeout(c.signal) });
        if (!res.ok) throw new Error(String(res.status));
        const data: SharingMap = await res.json();
        if (!Array.isArray(data.points) || !Array.isArray(data.providers))
          throw new Error("sharing");
        if (!c.signal.aborted) setResult({ url, data });
      } catch {
        if (!c.signal.aborted) setResult({ url, failed: true });
      }
    };
    reload.current = load;
    void load();
    const timer = setInterval(load, 60000);
    document.addEventListener("visibilitychange", load);
    return () => {
      active?.abort();
      reload.current = undefined;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [url]);
  return { ...(result?.url === url && result), retry: () => reload.current?.() };
}

export function Credit({ provider }: { provider: SharingProvider }) {
  const { name, licence, url } = provider.credit;
  return <LicensedText text={`${name} (${licence})`} href={url} />;
}

export function Reading({
  point: p,
  provider,
}: {
  point: SharingPoint;
  provider: SharingProvider;
}) {
  const unknown = t("sharingUnknown");
  const count = {
    bike: t("sharingBikes"),
    car: t("sharingCars"),
    scooter: t("sharingScooters"),
    vehicle: t("sharingVehicles"),
  };
  const vehicle = {
    bike: t("bike"),
    car: t("car"),
    scooter: t("sharingScooter"),
    vehicle: t("sharingVehicle"),
  };
  return (
    <div className="sharing-reading">
      <strong>{p.station ?? vehicle[p.kind]}</strong>
      <div>
        {[provider.name, provider.operator !== provider.name && provider.operator]
          .filter(Boolean)
          .join(" · ")}
      </div>
      {p.station !== undefined && (
        <b>
          {count[p.kind]} {p.available ?? unknown} · {t("sharingDocks")} {p.docks ?? unknown}
        </b>
      )}
      <div className="muted small">
        {p.at && <>{t("chargingReported", { ago: formatAgo(new Date(p.at).toISOString()) })} · </>}
        <Credit provider={provider} />
      </div>
    </div>
  );
}

export function SharingStation({ place }: { place: Place }) {
  const { data } = useSharing(stationUrl(place));
  const point = data?.points[0];
  const provider = data?.providers.find((p) => p.id === point?.provider);
  return point && provider ? (
    <section className="charging-info" aria-label={t("layerSharing")}>
      <Reading point={point} provider={provider} />
    </section>
  ) : null;
}
