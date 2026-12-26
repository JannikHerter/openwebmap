import { type MessageKey, t } from "../lib/i18n.ts";
import "./legendKey.css";

/** The names of a layer's lines, dots and boxes, for its LayerLegend. Loaded with the first layer that has some. */

/** A line, dot or box as the map draws it. */
export type Swatch =
  /**
   * Several colours: lines side by side. `width` in px, as drawn around zoom 14. `dash` in line
   * widths, as in the style. `double`: a pair of tracks. `ticks`: across the line, as for lifts.
   * `dots` under it say how difficult a piste is.
   */
  | {
      line: string[];
      width: number;
      casing?: string;
      dash?: number[];
      double?: boolean;
      ticks?: boolean;
      dots?: number;
      opacity?: number;
    }
  /** A sign along the line. */
  | { mark: string; color: string }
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
      ) : "mark" in swatch ? (
        <text x="13" y="13" textAnchor="middle" fontSize="15" fill={swatch.color}>
          {swatch.mark}
        </text>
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

function LineSwatch(swatch: Extract<Swatch, { line: string[] }>) {
  const { line, width, casing, dash, double, ticks, dots, opacity } = swatch;
  const all = line.length * width * (double ? 3 : 1);
  const middle = dots ? 4.5 : 8;
  const y = (i: number) => middle - all / 2 + (i + 0.5) * width;
  if (double)
    return (
      <>
        <path d="M1 8H25" stroke={casing} strokeWidth={all + 2} />
        <path d={`M1 ${8 - width}H25M1 ${8 + width}H25`} stroke={line[0]} strokeWidth={width} />
      </>
    );
  return (
    <>
      {casing ? <path d={`M1 ${middle}H25`} stroke={casing} strokeWidth={all + 2} /> : null}
      {line.map((color, i) => (
        <path
          key={color}
          d={`M1 ${y(i)}H25`}
          stroke={color}
          strokeWidth={width}
          strokeOpacity={opacity}
          strokeDasharray={dash?.map((d) => d * width).join(" ")}
          // (the dots of a dotted line are round)
          strokeLinecap={(dash?.[0] ?? 1) < 0.25 ? "round" : undefined}
        />
      ))}
      {ticks ? <path d="M7 4V12M19 4V12" stroke={line[0]} strokeWidth="1.5" /> : null}
      {dots ? (
        <text x="13" y="15.5" textAnchor="middle" fontSize="11" fill="currentColor">
          {"•".repeat(dots)}
        </text>
      ) : null}
    </>
  );
}
