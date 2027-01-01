import { type ReactNode, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { formatAgo } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { useAppState } from "../state.tsx";
import { Icon } from "./Icon.tsx";
import { legendMounted } from "./layout.ts";

/**
 * The parts every map layer explains itself with: what its colours mean, and why the map shows
 * nothing of it (docs/data-sources/map-layers.md#legends-and-states). A layer renders a
 * LayerLegend wherever it is in the tree. The card appears in the one stack over the map.
 */

/** Why there is nothing (or nothing current) of a layer to see. Undefined: all is well. */
export type LayerState =
  | "loading"
  /** The server or the connection. */
  | "failed"
  /** Drawn further in only. */
  | "zoom"
  /** We have data for this area, and there is nothing. */
  | "empty"
  /** We have no data for this area. */
  | "notHere"
  /** The newest data is from then (ISO), too old for this layer. */
  | { old: string };

const TEXTS = {
  loading: "stateLoading",
  failed: "stateFailed",
  zoom: "stateZoom",
  empty: "stateEmpty",
  notHere: "stateNotHere",
} as const;

/** One wording for every layer: it follows the layer's name. */
export const stateText = (state: LayerState): string =>
  typeof state === "string" ? t(TEXTS[state]) : t("stateOld", { ago: formatAgo(state.old) });

let stack: HTMLElement | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const setStack = (el: HTMLElement | null) => {
  stack = el;
  for (const listener of listeners) listener();
};

/** Where the cards go, above each other at the bottom of the map. Once, in App. */
export function LayerStack() {
  return (
    <div className="layer-stack" ref={setStack}>
      {/* cards are appended as they come: this one is before all (CSS anchors need it) */}
      <div className="stack-alerts" />
    </div>
  );
}

/** Puts a card (`.radar-bar`) into the stack, an `alert` before all others. */
export function InLayerStack({ alert, children }: { alert?: boolean; children: ReactNode }) {
  const el = useSyncExternalStore(subscribe, () => stack);
  const place = alert ? el?.firstElementChild : el;
  return place && createPortal(children, place);
}

/** Which legends are folded to a button, remembered on this device. */
export const useFolded = () => useStored<string[]>("legends-folded", []);

/**
 * A layer's card: its name, its state in words, and its legend (`children`) while there is
 * something to explain. With an `id` it folds to a round button. Not while navigating: only what
 * the driver needs is shown there, always unfolded.
 */
export function LayerLegend({
  id,
  initiallyFolded = false,
  icon,
  title,
  state,
  onRetry,
  className = "",
  alert = false,
  note,
  children,
}: {
  id?: string;
  /** Show the button first, without changing the saved choice. */
  initiallyFolded?: boolean;
  icon: string;
  title: string;
  state?: LayerState | undefined;
  /** Offered when the layer failed to load. */
  onRetry?: (() => void) | undefined;
  className?: string;
  /** Before all other cards. */
  alert?: boolean;
  /** What to know in every state: below the legend, and without one. */
  note?: ReactNode;
  children?: ReactNode;
}) {
  const [folded, setFolded] = useFolded();
  const [compact, setCompact] = useState(initiallyFolded);
  const navigating = useAppState().view === "navigating";
  // a turn's room is scarce: no icon, and a name only with something to say
  const text = state && !(navigating && state === "loading") ? stateText(state) : null;
  const foldable = id && !navigating;
  if (foldable && (compact || folded.includes(id)))
    return (
      <InLayerStack>
        <button
          ref={legendMounted}
          type="button"
          className={`legend-folded${state === "failed" ? " failed" : ""}`}
          aria-expanded={false}
          aria-label={[t("legendShow", { layer: title }), text].filter(Boolean).join(". ")}
          title={t("legendShow", { layer: title })}
          onClick={() => {
            setCompact(false);
            if (folded.includes(id)) setFolded((ids) => ids.filter((i) => i !== id));
          }}
        >
          <Icon name={icon} size={20} />
        </button>
      </InLayerStack>
    );
  const body = !state || state === "loading" || typeof state === "object" ? children : null;
  if (navigating && !text && !body) return null;
  return (
    <InLayerStack alert={alert}>
      <section className={`radar-bar layer-legend ${className}`} aria-label={title}>
        {navigating ? null : <Icon name={icon} size={18} />}
        {navigating && body && !text ? null : (
          <span role="status">
            <strong>{title}</strong>
            {text ? ` ${text}` : null}
          </span>
        )}
        {state === "failed" && onRetry ? (
          <button type="button" className="link-button" onClick={onRetry}>
            {t("tryAgain")}
          </button>
        ) : null}
        {foldable ? (
          <button
            type="button"
            className="icon-button small"
            aria-expanded
            aria-label={t("legendHide", { layer: title })}
            title={t("legendHide", { layer: title })}
            onClick={() => setFolded((ids) => [...ids, id])}
          >
            <Icon name="close" size={16} />
          </button>
        ) : null}
        {body || note ? (
          <div className="legend-body">
            {body}
            {note}
          </div>
        ) : null}
      </section>
    </InLayerStack>
  );
}

/**
 * An ordered scale: a step with its name per colour, or, without names, one band of colours
 * between the names of its two ends.
 */
export function LegendScale({
  label,
  colors,
  steps,
  ends,
}: {
  /** What it measures, for screen readers. */
  label: string;
  colors: readonly string[];
  steps?: string[];
  ends?: [string, string];
}) {
  if (steps)
    return (
      <ol className="air-scale" aria-label={label}>
        {steps.map((name, i) => (
          <li key={name}>
            <span className="air-swatch" style={{ background: colors[i] }} aria-hidden />
            {name}
          </li>
        ))}
      </ol>
    );
  return (
    <div className="legend-band" role="img" aria-label={label}>
      <span>{ends?.[0]}</span>
      <span style={{ background: `linear-gradient(90deg, ${colors.join(", ")})` }} />
      <span>{ends?.[1]}</span>
    </div>
  );
}
