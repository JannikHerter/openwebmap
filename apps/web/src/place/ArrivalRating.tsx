import { useState } from "react";
import { t } from "../lib/i18n.ts";
import { nativeName, type Place } from "../search/photon.ts";
import { publishReview, starsToRating } from "./mangrove.ts";
import { StarButtons, stars, starsLabel } from "./PlaceReviews.tsx";
import { askAfterArrival, osmRef, rememberRated, turnPromptOff } from "./ratings.ts";

/**
 * At the end of a trip to a place: "How was it?" with five stars. A tap only picks the stars;
 * publishing is a second, explicit tap under the notice that it's public. Nothing is sent
 * before that, and the question isn't asked again for a place rated on this device, or at all
 * once turned off. The review says it was a first-hand visit (`is_personal_experience`).
 */
export function ArrivalRating({ place }: { place: Place }) {
  // decided once per arrival: rating it mustn't make the question vanish before the thanks
  const [asking, setAsking] = useState(() => askAfterArrival(place));
  const [picked, setPicked] = useState<number>();
  const [state, setState] = useState<"idle" | "sending" | "failed" | "done">("idle");
  if (state === "done")
    return (
      <p className="arrival-rating" role="status">
        {t("reviewThanks")}
      </p>
    );
  if (!asking) return null;
  const question = t("arrivalRate", { name: place.name });

  const publish = async () => {
    if (picked === undefined) return;
    setState("sending");
    try {
      // filed under the local name ("Kölner Dom"), as on the place card
      const native = await nativeName(place).catch(() => undefined);
      await publishReview({
        name: native ?? place.name,
        lngLat: place.lngLat,
        stars: picked,
        visited: true,
        ...(place.osm ? { osm: osmRef(place) } : {}),
      });
      rememberRated(osmRef(place));
      setState("done");
    } catch {
      setState("failed");
    }
  };

  return (
    <div className="arrival-rating">
      {picked === undefined ? (
        <>
          <span>{question}</span>
          <div className="review-actions">
            <StarButtons label={question} onPick={setPicked} />
            <button
              type="button"
              className="link-button"
              onClick={() => {
                turnPromptOff();
                setAsking(false);
              }}
            >
              {t("reviewPromptOff")}
            </button>
          </div>
        </>
      ) : (
        <>
          <span>
            {question}{" "}
            <span className="review-stars" role="img" aria-label={starsLabel(picked)}>
              {stars(starsToRating(picked))}
            </span>
          </span>
          <p className="muted small">{t("arrivalRatePublic")}</p>
          {state === "failed" ? (
            <p className="status error" role="alert">
              {t("reviewFailed")}
            </p>
          ) : null}
          <div className="review-actions">
            <button
              type="button"
              className="action primary"
              disabled={state === "sending"}
              onClick={() => void publish()}
            >
              {t("reviewPublish")}
            </button>
            <button
              type="button"
              className="action"
              onClick={() => {
                setPicked(undefined);
                setState("idle");
              }}
            >
              {t("cancel")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
