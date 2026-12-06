import { formatTime } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { LiveShare } from "../live/LiveShare.tsx";
import { groupByList, type SavedPlace, useSaved } from "../place/saved.ts";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import type { Place } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";
import { AreaCard } from "./AreaCard.tsx";
import { categoryIcon } from "./categories.ts";
import { Icon } from "./Icon.tsx";

function PlaceList({
  title,
  places,
  onRemove,
}: {
  title: string;
  places: Place[];
  onRemove?: (p: Place) => void;
}) {
  const dispatch = useDispatch();
  if (!places.length) return null;
  return (
    <section className="place-list">
      <h3>{title}</h3>
      <ul>
        {places.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className="list-item"
              onClick={() => dispatch({ type: "showPlace", place: p })}
            >
              <Icon name={categoryIcon(p.category)} />
              <span>
                <span className="result-name">{p.name}</span>
                {p.address ? <span className="result-address">{p.address}</span> : null}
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
                <span className="result-address">{place.address ?? place.name}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function HomePanel() {
  const [saved, setSaved] = useSaved();
  const [recent, setRecent] = useStored<Place[]>("recent", []);

  return (
    <div className="home">
      <AreaCard />
      <Shortcuts saved={saved} />
      <ParkedCar />
      {groupByList(saved).map((g) => (
        <PlaceList
          key={g.list ?? ""}
          title={g.list ?? t("savedPlaces")}
          places={g.places}
          onRemove={(p) => setSaved((prev) => prev.filter((s) => s.id !== p.id))}
        />
      ))}
      <PlaceList
        title={t("recent")}
        places={recent.slice(0, 5)}
        onRemove={(p) => setRecent((prev) => prev.filter((s) => s.id !== p.id))}
      />
      <LiveShare onlyActive />
    </div>
  );
}
