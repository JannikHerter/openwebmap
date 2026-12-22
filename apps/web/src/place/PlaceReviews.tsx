import type { ReviewsResponse } from "@openwebmap/shared";
import { type FormEvent, useEffect, useState } from "react";
import { formatDecimal } from "../lib/format.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, t, tn } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { normalize } from "../search/intent.ts";
import { nativeName, type Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { publishReview, ratingToStars } from "./mangrove.ts";
import { osmRef, ratedHere, rememberRated, reviewable } from "./ratings.ts";

/** "1 star", "4 stars", "3.5 stars" */
export const starsLabel = (n: number) => tn("reviewStars", n, { n: formatDecimal(n) });

/** How many of five stars are filled. Mangrove ratings: 0 is one star, 100 is five. */
const filledStars = (rating: number) => Math.max(1, Math.min(5, Math.round(ratingToStars(rating))));

/** A rating as five small stars, read as `label`. */
export const Stars = ({ filled, label }: { filled: number; label: string }) => (
  <span className="review-stars" role="img" aria-label={label}>
    {[1, 2, 3, 4, 5].map((n) => (
      <Icon key={n} name="star" size={16} filled={n <= filled} />
    ))}
  </span>
);

/** Who wrote it and when: "Anna, Nov 2026". */
const meta = (r: ReviewsResponse["reviews"][number]) =>
  [
    r.nickname,
    r.date ? new Date(r.date).toLocaleDateString(locale, { month: "short", year: "numeric" }) : "",
    r.modified ? t("reviewModified") : "",
  ]
    .filter(Boolean)
    .join(", ");

/** Open reviews (Mangrove) through the places service; texts are shown as plain text. */
export function PlaceReviews({ place }: { place: Place }) {
  const [data, setData] = useState<ReviewsResponse>();
  const [query, setQuery] = useState("");
  /** The name reviews are filed under (the local one). */
  const [subject, setSubject] = useState<string>();
  /** Writing a review; a number when it was started by tapping that many stars. */
  const [writing, setWriting] = useState<false | true | number>(false);
  const [published, setPublished] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    setData(undefined);
    setQuery("");
    // towns and areas get no reviews section: reviews are about places you visit
    if (!reviewable(place)) return;
    const controller = new AbortController();
    // Reviews are filed under the local name ("Kölner Dom"), whatever language the UI is in
    nativeName(place, controller.signal)
      .then((native) => {
        setSubject(native ?? place.name);
        const params = new URLSearchParams({
          name: native ?? place.name,
          lat: place.lngLat[1].toFixed(6),
          lon: place.lngLat[0].toFixed(6),
        });
        if (place.osm) params.set("osm", `${place.osm.type}/${place.osm.id}`);
        if (native) params.set("alt", place.name);
        if (place.tags?.wikipedia) params.set("wikipedia", place.tags.wikipedia);
        if (place.city) params.set("city", place.city);
        return fetch(`/api/places/v1/reviews?${params}`, {
          signal: withTimeout(controller.signal),
          // after publishing (here or after a trip): not the copy the browser keeps for half an hour
          ...(reload || ratedHere(osmRef(place)) ? { cache: "reload" as const } : {}),
        });
      })
      .then((r) => (r.ok ? (r.json() as Promise<ReviewsResponse>) : undefined))
      .then((d) => d && setData(d))
      .catch(() => {});
    return () => controller.abort();
  }, [place, reload]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new place starts afresh
  useEffect(() => {
    setWriting(false);
    setPublished(false);
  }, [place]);

  if (!data) return null;
  const write =
    writing && subject ? (
      <ReviewForm
        name={subject}
        place={place}
        {...(typeof writing === "number" ? { initialStars: writing } : {})}
        onCancel={() => setWriting(false)}
        onPublished={() => {
          setWriting(false);
          setPublished(true);
          setReload((n) => n + 1);
        }}
      />
    ) : published ? (
      <p className="muted review-source" role="status">
        {t("reviewThanks")}
      </p>
    ) : data.count ? (
      <p className="muted review-source">
        <button type="button" className="link-button" onClick={() => setWriting(true)}>
          {t("writeReview")}
        </button>
      </p>
    ) : (
      // nothing yet: a rating is one tap away (then the form, which says it's public)
      <div className="review-empty">
        <span className="muted">{t("noReviews")}</span>{" "}
        <span className="review-quick">
          <span className="muted">{t("rateIt")}</span>
          <StarButtons onPick={(n) => setWriting(n)} />
        </span>
        <p className="muted review-source">
          <LicensedText text={`${data.source} (${data.license})`} />
        </p>
      </div>
    );
  if (!data.count) return write;
  // Search all the opinions the service sent, including those beyond the preview.
  const written = data.reviews.filter((r) => r.opinion?.trim());
  const term = normalize(query);
  const visible = term
    ? written.filter((r) => normalize(r.opinion ?? "").includes(term))
    : data.reviews.slice(0, 3);
  return (
    <section className="place-reviews" aria-label={t("reviews")}>
      <h3>
        {t("reviews")}{" "}
        {data.average !== undefined ? (
          <Stars
            filled={filledStars(data.average)}
            label={t("reviewAverage", {
              n: formatDecimal(Math.round(ratingToStars(data.average) * 10) / 10),
            })}
          />
        ) : null}
        {data.count ? <span className="muted"> · {data.count}</span> : null}
      </h3>
      {written.length >= 2 ? (
        <label className="review-field">
          {t("searchReviews", { n: written.length })}
          <input
            type="search"
            dir="auto"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      ) : null}
      {visible.length ? (
        <ul>
          {visible.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: reviews have no stable id here
            <li key={i}>
              {r.rating !== undefined ? (
                <Stars
                  filled={filledStars(r.rating)}
                  label={starsLabel(Math.round(ratingToStars(r.rating) * 10) / 10)}
                />
              ) : null}{" "}
              {r.opinion ? <span>{r.opinion}</span> : null}
              {meta(r) ? (
                <span className="muted">
                  {r.opinion ? " · " : " "}
                  {meta(r)}
                </span>
              ) : null}
              <span className="muted">
                {" · "}
                <LicensedText
                  text={`${data.source} · ${r.license ?? data.license}`}
                  {...(r.url ? { href: r.url } : {})}
                />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted" role="status">
          {term ? t("noMatchingReviews") : t("noReviews")}
        </p>
      )}
      {write}
    </section>
  );
}

/** Five stars to tap, each a button ("4 stars"). */
export function StarButtons({
  onPick,
  label,
}: {
  onPick: (stars: number) => void;
  label?: string;
}) {
  return (
    <fieldset className="star-buttons" aria-label={label ?? t("reviewRating")}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          className="star-button"
          aria-label={starsLabel(n)}
          title={starsLabel(n)}
          onClick={() => onPick(n)}
        >
          <Icon name="star" size={24} />
        </button>
      ))}
    </fieldset>
  );
}

/** Stars and a few words, signed on this device and published openly (see mangrove.ts). */
function ReviewForm({
  name,
  place,
  initialStars,
  onCancel,
  onPublished,
}: {
  name: string;
  place: Place;
  initialStars?: number;
  onCancel: () => void;
  onPublished: () => void;
}) {
  const [rating, setRating] = useState<number | undefined>(initialStars);
  const [opinion, setOpinion] = useState("");
  const [nickname, setNickname] = useStored("review-nickname", "");
  const [state, setState] = useState<"idle" | "sending" | "failed" | "empty">("idle");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (rating === undefined && !opinion.trim()) {
      setState("empty");
      return;
    }
    setState("sending");
    publishReview({
      name,
      lngLat: place.lngLat,
      ...(rating !== undefined ? { stars: rating } : {}),
      opinion,
      nickname,
      ...(place.osm ? { osm: `${place.osm.type}/${place.osm.id}` } : {}),
    })
      .then(() => {
        rememberRated(osmRef(place));
        onPublished();
      })
      .catch(() => setState("failed"));
  };

  return (
    <form className="review-form" onSubmit={submit}>
      <fieldset className="review-rating">
        <legend>{t("reviewRating")}</legend>
        {[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className={rating !== undefined && n <= rating ? "on" : undefined}>
            <input
              type="radio"
              name="review-stars"
              value={n}
              checked={rating === n}
              onChange={() => setRating(n)}
              aria-label={starsLabel(n)}
            />
            <Icon name="star" size={24} filled={rating !== undefined && n <= rating} />
          </label>
        ))}
      </fieldset>
      <label className="review-field">
        <span>{t("reviewOpinion")}</span>
        <textarea
          value={opinion}
          maxLength={500}
          rows={3}
          onChange={(e) => setOpinion(e.target.value)}
        />
      </label>
      <label className="review-field">
        <span>{t("reviewNickname")}</span>
        <input
          type="text"
          value={nickname}
          maxLength={40}
          autoComplete="nickname"
          onChange={(e) => setNickname(e.target.value)}
        />
      </label>
      <p className="muted small">{t("reviewPublic")}</p>
      {state === "failed" || state === "empty" ? (
        <p className="status error" role="alert">
          {t(state === "failed" ? "reviewFailed" : "reviewNeedsRating")}
        </p>
      ) : null}
      <div className="review-actions">
        <button type="submit" className="action primary" disabled={state === "sending"}>
          {t("reviewPublish")}
        </button>
        <button type="button" className="action" onClick={onCancel}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}
