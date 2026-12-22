import { useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";

function point(place: Place) {
  const [lon, lat] = place.lngLat;
  const coordinates = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  const name = place.isMyLocation || !place.name ? coordinates : place.name;
  return {
    label: place.name,
    coordinates,
    text: name === coordinates ? coordinates : `${name}\n${coordinates}`,
    location: { latitude: +lat.toFixed(5), longitude: +lon.toFixed(5), addressLine1: name },
  };
}

type Point = ReturnType<typeof point>;

// https://developer.uber.com/docs/riders/ride-requests/tutorials/deep-links/introduction
// Build the universal link on the click only. No prefetch, referrer or OpenWebMap URL.
function openUber(start: Point, end: Point) {
  const params = new URLSearchParams({
    pickup: JSON.stringify(start.location),
    "drop[0]": JSON.stringify(end.location),
  });
  // Native URL readers may treat a form-encoded space as a literal plus.
  const query = params.toString().replaceAll("+", "%20");
  window.open(`https://m.uber.com/looking?${query}`, "_blank", "noopener,noreferrer");
}

type Preview = { loading: true } | { start: Point; end: Point } | null;

export function RideButton({ from, to }: { from: Place; to: Place }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<Preview>();
  const [copied, setCopied] = useState(false);

  async function show() {
    setCopied(false);
    dialog.current?.showModal();
    if (!from.isMyLocation && !to.isMyLocation) {
      setPreview({ start: point(from), end: point(to) });
      return;
    }
    // Either end can be "Your location" after a swap. Freeze one fresh fix for this
    // preview, and ignore a late reply if the user closed or reopened it.
    const pending = { loading: true } as const;
    setPreview(pending);
    const here = await myLocationPlace().catch(() => null);
    setPreview((current) => {
      if (current !== pending) return current;
      if (!here) return null;
      return {
        start: point(from.isMyLocation ? here : from),
        end: point(to.isMyLocation ? here : to),
      };
    });
  }

  const request =
    preview && "start" in preview
      ? `${t("rideRequest")}\n\n${t("ridePickup")} · ${preview.start.text}\n\n${t("to")} · ${preview.end.text}`
      : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(request);
      setCopied(true);
    } catch {
      window.prompt(t("rideCopy"), request);
    }
  };

  return (
    <>
      <button type="button" className="link-button" onClick={show} aria-haspopup="dialog">
        <Icon name="car" size={16} /> {t("getRide")}
      </button>
      <dialog
        ref={dialog}
        className="report-dialog ride-dialog"
        aria-label={t("getRide")}
        onClose={() => setPreview(undefined)}
      >
        <div className="ride-header">
          <h2>{t("getRide")}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label={t("close")}
            onClick={() => dialog.current?.close()}
          >
            <Icon name="close" />
          </button>
        </div>
        {preview && "start" in preview ? (
          <>
            {[preview.start, preview.end].map((p, i) => (
              <p key={i === 0 ? "pickup" : "destination"}>
                <strong>{i === 0 ? t("ridePickup") : t("to")}</strong>
                {p.label && p.label !== p.coordinates ? (
                  <>
                    {" "}
                    · <bdi>{p.label}</bdi>
                  </>
                ) : null}
                <br />
                <bdi dir="ltr">{p.coordinates}</bdi>
              </p>
            ))}
            <p className="dialog-note">{t("ridePrivacy")}</p>
            <div className="ride-actions">
              <button
                type="button"
                className="action"
                onClick={() => openUber(preview.start, preview.end)}
              >
                <Icon name="arrow-slight-right" size={16} /> {t("rideUber")}
              </button>
              {typeof navigator.share === "function" ? (
                <button
                  type="button"
                  className="action"
                  onClick={() => navigator.share({ text: request }).catch(() => {})}
                >
                  <Icon name="share" size={16} /> {t("rideShare")}
                </button>
              ) : null}
              <button type="button" className="action" onClick={copy}>
                <Icon name="copy" size={16} /> {copied ? t("copied") : t("rideCopy")}
              </button>
            </div>
          </>
        ) : (
          <p role="status">{preview === null ? t("locationUnavailable") : t("loading")}</p>
        )}
      </dialog>
    </>
  );
}
