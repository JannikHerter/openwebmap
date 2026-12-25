import { useState } from "react";
import { PinnedRoutes } from "../directions/PinnedRoutes.tsx";
import { formatTime } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { lazyNamed } from "../lib/lazy.ts";
import { useStored } from "../lib/storage.ts";
import { LiveShare } from "../live/LiveShare.tsx";
import { useMap } from "../map/MapView.tsx";
import { SharedListSection, ShareListDialog, useSharedList } from "../place/SharedList.tsx";
import { groupByList, type SavedPlace } from "../place/saved.ts";
import { useSaved } from "../place/savedStore.ts";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import type { Place } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";
import { AddressText } from "./AddressText.tsx";
import { categoryIcon } from "./categories.ts";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { Icon } from "./Icon.tsx";

// The card needs the map's view. Its country outlines can wait for the map.
const AreaCard = lazyNamed(() => import("./AreaCard.tsx"), "AreaCard");

/** So many places of a list at first, and more with each "Show more". */
const PAGE = 50;

function PlaceList({
  title,
  places,
  onRemove,
  onShare,
}: {
  title: string;
  places: Place[];
  onRemove?: (p: Place) => void;
  onShare?: () => void;
}) {
  const dispatch = useDispatch();
  const [limit, setLimit] = useState(PAGE);
  if (!places.length) return null;
  return (
    <section className="place-list">
      {onShare ? (
        <div className="place-list-header">
          <h3>{title}</h3>
          <button
            type="button"
            className="icon-button small"
            aria-label={t("shareListNamed", { name: title })}
            title={t("shareList")}
            onClick={onShare}
          >
            <Icon name="share" size={14} />
          </button>
        </div>
      ) : (
        <h3>{title}</h3>
      )}
      <ul>
        {places.slice(0, limit).map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className="list-item"
              onClick={() => dispatch({ type: "showPlace", place: p })}
            >
              <Icon name={categoryIcon(p.category)} />
              <span>
                <span className="result-name">{p.name}</span>
                {p.address ? (
                  <span className="result-address">
                    <AddressText text={p.address} />
                  </span>
                ) : null}
              </span>
            </button>
            {onRemove ? (
              <button
                type="button"
                className="icon-button small"
                aria-label={t("removePlace", { name: p.name })}
                onClick={() => onRemove(p)}
              >
                <Icon name="close" size={14} />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {places.length > limit ? (
        <button type="button" className="link-button" onClick={() => setLimit(limit + 4 * PAGE)}>
          {t("showMorePlaces", { n: places.length - limit })}
        </button>
      ) : null}
    </section>
  );
}

/** Where the car was parked: set when car navigation arrives (nav/Navigation.tsx). */
export interface ParkingSpot {
  lngLat: LngLat;
  /** ISO time */
  at: string;
}

function ParkedCar() {
  const [parking, setParking] = useStored<ParkingSpot | null>("parking", null);
  const dispatch = useDispatch();
  if (!parking) return null;
  const place: Place = {
    id: "parking",
    name: t("parkedCar"),
    lngLat: parking.lngLat,
    category: "amenity=parking",
  };
  return (
    // also shown on phones, where the home screen hides the other lists
    <section className="place-list parked-car">
      <ul>
        <li>
          <button
            type="button"
            className="list-item"
            onClick={() => dispatch({ type: "showPlace", place })}
          >
            <Icon name="parking" />
            <span>
              <span className="result-name">{t("parkedCar")}</span>
              <span className="result-address">
                {t("parkedSince", { time: formatTime(new Date(parking.at)) })}
              </span>
            </span>
          </button>
          <button
            type="button"
            className="icon-button small"
            aria-label={t("forgetParking")}
            title={t("forgetParking")}
            onClick={() => setParking(null)}
          >
            <Icon name="close" size={14} />
          </button>
        </li>
      </ul>
    </section>
  );
}

/**
 * Home and work, one tap to directions from where you are. Also shown on phones, like the
 * parked car. The start is filled in once the position is known (no wait for GPS first).
 */
function Shortcuts({ saved }: { saved: SavedPlace[] }) {
  const dispatch = useDispatch();
  const labelled = (["home", "work"] as const).flatMap((label) => {
    const place = saved.find((p) => p.label === label);
    return place ? [{ label, place }] : [];
  });
  if (!labelled.length) return null;
  const go = (place: Place) => {
    dispatch({ type: "openDirections", to: place });
    myLocationPlace()
      .then((here) => dispatch({ type: "fillStart", place: here }))
      .catch(() => {}); // no position: the start stays empty for the user to choose
  };
  return (
    <section className="place-list shortcuts">
      <ul>
        {labelled.map(({ label, place }) => (
          <li key={label}>
            <button type="button" className="list-item" onClick={() => go(place)}>
              <Icon name={label} />
              <span>
                <span className="result-name">
                  {t(label === "home" ? "labelHome" : "labelWork")}
                </span>
                <span className="result-address">
                  {place.address ? <AddressText text={place.address} /> : place.name}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function HomePanel() {
  const map = useMap();
  const [saved, setSaved] = useSaved();
  const [recent, setRecent] = useStored<Place[]>("recent", []);
  /** The list whose "Share list" dialog is open ("" for the general one). */
  const [sharing, setSharing] = useState<string>();
  const sharedList = useSharedList();
  const groups = groupByList(saved);
  const sharingGroup = groups.find((g) => (g.list ?? "") === sharing);

  return (
    <div className="home">
      <SharedListSection />
      {/* (not under a shared list: it would grow the panel over the list's fitted dots) */}
      {map && sharedList?.status !== "ready" ? (
        <ErrorBoundary inline>
          <AreaCard />
        </ErrorBoundary>
      ) : null}
      <Shortcuts saved={saved} />
      <PinnedRoutes />
      <ParkedCar />
      {groups.map((g) => (
        <PlaceList
          key={g.list ?? ""}
          title={g.list ?? t("savedPlaces")}
          places={g.places}
          onRemove={(p) => setSaved((prev) => prev.filter((s) => s.id !== p.id))}
          // home and work alone: nothing to share
          {...(g.places.some((p) => !p.label) ? { onShare: () => setSharing(g.list ?? "") } : {})}
        />
      ))}
      {sharingGroup ? (
        <ShareListDialog
          {...(sharingGroup.list ? { name: sharingGroup.list } : {})}
          places={sharingGroup.places}
          onClose={() => setSharing(undefined)}
        />
      ) : null}
      <PlaceList
        title={t("recent")}
        places={recent.slice(0, 5)}
        onRemove={(p) => setRecent((prev) => prev.filter((s) => s.id !== p.id))}
      />
      <LiveShare onlyActive />
    </div>
  );
}
