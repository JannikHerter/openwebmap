import { Icon } from "../ui/Icon.tsx";

/** The emoji of a list or of the user's own label, else a star. */
export function ListIcon({ emoji, size = 20 }: { emoji?: string | undefined; size?: number }) {
  return emoji ? (
    <span className="list-emoji" style={{ width: size, fontSize: size * 0.9 }} aria-hidden>
      {emoji}
    </span>
  ) : (
    <Icon name="star" size={size} />
  );
}
