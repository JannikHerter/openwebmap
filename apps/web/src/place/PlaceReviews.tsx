import type { ReviewsResponse } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { locale, t } from "../lib/i18n.ts";
import { nativeName, type Place } from "../search/photon.ts";

const stars = (rating: number) => {
  const full = Math.round(rating / 20);
  return "★".repeat(full) + "☆".repeat(5 - full);
};

/** Who wrote it and when: "Anna, Nov 2026". */
const meta = (r: ReviewsResponse["reviews"][number]) =>
  [
    r.nickname,
    r.date ? new Date(r.date).toLocaleDateString(locale, { month: "short", year: "numeric" }) : "",
  ]
    .filter(Boolean)
    .join(", ");

/** Open reviews (Mangrove) through the places service; texts are shown as plain text. */
export function PlaceReviews({ place }: { place: Place }) {
  const [data, setData] = useState<ReviewsResponse>();
  useEffect(() => {
    setData(undefined);
    // towns and areas get no reviews section: reviews are about places you visit
    if (place.isPin || !place.name || /^(place|boundary)[:=]/.test(place.category ?? "")) return;
    const controller = new AbortController();
    // Reviews are filed under the local name ("Kölner Dom"), whatever language the UI is in
    nativeName(place, controller.signal)
      .then((native) => {
        const params = new URLSearchParams({
          name: native ?? place.name,
          lat: place.lngLat[1].toFixed(6),
          lon: place.lngLat[0].toFixed(6),
        });
        if (place.osm) params.set("osm", `${place.osm.type}/${place.osm.id}`);
        if (native) params.set("alt", place.name);
        return fetch(`/api/places/v1/reviews?${params}`, {
          signal: withTimeout(controller.signal),
        });
      })
      .then((r) => (r.ok ? (r.json() as Promise<ReviewsResponse>) : undefined))
      .then((d) => d && setData(d))
      .catch(() => {});
    return () => controller.abort();
  }, [place]);

  if (!data) return null;
  if (!data.count)
    return (
      <p className="muted review-source">
        <a href={data.writeUrl} target="_blank" rel="noopener noreferrer">
          {t("writeFirstReview")}
        </a>{" "}
        · {data.source}
      </p>
    );
  return (
    <section className="place-reviews" aria-label={t("reviews")}>
      <h3>
        {t("reviews")}
        {data.average !== undefined ? (
          <span
            className="review-stars"
            role="img"
            aria-label={t("reviewAverage", { n: (data.average / 20).toFixed(1) })}
          >
            {" "}
            {stars(data.average)}
          </span>
        ) : null}
        {data.count ? <span className="muted"> · {data.count}</span> : null}
      </h3>
      {data.reviews.length ? (
        <ul>
          {data.reviews.slice(0, 3).map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: reviews have no stable id here
            <li key={i}>
              {r.rating !== undefined ? (
                <span className="review-stars" aria-hidden>
                  {stars(r.rating)}{" "}
                </span>
              ) : null}
              {r.opinion ? <span>{r.opinion}</span> : null}
              {meta(r) ? (
                <span className="muted">
                  {r.opinion ? " · " : " "}
                  {meta(r)}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{t("noReviews")}</p>
      )}
      <p className="muted review-source">
        <a href={data.writeUrl} target="_blank" rel="noopener noreferrer">
          {t("writeReview")}
        </a>{" "}
        · {data.source} ({data.license})
      </p>
    </section>
  );
}
