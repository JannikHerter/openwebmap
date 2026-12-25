import { type ReactNode, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { formatAgo } from "../lib/format.ts";
import { type MessageKey, t } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { useAppState } from "../state.tsx";
import { Icon } from "./Icon.tsx";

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
  const navigating = useAppState().view === "navigating";
  // a turn's room is scarce: no icon, and a name only with something to say
  const text = state && !(navigating && state === "loading") ? stateText(state) : null;
  const foldable = id && !navigating;
  if (foldable && folded.includes(id))
    return (
      <InLayerStack>
        <button
          type="button"
          className={`legend-folded${state === "failed" ? " failed" : ""}`}
          aria-expanded={false}
          aria-label={[t("legendShow", { layer: title }), text].filter(Boolean).join(". ")}
          title={t("legendShow", { layer: title })}
          onClick={() => setFolded((ids) => ids.filter((i) => i !== id))}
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

/** A line, dot or box as the map draws it. */
export type Swatch =
  /** Several colours: lines side by side. `width` in px, as drawn around zoom 14. */
  | { line: string[]; width: number; casing?: string; dash?: boolean }
  | { dot: string; ring: string }
  /** A number in a box, as on a signpost. */
  | { box: string };

export interface KeyItem {
  label: MessageKey;
  /** Metres, for a label that says a distance ("every {n} m"). */
  n?: number;
  /** The zooms it is drawn at, all without: `from` ≤ zoom < `to`. */
  from?: number;
  to?: number;
  swatch: Swatch;
}

/** The part of a key that the map draws at this zoom, and whether there is more further in. */
export function keyAt(items: KeyItem[], zoom: number): { shown: KeyItem[]; more: boolean } {
  const shown = items.filter((i) => zoom >= (i.from ?? 0) && zoom < (i.to ?? Infinity));
  const labels = new Set(shown.map((i) => i.label));
  return { shown, more: items.some((i) => (i.from ?? 0) > zoom && !labels.has(i.label)) };
}

/** What each line, dot or box on the map stands for: with the map's `zoom`, those drawn there. */
export function LegendKey({ items, zoom }: { items: KeyItem[]; zoom?: number }) {
  const { shown, more } = zoom === undefined ? { shown: items, more: false } : keyAt(items, zoom);
  return (
    <ul className="legend-key">
      {shown.map((item) => (
        <li key={`${item.label}${item.n ?? ""}`}>
          <KeySwatch swatch={item.swatch} />
          {t(item.label, item.n === undefined ? undefined : { n: item.n })}
        </li>
      ))}
      {more ? <li className="muted">{t("legendMore")}</li> : null}
    </ul>
  );
}

function KeySwatch({ swatch }: { swatch: Swatch }) {
  return (
    <svg className="legend-swatch" width="26" height="16" aria-hidden="true">
      {"line" in swatch ? (
        <LineSwatch {...swatch} />
      ) : "dot" in swatch ? (
        <circle cx="13" cy="8" r="4.5" fill={swatch.dot} stroke={swatch.ring} strokeWidth="2" />
      ) : (
        <>
          <rect x="3" y="1" width="20" height="14" rx="4" fill={swatch.box} />
          <text x="13" y="11.5" textAnchor="middle" fontSize="10" fontWeight="600" fill="#fff">
            12
          </text>
        </>
      )}
    </svg>
  );
}

function LineSwatch({ line, width, casing, dash }: Extract<Swatch, { line: string[] }>) {
  const all = line.length * width;
  const y = (i: number) => 8 - all / 2 + (i + 0.5) * width;
  return (
    <>
      {casing ? <path d="M1 8H25" stroke={casing} strokeWidth={all + 2} /> : null}
      {line.map((color, i) => (
        <path
          key={color}
          d={`M1 ${y(i)}H25`}
          stroke={color}
          strokeWidth={width}
          strokeDasharray={dash ? "6 4" : undefined}
        />
      ))}
    </>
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
