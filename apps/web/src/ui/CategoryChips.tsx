import { type ReactNode, useEffect, useRef, useState } from "react";
import { direction, t } from "../lib/i18n.ts";
import { categoryName } from "../search/intentLabels.ts";
import type { ListedId } from "../state.tsx";
import { CATEGORIES, categoryIcon, isKind } from "./categories.ts";
import { Icon } from "./Icon.tsx";

// scrollLeft is negative when the row starts on the right.
const sign = direction === "rtl" ? -1 : 1;

/**
 * Horizontally scrollable chip row: a soft fade appears on the side(s) where more chips are
 * hidden. With `wheel`, the mouse wheel scrolls it sideways while it can still move that
 * way (only for rows over the map: in a scrolling panel the wheel belongs to the panel).
 */
function useChipScroller(wheel: boolean) {
  const ref = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () =>
      setEdges({
        start: sign * el.scrollLeft > 2,
        end: sign * el.scrollLeft + el.clientWidth < el.scrollWidth - 2,
      });
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const canMove =
        e.deltaY > 0
          ? sign * el.scrollLeft + el.clientWidth < el.scrollWidth - 1
          : sign * el.scrollLeft > 0;
      if (!canMove) return;
      e.preventDefault();
      el.scrollBy({ left: sign * e.deltaY, behavior: "auto" });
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
    // Filters can arrive after the row is measured without changing its own width.
    const content = new MutationObserver(update);
    content.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      el.removeEventListener("scroll", update);
      el.removeEventListener("focusin", onFocus);
      el.removeEventListener("wheel", onWheel);
      resize.disconnect();
      content.disconnect();
    };
  }, [wheel]);
  const className = `chips${edges.start ? " fade-start" : ""}${edges.end ? " fade-end" : ""}`;
  // Mouse shortcuts. Touch scrolls the row and keyboard focus brings each chip into view.
  const arrows = (["start", "end"] as const).map((edge) => {
    if (!edges[edge]) return null;
    const next = edge === "end";
    return (
      <button
        key={edge}
        type="button"
        className={`chips-more ${edge}`}
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => {
          const el = ref.current;
          if (el) el.scrollBy({ left: sign * (next ? 1 : -1) * el.clientWidth * 0.7 });
        }}
      >
        <Icon name={next ? "chevron-right" : "chevron-left"} size={18} />
      </button>
    );
  });
  return { ref, className, arrows };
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
      {row.arrows}
    </div>
  );
}

/**
 * Row of category chips (restaurants, cafés, …). With `selected`, chips act as toggles
 * (aria-pressed) so several categories can be active at once.
 */
export function CategoryChips({
  onSelect,
  onReach,
  selected,
  extra,
  leading,
  label,
}: {
  onSelect: (category: ListedId) => void;
  /** The pointer or focus is on a chip: a tap may follow. */
  onReach?: () => void;
  selected?: ListedId[];
  /** Chips after / before the categories (e.g. traffic, "open now" filter). */
  extra?: ReactNode;
  leading?: ReactNode;
  label?: string;
}) {
  const chips = useChipScroller(!selected);
  return (
    <div className="chips-wrap">
      <nav ref={chips.ref} className={chips.className} aria-label={label ?? t("categories")}>
        {leading}
        {[
          // asked for by a word in the search: first, or nobody sees what is listed
          ...(selected?.filter(isKind) ?? []).map((id) => ({ id, icon: categoryIcon(id) })),
          ...CATEGORIES.filter((c) => !c.searchOnly || selected?.includes(c.id)),
        ].map((c) => {
          const active = selected?.includes(c.id) ?? false;
          return (
            <button
              key={c.id}
              type="button"
              className={`chip-button${active ? " active" : ""}`}
              {...(selected ? { "aria-pressed": active } : {})}
              onPointerEnter={onReach}
              onFocus={onReach}
              onClick={() => onSelect(c.id)}
            >
              <Icon name={c.icon} size={16} /> {categoryName(c.id)}
            </button>
          );
        })}
        {extra}
      </nav>
      {chips.arrows}
    </div>
  );
}
