import type { PlaceReview, ReviewOriginal, ReviewsResponse } from "@openwebmap/shared";
import { type FormEvent, useEffect, useState } from "react";
import { formatDecimal } from "../lib/format.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, type MessageKey, t, tn } from "../lib/i18n.ts";
import { readStored, writeStored } from "../lib/storage.ts";
import { normalize } from "../search/intent.ts";
import { nativeName, type Place } from "../search/photon.ts";
import { ConfirmDialog } from "../ui/ConfirmDialog.tsx";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import {
  deleteReview,
  filledStars,
  MAX_NICKNAME,
  MAX_OPINION,
  type OwnReview,
  publishEdit,
  publishReview,
  type ReviewChange,
  ratingToStars,
  reviewToEdit,
} from "./mangrove.ts";
import { forgetSummary, osmRef, ratedHere, rememberRated, reviewable } from "./ratings.ts";
import { useOwnKeys } from "./reviewKeys.ts";

/** "1 star", "4 stars", "3.5 stars" */
export const starsLabel = (n: number) => tn("reviewStars", n, { n: formatDecimal(n) });

/** A rating as five small stars, read as `label`. */
export const Stars = ({ filled, label }: { filled: number; label: string }) => (
  <span className="review-stars" role="img" aria-label={label}>
    {[1, 2, 3, 4, 5].map((n) => (
      <Icon key={n} name="star" size={16} filled={n <= filled} />
    ))}
  </span>
);

/** Who wrote it and when: "Anna, Nov 2026". */
const meta = (r: PlaceReview) =>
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
  /** The review of this device in the form instead, as it was signed. */
  const [editing, setEditing] = useState<{ review: OwnReview; original: ReviewOriginal }>();
  /** What was just done here. */
  const [done, setDone] = useState<MessageKey>();
  const [reload, setReload] = useState(0);
  const ownKeys = useOwnKeys();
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
    setEditing(undefined);
    setDone(undefined);
  }, [place]);

  const said = done ? (
    <p className="muted review-source" role="status">
      {t(done)}
    </p>
  ) : null;
  // after a change the message stands alone until the new list is there, also when it never comes
  if (!data) return said;
  const changed = (what: MessageKey) => {
    setWriting(false);
    setEditing(undefined);
    setDone(what);
    // never the review as it was next to the message that it changed
    setData(undefined);
    rememberRated(osmRef(place));
    forgetSummary(place);
    setReload((n) => n + 1);
  };
  const write =
    writing && subject ? (
      <ReviewForm
        {...(typeof writing === "number" ? { stars: writing } : {})}
        onCancel={() => setWriting(false)}
        publish={async (review) => {
          await publishReview({
            name: subject,
            lngLat: place.lngLat,
            ...review,
            ...(place.osm ? { osm: osmRef(place) } : {}),
          });
          writeStored("review-nickname", review.nickname.trim());
          changed("reviewThanks");
        }}
      />
    ) : done === "reviewThanks" ? null : data.count ? (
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
  if (!data.count)
    return (
      <>
        {said}
        {write}
      </>
    );
  // this device's own first: they must be among the few shown to be edited
  const own = (r: PlaceReview): OwnReview | undefined =>
    r.id && r.kid && ownKeys.has(r.kid) ? { id: r.id, kid: r.kid } : undefined;
  const reviews = [...data.reviews.filter(own), ...data.reviews.filter((r) => !own(r))];
  // Search all the opinions the service sent, including those beyond the preview.
  const written = reviews.filter((r) => r.opinion?.trim());
  const term = normalize(query);
  const visible = term
    ? written.filter((r) => normalize(r.opinion ?? "").includes(term))
    : reviews.slice(0, 3);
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
            <li key={r.id ?? i}>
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
              {r.photos ? <ReviewPhotos photos={r.photos} /> : null}
              {editing && editing.review.id === r.id ? (
                <ReviewForm
                  original={editing.original}
                  onCancel={() => setEditing(undefined)}
                  publish={async (change) => {
                    if (await publishEdit(editing.review, editing.original, change))
                      changed("reviewChanged");
                    else setEditing(undefined);
                  }}
                />
              ) : (
                <OwnReviewActions
                  review={own(r)}
                  onEdit={setEditing}
                  onDeleted={() => changed("reviewDeleted")}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted" role="status">
          {term ? t("noMatchingReviews") : t("noReviews")}
        </p>
      )}
      {said}
      {write}
    </section>
  );
}

/** The reviewer's photos, small; a tap opens one whole. One that doesn't load is left out. */
function ReviewPhotos({ photos }: { photos: NonNullable<PlaceReview["photos"]> }) {
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const shown = photos.filter((p) => !broken.has(p.url));
  if (!shown.length) return null;
  return (
    <span className="review-photos">
      {shown.map((p) => (
        <a key={p.url} href={p.url} target="_blank" rel="noopener noreferrer">
          <img
            src={p.url}
            alt={p.label ?? t("reviewPhoto")}
            width={88}
            height={88}
            loading="lazy"
            decoding="async"
            onError={() => setBroken((b) => new Set(b).add(p.url))}
          />
        </a>
      ))}
    </span>
  );
}

/** Edit and delete, under a review that a key of this device signed. */
function OwnReviewActions({
  review,
  onEdit,
  onDeleted,
}: {
  review: OwnReview | undefined;
  onEdit: (e: { review: OwnReview; original: ReviewOriginal }) => void;
  onDeleted: () => void;
}) {
  const [state, setState] = useState<"idle" | "loading" | "failed" | "deleting">("idle");
  if (!review) return null;
  return (
    <span className="review-own">
      <button
        type="button"
        className="link-button"
        disabled={state === "loading"}
        onClick={() => {
          setState("loading");
          reviewToEdit(review)
            .then((original) => {
              setState("idle");
              onEdit({ review, original });
            })
            .catch(() => setState("failed"));
        }}
      >
        {t("reviewEdit")}
      </button>
      <button type="button" className="link-button" onClick={() => setState("deleting")}>
        {t("reviewDelete")}
      </button>
      {state === "failed" ? (
        <span className="status error" role="alert">
          {t("reviewChangeFailed")}
        </span>
      ) : null}
      {state === "deleting" ? (
        <ConfirmDialog
          title={t("reviewDelete")}
          text={t("reviewDeleteAsk")}
          action={t("reviewDelete")}
          failed={t("reviewChangeFailed")}
          run={async () => {
            await deleteReview(review);
            onDeleted();
          }}
          onClose={() => setState("idle")}
        />
      ) : null}
    </span>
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

/**
 * Stars and a few words, signed on this device and published openly (see mangrove.ts): a new
 * review, or the edit of one (`original`).
 */
function ReviewForm({
  stars,
  original,
  onCancel,
  publish,
}: {
  stars?: number;
  original?: ReviewOriginal;
  onCancel: () => void;
  publish: (review: ReviewChange) => Promise<void>;
}) {
  const [rating, setRating] = useState<number | undefined>(
    original?.rating !== undefined ? filledStars(original.rating) : stars,
  );
  const [opinion, setOpinion] = useState(original?.opinion ?? "");
  // the name last used, for a new review; an edit keeps the one the review has
  const originalName = String(original?.metadata.nickname ?? "");
  const [nickname, setNickname] = useState(() =>
    original ? originalName : readStored("review-nickname", ""),
  );
  const [state, setState] = useState<"idle" | "sending" | "failed" | "empty">("idle");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (rating === undefined && !opinion.trim()) {
      setState("empty");
      return;
    }
    setState("sending");
    publish({ ...(rating !== undefined ? { stars: rating } : {}), opinion, nickname }).catch(() =>
      setState("failed"),
    );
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
          // (one written with another app may be longer)
          maxLength={Math.max(MAX_OPINION, original?.opinion?.length ?? 0)}
          rows={3}
          onChange={(e) => setOpinion(e.target.value)}
        />
      </label>
      <label className="review-field">
        <span>{t("reviewNickname")}</span>
        <input
          type="text"
          value={nickname}
          maxLength={Math.max(MAX_NICKNAME, originalName.length)}
          autoComplete="nickname"
          onChange={(e) => setNickname(e.target.value)}
        />
      </label>
      <p className="muted small">{t("reviewPublic")}</p>
      {state === "failed" || state === "empty" ? (
        <p className="status error" role="alert">
          {t(
            state === "empty"
              ? "reviewNeedsRating"
              : original
                ? "reviewChangeFailed"
                : "reviewFailed",
          )}
        </p>
      ) : null}
      <div className="review-actions">
        <button type="submit" className="action primary" disabled={state === "sending"}>
          {t(original ? "reviewSave" : "reviewPublish")}
        </button>
        <button type="button" className="action" onClick={onCancel}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}
