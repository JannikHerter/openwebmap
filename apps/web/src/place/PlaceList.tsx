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
              <span>
                <span className="result-name">{p.name}</span>
                {p.ownLabel || p.address ? (
                  <span className="result-address">
                    {p.ownLabel ? <strong>{p.ownLabel}</strong> : null}
                    {p.ownLabel && p.address ? " · " : null}
                    {p.address ? <AddressText text={p.address} country={p.country} /> : null}
                  </span>
                ) : null}
                {/* (notes belong to a list's own view, not to the home screen) */}
                {remember && p.note ? <span className="shared-note">{p.note}</span> : null}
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
