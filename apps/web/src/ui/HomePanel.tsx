import { useState } from "react";
import { PinnedRoutes } from "../directions/PinnedRoutes.tsx";
import { formatTime } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { lazyNamed } from "../lib/lazy.ts";
import { useStored } from "../lib/storage.ts";
import { LiveShare } from "../live/LiveShare.tsx";
import { useMap } from "../map/MapView.tsx";
import { ListIcon } from "../place/ListIcon.tsx";
import { groupByList, splitEmoji } from "../place/lists.ts";
import { PlaceList } from "../place/PlaceList.tsx";
import { removePlace } from "../place/removePlace.ts";
import { SharedListSection, ShareListDialog, useSharedList } from "../place/SharedList.tsx";
import type { SavedPlace } from "../place/saved.ts";
import { useSaved } from "../place/savedStore.ts";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { AddressText } from "./AddressText.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { Icon } from "./Icon.tsx";

// The card needs the map's view. Its country outlines can wait for the map.
const AreaCard = lazyNamed(() => import("./AreaCard.tsx"), "AreaCard");
const FileRow = lazyNamed(() => import("../file/FileView.tsx"), "FileRow");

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

/** So many places with the user's own label next to home and work: more would fill a phone. */
const OWN_SHORTCUTS = 4;

/**
 * Home, work and places with a label of the user's own, one tap to directions from where you are. Also shown on phones, like the
 * parked car. The start is filled in once the position is known (no wait for GPS first).
 */
function Shortcuts({ saved }: { saved: SavedPlace[] }) {
  const dispatch = useDispatch();
  const labelled = [
    ...(["home", "work"] as const).flatMap((label) => {
      const place = saved.find((p) => p.label === label);
      const text = t(label === "home" ? "labelHome" : "labelWork");
      return place ? [{ icon: <Icon name={label} />, text, place }] : [];
    }),
    ...saved
      .filter((p) => p.ownLabel)
      .slice(0, OWN_SHORTCUTS)
      .map((place) => {
        const { emoji, text } = splitEmoji(place.ownLabel ?? "");
        return { icon: <ListIcon emoji={emoji} />, text: text || place.name, place };
      }),
  ];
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
        {labelled.map(({ icon, text, place }) => (
          <li key={place.id}>
            <button type="button" className="list-item" onClick={() => go(place)}>
              {icon}
              <span>
                <span className="result-name">{text}</span>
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
  const dispatch = useDispatch();
  const { file } = useAppState();
  const [saved] = useSaved();
  const [recent, setRecent] = useStored<Place[]>("recent", []);
  /** The list whose "Share list" dialog is open ("" for the general one). */
  const [sharing, setSharing] = useState<string>();
  const sharedList = useSharedList();
  const groups = groupByList(saved);
  const sharingGroup = groups.find((g) => (g.list ?? "") === sharing);

  return (
    <div className="home">
      <SharedListSection />
      {file ? <FileRow /> : null}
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
          onOpenList={() => dispatch({ type: "showSaved", list: g.list ?? "" })}
          places={g.places}
          onOpen={(place) => dispatch({ type: "showPlace", place })}
          onRemove={(p) => removePlace(p, g.list)}
          actions={
            // home and work alone: nothing to share
            g.places.some((p) => !p.label) ? (
              <button
                type="button"
                className="icon-button small"
                aria-label={t("shareListNamed", { name: g.list ?? t("savedPlaces") })}
                title={t("shareList")}
                onClick={() => setSharing(g.list ?? "")}
              >
                <Icon name="share" size={14} />
              </button>
            ) : null
          }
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
        onOpen={(place) => dispatch({ type: "showPlace", place })}
        onRemove={(p) => setRecent((prev) => prev.filter((s) => s.id !== p.id))}
      />
      <LiveShare onlyActive />
    </div>
  );
}
