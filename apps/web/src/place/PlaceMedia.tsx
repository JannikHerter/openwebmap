import type { PlaceMediaResponse, PlacePhoto } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { language, t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { panoramaxTag } from "./panoramax.ts";

/**
 * Photos and a short description for a place, from Wikimedia Commons, Wikipedia/Wikidata and
 * Panoramax — always through our own places service (/api/places), never directly, so users'
 * browsers don't contact third parties.
 */
export function usePlaceMedia(place: Place): PlaceMediaResponse | undefined {
  const [media, setMedia] = useState<PlaceMediaResponse | undefined>();
  const tags = place.tags ?? {};
  const key = [
    place.id,
    place.name,
    tags.name,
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
    // a Commons photo taken nearby is shown if its title names the place (in the user's
    // language or the local one: "Sint-Romboutskathedraal / Cathédrale Saint-Rombaut")
    const names = [...new Set([place.name, tags.name].filter(Boolean))].join(" / ");
    if (names) params.set("name", names);
    fetch(`/api/places/v1/media?${params}`, { signal: withTimeout(controller.signal) })
      .then((r) => (r.ok ? (r.json() as Promise<PlaceMediaResponse>) : undefined))
      .then((m) => m && setMedia(m))
      .catch(() => {});
    return () => controller.abort();
  }, [key]);

  return media;
}

function Attribution({ photo }: { photo: PlacePhoto }) {
  const parts = [photo.author, photo.license].filter(Boolean).join(" · ");
  return (
    <a
      className="photo-attribution"
      href={photo.sourceUrl}
      target="_blank"
      rel="noopener noreferrer"
    >
      {photo.kind === "street" ? `${t("streetView")} · ` : ""}
      {parts ? `© ${parts} · ` : ""}
      {photo.source}
    </a>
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
  const photos = all.filter((p) => !broken.has(p.url));
  const current = photos[index] ?? photos[0];
  if (!current) return null;
  const failed = (photo: PlacePhoto) => {
    // the small size first: the full one may still be there
    if (photo.smallUrl && !fullOnly.has(photo.url)) {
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
          // a new element when falling back, so the browser drops the srcset choice
          key={`${current.url}${fullOnly.has(current.url) ? "#full" : ""}`}
          src={current.url}
          {...(current.smallUrl && !fullOnly.has(current.url)
            ? {
                srcSet: `${current.smallUrl} 500w, ${current.url} 960w`,
                sizes: "(max-width: 767px) 100vw, 400px",
              }
            : {})}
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
              {index + 1} / {photos.length}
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
