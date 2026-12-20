import { type ReactNode, useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import type { CategoryId } from "../state.tsx";
import { CATEGORIES } from "./categories.ts";
import { Icon } from "./Icon.tsx";

/** The chips and page title need this before the nearby results load. */
export function nearbyTitle(anchor: Place): string {
  if (anchor.isMyLocation) return t("nearby");
  const unresolvedPin = anchor.isPin && /^-?\d+\.\d+, -?\d+\.\d+$/.test(anchor.name);
  return unresolvedPin ? t("nearbyPin") : t("nearbyPlace", { place: anchor.name });
}

/**
 * Horizontally scrollable chip row: a soft fade appears on the side(s) where more chips are
 * hidden. With `wheel`, the mouse wheel scrolls it sideways while it can still move that
 * way (only for rows over the map: in a scrolling panel the wheel belongs to the panel).
 */
function useChipScroller(wheel: boolean) {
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
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const canMove =
        e.deltaY > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0;
      if (!canMove) return;
      e.preventDefault();
      el.scrollBy({ left: e.deltaY, behavior: "auto" });
    };
    // keyboard focus: the whole button comes in, clear of the fade and the "more" arrow
    // (scroll-padding-inline); browsers leave a half-visible one where it is. Not for a
    // click: the row would move under the pointer
    const onFocus = (e: FocusEvent) => {
      const target = e.target as HTMLElement;
      if (target !== el && target.matches(":focus-visible"))
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    el.addEventListener("focusin", onFocus);
    if (wheel) el.addEventListener("wheel", onWheel, { passive: false });
    const resize = new ResizeObserver(update);
    resize.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      el.removeEventListener("focusin", onFocus);
      el.removeEventListener("wheel", onWheel);
      resize.disconnect();
    };
  }, [wheel]);
  const className = `chips${edges.left ? " fade-left" : ""}${edges.right ? " fade-right" : ""}`;
  /** A mouse without a sideways wheel sees that there's more: one click scrolls on. */
  const more = () => {
    const el = ref.current;
    if (el) el.scrollBy({ left: el.clientWidth * 0.7 });
  };
  return { ref, className, more, hiddenRight: edges.right };
}

/** "More this way" for the mouse only: keyboard focus scrolls into view, touch swipes. */
function MoreButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="chips-more" tabIndex={-1} aria-hidden="true" onClick={onClick}>
      <Icon name="chevron-right" size={16} />
    </button>
  );
}

/** Any row of buttons that may be wider than its room (a place's actions): scrolls sideways. */
export function ScrollRow({ className, children }: { className: string; children: ReactNode }) {
  const row = useChipScroller(false);
  return (
    <div className="chips-wrap">
      <div
        ref={row.ref as React.RefObject<HTMLDivElement>}
        className={`${row.className} ${className}`}
      >
        {children}
      </div>
      {row.hiddenRight ? <MoreButton onClick={row.more} /> : null}
    </div>
  );
}

/**
 * Row of category chips (restaurants, cafés, …). With `selected`, chips act as toggles
 * (aria-pressed) so several categories can be active at once.
 */
export function CategoryChips({
  onSelect,
  selected,
  extra,
  leading,
  label,
}: {
  onSelect: (category: CategoryId) => void;
  selected?: CategoryId[];
  /** Chips after / before the categories (e.g. traffic, "open now" filter). */
  extra?: ReactNode;
  leading?: ReactNode;
  label?: string;
}) {
  const chips = useChipScroller(true);
  return (
    <div className="chips-wrap">
      <nav ref={chips.ref} className={chips.className} aria-label={label ?? t("categories")}>
        {leading}
        {CATEGORIES.filter((c) => !c.searchOnly || selected?.includes(c.id)).map((c) => {
          const active = selected?.includes(c.id) ?? false;
          return (
            <button
              key={c.id}
              type="button"
              className={`chip-button${active ? " active" : ""}`}
              {...(selected ? { "aria-pressed": active } : {})}
              onClick={() => onSelect(c.id)}
            >
              <Icon name={c.icon} size={16} /> {t(c.label)}
            </button>
          );
        })}
        {extra}
      </nav>
      {chips.hiddenRight ? <MoreButton onClick={chips.more} /> : null}
    </div>
  );
}
