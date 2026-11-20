import { type ReactNode, useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import type { CategoryId } from "../state.tsx";
import { CATEGORIES } from "./categories.ts";
import { Icon } from "./Icon.tsx";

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
  const chips = useChipScroller();
  return (
    <nav ref={chips.ref} className={chips.className} aria-label={label ?? t("categories")}>
      {leading}
      {CATEGORIES.map((c) => {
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
  );
}
