import type { PlaceMediaResponse, PlacePhoto } from "@openwebmap/shared";
import { useEffect, useRef, useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { language, t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { useAppState } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { mediaNames } from "./mediaNames.ts";
import { panoramaxTag } from "./panoramax.ts";

/**
 * The longest a card waits for its tags before it asks for photos, for a lookup that hangs (each
 * lookup ends the wait as it ends: with tags, without, or failed).
 */
const PROVISIONAL_WAIT_MS = 800;

/**
 * Whether the card shows a photo's small version (500 px wide, else 960 px) on this screen: its
 * width is the sheet's on a phone, the panel's (400 px) elsewhere. The places service fetches the
 * first photo in this size ahead, so the card asks for exactly that one (no srcset left to the
 * browser). Chosen as Chrome chose from the srcset: the small one up to the geometric mean of
 * the two widths (a 1.5× laptop still gets the small one).
 */
function smallPhotos(): boolean {
  const width = window.matchMedia("(max-width: 767px)").matches ? window.innerWidth : 400;
  return width * window.devicePixelRatio <= Math.sqrt(500 * 960);
}

/**
 * Photos and a short description for a place, from Wikimedia Commons, Wikipedia/Wikidata and
 * Panoramax — always through our own places service (/api/places), never directly, so users'
 * browsers don't contact third parties.
 */
export function usePlaceMedia(place: Place): PlaceMediaResponse | undefined {
  const { lookingUp, lookedUp } = useAppState();
  const [media, setMedia] = useState<PlaceMediaResponse | undefined>();
  /** The request of a card still waiting for its tags (PROVISIONAL_WAIT_MS). */
  const waiting = useRef<(() => void) | undefined>(undefined);
  const tags = place.tags ?? {};
  const names = mediaNames(place);
  const key = [
    place.id,
    names,
    tags.wikidata,
    tags.wikipedia,
    tags.image,
    tags.wikimedia_commons,
    panoramaxTag(tags),
  ].join("|");

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the inputs
  useEffect(() => {
    setMedia(undefined);
    const controller = new AbortController();
    const params = new URLSearchParams({
      lat: place.lngLat[1].toFixed(6),
      lon: place.lngLat[0].toFixed(6),
      lang: language,
    });
    if (tags.wikidata) params.set("wikidata", tags.wikidata);
    if (tags.wikipedia) params.set("wikipedia", tags.wikipedia);
    if (tags.image) params.set("image", tags.image);
    if (tags.wikimedia_commons) params.set("commons", tags.wikimedia_commons);
    const panoramax = panoramaxTag(tags);
    if (panoramax) params.set("panoramax", panoramax);
    if (names) params.set("name", names);
    params.set("hero", smallPhotos() ? "small" : "full");
    let asked = false;
    const load = () => {
      if (asked) return;
      asked = true;
      fetch(`/api/places/v1/media?${params}`, { signal: withTimeout(controller.signal) })
        .then((r) => (r.ok ? (r.json() as Promise<PlaceMediaResponse>) : undefined))
        .then((m) => m && setMedia(m))
        .catch(() => {});
    };
    // a tapped label (MapInteractions) or a place known by its OSM id (PlaceCard's lookup):
    // its tags follow in a moment, and with them another request. A request with the name
    // before that would cost the service a search that is thrown away (one at a time)
    const tagsFollow =
      !place.tags && !!names && (lookingUp === place.id || (!!place.osm && !place.isPin));
    const timer = tagsFollow ? setTimeout(load, PROVISIONAL_WAIT_MS) : undefined;
    if (!timer) load();
    waiting.current = timer ? load : undefined;
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key]);
  // its tags came and none of them changed the request (a place the index has without any), or
  // its lookup ended without any (a label the index doesn't surely have, a failed lookup): no
  // reason to wait any longer
  useEffect(() => {
    if (place.tags || lookedUp === place.id) waiting.current?.();
  }, [place.tags, lookedUp, place.id]);

  return media;
}

function Attribution({ photo }: { photo: PlacePhoto }) {
  const parts = [photo.author, photo.license].filter(Boolean).join(" · ");
  return (
    <span className="photo-attribution">
      <LicensedText
        text={`${
          photo.kind === "street"
            ? `${t("streetView")} · `
            : photo.via === "nearby"
              ? `${t("photoNearby")} · `
              : ""
        }${parts ? `© ${parts} · ` : ""}${photo.source}`}
        href={photo.sourceUrl}
      />
    </span>
  );
}

/** Large first photo with attribution, the others as a strip of thumbnails. */
export function PhotoGallery({ photos: all, name }: { photos: PlacePhoto[]; name: string }) {
  const [index, setIndex] = useState(0);
  /** Photos whose image didn't load (publisher down, removed): left out, not a grey box. */
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  /** Photos whose small version failed: shown at full size instead. */
  const [fullOnly, setFullOnly] = useState<ReadonlySet<string>>(new Set());
  // biome-ignore lint/correctness/useExhaustiveDependencies: start at the first photo for a new place
  useEffect(() => {
    setIndex(0);
    setBroken(new Set());
    setFullOnly(new Set());
  }, [all]);
  const small = smallPhotos();
  const photos = all.filter((p) => !broken.has(p.url));
  const current = photos[index] ?? photos[0];
  if (!current) return null;
  const failed = (photo: PlacePhoto) => {
    // the small size first: the full one may still be there
    if (photo.smallUrl && small && !fullOnly.has(photo.url)) {
      setFullOnly((f) => new Set(f).add(photo.url));
      return;
    }
    setBroken((b) => new Set(b).add(photo.url));
    setIndex(0);
  };
  return (
    <figure className="place-photos">
      <div className="photo-hero">
        <img
          key={current.url}
          src={
            current.smallUrl && small && !fullOnly.has(current.url) ? current.smallUrl : current.url
          }
          alt={current.kind === "street" ? `${t("streetView")}: ${name}` : name}
          loading="lazy"
          decoding="async"
          onError={() => failed(current)}
          {...(current.width && current.height
            ? { width: current.width, height: current.height }
            : {})}
        />
        {photos.length > 1 ? (
          <>
            <button
              type="button"
              className="photo-nav prev"
              aria-label={t("previousPhoto")}
              onClick={() => setIndex((i) => (i - 1 + photos.length) % photos.length)}
            >
              <Icon name="chevron-left" />
            </button>
            <button
              type="button"
              className="photo-nav next"
              aria-label={t("nextPhoto")}
              onClick={() => setIndex((i) => (i + 1) % photos.length)}
            >
              <Icon name="chevron-right" />
            </button>
            <span className="photo-count">
              <bdi dir="ltr">
                {index + 1} / {photos.length}
              </bdi>
            </span>
          </>
        ) : null}
      </div>
      <figcaption>
        <Attribution photo={current} />
      </figcaption>
    </figure>
  );
}
