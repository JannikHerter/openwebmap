import { type ReactNode, useState } from "react";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { AddressText } from "../ui/AddressText.tsx";
import { categoryIcon } from "../ui/categories.ts";
import { Icon } from "../ui/Icon.tsx";
import type { SavedPlace } from "./saved.ts";

/** So many places of a list at first, and more with each "Show more". */
const PAGE = 50;

/** How far a list was opened with "Show more", for the way back from a place's card. */
const opened = new Map<string, number>();

/** The same details on a saved list and on one someone shared. Notes stay off the home screen. */
export function ListPlace({ place, note }: { place: SavedPlace; note: string | undefined }) {
  const { name, ownLabel, address, country, approximate } = place;
  const detail = approximate ? t("importRoughAddress") : address;
  return (
    <span>
      <span className="result-name">{name}</span>
      {ownLabel || detail ? (
        <span className="result-address">
          {ownLabel ? <strong>{ownLabel}</strong> : null}
          {ownLabel && detail ? " · " : null}
          {detail ? <AddressText text={detail} country={country} /> : null}
        </span>
      ) : null}
      {note ? <span className="shared-note">{note}</span> : null}
    </span>
  );
}

/** Rows of places. `remember`: the list's key, under which "Show more" outlasts the view. */
export function PlaceRows({
  places,
  onOpen,
  onRemove,
  remember,
}: {
  places: SavedPlace[];
  onOpen: (p: Place) => void;
  onRemove?: (p: SavedPlace) => void;
  remember?: string;
}) {
  const [limit, setLimit] = useState(() => opened.get(remember ?? "") ?? PAGE);
  return (
    <>
      <ul>
        {places.slice(0, limit).map((p) => (
          <li key={p.id}>
            <button type="button" className="list-item" onClick={() => onOpen(p)}>
              <Icon name={p.label ?? categoryIcon(p.category)} />
              <ListPlace place={p} note={remember && p.note} />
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
        <button
          type="button"
          className="link-button"
          onClick={() => {
            const more = limit + 4 * PAGE;
            if (remember) opened.set(remember, more);
            setLimit(more);
          }}
        >
          {t("showMorePlaces", { n: places.length - limit })}
        </button>
      ) : null}
    </>
  );
}

/** A list on the home screen: its title (a button when it opens a view of its own) and places. */
export function PlaceList({
  title,
  onOpenList,
  actions,
  places,
  ...rows
}: {
  title: string;
  onOpenList?: () => void;
  actions?: ReactNode;
  places: SavedPlace[];
  onOpen: (p: Place) => void;
  onRemove?: (p: SavedPlace) => void;
}) {
  if (!places.length) return null;
  return (
    <section className="place-list">
      <div className="place-list-header">
        <h3>
          {onOpenList ? (
            <button type="button" className="list-title" onClick={onOpenList}>
              {title} <Icon name="chevron-right" size={14} />
            </button>
          ) : (
            title
          )}
        </h3>
        {actions}
      </div>
      <PlaceRows places={places} {...rows} />
    </section>
  );
}
