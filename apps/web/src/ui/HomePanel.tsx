import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import type { Place } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";
import { CATEGORIES, categoryIcon } from "./categories.ts";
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
                aria-label={`${t("close")}: ${p.name}`}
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

/**
 * Horizontally scrollable chip row: the mouse wheel scrolls it sideways, and a soft fade
 * appears on the side(s) where more chips are hidden.
 */
function useChipScroller() {
  const ref = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () =>
      setEdges({
        left: el.scrollLeft > 2,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2,
      });
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollBy({ left: e.deltaY, behavior: "auto" });
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    const resize = new ResizeObserver(update);
    resize.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      el.removeEventListener("wheel", onWheel);
      resize.disconnect();
    };
  }, []);
  const className = `chips${edges.left ? " fade-left" : ""}${edges.right ? " fade-right" : ""}`;
  return { ref, className };
}

export function HomePanel() {
  const dispatch = useDispatch();
  const chips = useChipScroller();
  const [saved, setSaved] = useStored<Place[]>("saved", []);
  const [recent, setRecent] = useStored<Place[]>("recent", []);

  return (
    <div className="home">
      <nav ref={chips.ref} className={chips.className} aria-label={t("categories")}>
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            className="chip-button"
            onClick={() => dispatch({ type: "showCategory", category: c.id })}
          >
            <Icon name={c.icon} size={16} /> {t(c.label)}
          </button>
        ))}
        <button
          type="button"
          className="chip-button"
          onClick={() => dispatch({ type: "showTraffic" })}
        >
          <Icon name="traffic" size={16} /> {t("traffic")}
        </button>
      </nav>
      <PlaceList
        title={t("savedPlaces")}
        places={saved}
        onRemove={(p) => setSaved(saved.filter((s) => s.id !== p.id))}
      />
      <PlaceList
        title={t("recent")}
        places={recent.slice(0, 5)}
        onRemove={(p) => setRecent(recent.filter((s) => s.id !== p.id))}
      />
    </div>
  );
}
